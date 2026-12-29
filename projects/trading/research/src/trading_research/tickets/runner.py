"""Private Tickr research and paper-trading CLI."""

import argparse
import fcntl
import json
import sqlite3
import sys
import time
from contextlib import closing
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path

from . import feed, store
from .strategies import ACTIVE
from .engine import Costs, Engine, Frame, HOUR, Rules, Book

FEED_ERRORS = (OSError, HTTPException, ValueError, TypeError, KeyError, AttributeError, OverflowError)


def clock():
    return datetime.now(UTC)


def poll(db, engine: Engine, pages: int, limit: int):
    failed = discoveries = usable = 0
    try:
        events = {event: (start, title, venue) for event, start, title, venue in feed.discover(pages)}
    except FEED_ERRORS:
        failed += 1
        events = {}
    seen = clock()
    with db:
        for event, (start, title, venue) in events.items():
            if start <= seen:
                continue
            discoveries += db.execute(
                "INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,NULL)",
                (event, seen.isoformat(), start.isoformat(), title, venue),
            ).rowcount
            db.execute(
                "UPDATE events SET start=?, title=?, venue=? WHERE event=?", (start.isoformat(), title, venue, event)
            )
    last = dict(db.execute("SELECT event,last_poll FROM events"))
    exposed = {e for p in engine.portfolios for e in (*p.inventory, *p.orders)}
    candidates = [e for e, (start, _, _) in events.items() if seen < start <= seen + 7 * 24 * HOUR]
    candidates.sort(key=lambda e: (e not in exposed, last[e] or "", events[e][0], e))
    for event in sorted(exposed.difference(candidates)):
        start = events[event][0] if event in events else engine.starts[event]
        with db:
            missing = Frame(clock(), event, start, ())
            store.record(db, missing)
            store.apply(db, engine, missing)
    for event in candidates[:limit]:
        start = events[event][0]
        try:
            rows = feed.fetch_books(event)
        except FEED_ERRORS:
            failed += 1
            rows = []
        at = clock()
        books = feed.normalize(rows, at, live=True)
        usable += sum(at - b.observed <= engine.rules.fresh for b in books)
        with db:
            frame = Frame(at, event, start, books, store.confirmed(db, event, at), clock_retired=True, active=ACTIVE)
            store.record(db, frame)
            store.apply(db, engine, frame)
            db.execute("UPDATE events SET last_poll=? WHERE event=?", (at.isoformat(), event))
    end = clock()
    with db:
        heartbeat = Frame(end, "", end, ())
        store.record(db, heartbeat)
        store.apply(db, engine, heartbeat)
        db.execute("INSERT INTO health VALUES (?,?,?,?)", (end.isoformat(), failed, discoveries, usable))
    if failed:
        print("Incomplete Tickr poll. See private health table.", file=sys.stderr)
    return not failed


def live(args, costs, rules):
    path = store.location(args.name)
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with closing(store.open_run(args.name, "live", costs, rules)) as db:
            engine = Engine(costs, rules)
            store.replay(db, engine, write=False)
            remaining = args.polls
            while True:
                ok = poll(db, engine, args.pages, args.books)
                remaining -= 1
                if remaining == 0:
                    return 0 if ok else 1
                time.sleep(args.interval)


def offline(args, costs, rules):
    with closing(store.open_run(args.name, args.command, costs, rules)) as db, db:
        if args.command == "archive":
            directory = store.private(args.directory)
            now = clock()
            for path in sorted(directory.glob("*.json.gz")):
                for frame in feed.archive_frames(store.private(path), now):
                    store.record(db, frame)
        else:
            source = store.location(args.source)
            db.execute("ATTACH DATABASE ? AS original", (source.as_uri() + "?mode=ro",))
            for table in ("frames", "events", "signals", "health"):
                db.execute(f"INSERT INTO {table} SELECT * FROM original.{table} ORDER BY rowid")
        if not db.execute("SELECT 1 FROM frames WHERE event <> '' LIMIT 1").fetchone():
            raise ValueError("no event frames")
        store.replay(db, Engine(costs, rules))


