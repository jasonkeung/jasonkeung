"""Read-only NYC snapshot and private per-event archive adapters."""

import gzip
import json
import re
from collections import defaultdict
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlencode

from trading_research.snapshots import _fetch_json
from .engine import Book, Frame


def instant(value: str) -> datetime:
    result = datetime.fromisoformat(value)
    if result.tzinfo is None:
        raise ValueError("timezone required")
    return result.astimezone(UTC)


def label(value: str) -> str:
    if not isinstance(value, str) or not value.strip() or value.strip().casefold() == "unknown":
        raise ValueError("missing identifier")
    return value


def get(endpoint: str, **params):
    return _fetch_json("https://api.jasonkeung.com/tickets/" + endpoint + "?" + urlencode(params))


def discover(pages: int):
    for page in range(pages):
        payload = get("events_by_city", city="New York", limit=100, offset=100 * page)
        for row in payload["events"]:
            if row["city"].casefold() == "new york":
                yield (label(row["event_uqid"]), instant(row["event_date"]), row["event_title"], row["location"])
        if not payload["has_more"]:
            break


def best(levels, *, bid: bool) -> tuple[int, int]:
    if not isinstance(levels, list) or not levels:
        raise ValueError("empty side")
    depth = defaultdict(int)
    for level in levels:
        raw = str(level["price"])
        if len(raw) > 16 or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", raw):
            raise ValueError("invalid price")
        amount = Decimal(raw) * 100
        qty = level["qty"]
        if amount <= 0 or amount != int(amount) or type(qty) is not int or qty <= 0:
            raise ValueError("invalid level")
        depth[int(amount)] += qty
    price = (max if bid else min)(depth)
    return price, depth[price]


def normalize(rows: list, now: datetime, *, live: bool) -> tuple[Book, ...]:
    books = {}
    seen = set()
    for row in rows:
        try:
            tier = label(row["ticket_type"])
            if tier in seen:
                books.pop(tier, None)
                continue
            seen.add(tier)
            observed = instant(row["captured_at"])
            if live:
                latest = instant(row["observed_until"])
                if not observed <= latest <= now:
                    continue
                observed = latest
            if observed > now:
                continue
            bid, bid_qty = best(row["bid"], bid=True)
            ask, ask_qty = best(row["ask"], bid=False)
            if bid < ask:
                books[tier] = Book(tier, observed, bid, bid_qty, ask, ask_qty)
        except (KeyError, ValueError, TypeError, OverflowError):
            continue
    return tuple(books[tier] for tier in sorted(books))


def fetch_books(event: str):
    payload = get("orderbook", event_uqid=event)
    if payload["event_uqid"] != event or not isinstance(payload["books"], list):
        raise ValueError("unexpected order book")
    return payload["books"]


def archive_frames(path: Path, now: datetime):
    with gzip.open(path, "rt", encoding="utf-8") as source:
        payload = json.load(source)
    if payload["format"] != "tickr-ticket-event-archive" or payload["schema_version"] != 1:
        raise ValueError("unsupported archive")
    event = label(payload["event_uqid"])
    (parent,) = payload["tables"]["tickets_events"]
    start = instant(payload["event_date"])
    if (
        parent["crowdvolt_id"] != event
        or parent["city"].casefold() != "new york"
        or instant(parent["date"]) != start
        or start > now
    ):
        raise ValueError("expected one completed NYC event")
    samples = payload["tables"]["orderbook_snapshots"]
    if payload["row_counts"]["orderbook_snapshots"] != len(samples):
        raise ValueError("incomplete archive")
    groups = defaultdict(list)
    for sample in samples:
        if sample["event_uqid"] != event:
            raise ValueError("wrong archive event")
        at = instant(sample["captured_at"])
        if at < start:
            groups[at].append(sample)
    for at, rows in sorted(groups.items()):
        changed = tuple(sorted({r["ticket_type"] for r in rows}))
        yield Frame(at, event, start, normalize(rows, at, live=False), changed=changed)
    yield Frame(start, event, start, ())
