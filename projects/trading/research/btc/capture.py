"""Finite local Kalshi BTC5M depth sample. No credentials or order endpoints."""

import argparse
import math
import json
import time
import re
import sys
from itertools import groupby
from datetime import datetime
from decimal import Decimal
from urllib.request import urlopen


def contract(m):
    start, end = [int(datetime.fromisoformat(m[k]).timestamp()) for k in ("open_time", "close_time")]
    if not (
        m["ticker"].startswith("KXBTC5M-")
        and m["market_type"] == "binary"
        and m["price_level_structure"] == "linear_cent"
        and m["notional_value_dollars"] == "1.0000"
        and m["rules_primary"].count("sixty seconds of CF Benchmarks' BRTI") == 2
        and "is at least" in m["rules_primary"]
        and end == start + 300
    ):
        return None
    return start, end


def frame(m, at):
    times = contract(m)
    if times is None or m["status"] != "active" or not times[0] <= at < times[1]:
        return None
    start, end = times
    bid, ask = [Decimal(m[f"yes_{side}_dollars"]) * 100 for side in ("bid", "ask")]
    if not (0 < bid < ask < 100 and int(bid) == bid and int(ask) == ask):
        return None
    sizes = [Decimal(m[f"yes_{side}_size_fp"]) * 100 for side in ("bid", "ask")]
    if not all(0 < v == int(v) for v in sizes):
        return None
    return dict(
        ticker=m["ticker"],
        start=start,
        end=end,
        at=int(at),
        receipt_ms=math.ceil(at * 1000),
        bid_fp=int(sizes[0]),
        ask_fp=int(sizes[1]),
        bid=int(bid),
        ask=int(ask),
        bid_qty=int(Decimal(m["yes_bid_size_fp"])),
        ask_qty=int(Decimal(m["yes_ask_size_fp"])),
    )


def sample(seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        before = time.monotonic()
        try:
            with urlopen(
                "https://external-api.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC5M&status=open&limit=5",
                timeout=4,
            ) as response:
                data = json.load(response)
                at = time.time()
                if time.monotonic() - before <= 2 and int(response.headers.get("Age", "0")) == 0:
                    for m in data["markets"]:
                        row = frame(m, at)
                        if row:
                            print(json.dumps(row), flush=True)
        except (OSError, ValueError, ArithmeticError, KeyError, TypeError):
            pass
        time.sleep(3)


def settled(rows, lookup):
    for ticker, batch in groupby(rows, key=lambda x: x["ticker"]):
        if not re.fullmatch(r"KXBTC5M-[0-9]{2}[A-Z]{3}[0-9]{6}-[0-9]{2}", ticker):
            raise ValueError("unexpected ticker")
        frames = list(batch)
        start, end = frames[0]["start"], frames[0]["end"]
        m = lookup(ticker)
        if (
            m["ticker"] != ticker
            or contract(m) != (start, end)
            or any((q["start"], q["end"]) != (start, end) for q in frames)
        ):
            raise ValueError("contract mismatch")
        if m["status"] != "finalized" or m["result"] not in ("yes", "no"):
            print(f"Excluded unresolved or nonbinary round {ticker}", file=sys.stderr)
            continue
        yes = m["result"] == "yes"
        if Decimal(m["settlement_value_dollars"]) != int(yes):
            raise ValueError("inconsistent settlement")
        yield dict(ticker=ticker, start=start, end=end, yes=yes, frames=frames)


def lookup(ticker):
    time.sleep(0.3)
    with urlopen("https://external-api.kalshi.com/trade-api/v2/markets/" + ticker, timeout=8) as response:
        return json.load(response)["market"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=600)
    parser.add_argument("--settle", action="store_true", help="Read captured rows on stdin and attach final results")
    args = parser.parse_args()
    if args.settle:
        for record in settled(map(json.loads, sys.stdin), lookup):
            print(json.dumps(record))
    else:
        sample(args.seconds)
