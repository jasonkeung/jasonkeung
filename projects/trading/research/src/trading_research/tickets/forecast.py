"""Offline, event-weighted ticket forecasts. See docs/ticket-forecast.md."""

import argparse
import json
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta
from itertools import groupby
from math import sqrt
from pathlib import Path
from urllib.parse import urlsplit

from . import primary as calendar
from .engine import Costs, HOUR, ORDER_MINUTES
from .feed import best, instant, label

DELAY = timedelta(minutes=5)
PEER_AGE = timedelta(minutes=40)
TIMEOUT = timedelta(minutes=ORDER_MINUTES)
DAY = 24 * HOUR
FEES = {
    "zero": Costs(0, 0, 0, 0),
    "base": Costs(500, 25, 500, 25),
    "stress": Costs(750, 25, 750, 25),
}
BINARY = {"sale_opportunity_24h", "primary_sold_out_24h", "buy_fill"}
TARGETS = (
    "sale_opportunity_24h",
    "executable_bid_24h_cents",
    "primary_sold_out_24h",
    "buy_fill",
    "post_transfer_bid_cents",
    *(
        f"{metric}_{scenario}_cents"
        for scenario in FEES
        for metric in ("net_gain", "liquidation", "expiry_adjusted_gain")
    ),
)


@dataclass(frozen=True, slots=True)
class Quote:
    event: str
    tier: str
    city: str | None
    start: datetime
    at: datetime
    bid: int
    ask: int
    demand: int
    supply: int
    primary: bool | None

    @property
    def valid(self):
        return 0 < self.bid < self.ask


def parse(row: dict) -> Quote:
    at = instant(row["at"])
    primary = row.get("primary")
    status = None
    if primary is not None:
        source = urlsplit(primary["source"])
        if source.scheme != "https" or not source.hostname or instant(primary["observed_at"]) != at:
            raise ValueError("invalid primary evidence")
        status = {"sold_out": True, "available": False}[primary["status"]]
    try:
        bid, demand = best(row["bids"], bid=True)
        ask, supply = best(row["asks"], bid=False)
    except ValueError:
        # Keep invalid updates in the timeline so they can cancel a pending order.
        bid = ask = demand = supply = 0
    city = row.get("city")
    city = city.strip().casefold() if isinstance(city, str) else None
    event = row["event"]
    return Quote(
        label(str(event) if type(event) is int else event),
        label(row["tier"]),
        city if city and city != "unknown" else None,
        instant(row["start"]),
        at,
        bid,
        ask,
        demand,
        supply,
        status,
    )


def read_quotes(path: Path, as_of: datetime | None = None) -> list[Quote]:
    quotes = []
    schedules = {}
    last = {}
    with path.open(encoding="utf-8") as source:
        for line_no, line in enumerate(source, 1):
            try:
                q = parse(json.loads(line))
                if as_of and q.at > as_of:
                    break
                key = q.event, q.tier
                if (
                    (quotes and q.at < quotes[-1].at)
                    or last.get(key) == q.at
                    or schedules.setdefault(q.event, q.start) != q.start
                ):
                    raise ValueError
            except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
                raise ValueError(f"invalid or ambiguous quote on line {line_no}") from None
            last[key] = q.at
            quotes.append(q)
    if not quotes:
        raise ValueError("no observations at or before cutoff")
    return quotes


@dataclass(slots=True)
class Sample:
    quote: Quote
    features: dict[str, int | None]
    outcomes: dict[str, int | None]
    followup: bool


