"""Long-only ticket paper portfolios. All monetary values are USD cents."""

import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from .strategies import ACTIVE, SIGNALS

HOUR = timedelta(hours=1)
ORDER_MINUTES = 60
STARTING_CASH = 100_000
STRATEGIES = ("cash", "clock", *SIGNALS)
if (
    len(set(STRATEGIES)) != len(STRATEGIES)
    or any(not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", key) for key in SIGNALS)
    or not set(ACTIVE) <= SIGNALS.keys()
    or len(set(ACTIVE)) != len(ACTIVE)
    or len(ACTIVE) + 1 > 10
):
    raise ValueError("invalid ticket roster")


@dataclass(frozen=True)
class Costs:
    buy_bps: int
    buy_fixed: int
    sell_bps: int
    sell_fixed: int

    def __post_init__(self):
        if any(type(x) is not int or not 0 <= x <= 10_000 for x in vars(self).values()):
            raise ValueError("fee inputs must be integers between 0 and 10000")

    def buy(self, ask: int) -> int:
        return ask + (ask * self.buy_bps + 9999) // 10_000 + self.buy_fixed

    def sell(self, bid: int) -> int:
        return max(0, bid - (bid * self.sell_bps + 9999) // 10_000 - self.sell_fixed)


@dataclass(frozen=True)
class Rules:
    fresh_minutes: int = 40
    delay_minutes: int = 5
    transfer_hours: int = 24
    payout_hours: int = 72
    deadline_hours: int = 24
    entry_min_hours: int = 72
    clock_hours: int = 96
    entry_max_hours: int = 168
    max_cost_cents: int = 20_000
    coverage_pct: int = 75
    bid_rise_pct: int = 5
    ask_remaining_pct: int = 60
    depth_ratio: int = 2
    target_pct: int = 110
    stop_pct: int = 85

    def __post_init__(self):
        if not all(type(v) is int and v > 0 for v in vars(self).values()) or not (
            self.delay_minutes < self.fresh_minutes <= 60
            and self.transfer_hours + self.deadline_hours
            < self.entry_min_hours
            <= self.clock_hours
            <= self.entry_max_hours
            <= 168
            and 48 <= self.payout_hours <= 720
            and self.max_cost_cents <= STARTING_CASH
            and max(self.coverage_pct, self.bid_rise_pct, self.depth_ratio) <= 100
            and self.ask_remaining_pct < 100
            and self.stop_pct < 100 < self.target_pct <= 500
        ):
            raise ValueError("invalid ticket rules")

    @property
    def fresh(self):
        return timedelta(minutes=self.fresh_minutes)


@dataclass(frozen=True)
class Book:
    tier: str
    observed: datetime
    bid: int
    bid_qty: int
    ask: int
    ask_qty: int


@dataclass(frozen=True)
class Frame:
    at: datetime
    event: str
    start: datetime
    books: tuple[Book, ...]
    confirmed: bool = False
    changed: tuple[str, ...] | None = None
    clock_retired: bool = False
    active: tuple[str, ...] = ("pressure", "confirmed")  # Legacy frames predate roster tracking.
    # Older recordings used the quote freshness limit for pending orders too.
    order_minutes: int | None = ORDER_MINUTES


@dataclass(frozen=True)
class Order:
    tier: str
    at: datetime
    side: str
    limit: int
    reason: str
    expires_at: datetime


@dataclass(frozen=True)
class Ticket:
    tier: str
    at: datetime
    cost: int


@dataclass
class Portfolio:
    name: str
    cash: int = STARTING_CASH
    fees: int = 0
    realized: int = 0
    bought: int = 0
    sold: int = 0
    expired: int = 0
    peak: int = STARTING_CASH
    drawdown: int = 0
    orders: dict[str, Order] = field(default_factory=dict)
    inventory: dict[str, Ticket] = field(default_factory=dict)
    payouts: dict[str, tuple[datetime, int]] = field(default_factory=dict)
    entered: set[str] = field(default_factory=set)

    def report(self, marks: dict[tuple[str, str], int]) -> dict:
        value = sum(marks.get((e, t.tier), 0) for e, t in self.inventory.items())
        held = sum(amount for _, amount in self.payouts.values())
        equity = self.cash + held + value
        self.peak = max(self.peak, equity)
        self.drawdown = max(self.drawdown, self.peak - equity)
        return dict(
            cash=self.cash,
            held=held,
            inventory=len(self.inventory),
            mark=value,
            pnl=equity - STARTING_CASH,
            realized=self.realized,
            fees=self.fees,
            bought=self.bought,
            sold=self.sold,
            expired=self.expired,
            pending=len(self.orders),
            max_drawdown=self.drawdown,
        )


class Engine:
    def __init__(self, costs: Costs | None, rules: Rules = Rules()):
        self.rules = rules
        self.costs = costs
        self.portfolios = [Portfolio(name) for name in STRATEGIES]
        self.starts: dict[str, datetime] = {}
        self.last: dict[str, dict[str, Book]] = {}
        self.conditions: dict[tuple[str, str], tuple[bool, ...]] = {}
        self.watermark: dict[tuple[str, str], datetime] = {}
        self.halted: set[str] = set()
        self.now: datetime | None = None
        self.journal: list[tuple] = []

    def advance(self, now: datetime) -> None:
        if self.now and now < self.now:
            raise ValueError("out-of-order paper clock")
        self.now = now
        self.journal.clear()
        for p in self.portfolios:
            for event, (release, amount) in list(p.payouts.items()):
                if now >= release:
                    p.cash += amount
                    del p.payouts[event]
                    self.journal.append((p.name, event, "", "release", amount, 0, "payout"))
            for event, order in list(p.orders.items()):
                if now >= self.starts[event] or now > order.expires_at:
                    self.cancel(p, event, "expired" if now >= self.starts[event] else "timeout")
            for event, ticket in list(p.inventory.items()):
                if now >= self.starts[event]:
                    del p.inventory[event]
                    p.expired += 1
                    p.realized -= ticket.cost
                    self.journal.append((p.name, event, ticket.tier, "expire", 0, 0, "unsold"))

    def cancel(self, p: Portfolio, event: str, reason: str):
        order = p.orders.pop(event)
        self.journal.append((p.name, event, order.tier, "cancel_" + order.side, order.limit, 0, reason))

    def step(self, frame: Frame):
        now, event = frame.at, frame.event
        self.advance(now)
        if self.starts.setdefault(event, frame.start) != frame.start:
            self.halted.add(event)
        if event in self.halted or now >= frame.start or self.costs is None:
            for p in self.portfolios:
                if event in p.orders:
                    self.cancel(p, event, "schedule_change")
            return

        last = self.last.setdefault(event, {})
        current = {}
        for book in frame.books:
            key = event, book.tier
            previous = last.get(book.tier)
            if book.tier in current:
                raise ValueError("duplicate ticket type")
            if not (
                now - self.rules.fresh <= book.observed <= now
                and 0 < book.bid < book.ask
                and book.bid_qty > 0
                and book.ask_qty > 0
            ):
                continue
            if key in self.watermark and book.observed <= self.watermark[key] and book != previous:
                continue
            current[book.tier] = book

        def missing(tier):
            return tier not in current and (frame.changed is None or tier in frame.changed)

        for p in self.portfolios:
            if event in p.orders and missing(p.orders[event].tier):
                self.cancel(p, event, "missing_or_invalid")
        for tier in list(last):
            if missing(tier):
                del last[tier]
                self.conditions.pop((event, tier), None)
        for tier, book in sorted(current.items()):
            previous = last.get(tier)
            if previous == book:
                continue
            last[tier] = book
            self.watermark[event, tier] = book.observed
            if previous and book.observed - previous.observed > self.rules.fresh:
                previous = None
            lift = previous is not None and book.bid * 100 >= previous.bid * (100 + self.rules.bid_rise_pct)
            thin = previous is not None and book.ask_qty * 100 <= previous.ask_qty * self.rules.ask_remaining_pct
            deep = book.bid_qty >= self.rules.depth_ratio * book.ask_qty
            rising = lift and thin and deep
            buy = self.costs.buy(book.ask)
            covered = buy <= self.rules.max_cost_cents and self.costs.sell(book.bid) * 100 >= buy * self.rules.coverage_pct
            self.conditions[event, tier] = (previous is not None, lift, thin, deep, covered, frame.confirmed)
            for p in self.portfolios:
                self.trade(p, frame, book, rising, self.costs, previous)

    def diagnostics(self, name):
        if name not in ("pressure", "confirmed") or name not in ACTIVE:
            return {}
        labels = ["fresh", "window", "paired", "lift", "thin", "deep", "covered"]
        if name == "confirmed":
            labels.append("confirmed")
        counts = dict.fromkeys(labels, 0)
        for (event, tier), conditions in self.conditions.items():
            book = self.last[event][tier]
            if event in self.halted or self.now - book.observed > self.rules.fresh:
                continue
            remaining = self.starts[event] - self.now
            window = self.rules.entry_min_hours * HOUR <= remaining <= self.rules.entry_max_hours * HOUR
            for label, passed in zip(labels, (True, window, *conditions), strict=False):
                if not passed:
                    break
                counts[label] += 1
        return counts

    def trade(self, p: Portfolio, frame: Frame, book: Book, rising: bool, costs: Costs, previous: Book | None):
        now, event, tier = frame.at, frame.event, book.tier
        remaining = frame.start - now
        order = p.orders.get(event)
        ticket = p.inventory.get(event)
        retired = frame.clock_retired if p.name == "clock" else p.name not in frame.active
        if retired and not ticket:
            if order:
                self.cancel(p, event, "retired")
            return
        buy, sell = costs.buy(book.ask), costs.sell(book.bid)
        if order:
            if tier != order.tier or book.observed < order.at + timedelta(minutes=self.rules.delay_minutes):
                return
            if order.side == "buy":
                if (
                    ticket
                    or book.ask > order.limit
                    or buy > p.cash
                    or sell * 100 < buy * self.rules.coverage_pct
                    or remaining <= (self.rules.transfer_hours + self.rules.deadline_hours) * HOUR
                    or (p.name == "confirmed" and not frame.confirmed)
                ):
                    self.cancel(p, event, "entry_withdrawn")
                    return
                p.cash -= buy
                p.inventory[event] = Ticket(tier, now, buy)
                p.entered.add(event)
                p.bought += 1
                price, fee = book.ask, buy - book.ask
            else:
                if not ticket or ticket.tier != tier or book.bid < order.limit or not sell:
                    self.cancel(p, event, "exit_withdrawn")
                    return
                del p.inventory[event]
                p.payouts[event] = frame.start + self.rules.payout_hours * HOUR, sell
                p.realized += sell - ticket.cost
                p.sold += 1
                price, fee = book.bid, book.bid - sell
            del p.orders[event]
            p.fees += fee
            self.journal.append((p.name, event, tier, order.side, price, fee, order.reason))
            return

        lifetime = self.rules.fresh if frame.order_minutes is None else timedelta(minutes=frame.order_minutes)
        if ticket:
            if ticket.tier != tier or now < ticket.at + self.rules.transfer_hours * HOUR or not sell:
                return
            if remaining <= self.rules.deadline_hours * HOUR:
                reason = "deadline"
            elif sell * 100 >= ticket.cost * self.rules.target_pct:
                reason = "target"
            elif sell * 100 <= ticket.cost * self.rules.stop_pct:
                reason = "stop"
            else:
                return
            order = Order(tier, now, "sell", book.bid, reason, now + lifetime)
        else:
            if (
                p.name == "cash"
                or event in p.entered
                or not self.rules.entry_min_hours * HOUR <= remaining <= self.rules.entry_max_hours * HOUR
            ):
                return
            if p.name == "clock":
                if remaining > self.rules.clock_hours * HOUR:
                    return
            elif SIGNALS[p.name](book, previous, rising, frame.confirmed, remaining) is not True:
                return
            reserved = sum(costs.buy(o.limit) for o in p.orders.values() if o.side == "buy")
            if buy > min(self.rules.max_cost_cents, p.cash - reserved) or sell * 100 < buy * self.rules.coverage_pct:
                return
            order = Order(tier, now, "buy", book.ask, p.name, now + lifetime)
        p.orders[event] = order
        self.journal.append((p.name, event, tier, "submit_" + order.side, order.limit, 0, order.reason))

    def reports(self) -> dict:
        marks = {}
        for portfolio in self.portfolios:
            for event, ticket in portfolio.inventory.items():
                book = self.last.get(event, {}).get(ticket.tier)
                if self.costs and book and event not in self.halted and self.now - book.observed <= self.rules.fresh:
                    marks[event, ticket.tier] = self.costs.sell(book.bid)
        return {p.name: p.report(marks) for p in self.portfolios}
