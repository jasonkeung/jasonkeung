"""Research diagnostics for KXBTC5M. No order placement or fill simulation."""

import argparse
import gzip
import json
import time
from http.client import IncompleteRead
from math import hypot, isfinite, sqrt
from pathlib import Path
from statistics import NormalDist, fmean
from urllib.error import URLError
from urllib.request import urlopen


def kraken_trades(start: int, end: int, cache: Path, *, offline=False):
    """Page by Kraken's nanosecond cursor. Cache only historical public trades."""
    cache.mkdir(parents=True, exist_ok=True)
    since = start * 10**9
    last_id = None
    while since < end * 10**9:
        path = cache / f"xbtusd-{since}.json.gz"
        if path.exists():
            with gzip.open(path) as src:
                page = json.load(src)
        else:
            if offline:
                raise FileNotFoundError(path)
            url = f"https://api.kraken.com/0/public/Trades?pair=XBTUSD&since={since}"
            for delay in (1, 2, 4, 8, 16):
                time.sleep(delay)
                try:
                    with urlopen(url, timeout=15) as response:
                        page = json.load(response)
                    if page["error"]:
                        raise ValueError(page["error"])
                    break
                except (URLError, TimeoutError, ValueError, ConnectionError, IncompleteRead):
                    if delay == 16:
                        raise
            tmp = path.with_suffix(".tmp")
            with gzip.open(tmp, "wt") as dst:
                json.dump(page, dst)
            tmp.replace(path)
        result = page["result"]
        if int(result["last"]) <= since or not result["XXBTZUSD"]:
            raise ValueError("Kraken returned incomplete coverage")
        since = int(result["last"])
        for price, _, timestamp, *_, trade_id in result["XXBTZUSD"]:
            if last_id is not None and trade_id <= last_id:
                continue
            if last_id is not None and trade_id != last_id + 1:
                raise ValueError(f"Missing Kraken trade after {last_id}")
            last_id = trade_id
            if start <= timestamp < end:
                yield timestamp, float(price)


def second_prices(trades, end: int) -> dict[int, float]:
    """At second t, use only a print in [t-10,t). Last in feed wins ties."""
    prices = {}
    previous = None
    for timestamp, price in trades:
        if not isfinite(price) or price <= 0 or (previous is not None and timestamp < previous):
            raise ValueError("Invalid or out-of-order print")
        previous = timestamp
        for t in range(int(timestamp) + 1, min(int(timestamp) + 10, end) + 1):
            prices[t] = price
    return prices


