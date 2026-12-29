"""Private VPS runner. Only public, independently sourced citations cross the boundary."""

import json
import re
import sqlite3
import sys
import time
from contextlib import closing
from datetime import timedelta
from urllib.request import urlopen
from zoneinfo import ZoneInfo

from . import feed, runner, store
from .engine import Costs, Engine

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
        with urlopen(URL, timeout=10) as response:
            raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("oversized bulletin")
        return ingest(db, json.loads(raw), runner.clock())
    except (*runner.FEED_ERRORS, RecursionError):
        print("Bulletin unavailable. Continuing without new signals.", file=sys.stderr)
        return None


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
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with closing(store.open_run(RUN, "live", costs)) as db:
            engine = Engine(costs)
            store.replay(db, engine, write=False)
            print("Restored paper frames:", db.execute("SELECT count(*) FROM frames").fetchone()[0])
            while True:
                runner.poll(db, engine, 5, 75)
                added = refresh(db)
                at, failures, discoveries, usable = db.execute(
                    "SELECT * FROM health ORDER BY rowid DESC LIMIT 1"
                ).fetchone()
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
                time.sleep(600)


if __name__ == "__main__":
    if sys.argv[1:] == ["health"]:
        sys.exit(0 if healthy() else 1)
    serve()
