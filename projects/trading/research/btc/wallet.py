"""Read-only public activity reconstruction for ply-pm0. See wallet.md."""

import argparse
import gzip
import json
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
from itertools import batched
from pathlib import Path
from statistics import median
from typing import NamedTuple
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

WALLET = "0x764fd57b0b885cbeada5a119cdf0a113ee4ec347"
CACHE = Path("/tmp/btc-wallet")
BASE = "https://data-api.polymarket.com/v2/"
URL = BASE + "activity"
PREFIX = "btc-updown-5m-"
CUTOFF = 1798758120  # Last activity second in the original Dec 31 snapshot.


def utc(ts):
    return datetime.fromtimestamp(ts, UTC).isoformat()


def fetch(url, params, deadline):
    req = Request(url + "?" + urlencode(params, doseq=True), headers={"User-Agent": "trading-research/1.0"})
    for delay in (0.32, 1, 2, 4, 8):
        if time.monotonic() + delay + 12 > deadline:
            return None
        time.sleep(delay)
        try:
            with urlopen(req, timeout=12) as res:
                return json.load(res)
        except (URLError, TimeoutError, json.JSONDecodeError) as exc:
            if isinstance(exc, HTTPError) and exc.code not in (429, 500, 502, 503, 504):
                raise
            print("Retryable request error", exc, flush=True)
    raise RuntimeError("Request retries exhausted. Rerun to resume.")


def pages(deadline, route="activity", *, name=None, **filters):
    name = name or route
    if name == "activity":
        filters["end"] = CUTOFF
    CACHE.mkdir(parents=True, exist_ok=True)
    cursor = None
    seen = set()
    index = 0
    count = 0
    while True:
        path = CACHE / f"{name}-{index:05}.json.gz"
        if path.exists():
            with gzip.open(path) as src:
                page = json.load(src)
            if page["request_cursor"] != cursor:
                raise ValueError(f"Unrelated cursor at {path}")
        else:
            params = {"user": WALLET, "limit": 1000, **filters}
            if cursor:
                params["cursor"] = cursor
            page = fetch(BASE + route, params, deadline)
            if page is None:
                raise RuntimeError(f"Incomplete {route} before page {index}. Rerun to resume.")
            page["request_cursor"] = cursor
            page["fetched"] = utc(time.time())
            tmp = path.with_suffix(".tmp")
            with gzip.open(tmp, "wt", compresslevel=2) as dst:
                json.dump(page, dst)
            tmp.replace(path)
        if index % 50 == 0 and deadline and page["data"]:
            print(f"{name} page {index}, oldest {utc(page['data'][-1]['timestamp'])}", flush=True)
        if page["pagination"]["offset"] != count:
            raise ValueError(f"Incorrect offset at {path}")
        count += len(page["data"])
        yield page["data"]
        cursor = page["pagination"]["next_cursor"]
        if not cursor:
            if page["pagination"]["has_more"]:
                raise ValueError("Missing cursor")
            print("Exhausted", route, "after", index + 1, "pages", flush=True)
            return
        if cursor in seen:
            raise ValueError("Stalled cursor")
        seen.add(cursor)
        index += 1


GAMMA = "https://gamma-api.polymarket.com/markets"


class Market(NamedTuple):
    condition: str
    winner: int
    start: int
    end: int


def outcomes(slugs, deadline, *, btc=False):
    winners = {}
    for batch in batched(slugs, 100):
        if btc:
            key = batch[0].removeprefix(PREFIX) + "-" + batch[-1].removeprefix(PREFIX)
        else:
            key = sha256("\n".join(batch).encode()).hexdigest()[:20]
        path = CACHE / f"gamma-{key}.json.gz"
        if path.exists():
            with gzip.open(path) as src:
                rows = json.load(src)
        else:
            params = {"slug": batch, "closed": "true", "limit": 100}
            rows = fetch(GAMMA, params, deadline)
            if rows is None:
                raise RuntimeError(f"Missing markets at {batch[0]}. Rerun to resume.")
            tmp = path.with_suffix(".tmp")
            with gzip.open(tmp, "wt", compresslevel=2) as dst:
                json.dump(rows, dst)
            tmp.replace(path)
        for row in rows:
            if not row["closed"] or json.loads(row["outcomes"]) != ["Up", "Down"]:
                continue
            prices = list(map(float, json.loads(row["outcomePrices"])))
            if sorted(prices) == [0, 1]:
                winners[row["slug"]] = Market(
                    row["conditionId"],
                    prices.index(1),
                    int(datetime.fromisoformat(row["eventStartTime"]).timestamp()),
                    int(datetime.fromisoformat(row["endDate"]).timestamp()),
                )
    return winners