def fixing(prices: dict[int, float], t: int) -> float | None:
    """Proxy USD average rounded half up, for inputs with cent precision."""
    try:
        cents = sum(round(prices[s] * 100) for s in range(t - 59, t + 1))
    except KeyError:
        return None
    return ((cents + 30) // 60) / 100


def volatility(prices, t):
    moves = [prices[s] - prices[s - 1] for s in range(t - 599, t + 1) if s in prices and s - 1 in prices]
    if len(moves) < 540:
        return None
    return sqrt(fmean(m * m for m in moves))


def nowcast(prices, end, at, basis_sd, *, lag=2, strike=None):
    """P(YES) at a decision inside the final minute. USD inputs, UTC seconds."""
    if lag < 0 or basis_sd < 0 or not end - 60 <= at < end:
        raise ValueError("Bad lag, uncertainty or decision time")
    t = at - lag
    if t < end - 300 or t not in prices:
        return None
    if strike is None:
        strike = fixing(prices, end - 300)
    sigma = volatility(prices, t)
    if strike is None or sigma is None:
        return None
    n = min(60, end - t)
    try:
        known = sum(prices[s] for s in range(end - 59, t + 1))
    except KeyError:
        return None
    projected = (known + n * prices[t]) / 60
    # A shock k seconds from the end affects k of the 60 samples.
    weight_sq = max(0, end - 60 - t) + n * (n + 1) * (2 * n + 1) / (6 * 60**2)
    sd = hypot(basis_sd, sigma * sqrt(weight_sq))
    margin = projected - (strike - 0.005)
    return NormalDist().cdf(margin / sd) if sd else float(margin >= 0)


def midpoint(row, at):
    for frame in row["frames"]:
        if frame["at"] == at:
            bid, ask = frame["bid"], frame["ask"]
            if bid is not None and ask is not None and 0 < bid < ask < 100:
                return (bid + ask) / 200
    return None


def impulse(prices, at, *, lag=2):
    if lag < 0:
        raise ValueError("Negative lag")
    t = at - lag
    sigma = volatility(prices, t)
    if not sigma or t not in prices or t - 10 not in prices:
        return None
    z = (prices[t] - prices[t - 10]) / (sigma * sqrt(10))
    return max(-3, min(3, z))


def lead_lag(prices, row, beta, *, lag=2):
    """Forecast minute-four midpoint from minute three and a trailing spot move."""
    at = row["start"] + 180
    mid = midpoint(row, at)
    z = impulse(prices, at, lag=lag)
    if z is None or mid is None:
        return None
    return max(0, min(1, mid + beta * z))


def proxy_margin(prices, row):
    opening = fixing(prices, row["start"])
    closing = fixing(prices, row["end"])
    if opening is None or closing is None:
        return None
    return closing - opening


def calibrate(prices, train):
    """Use only the earlier block's finished windows to fit two scalars."""
    margins = []
    changes = []
    for row in train:
        delta = proxy_margin(prices, row)
        if delta is not None:
            margins.append((delta, row["yes"]))
        at = row["start"] + 180
        z = impulse(prices, at)
        before, after = midpoint(row, at), midpoint(row, at + 60)
        if z is not None and before is not None and after is not None:
            changes.append((z, after - before))
    denominator = sum(z * z for z, _ in changes)
    if not margins:
        raise ValueError("Insufficient calibration data")

    def loss(sd):
        cdf = NormalDist(0, sd).cdf
        return sum((cdf(d + 0.005) - y) ** 2 for d, y in margins)

    return {
        "basis_sd": min([1, 2, 4, 8, 16, 32], key=loss),
        "n_fixings": len(margins),
        "beta": sum(z * dy for z, dy in changes) / denominator if denominator else None,
        "n_changes": len(changes),
    }


def scores(pairs):
    if not pairs:
        return {"n": 0}
    return {
        "n": len(pairs),
        "accuracy": fmean((p >= 0.5) == y for p, y in pairs),
        "brier": fmean((p - y) ** 2 for p, y in pairs),
    }


def evaluate(prices, rows, split):
    # Leave one whole market for publication of the final training outcome.
    train = [r for r in rows if r["end"] < split]
    test = [r for r in rows if r["start"] >= split]
    fit = calibrate(prices, train)
    margins = [(d, row["yes"]) for row in test if (d := proxy_margin(prices, row)) is not None]
    out = {
        "train": len(train),
        "test": len(test),
        "fit": fit,
        "proxy_n": len(margins),
        "proxy_disagreements": sum((d >= 0) != y for d, y in margins),
    }
    for remaining in (60, 30, 10):
        forecasts, matched, quotes, latest = [], [], [], []
        for row in test:
            at = row["end"] - remaining
            p = nowcast(prices, row["end"], at, fit["basis_sd"])
            if p is None:
                continue
            forecasts.append((p, row["yes"]))
            latest.append((prices[at - 2] >= fixing(prices, row["start"])) == row["yes"])
            mid = midpoint(row, at)
            if mid is not None:
                matched.append((p, row["yes"]))
                quotes.append((mid, row["yes"]))
        out[f"T-{remaining}"] = {
            "all": scores(forecasts),
            "last_print_accuracy": fmean(latest) if latest else None,
            "matched": scores(matched),
            "mid": scores(quotes),
        }

    if fit["beta"] is None:
        out["lead_lag"] = None
        return out
    forecasts, quotes, errors = [], [], []
    for row in test:
        p = lead_lag(prices, row, fit["beta"])
        if p is None:
            continue
        mid = midpoint(row, row["start"] + 180)
        forecasts.append((p, row["yes"]))
        quotes.append((mid, row["yes"]))
        target = midpoint(row, row["start"] + 240)
        if target is not None:
            errors.append(((p - target) ** 2, (mid - target) ** 2))
    out["lead_lag"] = {
        "next_n": len(errors),
        "rmse_cents": 100 * sqrt(fmean(a for a, _ in errors)) if errors else None,
        "flat_rmse_cents": 100 * sqrt(fmean(b for _, b in errors)) if errors else None,
        "settlement": scores(forecasts),
        "mid": scores(quotes),
    }
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kalshi", type=Path, default=Path("/tmp/btc-kalshi.jsonl"))
    parser.add_argument("--cache", type=Path, default=Path("/tmp/btc-spot"))
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--split", type=int, default=1798671600)
    args = parser.parse_args()
    if args.split % 300 or args.split + 86400 > time.time():
        parser.error("Choose a five-minute boundary with a completed test day")
    start, end = args.split - 86400, args.split + 86400
    rows = []
    seen = set()
    with args.kalshi.open() as src:
        for line in src:
            r = json.loads(line)
            if start <= r["start"] and r["end"] <= end:
                if (
                    not r["ticker"].startswith("KXBTC5M-")
                    or not isinstance(r["yes"], bool)
                    or r["end"] != r["start"] + 300
                    or r["start"] % 300
                    or r["start"] in seen
                ):
                    raise ValueError("Expected distinct five-minute binary BTC windows")
                seen.add(r["start"])
                rows.append(r)

    def trades():
        yield from kraken_trades(start - 660, args.split - 660, args.cache, offline=args.offline)
        yield from kraken_trades(args.split - 660, end, args.cache, offline=args.offline)

    prices = second_prices(trades(), end)
    print(json.dumps(evaluate(prices, rows, args.split), indent=2))


if __name__ == "__main__":
    main()
