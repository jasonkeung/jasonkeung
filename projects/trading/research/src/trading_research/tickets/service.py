"""Private VPS runner. Only public, independently sourced citations cross the boundary."""

import json
import re
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path
from datetime import timedelta
from urllib.request import urlopen
from zoneinfo import ZoneInfo

from . import experiments, feed, primary, runner, store
from .strategies import ACTIVE
from .engine import Costs, Engine, STARTING_CASH, STRATEGIES

URL = "https://raw.githubusercontent.com/jasonkeung/jasonkeung/ticket-news/projects/trading/news.json"
NYC = ZoneInfo("America/New_York")
TAGS = {
    "sellout": ("news", 1),
    "extra-release": ("news", -1),
    "artist-sellout": ("social", 1),
    "disruption": ("weather", -1),
}
RUN = "nyc-stress-v1"


def matches(text, term):
    return re.search(r"(?<!\w)" + re.escape(term.casefold()) + r"(?!\w)", text.casefold())


def ingest(db, items, now):
    if not isinstance(items, list) or len(items) > 30:
        raise ValueError("invalid bulletin")
    events = db.execute("SELECT event,title,venue,start FROM events WHERE start>?", (now.isoformat(),)).fetchall()
    count = 0
    for item in items:
        try:
            artist, venue, date = item["artist"], item["venue"], item["date"]
            kind, score = TAGS[item["tag"]]
            published = feed.instant(item["published"])
            if not now - timedelta(hours=24) <= published <= now or not 3 <= len(artist.strip()) <= 100:
                continue
            hits = [
                event
                for event, title, place, start in events
                if place
                and title
                and venue.casefold() == place.casefold()
                and matches(title, artist)
                and feed.instant(start).astimezone(NYC).date().isoformat() == date
            ]
            if len(hits) != 1 or not venue.strip():
                continue
            source = item["source"]
            if not isinstance(source, str) or len(source) > 512 or not source.isprintable():
                continue
            if db.execute(
                "SELECT 1 FROM signals WHERE event=? AND source=? AND published=?",
                (hits[0], source, published.isoformat()),
            ).fetchone():
                continue
            store.add_signal(
                db, dict(event=hits[0], kind=kind, score=score, published=published.isoformat(), source=source), now
            )
            count += 1
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
            continue
    return count


def refresh(db):
    try:
        n = primary.collect(db, runner.clock)
        if n:
            print("Venue observations:", n)
    except (*runner.FEED_ERRORS, RecursionError, sqlite3.Error):
        print("Venue calendar unavailable. Continuing without new prices.", file=sys.stderr)
    try:
        with urlopen(URL, timeout=10) as response:
            raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("oversized bulletin")
        return ingest(db, json.loads(raw), runner.clock())
    except (*runner.FEED_ERRORS, RecursionError):
        print("Bulletin unavailable. Continuing without new signals.", file=sys.stderr)
        return None


def activity(db, strategy):
    # A single book update can cause several actions. They share the closing mark of that frame.
    events = []
    for at, action, reason, fee, report, price, title, closed in db.execute(
        """
        SELECT j.at, j.action, j.reason, j.fee, p.report, j.price, e.title,
               CASE WHEN j.action IN ('sell','expire') THEN
                   j.price - j.fee - (
                       SELECT b.price + b.fee FROM journal b
                       WHERE b.strategy=j.strategy AND b.event=j.event AND b.tier=j.tier
                         AND b.action='buy' AND b.rowid<j.rowid ORDER BY b.rowid DESC LIMIT 1
                   )
               END
        FROM journal j JOIN performance p ON p.at=j.at AND p.strategy=j.strategy
        LEFT JOIN events e ON e.event=j.event
        WHERE j.strategy=? ORDER BY j.rowid DESC LIMIT 50
    """,
        (strategy,),
    ):
        if action not in {"submit_buy", "submit_sell", "cancel_buy", "cancel_sell", "buy", "sell", "release", "expire"}:
            continue
        if reason not in {
            "deadline",
            "target",
            "stop",
            "clock",
            "pressure",
            "confirmed",
            "payout",
            "expired",
            "timeout",
            "retired",
            "unsold",
            "schedule_change",
            "missing_or_invalid",
            "entry_withdrawn",
            "exit_withdrawn",
        }:
            reason = None
        details = {}
        if title:
            details["instrument"] = " ".join(title.split())[:180]
        if action.endswith(("buy", "sell")):
            details.update(side=action.split("_")[-1], quantity=1, price_usd=price / 100)
        events.append(
            dict(
                **details,
                at=int(feed.instant(at).timestamp() * 1000),
                action=action,
                reason=reason,
                fee=fee / 100,
                pnl=json.loads(report)["pnl"] / 100,
                **({"trade_pnl": closed / 100} if closed is not None else {}),
            )
        )
    history = [
        [int(feed.instant(at).timestamp() * 1000), json.loads(report)["pnl"] / 100]
        for at, report in db.execute(
            """
        SELECT at, report FROM performance WHERE strategy=? AND event='' ORDER BY at DESC LIMIT 144
    """,
            (strategy,),
        )
    ]
    return dict(activity=events, history=history[::-1])


