"""Public KXBTC5M settlements and pre-close minute bars. See kalshi.md."""

import argparse
import hashlib
import json
import sys
import time
from collections import Counter
from datetime import UTC, datetime
from decimal import Decimal
from http.client import IncompleteRead
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import urlopen

API = "https://external-api-read.kalshi.com/trade-api/v2"
SERIES = "KXBTC5M"


def seconds(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None or dt.microsecond:
        raise ValueError(f"expected a timestamp with offset and whole seconds: {value}")
    return int(dt.timestamp())


def utc(ts):
    return datetime.fromtimestamp(ts, UTC).isoformat()


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
    Path(f.name).replace(path)


class PublicAPI:
    def __init__(self, cache, offline):
        self.cache = cache
        self.offline = offline
        self.requests = 0

    def get(self, route, **params):
        url = API + route + ("?" + urlencode(params) if params else "")
        path = self.cache / (hashlib.sha256(url.encode()).hexdigest() + ".json")
        if path.exists():
            return json.loads(path.read_bytes(), parse_float=Decimal)
        if self.offline:
            raise RuntimeError(f"not cached: {url}")
        for attempt in range(5):
            time.sleep(0.35 if not attempt else 2**attempt)
            self.requests += 1
            try:
                with urlopen(url, timeout=30) as response:
                    data = response.read()
                result = json.loads(data, parse_float=Decimal)
                atomic_write(path, data)
                return result
            except HTTPError as exc:
                if exc.code == 404 and route.endswith("/candlesticks") and route.startswith("/historical/"):
                    # An archived market can have a result without candle data.
                    atomic_write(path, b"null")
                    return None
                if (exc.code != 429 and exc.code < 500) or attempt == 4:
                    raise
                if exc.headers.get("Retry-After", "").isdigit():
                    time.sleep(int(exc.headers["Retry-After"]))
            except (URLError, TimeoutError, IncompleteRead, ConnectionError):
                if attempt == 4:
                    raise

    def markets(self, archived, start, end):
        params = dict(series_ticker=SERIES, limit=1000)
        if not archived:
            # Close-time filters are incompatible with status=settled.
            params.update(min_close_ts=start, max_close_ts=end + 1)
        cursors = set()
        while True:
            page = self.get("/historical/markets" if archived else "/markets", **params)
            for m in page["markets"]:
                if start < seconds(m["close_time"]) <= end:
                    yield m
            cursor = page.get("cursor")
            if not cursor:
                return
            if cursor in cursors:
                raise RuntimeError("repeated market cursor")
            cursors.add(cursor)
            params["cursor"] = cursor


def settlement(m, stats):
    ticker = m["ticker"]
    start, end = seconds(m["open_time"]), seconds(m["close_time"])
    yes = m["result"] == "yes"
    rule = m["rules_primary"]
    if not (
        ticker.startswith(SERIES + "-")
        and end - start == 300
        and start % 300 == 0
        and m["market_type"] == "binary"
        and m["strike_type"] == "greater_or_equal"
        and rule.count("sixty seconds of CF Benchmarks' BRTI") == 2
        and "is at least" in rule
        and Decimal(m["notional_value_dollars"]) == 1
        and Decimal(m["settlement_value_dollars"]) == int(yes)
    ):
        raise ValueError(f"{ticker}: unexpected contract or payout")
    if m.get("expiration_value") and m.get("floor_strike") is not None:
        final, target = Decimal(m["expiration_value"]), Decimal(m["floor_strike"])
        if (final >= target) != yes:
            raise ValueError(f"{ticker}: official outcome disagrees with BRTI comparison")
        stats["verified"] += 1
        stats["ties"] += final == target
    else:
        stats["missing_reference"] += 1
    grid = [(Decimal(r["start"]), Decimal(r["end"]), Decimal(r["step"])) for r in m["price_ranges"]]
    if grid != [(0, 1, Decimal("0.01"))]:
        raise ValueError(f"{ticker}: unsupported tick grid {grid}")
    return dict(ticker=ticker, start=start, end=end, yes=yes, frames=[])


def quote(bar, side, missing, key):
    value = (bar.get(side) or {}).get(key)
    if value is None:
        return missing
    cents = Decimal(value) * 100
    if not 0 <= cents <= 100 or cents != int(cents):
        raise ValueError(f"invalid cent quote: {bar}")
    return int(cents)


def frames(row, candles, archived, stats):
    key = "close" if archived else "close_dollars"
    result = []
    last = row["start"]
    for bar in sorted(candles or [], key=lambda x: x["end_period_ts"]):
        at = bar["end_period_ts"]
        if not row["start"] < at < row["end"]:
            continue
        if at <= last or at % 60:
            raise ValueError(f"{row['ticker']}: invalid bar time {at}")
        last = at
        bid = quote(bar, "yes_bid", 0, key)
        ask = quote(bar, "yes_ask", 100, key)
        if bid >= ask:
            raise ValueError(f"{row['ticker']}: locked/crossed quote at {at}")
        volume = Decimal(bar["volume" if archived else "volume_fp"])
        if volume < 0:
            raise ValueError(f"{row['ticker']}: negative volume at {at}")
        stats["volume_discarded"] += volume - int(volume)
        stats["fractional_bars"] += volume != int(volume)
        stats["no_bid"] += bid == 0
        stats["no_ask"] += ask == 100
        stats["two_sided"] += bid > 0 and ask < 100
        result.append(dict(at=at, bid=bid, ask=ask, volume=int(volume)))
    return result


def batches(rows):
    # Shared request interval * number of markets must fit 10,000 periods.
    batch = []
    for row in rows:
        if batch and (row["end"] - batch[0]["start"]) // 60 * (len(batch) + 1) > 10000:
            yield batch
            batch = []
        batch.append(row)
    if batch:
        yield batch


def load_bars(api, rows, archived, stats):
    for row in rows:
        if row["ticker"] in archived:
            data = api.get(
                f"/historical/markets/{row['ticker']}/candlesticks",
                start_ts=row["start"],
                end_ts=row["end"],
                period_interval=1,
            )
            if data is None:
                stats["missing_archive_bars"] += 1
                continue
            if data["ticker"] != row["ticker"]:
                raise ValueError("archive ticker mismatch")
            row["frames"] = frames(row, data["candlesticks"], True, stats)

    for batch in batches(r for r in rows if r["ticker"] not in archived):
        data = api.get(
            "/markets/candlesticks",
            market_tickers=",".join(r["ticker"] for r in batch),
            start_ts=batch[0]["start"],
            end_ts=batch[-1]["end"],
            period_interval=1,
        )
        by_ticker = {m["market_ticker"]: m["candlesticks"] for m in data["markets"]}
        for row in batch:
            bars = by_ticker.get(row["ticker"], [])
            row["frames"] = frames(row, bars, False, stats)


def download(api, start, end):
    series = api.get("/series/" + SERIES)["series"]
    changes = api.get("/series/fee_changes", series_ticker=SERIES, show_historical="true")
    cutoff = api.get("/historical/cutoff")["market_settled_ts"]
    print("fees", series["fee_type"], series["fee_multiplier"], changes, "archive cutoff", cutoff, file=sys.stderr)
    stats = Counter()
    by_ticker = {}
    archived = set()
    for archive in (False, True):
        if archive and start >= seconds(cutoff):
            continue
        for m in api.markets(archive, start, end):
            if m.get("result") not in ("yes", "no"):
                stats["unknown_result"] += 1
                continue
            if archive:
                archived.add(m["ticker"])
            by_ticker[m["ticker"]] = m
    rows = sorted((settlement(m, stats) for m in by_ticker.values()), key=lambda r: r["start"])
    if not rows:
        raise ValueError("no binary results for requested interval")
    last = start
    for row in rows:
        if row["start"] < last:
            raise ValueError(f"overlap at {row['ticker']}")
        if row["start"] > last:
            print("gap", utc(last), "to", utc(row["start"]), file=sys.stderr)
        last = row["end"]
    if last < end:
        print("gap", utc(last), "to", utc(end), file=sys.stderr)
    load_bars(api, rows, archived, stats)
    counts = Counter(len(r["frames"]) for r in rows)
    print(
        "rounds",
        len(rows),
        "archived",
        len(archived),
        "YES",
        sum(r["yes"] for r in rows),
        "missing slots",
        (end - start) // 300 - len(rows),
        "rounds by frame count",
        dict(sorted(counts.items())),
        file=sys.stderr,
    )
    print("stats", dict(stats), "GETs", api.requests, file=sys.stderr)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=seconds, default="2026-12-28T18:20:00Z")
    parser.add_argument("--end", type=seconds, default="2026-12-31T23:05:00Z")
    parser.add_argument("--cache", type=Path, default=Path("/tmp/btc-kalshi-cache/public"))
    parser.add_argument("--output", type=Path, default=Path("/tmp/btc-kalshi.jsonl"))
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    if args.start >= args.end or args.start % 300 or args.end % 300:
        parser.error("use an increasing interval on five-minute UTC boundaries")
    rows = download(PublicAPI(args.cache, args.offline), args.start, args.end)
    data = "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows).encode()
    atomic_write(args.output, data)
    print(hashlib.sha256(data).hexdigest(), args.output, file=sys.stderr)


if __name__ == "__main__":
    main()
