from __future__ import annotations

import argparse
import json
from dataclasses import asdict
import sys

from trading_research.parquet_bridge import (
    inspect_parquet_summary,
    ParquetSource,
    stream_merged_normalized_parquet_to_ndjson,
)
from trading_research.snapshots import (
    fetch_kalshi_public_markets,
    fetch_polymarket_intl_public_markets,
    fetch_polymarket_us_public_markets,
)


def _cmd_snapshot_live(limit: int) -> None:
    sources = [
        ("Polymarket US (gateway.polymarket.us)", fetch_polymarket_us_public_markets),
        ("Kalshi (api.elections.kalshi.com)", fetch_kalshi_public_markets),
        ("Polymarket Int'l (gamma-api.polymarket.com)", fetch_polymarket_intl_public_markets),
    ]
    for label, fn in sources:
        print(f"\n=== {label} ===")
        try:
            markets = fn(limit=limit)
        except Exception as exc:  # noqa: BLE001
            print(f"  error: {exc}")
            continue
        for m in markets:
            bid = "-" if m.best_bid is None else f"{m.best_bid:.3f}"
            ask = "-" if m.best_ask is None else f"{m.best_ask:.3f}"
            tick = "-" if m.tick_size is None else f"{m.tick_size:g}"
            print(f"  {m.symbol} | bid={bid} ask={ask} tick={tick} | {m.question}")


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["tickets"]:
        from trading_research.tickets.runner import main as ticket_main

        return ticket_main(argv[1:])
    parser = argparse.ArgumentParser(prog="trading-research")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("tickets", help="NYC ticket research, private paper capture and replay")
    snap = sub.add_parser("snapshot-live", help="Fetch keyless read-only public market snapshots")
    snap.add_argument("--limit", type=int, default=3)

    inspect_p = sub.add_parser("inspect-parquet", help="Inspect Parquet schema and row count via DuckDB")
    inspect_p.add_argument("uri")

    export_p = sub.add_parser("export-parquet", help="Stream Parquet rows as MarketEvent NDJSON to stdout")
    export_p.add_argument("uri")
    export_p.add_argument("--kind", choices=["trades", "l2_deltas", "pmdata_us", "kalshieye"], required=True)
    export_p.add_argument("--exchange", choices=["polymarket_us", "kalshi", "polymarket_intl"], required=True)
    export_p.add_argument("--prefix", required=True)
    export_p.add_argument("--market", default=None)
    export_p.add_argument("--httpfs", action="store_true")

    export_p.add_argument("--allow-synthetic-recv-ts", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "snapshot-live":
        _cmd_snapshot_live(args.limit)
        return 0
    if args.command == "inspect-parquet":
        print(json.dumps(asdict(inspect_parquet_summary(args.uri))))
        return 0
    if args.command == "export-parquet":
        venue = {"pmdata_us": "polymarket_us", "kalshieye": "kalshi"}.get(args.kind)
        if venue and args.exchange != venue:
            parser.error(f"{args.kind} requires --exchange {venue}")
        stats = stream_merged_normalized_parquet_to_ndjson(
            [ParquetSource(args.uri, args.kind, args.exchange, args.prefix)],
            sys.stdout,
            market_filter=args.market,
            enable_httpfs=args.httpfs,
            allow_synthetic_recv_ts=args.allow_synthetic_recv_ts,
        )
        print(json.dumps(asdict(stats)), file=sys.stderr)
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
