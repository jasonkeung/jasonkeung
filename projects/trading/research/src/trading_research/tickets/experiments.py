"""Private rolling sensitivity runs over immutable paper frames."""

import hashlib
import json
import sqlite3
import threading
from contextlib import closing
from dataclasses import asdict, replace
from datetime import timedelta

from . import store
from .engine import ORDER_MINUTES, Costs, Engine, Rules
from .feed import instant
from .strategies import ACTIVE


def evaluate(frames, costs, rules=Rules()):
    scenarios = {
        "base": (costs, rules),
        "param_minus": (costs, replace(rules, coverage_pct=max(1, (rules.coverage_pct * 9 + 5) // 10))),
        "param_plus": (costs, replace(rules, coverage_pct=min(100, (rules.coverage_pct * 11 + 5) // 10))),
        "higher_cost": (replace(costs, buy_bps=min(10000, costs.buy_bps + 100),
                                sell_bps=min(10000, costs.sell_bps + 100)), rules),
        "zero_residual": (Costs(0, 0, 0, 0), rules),
        "slower_transfer": (costs, replace(rules, transfer_hours=min(rules.transfer_hours + 12, rules.entry_min_hours - rules.deadline_hours - 1))),
        "earlier_entry": (costs, replace(rules, clock_hours=rules.entry_max_hours)),
        "later_entry": (costs, replace(rules, clock_hours=min(rules.entry_max_hours, rules.entry_min_hours + 6))),
    }
    engines = {name: Engine(*params) for name, params in scenarios.items()}
    digest = hashlib.sha256()
    first = last = None
    count = confirmed = 0
    events = set()
    for raw in frames:
        # Test current execution rules on historical inputs. Exact replay preserves recorded deadlines.
        frame = replace(store.unpack(raw), clock_retired=False, active=ACTIVE, order_minutes=ORDER_MINUTES)
        if any(book.observed > frame.at for book in frame.books):
            raise ValueError("future observation in replay")
        digest.update(raw.encode() + b"\n")
        count += 1
        first = first or frame.at
        last = frame.at
        if frame.event:
            events.add(frame.event)
            confirmed += int(frame.confirmed)
        for engine in engines.values():
            store.apply(None, engine, frame, write=False)
    if not count:
        raise ValueError("empty window")
    return dict(
        version=1,
        first=first.isoformat(),
        last=last.isoformat(),
        frames=count,
        events=len(events),
        confirmed_frames=confirmed,
        sha256=digest.hexdigest(),
        scenarios={
            name: dict(costs=asdict(scenarios[name][0]), rules=asdict(scenarios[name][1]), reports=engine.reports())
            for name, engine in engines.items()
        },
    )


def run(name, start, end):
    if start >= end:
        raise ValueError("invalid experiment window")
    path = store.location(name)
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        _, costs, rules = store.read_config(db)
        if costs is None:
            raise ValueError("explicit fee scenario required")

        # Release the read lock between pages. Completed frames are append-only.
        def frames():
            cursor = start.isoformat()
            row = 0
            while True:
                batch = db.execute(
                    "SELECT at,rowid,payload FROM frames WHERE at>=? AND (at,rowid)>(?,?) AND at<=? ORDER BY at,rowid LIMIT 500",
                    (start.isoformat(), cursor, row, end.isoformat()),
                ).fetchall()
                if not batch:
                    break
                for cursor, row, raw in batch:
                    yield raw

        return evaluate(frames(), costs, rules)


_running = threading.Lock()


def schedule(name, at):
    end = instant(at)
    slot = int(end.timestamp()) // 43200
    directory = store.location(name).parent / "experiments"
    path = directory / f"{name}-{slot}.json"

    def worker():
        if not _running.acquire(blocking=False):
            return
        try:
            if path.exists():
                return
            directory.mkdir(mode=0o700, exist_ok=True)
            result = run(name, end - timedelta(days=14), end)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(result, sort_keys=True))
            tmp.replace(path)
            print(
                "Ticket diagnostic",
                json.dumps(
                    {
                        name: {
                            key: [report["sold"], report["expired"], report["pnl"]]
                            for key, report in scenario["reports"].items()
                        }
                        for name, scenario in result["scenarios"].items()
                    }
                ),
                flush=True,
            )
        except Exception as error:
            print("Ticket experiment skipped", type(error).__name__, flush=True)
        finally:
            _running.release()

    try:
        threading.Thread(target=worker, daemon=True).start()
    except RuntimeError:
        print("Ticket experiment thread unavailable", flush=True)


def summaries(name):
    """Return one rolling window. Overlapping windows must never be added up."""
    directory = store.location(name).parent / "experiments"
    paths = sorted(directory.glob(f"{name}-*.json"), reverse=True)
    for path in paths[:2]:
        try:
            data = json.loads(path.read_bytes())
            scenarios = {}
            for key in ("base", "zero_residual", "slower_transfer", "earlier_entry", "later_entry",
                        "higher_cost", "param_minus", "param_plus"):
                if key not in data["scenarios"]:
                    continue
                rows = data["scenarios"][key]["reports"]
                scenarios[key] = {
                    "ticket-" + strategy: {
                        metric + ("_usd" if money else ""): row[metric] / 100 if money else row[metric]
                        for metric in ("pnl", "fees", "realized", "max_drawdown", "bought", "sold", "expired", "inventory")
                        if type(row.get(metric)) is int
                        for money in (metric in ("pnl", "fees", "realized", "max_drawdown"),)
                    }
                    for strategy, row in rows.items()
                    if strategy in ("cash", "clock", *ACTIVE)
                }
            result = dict(
                start_ms=int(instant(data["first"]).timestamp() * 1000),
                end_ms=int(instant(data["last"]).timestamp() * 1000),
                scenarios=scenarios,
                audit=audit(scenarios),
                **{k: data[k] for k in ("events", "frames", "confirmed_frames") if type(data.get(k)) is int},
            )
            json.dumps(result, allow_nan=False)
            return [result]
        except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
            continue
    return []


def audit(scenarios):
    result = {}
    for key, base in scenarios["base"].items():
        if key == "ticket-cash":
            continue
        pnl = base.get("pnl_usd", 0)
        closed = base.get("sold", 0) + base.get("expired", 0)
        flags = []
        if closed < 30:
            flags.append("sparse_closes")
        if base.get("inventory"):
            flags.append("open_inventory")
        if pnl <= 0:
            flags.append("nonpositive")
        elif pnl >= 100 or not closed or base.get("max_drawdown_usd") == 0:
            flags.append("inspect_profit")
        for variant in ("param_minus", "param_plus", "higher_cost", "slower_transfer"):
            row = scenarios.get(variant, {}).get(key, {})
            if "pnl_usd" not in row or not (row.get("sold") or row.get("expired")):
                flags.append(variant + "_inconclusive")
            elif pnl > 0 and row["pnl_usd"] <= 0:
                flags.append(variant + "_reversal")
        result[key] = flags
    return result