def demo():
    engine = Engine(Costs(500, 25, 500, 25))
    base = datetime(2030, 1, 1, tzinfo=UTC)
    start = base + 90 * HOUR
    for hour, bid, ask, qty in [
        (0, 8800, 10000, 4),
        (0.5, 9300, 10000, 2),
        (1, 9400, 9900, 1),
        (26, 13000, 14000, 1),
        (26.5, 12900, 14000, 1),
        (27, 12800, 14000, 1),
        (27.5, 12800, 14000, 1),
    ]:
        at = base + hour * HOUR
        engine.step(Frame(at, "synthetic", start, (Book("GA", at, bid, 4, ask, qty),), confirmed=True))
        engine.reports()
    engine.advance(start + 72 * HOUR)
    print(json.dumps({"synthetic_cents": engine.reports()}, indent=2))


def main(argv=None):
    parser = argparse.ArgumentParser(prog="trading-research tickets")
    commands = parser.add_subparsers(dest="command", required=True)
    sweep = commands.add_parser("sweep", help="Private ticket sensitivity analysis over a UTC window")
    sweep.add_argument("name")
    sweep.add_argument("start")
    sweep.add_argument("end")
    commands.add_parser("demo", help="Run the isolated, synthetic example")
    capture = commands.add_parser("live", help="Capture NYC events and simulate one or more polls")
    capture.add_argument("--polls", type=int, default=1, help="0 to keep polling")
    capture.add_argument("--interval", type=int, default=600, help="seconds between polls")
    capture.add_argument("--pages", type=int, default=5, help="100 events per page")
    capture.add_argument("--books", type=int, default=25, help="max event requests per poll")
    replay = commands.add_parser("replay", help="Replay a private run offline into a new database")
    replay.add_argument("source")
    replay.add_argument("--same-settings", action="store_true", help="Reuse recorded rules and fee assumptions")
    archive = commands.add_parser("archive", help="Replay private NYC Tickr v1 .json.gz archives")
    archive.add_argument("directory", type=Path)
    for command in (capture, replay, archive):
        command.add_argument("name")
        command.add_argument("--profile", help="local profile name, without extension")
        command.add_argument(
            "--assume-costs", type=int, nargs=4, metavar=("BUY_BPS", "BUY_CENTS", "SELL_BPS", "SELL_CENTS")
        )
        command.add_argument("--assume-single-transferable", action="store_true")
    signal = commands.add_parser("signal", help="Read one public-source observation from stdin")
    signal.add_argument("name")
    args = parser.parse_args(argv)
    try:
        if args.command == "sweep":
            from .experiments import run

            print(json.dumps(run(args.name, feed.instant(args.start), feed.instant(args.end)), sort_keys=True))
            return 0
        if args.command == "demo":
            demo()
            return 0
        if args.command == "signal":
            path = store.location(args.name)
            with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True)) as db:
                if db.execute("SELECT mode FROM config").fetchone() != ("live",):
                    raise ValueError("signals require a live run")
                store.add_signal(db, json.load(sys.stdin), clock())
            return 0
        if bool(args.assume_costs) != args.assume_single_transferable:
            parser.error("supply both fee and single-ticket transfer assumptions or neither")
        if args.profile and args.assume_costs:
            parser.error("choose a private profile or command-line assumptions")
        if args.command == "replay":
            with closing(sqlite3.connect(store.location(args.source).as_uri() + "?mode=ro", uri=True)) as source:
                _, original_costs, original_rules = store.read_config(source)
        if args.command == "replay" and args.same_settings:
            if args.profile or args.assume_costs:
                parser.error("--same-settings cannot be combined with new assumptions")
            costs, rules = original_costs, original_rules
        elif args.profile:
            costs, rules = store.profile(args.profile)
        else:
            costs = Costs(*args.assume_costs) if args.assume_costs else None
            rules = Rules()
        if costs is None:
            print("Observation only. Fee and transfer assumptions are unset.", file=sys.stderr)
        else:
            print(f"Fee model {store.fee_model(costs)}. Both quote bases are unverified.", file=sys.stderr)
        if args.command == "live":
            if args.polls < 0 or args.interval < 60 or not 1 <= args.pages <= 20 or not 1 <= args.books <= 100:
                parser.error("require polls >= 0, interval >= 60, pages 1–20 and books 1–100")
            return live(args, costs, rules)
        offline(args, costs, rules)
        return 0
    except (OSError, EOFError, sqlite3.Error, ValueError, TypeError, KeyError, AttributeError, OverflowError):
        print(
            "Ticket run failed. Check private path, run name, timestamps, data schema and assumptions.", file=sys.stderr
        )
        return 1