def decisions(quotes: list[Quote]):
    """Freeze features before admitting other observations at the same instant."""
    recent = {}
    expiry = deque()
    previous = {}
    sampled = {}
    for at, batch in groupby(quotes, key=lambda q: q.at):
        updates = list(batch)
        while expiry and at - expiry[0].at > PEER_AGE:
            old = expiry.popleft()
            if recent.get((old.event, old.tier)) is old:
                del recent[old.event, old.tier]
        for q in updates:
            key = q.event, q.tier
            hour = at.replace(minute=0, second=0, microsecond=0)
            remaining = q.start - at
            if not q.valid or not timedelta(0) < remaining <= 7 * DAY or sampled.get(key) == hour:
                continue
            sampled[key] = hour
            prior = previous.get(key)
            if prior and at - prior.at > DAY:
                prior = None
            rivals = {
                v.event
                for v in recent.values()
                if q.city
                and v.city == q.city
                and at < v.start
                and v.event != q.event
                and abs(v.start - q.start) <= 4 * HOUR
            }
            cheap = None
            if prior:
                cheap = int(q.ask < prior.ask) + int(q.ask * 10 <= 9 * prior.ask)
            yield (
                q,
                {
                    "clock": min(6, remaining // DAY),
                    "price": q.ask // 2500,
                    "spread": (q.ask - q.bid) * 10 // q.ask,
                    "competing_shows": min(3, len(rivals)) if q.city else None,
                    "supply_demand": (q.demand > q.supply) - (q.demand < q.supply),
                    "cheap_ticket": cheap,
                    "late_liquidation": (
                        int(q.bid < prior.bid and q.supply >= prior.supply) if remaining <= DAY and prior else None
                    ),
                },
            )
        for q in updates:
            key = q.event, q.tier
            if q.valid and at < q.start:
                previous[key] = recent[key] = q
                expiry.append(q)
            else:
                previous.pop(key, None)
                recent.pop(key, None)


class Timeline:
    """Exact-tier delayed orders. Cache the first successful exit from each index."""

    def __init__(self, quotes: list[Quote]):
        self.quotes = quotes
        self.times = [q.at for q in quotes]
        self.exits = [None] * (len(quotes) + 1)
        for i in reversed(range(len(quotes))):
            q = quotes[i]
            if not q.valid:
                self.exits[i] = self.exits[i + 1]
                continue
            j = bisect_left(self.times, q.at + DELAY)
            fill = self.confirm(q, j)
            if fill and fill.bid >= q.bid:
                self.exits[i] = fill
            else:
                # The cancellation/timeout quote may submit the next order.
                self.exits[i] = self.exits[j]

    def confirm(self, q: Quote, index: int) -> Quote | None:
        if index < len(self.quotes):
            later = self.quotes[index]
            if later.valid and later.at <= q.at + TIMEOUT and later.at < q.start:
                return later
        return None

    def sell(self, at: datetime) -> Quote | None:
        return self.exits[bisect_left(self.times, at)]

    def buy(self, q: Quote) -> Quote | None:
        fill = self.confirm(q, bisect_left(self.times, q.at + DELAY))
        if fill and fill.ask <= q.ask and fill.start - fill.at >= 2 * DAY:
            return fill
        return None


def samples(quotes: list[Quote], cutoff: datetime, primary_rows=()):
    tiers = defaultdict(list)
    evidence = defaultdict(dict)
    for q in quotes:
        if q.at >= q.start:
            continue
        tiers[q.event, q.tier].append(q)
        if q.primary is not None:
            if evidence[q.event].setdefault(q.at, q.primary) != q.primary:
                raise ValueError("conflicting primary evidence")
    timelines = {k: Timeline(v) for k, v in tiers.items()}
    calendars = defaultdict(dict)
    starts = {q.event: q.start for q in quotes}
    for event, start, at, sold_out, tiers in primary_rows:
        if starts.get(event) == start and at < start and at <= cutoff:
            calendars[event][at] = tiers
            if evidence[event].setdefault(at, sold_out) != sold_out:
                raise ValueError("conflicting calendar status")
    stamps = {k: sorted(v) for k, v in evidence.items()}
    dates = {k: sorted(v) for k, v in calendars.items()}
    for q, features in decisions(quotes):
        features["below_face"] = None
        dates_seen = dates.get(q.event, ())
        idx = bisect_right(dates_seen, q.at) - 1
        if idx >= 0 and q.at - dates_seen[idx] <= 6 * HOUR:
            amounts = calendars[q.event][dates_seen[idx]].get(q.tier)
            if amounts and amounts[0] > 0:
                features["below_face"] = int(q.ask < amounts[0])
        timeline = timelines[q.event, q.tier]
        end = min(q.start, q.at + DAY)
        outcomes = {}
        followup = bisect_right(timeline.times, end) > bisect_right(timeline.times, q.at)
        if end <= cutoff:
            sale = timeline.sell(q.at)
            opportunity = sale is not None and sale.at <= end
            outcomes["sale_opportunity_24h"] = int(opportunity)
            outcomes["executable_bid_24h_cents"] = sale.bid if opportunity else None
            times = stamps.get(q.event, ())
            i = bisect_right(times, q.at)
            outcomes["primary_sold_out_24h"] = (
                int(evidence[q.event][times[i]]) if i < len(times) and times[i] <= end else None
            )
        if q.start - q.at >= 2 * DAY and FEES["stress"].buy(q.ask) <= 20_000 and q.at + TIMEOUT <= cutoff:
            buy = timeline.buy(q)
            outcomes["buy_fill"] = int(buy is not None)
            if buy and q.start <= cutoff:
                sale = timeline.sell(buy.at + DAY)
                outcomes["post_transfer_bid_cents"] = sale.bid if sale else None
                for scenario, costs in FEES.items():
                    cost = costs.buy(buy.ask)
                    proceeds = costs.sell(sale.bid) if sale else 0
                    outcomes[f"net_gain_{scenario}_cents"] = proceeds - cost if sale else None
                    outcomes[f"liquidation_{scenario}_cents"] = proceeds
                    outcomes[f"expiry_adjusted_gain_{scenario}_cents"] = proceeds - cost
        yield Sample(q, features, outcomes, followup)


CONTROLS = ("clock", "price", "spread")
SIGNALS = ("competing_shows", "supply_demand", "cheap_ticket", "late_liquidation", "below_face")


def weighted(rows: list[Sample], target: str):
    labeled = [s for s in rows if s.outcomes.get(target) is not None]
    counts = Counter(s.quote.event for s in labeled)
    return [(s, s.outcomes[target], 1 / counts[s.quote.event]) for s in labeled]


def adjustment(rows, residuals, feature):
    numerator = defaultdict(float)
    weight = Counter()
    for (sample, _, w), error in zip(rows, residuals, strict=True):
        key = sample.features[feature]
        if key is not None:
            numerator[key] += error * w
            weight[key] += w
    # Shrink each category toward zero with one event's worth of prior weight.
    return {key: value / (1 + weight[key]) for key, value in numerator.items()}


@dataclass
class Forecast:
    target: str
    mean: float
    effects: dict[str, dict]

    def predict(self, features: dict[str, int | None]) -> dict[str, float]:
        def effect(name):
            return self.effects[name].get(features[name], 0.0)

        control = self.mean + sum(effect(name) for name in CONTROLS)
        predictions = {"event_mean": self.mean, "book_clock": control}
        for name in SIGNALS:
            predictions[name] = control + effect(name)
        if self.target in BINARY:
            return {k: min(1.0, max(0.0, v)) for k, v in predictions.items()}
        if "gain" not in self.target:
            return {k: max(0.0, v) for k, v in predictions.items()}
        return predictions


def fit(rows, target: str) -> Forecast:
    mean = sum(y * w for _, y, w in rows) / sum(w for _, _, w in rows)
    residuals = [y - mean for _, y, _ in rows]
    effects = {}
    for name in CONTROLS:
        effects[name] = adjustment(rows, residuals, name)
        for i, (sample, _, _) in enumerate(rows):
            residuals[i] -= effects[name].get(sample.features[name], 0.0)
    for name in SIGNALS:
        effects[name] = adjustment(rows, residuals, name)
    return Forecast(target, mean, effects)


def support(rows):
    return {"rows": len(rows), "events": len({s.quote.event for s in rows})}


def persistence(q: Quote, target: str) -> int:
    if target in {"executable_bid_24h_cents", "post_transfer_bid_cents"}:
        return q.bid
    costs = FEES[target.split("_")[-2]]
    proceeds = costs.sell(q.bid)
    return proceeds if target.startswith("liquidation_") else proceeds - costs.buy(q.ask)


def score(train, test, target):
    training = weighted(train, target)
    testing = weighted(test, target)
    result = {
        "train": support([s for s, _, _ in training]),
        "test": support([s for s, _, _ in testing]),
        "scores": None,
    }
    if not training or not testing:
        return result
    model = fit(training, target)
    result["signal_support"] = {
        name: support([s for s, _, _ in testing if s.features[name] in model.effects[name]]) for name in SIGNALS
    }
    predicted = Counter()
    absolute = Counter()
    squared = Counter()
    observed = 0.0
    for sample, value, weight in testing:
        w = weight / result["test"]["events"]
        observed += w * value
        estimates = model.predict(sample.features)
        if target not in BINARY:
            estimates["current_book"] = persistence(sample.quote, target)
        for name, estimate in estimates.items():
            predicted[name] += estimate * w
            absolute[name] += abs(estimate - value) * w
            squared[name] += (estimate - value) ** 2 * w
    result["observed_mean"] = observed
    result["scores"] = {}
    for name, mean in predicted.items():
        if name in SIGNALS and not result["signal_support"][name]["rows"]:
            result["scores"][name] = None
            continue
        metrics = {"predicted_mean": mean}
        if target in BINARY:
            metrics["brier"] = squared[name]
        else:
            metrics.update(mae=absolute[name], rmse=sqrt(squared[name]))
        result["scores"][name] = metrics
    return result


def coverage(rows):
    mature = [s for s in rows if "sale_opportunity_24h" in s.outcomes]
    return {
        "decisions": support(rows),
        "mature_24h": support(mature),
        "mature_24h_with_update": support([s for s in mature if s.followup]),
        "mature_buy_without_mature_expiry": support(
            [s for s in rows if s.outcomes.get("buy_fill") and "post_transfer_bid_cents" not in s.outcomes]
        ),
        "feature_available": {name: support([s for s in rows if s.features[name] is not None]) for name in SIGNALS},
    }


def evaluate(path: Path, split_at: datetime | None = None, as_of: datetime | None = None, primary_db=None):
    quotes = read_quotes(path, as_of)
    cutoff = as_of or quotes[-1].at
    starts = {q.event: q.start for q in quotes}
    if split_at is None:
        dates = sorted({t.replace(hour=0, minute=0, second=0, microsecond=0) for t in starts.values()})
        split_at = dates[len(dates) * 2 // 3]
    train, test = [], []
    warmup = 0
    for sample in samples(quotes, cutoff, calendar.history(primary_db, cutoff) if primary_db else ()):
        if sample.quote.start < split_at:
            train.append(sample)
        elif sample.quote.at >= split_at:
            test.append(sample)
        else:
            warmup += 1
    return {
        "split_at": split_at.isoformat(),
        "as_of": cutoff.isoformat(),
        "updates": len(quotes),
        "invalid_updates": sum(not q.valid for q in quotes),
        "train_events": sum(t < split_at for t in starts.values()),
        "test_events": sum(t >= split_at for t in starts.values()),
        "warmup_decisions_excluded": warmup,
        "train": coverage(train),
        "test": coverage(test),
        "targets": {name: score(train, test, name) for name in TARGETS},
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="chronological JSONL quote updates")
    parser.add_argument("--split-at", type=instant, help="UTC-aware train/test boundary")
    parser.add_argument("--as-of", type=instant, help="known end of capture, including quiet time")
    parser.add_argument("--primary-db", type=Path, help="private copy of ticket paper SQLite")
    args = parser.parse_args(argv)
    try:
        report = evaluate(args.path, args.split_at, args.as_of, args.primary_db)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
