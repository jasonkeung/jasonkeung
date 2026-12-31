"""Combine one settled local quote sample with paginated public prints for btc-passive."""

import argparse
import json
import re
import sys
import time
from datetime import datetime
from decimal import Decimal
from urllib.parse import urlencode
from urllib.request import urlopen


def prints(ticker):
    if not re.fullmatch(r"KXBTC5M-[0-9]{2}[A-Z]{3}[0-9]{6}-[0-9]{2}", ticker):
        raise ValueError("unexpected ticker")
    query = {"ticker": ticker, "limit": 1000}
    for _ in range(50):
        url = "https://external-api.kalshi.com/trade-api/v2/markets/trades?" + urlencode(query)
        with urlopen(url, timeout=10) as response:
            data = json.load(response)
        yield from data["trades"]
        if not data.get("cursor"):
            return
        query["cursor"] = data["cursor"]
        time.sleep(0.35)
    raise ValueError("incomplete trade pagination")


def fixed(s):
    v = Decimal(s) * 100
    if v != int(v):
        raise ValueError("unsupported precision")
    return int(v)


def tape(row, trades):
    ticker = row["ticker"]
    events = []
    for q in row["frames"]:
        ts = q["receipt_ms"]
        if not q["at"] * 1000 <= ts <= (q["at"] + 1) * 1000:
            raise ValueError("quote timestamp mismatch")
        if ts >= row["end"] * 1000:
            continue
        events.append(
            dict(
                kind="quote",
                ts_ms=ts,
                yes_bid=q["bid"],
                no_bid=100 - q["ask"],
                yes_size_fp=q["bid_fp"],
                no_size_fp=q["ask_fp"],
            )
        )
    for t in trades:
        if t["ticker"] != ticker:
            raise ValueError("ticker mismatch")
        dt = datetime.fromisoformat(t["created_time"])
        if dt.tzinfo is None:
            raise ValueError("missing trade timezone")
        ts = int(dt.timestamp() * 1000)
        events.append(
            dict(
                kind="trade",
                ts_ms=ts,
                trade_id=t["trade_id"],
                yes_price=fixed(t["yes_price_dollars"]),
                count_fp=fixed(t["count_fp"]),
                taker_outcome_side=t["taker_outcome_side"],
                is_block_trade=t["is_block_trade"],
            )
        )
    # Prices in a snapshot cannot be used to react before it was received.
    for event in sorted(events, key=lambda e: (e["ts_ms"], e["kind"] == "quote")):
        yield dict(ticker=ticker, **event)
    yield dict(ticker=ticker, kind="settlement", ts_ms=row["end"] * 1000, winner="yes" if row["yes"] else "no")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ticker")
    args = parser.parse_args()
    matches = [r for r in map(json.loads, sys.stdin) if r["ticker"] == args.ticker]
    if len(matches) != 1:
        parser.error("Expected one settled round for this ticker")
    row = matches[0]
    events = list(tape(row, prints(args.ticker)))
    print(json.dumps(dict(ticker=args.ticker, open_ms=row["start"] * 1000)))
    for event in events:
        print(json.dumps(event))
