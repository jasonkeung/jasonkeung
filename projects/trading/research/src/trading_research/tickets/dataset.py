"""Export completed Tickr archives to private, point-in-time research JSONL."""

import argparse
import gzip
import json
import os
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path

from .feed import instant, label
from .store import private


def observations(archive, now):
    tables = archive["tables"]
    if archive["format"] != "tickr-ticket-event-archive" or archive["schema_version"] != 1:
        raise ValueError("unrecognized archive")
    event = label(archive["event_uqid"])
    start = instant(archive["event_date"])
    (parent,) = tables["tickets_events"]
    if parent["crowdvolt_id"] != event or instant(parent["date"]) != start or start > now:
        raise ValueError("inconsistent or incomplete event")
    meta = dict(
        event=event, start=start.isoformat(), title=parent["name"], venue=parent.get("venue"), city=parent.get("city")
    )
    updates = defaultdict(dict)
    polls = {}
    for table in ("orderbook_snapshots", "crowdvolt_api_observations"):
        rows = tables.get(table, [])
        if len(rows) != archive["row_counts"].get(table, 0):
            raise ValueError("incomplete archive")
        for r in rows:
            if r["event_uqid"] != event:
                raise ValueError("wrong event")
            first = instant(r["captured_at"])
            last = instant(r.get("observed_until") or r["captured_at"])
            if last < first:
                raise ValueError("reversed observation")
            for at in {first, last}:
                if at >= start:
                    continue
                if table == "orderbook_snapshots":
                    tier = label(r["ticket_type"])
                    book = dict(bids=r["bid"], asks=r["ask"])
                    if updates[at].setdefault(tier, book) != book:
                        raise ValueError("ambiguous tier")
                elif r["endpoint"] in ("/api/book/get", "tickr:book-poll-failure"):
                    payload = r["payload"] if r["endpoint"] == "/api/book/get" else None
                    if polls.setdefault(at, payload) != payload:
                        raise ValueError("conflicting poll")

    # A full raw response supersedes a normalized update at the same instant.
    # A failure invalidates outstanding quotes without fabricating a sale.
    active = set()
    for at in sorted(updates.keys() | polls.keys()):
        books = updates[at]
        if at in polls:
            books = {}
            payload = polls[at]
            if payload is not None and all(isinstance(payload.get(s), list) for s in ("buy", "sell")):
                for side, dest in (("buy", "bids"), ("sell", "asks")):
                    for level in payload[side]:
                        tier = label(level["ticket_type"])
                        book = books.setdefault(tier, dict(bids=[], asks=[]))
                        book[dest].append(dict(price=level["price"], qty=level["qty"]))
            absent = active - books.keys()
            active = set(books)
            for tier in absent:
                books[tier] = dict(bids=[], asks=[])
        else:
            active.update(books)
        for tier, book in sorted(books.items()):
            yield dict(**meta, at=at.isoformat(), tier=tier, **book)


def export(paths, output):
    rows = []
    events = set()
    now = datetime.now(UTC)
    for path in paths:
        with gzip.open(private(path), "rt", encoding="utf-8") as file:
            archive = json.load(file)
        if archive["event_uqid"] in events:
            raise ValueError("duplicate event archive")
        events.add(archive["event_uqid"])
        rows.extend(observations(archive, now))
    if not rows:
        raise ValueError("no observations")
    rows.sort(key=lambda row: (instant(row["at"]), row["event"], row["tier"]))
    with os.fdopen(os.open(private(output), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
        for row in rows:
            print(json.dumps(row, allow_nan=False), file=out)
    return len(rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("archives", type=Path, nargs="+")
    args = parser.parse_args()
    print(export(args.archives, args.output), "observations")