def publish(engine, at, failures, usable, directory=Path("/public"), *, db=None):
    reports = engine.reports()
    rows = []
    for key in STRATEGIES:
        if key in ("cash", "clock"):
            continue
        r = reports[key]
        rows.append(
            dict(
                strategy_id="ticket-" + key,
                diagnostics=engine.diagnostics(key),
                final_equity_usd=(STARTING_CASH + r["pnl"]) / 100,
                net_pnl_usd=r["pnl"] / 100,
                fees_paid_usd=r["fees"] / 100,
                return_on_capital_pct=r["pnl"] * 100 / STARTING_CASH,
                max_drawdown_usd=r["max_drawdown"] / 100,
                fill_count=r["bought"] + r["sold"],
                bought=r["bought"],
                sold=r["sold"],
                expired=r["expired"],
                inventory=r["inventory"],
                realized_usd=r["realized"] / 100,
            )
        )
        if db is not None:
            rows[-1].update(activity(db, key))
    snapshot = dict(
        source="crowdvolt-paper",
        as_of_ms=int(feed.instant(at).timestamp() * 1000),
        failures=failures,
        usable_books=usable,
        strategies=rows,
        active_ids=["ticket-" + key for key in ACTIVE],
    )
    if db is not None:
        snapshot["backtests"] = experiments.summaries(RUN)
    tmp = directory / "tickets.tmp"
    tmp.write_text(json.dumps(snapshot, allow_nan=False))
    tmp.chmod(0o644)
    tmp.replace(directory / "tickets.json")


def healthy():
    uri = store.location(RUN).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        row = db.execute(
            "SELECT at FROM health WHERE failed_requests=0 OR usable_books>0 ORDER BY rowid DESC LIMIT 1"
        ).fetchone()
        return row and timedelta(0) <= runner.clock() - feed.instant(row[0]) < timedelta(minutes=30)


def serve():
    import fcntl

    costs = Costs(500, 25, 500, 25)
    with store.location(RUN).with_suffix(".lock").open("a") as lock:
        # During a rolling deploy the previous healthy writer owns the lock until cutover.
        fcntl.flock(lock, fcntl.LOCK_EX)
        with closing(store.open_run(RUN, "live", costs)) as db:
            db.executescript("""
                CREATE INDEX IF NOT EXISTS reports_by_strategy ON performance(strategy,at);
                CREATE INDEX IF NOT EXISTS poll_reports ON performance(strategy,at) WHERE event='';
                CREATE INDEX IF NOT EXISTS strategy_actions ON journal(strategy);
                CREATE INDEX IF NOT EXISTS ticket_entries ON journal(strategy,event,tier) WHERE action='buy';
            """)
            engine = Engine(costs)
            store.replay(db, engine, write=False)
            print("Restored paper frames:", db.execute("SELECT count(*) FROM frames").fetchone()[0])
            while True:
                runner.poll(db, engine, 5, 75)
                added = refresh(db)
                at, failures, discoveries, usable = db.execute(
                    "SELECT * FROM health ORDER BY rowid DESC LIMIT 1"
                ).fetchone()
                try:
                    publish(engine, at, failures, usable, db=db)
                except OSError:
                    print("Ticket dashboard unavailable. Check the public volume.", file=sys.stderr)
                print(
                    json.dumps(
                        dict(
                            fee_model=store.fee_model(costs),
                            at=at,
                            failures=failures,
                            discoveries=discoveries,
                            usable=usable,
                            new_signals=added,
                            portfolios=len(engine.portfolios),
                        )
                    )
                )
                experiments.schedule(RUN, at)
                time.sleep(600)


if __name__ == "__main__":
    if sys.argv[1:] == ["health"]:
        sys.exit(0 if healthy() else 1)
    serve()