def earliest(deadline):
    path = CACHE / "earliest.json"
    if not path.exists():
        params = {"user": WALLET, "limit": 1, "sort_direction": "ASC"}
        data = fetch(URL, params, deadline)
        if data is None:
            raise RuntimeError("Missing earliest activity probe")
        path.write_text(json.dumps(data["data"][0]))
    return json.loads(path.read_text())


def trade_key(row):
    return tuple(row[k] for k in ("transaction_hash", "token_id", "side", "price", "size", "timestamp"))


def taker_trades(last, deadline):
    keys = Counter()
    for rows in pages(deadline, "trades", taker_only="true", end=last + 1):
        keys.update(trade_key(r) for r in rows if r["timestamp"] <= last and r["proxy_wallet"] == WALLET)
    return keys


DUST = 0.00010001


@dataclass
class Round:
    condition: str
    start: int
    qty: list = field(default_factory=lambda: [0.0, 0.0])
    cost: list = field(default_factory=lambda: [0.0, 0.0])
    gross: list = field(default_factory=lambda: [0.0, 0.0])
    first: list = field(default_factory=lambda: [None, None])
    last: int | None = None
    fills: int = 0
    takers: int = 0
    merges: float = 0.0
    redeems: float = 0.0
    sold: float = 0.0
    other: bool = False
    lots: list = field(default_factory=list)
    late: float = 0.0

    def add(self, r, taker):
        cash = r["usdc_size"]
        kind = r["type"]
        if self.condition != r["condition_id"]:
            raise ValueError("Multiple conditions per slug")
        if kind == "MERGE":
            self.merges += cash
        elif kind == "REDEEM":
            self.redeems += cash
        elif kind == "TRADE" and r["side"] == "SELL":
            self.sold += cash
            self.other = True
        elif kind == "TRADE" and r["side"] == "BUY":
            i = r["outcome_index"]
            if i not in (0, 1) or r["outcome"] != ("Up", "Down")[i]:
                raise ValueError("Unexpected token orientation")
            self.qty[i] += r["size"]
            self.cost[i] += cash
            self.gross[i] += r["price"] * r["size"]
            self.fills += 1
            self.takers += taker
            t = r["timestamp"] - self.start
            if self.first[i] is None or t < self.first[i]:
                self.first[i] = t
            if self.last is None or t > self.last:
                self.last = t
            self.lots.append((i, r["size"], cash, r["price"], t, taker))
            if 240 <= t < 300:
                self.late += cash
        else:
            self.other = True

    def settle(self, slug, outcome, cutoff):
        row = dict(
            slug=slug,
            start=self.start,
            buys=sum(self.cost),
            sells=self.sold,
            merges=self.merges,
            redeems=self.redeems,
            fills=self.fills,
            takers=self.takers,
            fee=sum(self.cost) - sum(self.gross),
            late=self.late,
            cash=self.sold + self.redeems + self.merges - sum(self.cost),
        )
        if self.other or not self.fills:
            return dict(row, status="other")
        if (outcome.end if outcome else self.start + 300) > cutoff:
            return dict(row, status="live")
        if not outcome or outcome.condition != self.condition:
            return dict(row, status="no_outcome")
        winner = outcome.winner
        paired = min(self.qty)
        diff = self.merges + self.redeems - self.qty[winner]
        if self.merges > paired + DUST or abs(diff) > DUST:
            return dict(row, status="mismatch", diff=diff)
        pair_gross, pair_net = [
            paired * (1 - sum(c / q for c, q in zip(cost, self.qty) if q)) for cost in (self.gross, self.cost)
        ]
        # Descending activity order. The oldest paired shares of each side form FIFO pairs.
        left = [paired, paired]
        fifo = paired
        bands = [0.0] * 4
        cheap_total = cheap_cost = maker_net = 0.0
        cheap_count = cheap_hedges = 0
        prior = [0.0, 0.0]
        second = None
        for i, qty, debit, price, t, taker in reversed(self.lots):
            if t != second:
                opening = prior.copy()
                second = t
            prior[i] += qty
            matched = min(left[i], qty)
            fifo -= debit * matched / qty
            left[i] -= matched
            pnl = (qty if i == winner else 0) - debit
            bands[(price >= 0.2) + (price >= 0.5) + (price >= 0.8)] += pnl
            if not taker:
                maker_net += pnl
            if 0.01 <= price <= 0.10:
                cheap_total += pnl
                cheap_count += 1
                cheap_cost += debit
                cheap_hedges += opening[i] < opening[1 - i]
        if abs(sum(bands) + diff - row["cash"]) > 1e-6 or max(left) > 1e-6:
            raise ValueError(f"Unbalanced allocation for {slug}")
        first = [t for t in self.first if t is not None]
        return dict(
            row,
            status="complete",
            diff=diff,
            paired=paired,
            pair_gross=pair_gross,
            pair_net=pair_net,
            excess=abs(self.qty[0] - self.qty[1]),
            fifo=fifo,
            fifo_rest=row["cash"] - diff - fifo,
            cheap=cheap_cost,
            cheap_count=cheap_count,
            cheap_net=cheap_total,
            cheap_hedges=cheap_hedges,
            maker_net=maker_net,
            bands=bands,
            residual=row["cash"] - diff - pair_net,
            first=min(first),
            last=self.last,
            gap=max(first) - min(first) if paired else None,
            winner_first=self.first[winner] == min(first) and first.count(min(first)) == 1,
            excess_won=self.qty[winner] > paired,
        )


