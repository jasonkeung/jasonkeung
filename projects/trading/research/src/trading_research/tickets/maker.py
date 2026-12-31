"""Offline CrowdVolt maker sensitivity study. See docs/ticket-maker.md."""

import argparse
import json
import os
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from heapq import heappop, heappush
from itertools import product
from pathlib import Path

from .store import private
from .engine import Costs, HOUR, ORDER_MINUTES, STARTING_CASH

MODELS = ("conservative", "moderate", "optimistic")
STRATEGIES = ("spread", "distressed")
COSTS = {
    "base": Costs(500, 25, 500, 25),
    "zero": Costs(0, 0, 0, 0),
    "extra": Costs(750, 25, 750, 25),
}
FRESH = timedelta(minutes=40)
EPSILON = timedelta(microseconds=1)


def instant(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("timezone required")
    return dt.astimezone(UTC)


def levels(items, tick):
    if not isinstance(items, list):
        raise ValueError("invalid side")
    result = Counter()
    for item in items:
        price = Decimal(str(item["price"])) * 100
        qty = Decimal(str(item["qty"]))
        if any(not x.is_finite() or not 0 < x <= 10**12 or x != int(x) for x in (price, qty)):
            raise ValueError("invalid level")
        if int(price) % tick:
            raise ValueError("off tick")
        result[int(price)] += int(qty)
    return dict(result)


@dataclass(frozen=True)
class Quote:
    at: datetime
    start: datetime
    event: str
    tier: str
    bids: dict[int, int]
    asks: dict[int, int]

    @property
    def bid(self):
        return max(self.bids, default=0)

    @property
    def ask(self):
        return min(self.asks, default=0)

    @property
    def valid(self):
        return 0 < self.bid < self.ask


def parse(row, tick=1):
    event, tier = row["event"], row["tier"]
    if type(event) not in (str, int) or not str(event).strip() or not isinstance(tier, str) or not tier.strip():
        raise ValueError("missing event or tier")
    try:
        bids, asks = levels(row["bids"], tick), levels(row["asks"], tick)
    except (ValueError, KeyError, TypeError, InvalidOperation):
        # A bad update must invalidate resting orders, never leave a stale book.
        bids, asks = {}, {}
    return Quote(instant(row["at"]), instant(row["start"]), str(event), tier, bids, asks)


@dataclass(frozen=True)
class Rules:
    latency_minutes: int = 5
    ttl_minutes: int = ORDER_MINUTES
    tick_cents: int = 1
    quantity: int = 1
    transfer_hours: int = 24
    extra_ahead: int = 0
    depletion_pct: int = 50

    def __post_init__(self):
        if any(type(x) is not int or x < 0 for x in vars(self).values()) or not (
            0 < self.latency_minutes < self.ttl_minutes
            and self.depletion_pct <= 100
            and self.tick_cents
            and self.quantity
            and self.transfer_hours
        ):
            raise ValueError("invalid maker parameters")


@dataclass(frozen=True)
class Execution:
    """Optional independent trade tape, supplied to step for this event and tier."""

    trade_id: str
    at: datetime
    aggressor: str
    price: int  # cents
    qty: int


@dataclass
class Order:
    tier: str
    side: str
    price: int
    remaining: int
    ready: datetime
    expires: datetime
    ahead: int = 0
    depth: int | None = None

    def update(self, q, model, prints, extra, depletion_pct=50):
        """Return (filled units, evidence, cancel reason). Never reuse an interval."""
        buying = self.side == "buy"
        book = q.bids if buying else q.asks
        depth = book.get(self.price, 0)
        crossed = q.ask <= self.price if buying else q.bid >= self.price
        if self.depth is None:
            if q.at < self.ready:
                return 0, None, None
            if crossed:
                return 0, None, "post_only"
            self.depth, self.ahead = depth, depth + extra
            return 0, None, None

        # Exactly one source of volume per interval. Tape beats all proxies.
        volume, evidence = 0, None
        if prints is not None:
            evidence = "execution"
            volume = sum(
                p.qty for p in prints if p.price == self.price and p.aggressor == ("sell" if buying else "buy")
            )
        elif model == "optimistic" and crossed:
            evidence = "hypothetical_cross"
            volume = (
                sum(n for price, n in q.asks.items() if price <= self.price)
                if buying
                else sum(n for price, n in q.bids.items() if price >= self.price)
            )
        elif model != "conservative" and not crossed and 0 < depth < self.depth:
            evidence = "hypothetical_depletion"
            volume = self.depth - depth
            if model == "moderate":
                volume = volume * depletion_pct // 100

        filled = min(self.remaining, max(0, volume - self.ahead))
        self.remaining -= filled
        self.ahead = max(0, self.ahead - volume)
        # Residual depth drops are cancellations, behind first. Never fill on
        # cancellation. Replenishment joins behind us. Extra queue is a stress.
        self.ahead = min(self.ahead, depth + extra)
        self.depth = depth
        return filled, evidence, "crossed" if crossed else None


@dataclass
class Event:
    start: datetime
    order: Order | None = None
    tier: str | None = None
    transferable: datetime | None = None
    unit_cost: int = 0
    held: int = 0
    payout: int = 0
    pnl: int = 0
    counts: Counter = field(default_factory=Counter)


def entry(strategy, q, previous, costs, tick):
    """Join the bid, or improve it after a recent ask cut."""
    price = q.bid
    if strategy == "distressed":
        if not previous or q.ask * 100 > previous.ask * 90:
            return None
        price += tick
    if price < q.ask and costs.sell(q.ask) > costs.buy(price):
        return price
    return None


class Simulator:
    def __init__(
        self,
        strategy="spread",
        model="conservative",
        cost="base",
        rules=Rules(),
        start_from=None,
        start_before=None,
    ):
        if strategy not in STRATEGIES or model not in MODELS:
            raise ValueError("unknown maker scenario")
        self.scenario = dict(strategy=strategy, model=model, cost=cost)
        self.costs, self.rules = COSTS[cost], rules
        self.begin, self.end = start_from, start_before
        if start_from and start_before and start_from >= start_before:
            raise ValueError("empty event window")
        self.events: dict[str, Event] = {}
        self.last: dict[tuple[str, str], Quote] = {}
        self.seen = set()
        self.timers = []
        self.now = None
        self.cash = STARTING_CASH
        self.reserved = self.locked = self.peak_locked = self.peak_reserved = 0
        self.realized = self.peak = self.drawdown = 0

    def realize(self, e, amount):
        e.pnl += amount
        self.realized += amount
        self.peak = max(self.peak, self.realized)
        self.drawdown = max(self.drawdown, self.peak - self.realized)

    def cancel(self, e, reason):
        order = e.order
        if order.side == "buy":
            self.reserved -= order.remaining * self.costs.buy(order.price)
        if reason == "timeout":
            e.counts["timeout_before_queue" if order.depth is None else "timeout_resting"] += 1
        e.counts["cancel_" + reason] += 1
        e.counts["cancelled_units"] += order.remaining
        e.order = None

    def advance(self, now):
        if self.now and now < self.now:
            raise ValueError("out-of-order maker clock")
        self.now = now
        while self.timers and self.timers[0][0] <= now:
            at, event, action = heappop(self.timers)
            e = self.events[event]
            if action == "timeout":
                if e.order and e.order.expires < at:
                    self.cancel(e, "timeout")
            elif action == "start":
                if e.order:
                    self.cancel(e, "start")
                e.counts["expired"] += e.held
                self.realize(e, -e.held * e.unit_cost)
                e.held = 0
            else:
                self.cash += e.payout
                self.locked -= e.payout
                e.payout = 0

    def submit(self, q, e, side, price, qty):
        r = self.rules
        ready = q.at + timedelta(minutes=r.latency_minutes)
        expires = min(q.at + timedelta(minutes=r.ttl_minutes), e.start)
        if side == "buy":
            expires = min(expires, e.start - 48 * HOUR)
        if ready >= expires:
            return
        if side == "buy":
            reserve = qty * self.costs.buy(price)
            if reserve > 20_000 or reserve > self.cash - self.reserved:
                e.counts["blocked_cap" if reserve > 20_000 else "blocked_cash"] += 1
                return
            self.reserved += reserve
            self.peak_reserved = max(self.peak_reserved, self.reserved)
        e.order = Order(q.tier, side, price, qty, ready, expires)
        e.counts["attempts"] += 1
        e.counts[side + "_orders"] += 1
        heappush(self.timers, (expires + EPSILON, q.event, "timeout"))

    def fill(self, q, e, qty, evidence):
        order = e.order
        e.counts[evidence] += qty
        if order.remaining:
            e.counts["partial_fills"] += 1
        if order.side == "buy":
            e.tier = order.tier
            e.unit_cost = self.costs.buy(order.price)
            e.transferable = q.at + self.rules.transfer_hours * HOUR
            e.held += qty
            self.cash -= e.unit_cost * qty
            self.reserved -= e.unit_cost * qty
            e.counts["fees"] += qty * (e.unit_cost - order.price)
            e.counts["bought"] += qty
            e.counts["spent"] += qty * e.unit_cost
        else:
            net = self.costs.sell(order.price)
            if not e.payout:
                heappush(self.timers, (e.start + 72 * HOUR, q.event, "release"))
            e.payout += net * qty
            self.locked += net * qty
            self.peak_locked = max(self.peak_locked, self.locked)
            e.held -= qty
            e.counts["fees"] += qty * (order.price - net)
            e.counts["sold"] += qty
            self.realize(e, qty * (net - e.unit_cost))
        if not order.remaining:
            e.order = None

    def step(self, q: Quote, executions=None):
        self.advance(q.at)
        if (self.begin and q.start < self.begin) or (self.end and q.start >= self.end):
            return
        if q.event not in self.events:
            self.events[q.event] = Event(q.start)
            if q.start > q.at:
                heappush(self.timers, (q.start, q.event, "start"))
        e = self.events[q.event]
        if q.start != e.start:
            raise ValueError("event schedule changed")
        if q.at >= e.start:
            return
        key = q.event, q.tier
        previous = self.last.get(key)
        if previous and previous.at == q.at:
            if q != previous:
                raise ValueError("conflicting simultaneous quotes")
            return
        self.last[key] = q
        prints = [] if executions is not None else None
        for p in executions or ():
            if not (
                p.trade_id
                and p.at <= q.at
                and p.aggressor in ("buy", "sell")
                and type(p.qty) is int
                and p.qty > 0
                and type(p.price) is int
                and p.price > 0
            ):
                raise ValueError("invalid execution")
            identity = (*key, p.trade_id)
            if identity not in self.seen:
                self.seen.add(identity)
                if previous and previous.at < p.at:
                    prints.append(p)
        if not q.valid:
            e.counts["invalid"] += 1
            if e.order and e.order.tier == q.tier:
                self.cancel(e, "invalid")
            return
        if self.begin and q.at < self.begin:
            return
        r = self.rules
        if e.order:
            if e.order.tier == q.tier:
                if e.order.depth is not None and q.at - previous.at > FRESH:
                    self.cancel(e, "gap")
                    return
                queued = e.order.depth is not None
                qty, evidence, reason = e.order.update(
                    q, self.scenario["model"], prints, r.extra_ahead, r.depletion_pct
                )
                if not queued and e.order.depth is not None:
                    e.counts["queued"] += 1
                elif queued:
                    e.counts["queue_updates"] += 1
                if qty:
                    self.fill(q, e, qty, evidence)
                if reason and e.order:
                    self.cancel(e, reason)
            return
        if e.tier is not None:
            if e.held and q.tier == e.tier and q.at >= e.transferable:
                self.submit(q, e, "sell", q.ask, e.held)
        elif 48 * HOUR < e.start - q.at <= 168 * HOUR:
            if previous and (not previous.valid or q.at - previous.at > FRESH):
                previous = None
            price = entry(self.scenario["strategy"], q, previous, self.costs, r.tick_cents)
            if price:
                self.submit(q, e, "buy", price, r.quantity)

    def finish(self):
        while self.timers:
            self.advance(self.timers[0][0])
        assert self.cash == STARTING_CASH + self.realized and not self.locked and not self.reserved
        counts = Counter()
        for e in self.events.values():
            counts.update(e.counts)
        for key in ("attempts", "bought", "sold", "expired", "fees", "cancelled_units", "partial_fills"):
            counts.setdefault(key, 0)
        traded = [e for e in self.events.values() if e.tier is not None]
        largest = max((e.counts["spent"] for e in traded), default=0)
        return dict(
            **self.scenario,
            **counts,
            events=len(self.events),
            traded_events=len(traded),
            losing_events=sum(e.pnl < 0 for e in traded),
            cash=self.cash,
            pnl=self.realized,
            drawdown=self.drawdown,
            peak_locked=self.peak_locked,
            peak_reserved=self.peak_reserved,
            largest_spend_bps=largest * 10_000 // max(1, counts["spent"]),
        )

    def diagnostics(self):
        for event, e in self.events.items():
            yield dict(**self.scenario, event=event, tier=e.tier, pnl=e.pnl, **e.counts)


def replay(source, sims, tick):
    for line, raw in enumerate(source, 1):
        try:
            q = parse(json.loads(raw, parse_float=Decimal), tick)
            for sim in sims:
                sim.step(q)
        except (ValueError, KeyError, TypeError, OverflowError, InvalidOperation):
            raise ValueError(f"invalid or unordered update on line {line}") from None
    return [sim.finish() for sim in sims]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--start-from", type=instant, help="inclusive event and decision time (ISO with offset)")
    parser.add_argument("--start-before", type=instant, help="exclusive event time (ISO with offset)")
    parser.add_argument("--diagnostics", type=Path)
    for name, options in (("strategy", STRATEGIES), ("model", MODELS), ("cost", COSTS)):
        parser.add_argument("--" + name, choices=options)
    for key, default in vars(Rules()).items():
        parser.add_argument("--" + key.replace("_", "-"), type=int, default=default)
    args = parser.parse_args(argv)
    try:
        rules = Rules(**{k: getattr(args, k) for k in vars(Rules())})
        scenarios = product(
            [args.strategy] if args.strategy else STRATEGIES,
            [args.model] if args.model else MODELS,
            [args.cost] if args.cost else COSTS,
        )
        sims = [Simulator(*case, rules, args.start_from, args.start_before) for case in scenarios]
        with args.path.open(encoding="utf-8") as source:
            results = replay(source, sims, rules.tick_cents)
        if args.diagnostics:
            fd = os.open(private(args.diagnostics), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                for sim in sims:
                    for record in sim.diagnostics():
                        print(json.dumps(record), file=out)
    except (ValueError, OSError, OverflowError) as exc:
        parser.error(str(exc))
    report = dict(
        rules=vars(rules),
        start_from=args.start_from,
        start_before=args.start_before,
        cash_control=dict(cash=STARTING_CASH, pnl=0),
        results=results,
    )
    print(json.dumps(report, default=datetime.isoformat))


if __name__ == "__main__":
    main()
