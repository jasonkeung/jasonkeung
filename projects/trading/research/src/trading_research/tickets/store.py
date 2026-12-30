"""Private, chronological inputs and paper results. Replay never contacts a service."""

import json
import re
import sqlite3
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from .engine import Book, Costs, Engine, Frame, HOUR, Rules
from .feed import instant

ROOT = Path.home() / ".local/share/trading-research/tickets"
SCHEMA = """
CREATE TABLE config(mode TEXT, settings TEXT, version INTEGER);
CREATE TABLE events(event TEXT PRIMARY KEY, first_seen TEXT, start TEXT, title TEXT, venue TEXT, last_poll TEXT);
CREATE TABLE signals(event TEXT, kind TEXT, score INTEGER, source TEXT, published TEXT, received TEXT);
CREATE VIEW research_queue AS
 SELECT events.*, (SELECT max(received) FROM signals WHERE signals.event=events.event) AS last_research
 FROM events ORDER BY first_seen DESC, event;
CREATE TABLE frames(at TEXT, event TEXT, payload TEXT, PRIMARY KEY(at,event));
CREATE TABLE journal(at TEXT, strategy TEXT, event TEXT, tier TEXT, action TEXT, price INTEGER, fee INTEGER, reason TEXT);
CREATE TABLE performance(at TEXT, event TEXT, strategy TEXT, report TEXT);
CREATE TABLE health(at TEXT, failed_requests INTEGER, discoveries INTEGER, usable_books INTEGER);
"""


def private(path: Path) -> Path:
    path = path.expanduser().resolve()
    if any((p / ".git").exists() for p in (path, *path.parents)):
        raise ValueError("use a private directory outside Git")
    return path


def location(name: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", name):
        raise ValueError("invalid run name")
    root = private(ROOT)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.stat().st_mode & 0o077:
        raise ValueError("private directory must have mode 0700")
    path = root / (name + ".sqlite3")
    if path.is_symlink():
        raise ValueError("unexpected symlink")
    return path


def profile(name: str) -> tuple[Costs | None, Rules]:
    path = location(name).with_suffix(".json")
    if path.is_symlink() or path.stat().st_mode & 0o077:
        raise ValueError("use a private profile")
    data = json.loads(path.read_text())
    if not isinstance(data, dict) or set(data) - {"rules", "costs", "assume_single_transferable"}:
        raise ValueError("invalid profile")
    rules = Rules(**data.get("rules", {}))
    if "costs" in data:
        if data.get("assume_single_transferable") is not True:
            raise ValueError("missing transfer assumption")
        return Costs(**data["costs"]), rules
    if "assume_single_transferable" in data:
        raise ValueError("missing fee assumption")
    return None, rules


def fee_model(costs: Costs | None) -> str:
    return "observation-only" if costs is None else "book-price-stress-v1"


def settings(costs: Costs | None, rules: Rules, version: int) -> str:
    data = {"rules": asdict(rules), "costs": asdict(costs) if costs else None}
    if version == 2:
        data.update(fee_model=fee_model(costs), ask_basis="unknown", bid_basis="unknown")
    elif version != 1:
        raise ValueError("unsupported run version")
    return json.dumps(data, sort_keys=True)


def read_config(db) -> tuple[str, Costs | None, Rules]:
    ((mode, raw, version),) = db.execute("SELECT * FROM config")
    data = json.loads(raw)
    costs = None if data["costs"] is None else Costs(**data["costs"])
    rules = Rules(**data["rules"])
    # Only the original, complete v1 configuration may omit the model and quote basis.
    if mode not in ("live", "replay", "archive") or settings(costs, rules, version) != raw:
        raise ValueError("unsupported run configuration")
    return mode, costs, rules


def open_run(name: str, mode: str, costs: Costs | None, rules: Rules = Rules()):
    path = location(name)
    if path.exists():
        if mode != "live":
            raise ValueError("choose a new run name")
        db = sqlite3.connect(path.as_uri(), uri=True)
        try:
            if read_config(db) != (mode, costs, rules):
                raise ValueError("run configuration changed")
        except Exception:
            db.close()
            raise
    else:
        path.touch(mode=0o600, exist_ok=False)
        db = sqlite3.connect(path.as_uri(), uri=True)
        db.executescript(SCHEMA)
        with db:
            db.execute("INSERT INTO config VALUES (?,?,?)", (mode, settings(costs, rules, 2), 2))
    return db


def add_signal(db, data: dict, now: datetime):
    event, kind, score = data["event"], data["kind"], data["score"]
    source = urlsplit(data["source"])
    published = instant(data["published"])
    if (
        source.scheme != "https"
        or not source.hostname
        or source.username is not None
        or source.query
        or source.fragment
        or published > now
        or kind not in ("news", "social", "weather")
        or type(score) is not int
        or score not in (-1, 0, 1)
    ):
        raise ValueError("invalid public signal")
    if not db.execute(
        "SELECT 1 FROM events WHERE event=? AND first_seen<=? AND start>?", (event, now.isoformat(), now.isoformat())
    ).fetchone():
        raise ValueError("unknown or expired event")
    with db:
        db.execute(
            "INSERT INTO signals VALUES (?,?,?,?,?,?)",
            (event, kind, score, data["source"], published.isoformat(), now.isoformat()),
        )


def confirmed(db, event: str, at: datetime) -> bool:
    scores = dict(
        db.execute(
            """
        SELECT kind,score FROM signals WHERE event=? AND received<=? AND published BETWEEN ? AND ?
        ORDER BY published,received,rowid
    """,
            (event, at.isoformat(), (at - 24 * HOUR).isoformat(), at.isoformat()),
        )
    )
    return (scores.get("news") == 1 or scores.get("social") == 1) and -1 not in scores.values()


def record(db, frame: Frame):
    db.execute(
        "INSERT INTO frames VALUES (?,?,?)",
        (frame.at.isoformat(), frame.event, json.dumps(asdict(frame), default=datetime.isoformat)),
    )


def unpack(payload: str) -> Frame:
    data = json.loads(payload)
    books = tuple(Book(**(row | {"observed": instant(row["observed"])})) for row in data["books"])
    changed = data["changed"]
    return Frame(
        instant(data["at"]),
        data["event"],
        instant(data["start"]),
        books,
        data["confirmed"],
        None if changed is None else tuple(changed),
        data.get("clock_retired", False),
        tuple(data.get("active", ("pressure", "confirmed"))),
        order_minutes=data.get("order_minutes"),
    )


def apply(db, engine: Engine, frame: Frame, *, write: bool = True):
    if frame.event:
        engine.step(frame)
    else:
        engine.advance(frame.at)
    reports = engine.reports()
    if write:
        at = frame.at.isoformat()
        db.executemany("INSERT INTO journal VALUES (?,?,?,?,?,?,?,?)", ((at, *row) for row in engine.journal))
        db.executemany(
            "INSERT INTO performance VALUES (?,?,?,?)",
            ((at, frame.event, name, json.dumps(result)) for name, result in reports.items()),
        )


def replay(db, engine: Engine, *, write=True):
    for (payload,) in db.execute("SELECT payload FROM frames ORDER BY at,rowid"):
        apply(db, engine, unpack(payload), write=write)