def ledger(activity, takers, earliest_row, latest, winners, stats):
    benchmark = Counter()
    rounds = {}
    counts, amounts, markets = Counter(), Counter(), Counter()
    fees, roles = Counter(), Counter()
    previous = latest
    last_maker = 0
    seen = set()
    duplicates = 0
    for page in activity:
        for r in page:
            ts = r["timestamp"]
            if ts > previous or r["proxy_wallet"] != WALLET:
                raise ValueError("Unexpected order or wallet")
            if ts != previous:
                seen.clear()
            previous = ts
            kind = r["type"]
            key = trade_key(r)
            identity = (kind, r["condition_id"], key, r["usdc_size"])
            duplicates += identity in seen
            seen.add(identity)
            slug = r["slug"]
            markets[slug[:14]] += 1
            label = r["side"] or kind
            cash = r["usdc_size"]
            counts[label] += 1
            amounts[label] += cash
            taker = False
            if kind == "TRADE":
                taker = takers[key] > 0
                if taker:
                    takers[key] -= 1
                else:
                    last_maker = max(last_maker, ts)
                role = "taker" if taker else "other"
                fee = (cash - r["price"] * r["size"]) * (1 if label == "BUY" else -1)
                if ts <= stats["timestamp"]:
                    benchmark["volume"] += r["size"]
                    benchmark["notional"] += r["size"] * r["price"]
                    benchmark["fees"] += fee
                    benchmark["trades"] += 1
                fees[role] += fee
                roles[role] += 1
                roles[role + "_notional"] += r["price"] * r["size"]
                roles[role + "_shares"] += r["size"]
                roles[role + "_positive_fee"] += fee > 0.000005
            if slug:
                if slug not in rounds:
                    start = winners[slug].start if slug in winners else 0
                    if slug.startswith(PREFIX):
                        start = int(slug.removeprefix(PREFIX))
                    rounds[slug] = Round(r["condition_id"], start)
                rounds[slug].add(r, taker)
    if previous != earliest_row["timestamp"]:
        raise ValueError("Ascending and descending coverage disagree")
    if takers.total():
        raise ValueError(f"{takers.total()} taker records missing from activity")
    if stats["timestamp"] <= latest:
        controls = {
            "trades": stats["trade_count"],
            "notional": stats["volume_usdc"],
            "volume": stats["volume"],
            "fees": -stats["fees_paid"],
        }
        for key, target in controls.items():
            if abs(benchmark[key] - target) > 0.001:
                raise ValueError(f"Activity {key} {benchmark[key]} disagrees with public {target}")
    print("user-stats", utc(stats["timestamp"]), stats)
    print("activity through earlier of stats timestamp and cutoff", benchmark)
    print("activity", utc(previous), utc(latest), counts.total(), "duplicates", duplicates)
    print("markets", markets.most_common(10), "types", counts, "cash amounts", amounts)
    print("latest inferred maker", utc(last_maker) if last_maker else None)
    print("taker keys unmatched", takers.total(), "roles", roles, "inferred fees", fees)
    for metric in ("_notional", "_shares"):
        maker = roles["other" + metric]
        print("inferred maker fraction by", metric[1:], maker / (maker + roles["taker" + metric]))
    net = amounts["MERGE"] + amounts["REDEEM"] + amounts["SELL"] - amounts["BUY"]
    print("trading cash", net, "with rebates", net + amounts["MAKER_REBATE"] + amounts["TAKER_REBATE"])
    return [v.settle(k, winners.get(k), latest) for k, v in sorted(rounds.items())]


