"""Generate held-out estimates for btc-replay using the same spot calibration as spot.py."""

import argparse
import json
import time
from pathlib import Path

if __package__:
    from . import spot
else:
    import spot


def enrich(prices, rows, split):
    train = [r for r in rows if r["end"] < split]
    fit = spot.calibrate(prices, train)
    for row in rows:
        if row["start"] < split:
            continue
        row["spot_models"] = True
        for q in row["frames"]:
            at = q["at"]
            if at >= row["end"] - 60:
                p = spot.nowcast(prices, row["end"], at, fit["basis_sd"])
                if p is not None:
                    q["nowcast_bps"] = round(p * 10000)
            if at == row["start"] + 180 and fit["beta"] is not None:
                p = spot.lead_lag(prices, row, fit["beta"])
                if p is not None:
                    q["impulse_bps"] = round(p * 10000)
        yield row


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kalshi", type=Path, default=Path("/tmp/btc-kalshi.jsonl"))
    parser.add_argument("--cache", type=Path, default=Path("/tmp/btc-spot"))
    parser.add_argument("--depth", type=Path, help="Evaluate later settled snapshots instead of holdout candles")
    parser.add_argument("--fetch-depth-spot", action="store_true", help="Fetch missing Kraken prints for --depth")
    parser.add_argument("--split", type=int, default=1798671600)
    args = parser.parse_args()
    start, end = args.split - 86400, args.split + 86400
    with args.kalshi.open() as src:
        rows = [r for r in map(json.loads, src) if start <= r["start"] and r["end"] <= end]

    def trades():
        yield from spot.kraken_trades(start - 660, args.split - 660, args.cache, offline=True)
        yield from spot.kraken_trades(args.split - 660, end, args.cache, offline=True)

    prices = spot.second_prices(trades(), end)
    if args.depth:
        with args.depth.open() as src:
            depth = list(map(json.loads, src))
        if not depth or any(r["start"] < end or r["end"] > time.time() for r in depth):
            parser.error("Expected settled depth samples after the original evaluation period")
        begin = min(r["start"] for r in depth) - 660
        finish = max(r["end"] for r in depth)
        extra = spot.kraken_trades(begin, finish, args.cache, offline=not args.fetch_depth_spot)
        sampled = spot.second_prices(extra, finish)
        prices.update({t: p for t, p in sampled.items() if t > args.split})
        rows = [r for r in rows if r["end"] < args.split] + depth
    for row in enrich(prices, rows, args.split):
        print(json.dumps(row))