SPLITS = (1792022400, 1793491200)  # Oct 15 and Nov 1, 2026 UTC


def activity_window(start, end, deadline):
    filters = {"end": end + 1} if end else {}
    name = f"before-{end}" if end else "activity"
    for rows in pages(deadline, name=name, **filters):
        yield [r for r in rows if start <= r["timestamp"] and (not end or r["timestamp"] < end)]
        if rows and rows[-1]["timestamp"] < start:
            edge = next(r for r in rows if r["timestamp"] < start)
            older = next(pages(deadline, name=f"before-{start}", end=start + 1))
            adjacent = next(r for r in older if r["timestamp"] < start)
            if (edge["type"], trade_key(edge)) != (adjacent["type"], trade_key(adjacent)):
                raise ValueError(f"Activity overlap mismatch at {start}")
            print("Crossed", utc(start), "in", name, flush=True)
            return
    if start:
        raise ValueError(f"Activity ended before reaching overlap at {start}")


def download_window(start, end, deadline):
    count = 0
    extras = set()
    for rows in activity_window(start, end, deadline):
        count += len(rows)
        extras.update(r["slug"] for r in rows if r["slug"] and not r["slug"].startswith(PREFIX))
    return count, extras


def summary(name, rows):
    if not rows:
        return
    sums = {}
    for key in (
        "buys",
        "sells",
        "merges",
        "redeems",
        "cash",
        "fee",
        "fills",
        "takers",
        "cheap_count",
        "cheap",
        "late",
        "cheap_net",
        "cheap_hedges",
        "maker_net",
        "paired",
        "pair_gross",
        "pair_net",
        "excess",
        "residual",
        "fifo",
        "fifo_rest",
        "diff",
    ):
        if key in rows[0]:
            sums[key] = round(sum(r[key] for r in rows), 6)
    print(name, len(rows), sums)
    if "paired" not in sums:
        return
    print(
        "  no fees",
        round(sums["cash"] + sums["fee"], 3),
        "rounds with last fill >= 300s",
        sum(r["last"] >= 300 for r in rows),
        "top 5 cheap",
        round(sum(sorted(r["cheap_net"] for r in rows)[-5:]), 3),
        "gross profitable pairs",
        sum(r["pair_gross"] > 1e-8 for r in rows),
    )
    print("  bands", [round(sum(r["bands"][i] for r in rows), 3) for i in range(4)])
    both = [r for r in rows if r["paired"]]
    decisive = [r for r in rows if r["gap"] != 0]
    print(
        "  both",
        len(both),
        "profitable pairs",
        sum(r["pair_net"] > 1e-8 for r in both),
        "round wins",
        sum(r["cash"] > 1e-8 for r in rows),
        "excess wins",
        sum(r["excess_won"] for r in rows),
        "first wins",
        sum(r["winner_first"] for r in decisive),
        "/",
        len(decisive),
        "residual gain/loss",
        round(sum(max(r["residual"], 0) for r in rows), 3),
        round(sum(min(r["residual"], 0) for r in rows), 3),
    )
    timings = {}
    for key in ("first", "last", "gap", "fills"):
        data = sorted(r[key] for r in rows if r[key] is not None)
        if data:
            timings[key] = [
                data[0],
                data[len(data) // 10],
                median(data),
                data[len(data) * 9 // 10],
                data[-1],
            ]
    print(
        "  min/p10/median/p90/max",
        timings,
        "gap 0, <=5, <=30",
        [sum(r["gap"] <= t for r in both) for t in (0, 5, 30)],
        "first <0, <60, >=240",
        sum(r["first"] < 0 for r in rows),
        sum(r["first"] < 60 for r in rows),
        sum(r["first"] >= 240 for r in rows),
    )


def report(rows):
    groups = defaultdict(list)
    for r in rows:
        key = "" if r["slug"].startswith(PREFIX) else "outside BTC 5m "
        groups[key + r["status"]].append(r)
    summary("all complete", [r for r in rows if r["status"] == "complete"])
    for name, group in groups.items():
        summary(name, group)
    complete = groups["complete"]
    print(
        "BTC active dates",
        len({utc(r["start"])[:10] for r in complete}),
        "missing value in earlier rounds",
        sum(r["diff"] for r in groups["mismatch"] if abs(r["diff"]) < 1),
    )
    print("first and last complete starts", utc(complete[0]["start"]), utc(complete[-1]["start"]))
    print(
        "largest cheap gains (UTC, cost, net, entire round net)",
        [
            (utc(r["start"]), r["cheap"], r["cheap_net"], r["cash"])
            for r in sorted(complete, key=lambda r: -r["cheap_net"])[:5]
        ],
    )
    print("BTC shares", sum(2 * r["paired"] + r["excess"] for r in complete))
    for label, scope in [("wallet", rows), ("BTC 5m", [r for r in rows if r["slug"].startswith(PREFIX)])]:
        settled = [r for r in scope if "diff" in r]
        print(
            label,
            "markets",
            len(scope),
            "trades",
            sum(r["fills"] for r in scope),
            "actual trading cash",
            sum(r["cash"] for r in scope),
            "resolved value less debits",
            sum(r["cash"] - r["diff"] for r in settled),
            "payout gaps >= $1",
            [(utc(r["start"]), r["diff"]) for r in settled if abs(r["diff"]) >= 1],
        )
    for label, fn in [
        ("month", lambda r: utc(r["start"])[:7]),
        ("sides", lambda r: "both" if r["paired"] else "single"),
        ("recent", lambda r: "last 7 UTC dates" if utc(r["start"])[:10] >= "2026-12-25" else None),
        (
            "comparison",
            lambda r: "prior 325" if "2026-12-30T18:50" <= utc(r["start"])[:16] < "2026-12-31T22:00" else None,
        ),
    ]:
        subsets = defaultdict(list)
        for r in complete:
            key = fn(r)
            if key:
                subsets[key].append(r)
        for key, group in subsets.items():
            summary(label + " " + key, group)
    (CACHE / "rounds.json").write_text(json.dumps(rows, allow_nan=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Require a complete local cache")
    args = parser.parse_args()
    deadline = 0 if args.offline else time.monotonic() + 800
    latest = next(pages(deadline))[0]["timestamp"]
    if latest != CUTOFF:
        raise ValueError(f"Expected cutoff {utc(CUTOFF)}, received {utc(latest)}")
    first = earliest(deadline)
    path = CACHE / "stats.json"
    if not path.exists():
        response = fetch(BASE + "user-stats", {"user": WALLET}, deadline)
        if not response:
            raise RuntimeError("Missing public stats")
        path.write_text(json.dumps(response["data"]))
    stats = json.loads(path.read_text())["all_time_pnl"]
    windows = [(SPLITS[1], 0), SPLITS, (0, SPLITS[0])]
    with ThreadPoolExecutor(4) as pool:
        downloads = [pool.submit(download_window, a, b, deadline) for a, b in windows]
        trades = pool.submit(taker_trades, latest, deadline)
        grid = range(latest // 300 * 300, first["timestamp"] // 300 * 300 - 1, -300)
        winners = outcomes((PREFIX + str(t) for t in grid), deadline, btc=True)
        counts, extras = zip(*(f.result() for f in downloads))
        print(
            "closed BTC 5m markets", sum(m.end <= latest for m in winners.values()), "activity rows per window", counts
        )
    winners.update(outcomes(sorted(set.union(*extras)), deadline))
    activity = (page for a, b in windows for page in activity_window(a, b, 0))
    report(ledger(activity, trades.result(), first, latest, winners, stats))


if __name__ == "__main__":
    main()
