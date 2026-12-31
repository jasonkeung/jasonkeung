"""Synthetic quotes only. Never load a private capture in this suite."""

import json
from datetime import UTC, datetime, timedelta

import pytest

from trading_research.tickets.maker import Execution, Rules, Simulator, main, parse

BASE = datetime(2025, 1, 1, tzinfo=UTC)
MINUTE = timedelta(minutes=1)
START = BASE + 96 * 60 * MINUTE


def row(t, bid=50, ask=70, b=1, a=1, event="x", tier="floor", start=START):
    return dict(
        event=event,
        title="Example",
        venue="Stage",
        city="New York",
        tier=tier,
        at=(BASE + t * MINUTE).isoformat(),
        start=start.isoformat(),
        bids=[dict(price=bid, qty=b)] if b else [],
        asks=[dict(price=ask, qty=a)] if a else [],
    )


def quote(*args, **kwargs):
    return parse(row(*args, **kwargs))


def cross(t, **kwargs):
    return quote(t, bid=47, ask=49, a=2, **kwargs)


def test_quote_only_conservative_never_fills():
    sim = Simulator()
    for q in (quote(0), quote(5), quote(6, b=4), quote(8), cross(10)):
        sim.step(q)
    result = sim.finish()
    assert result["attempts"] == result["cancel_crossed"] == 1
    assert result["bought"] == result["pnl"] == 0


def test_explicit_tape_has_priority_exact_side_price_and_unique_ids():
    sim = Simulator(model="optimistic")
    sim.step(quote(0))
    sim.step(quote(5))
    sim.step(quote(6, b=6))
    one = Execution("1", BASE + 7 * MINUTE, "sell", 5000, 1)
    sim.step(quote(7), [one, one, Execution("2", one.at, "buy", 5000, 4), Execution("3", one.at, "sell", 4999, 2)])
    assert sim.events["x"].order.ahead == 0
    sim.step(quote(8, b=4), [one])
    sim.step(quote(9), [])
    assert not sim.events["x"].held
    sim.step(quote(10), [Execution("4", BASE + 10 * MINUTE, "sell", 5000, 1)])
    result = sim.finish()
    assert result["execution"] == result["bought"] == result["expired"] == 1
    assert result["pnl"] == -5275


def test_conservative_accepts_independent_execution_only_after_placement():
    sim = Simulator()
    sim.step(quote(0))
    sim.step(quote(5), [Execution("1", BASE + 5 * MINUTE, "sell", 5000, 10)])
    assert sim.events["x"].order.ahead == 1
    with pytest.raises(ValueError, match="invalid execution"):
        sim.step(quote(6), [Execution("2", BASE + 8 * MINUTE, "sell", 5000, 10)])
    sim.step(quote(7), [Execution("3", BASE + 7 * MINUTE, "sell", 5000, 2)])
    assert sim.finish()["execution"] == 1


def test_moderate_exact_level_queue_replenishment_and_cancellation():
    sim = Simulator(model="moderate")
    for q in (quote(0), quote(5, b=3), quote(6, b=1)):
        sim.step(q)
    order = sim.events["x"].order
    assert order.ahead == 1
    # A better bid joins. The original, deeper level is still present.
    update = row(7, bid=51)
    update["bids"].extend([dict(price=50, qty=2), dict(price="50.00", qty=2)])
    sim.step(parse(update))
    assert order.depth == 4 and order.ahead == 1
    sim.step(quote(8, bid=49))
    assert order.ahead == order.depth == 0
    assert sim.cash == 100_000
    sim.step(quote(9, b=4))
    sim.step(quote(10, b=2))
    sim.step(quote(10, b=2))
    result = sim.finish()
    assert result["bought"] == result["hypothetical_depletion"] == 1


@pytest.mark.parametrize("model", ["conservative", "moderate", "optimistic"])
def test_disappearance_alone_is_never_a_fill(model):
    sim = Simulator(model=model)
    for q in (quote(0), quote(5), quote(6, bid=49), quote(8, a=0)):
        sim.step(q)
    result = sim.finish()
    assert result["cancel_invalid"] == 1 and not result["bought"]


def test_latency_post_only_timeout_and_wrong_tier():
    sim = Simulator(model="optimistic")
    sim.step(quote(0))
    sim.step(cross(4))
    assert sim.events["x"].order.depth is None
    sim.step(cross(5))
    assert not sim.reserved
    sim.step(quote(6))
    sim.step(quote(11))
    sim.step(cross(15, tier="box"))
    sim.step(quote(25, b=0, tier="box"))
    sim.step(cross(67))
    result = sim.finish()
    assert result["cancel_timeout"] == result["cancel_post_only"] == 1
    assert result["queued"] == result["timeout_resting"] == 1
    assert result["bought"] == 0


def test_round_trip_fee_rounding_transfer_and_non_reusable_payout():
    sim = Simulator(model="optimistic")
    sim.step(quote(0, bid="50.01"))
    sim.step(quote(5, bid="50.01"))
    sim.step(quote(30, bid="50.01"))
    sim.step(cross(60))
    assert sim.cash == 100_000 - 5277
    sim.step(quote(1499))
    sim.step(quote(1500, tier="box"))
    assert not sim.events["x"].order
    sim.step(quote(1500, ask="70.01"))
    sim.step(quote(1505, ask="70.01"))
    sim.step(quote(1506, bid=72, ask=75, b=2))
    assert sim.cash == 94723 and sim.locked == 6625
    sim.step(quote(1520))
    assert not sim.events["x"].order
    sim.advance(START + timedelta(hours=72) - MINUTE)
    assert sim.locked == 6625
    sim.advance(START + timedelta(hours=72))
    assert sim.locked == 0
    result = sim.finish()
    assert result["cash"] == 101348
    assert result["pnl"] == 1348 and result["fees"] == 652
    assert result["sold"] == result["bought"] == 1
    assert result["expired"] == result["drawdown"] == 0


def test_partial_entry_remaining_cash_reservation_and_exit_write_off():
    sim = Simulator(model="optimistic", rules=Rules(quantity=3))
    for q in (quote(0), quote(5), quote(6, b=4), quote(7, b=1)):
        sim.step(q)
    assert sim.reserved == 5275 and sim.cash == 89450
    sim.advance(BASE + 61 * MINUTE)
    assert not sim.reserved
    for q in (quote(1447), quote(1452), quote(1453, bid=71, ask=75, b=2)):
        sim.step(q)
    assert sim.locked == 6625 and sim.events["x"].held == 1
    result = sim.finish()
    assert result["bought"] == result["cancelled_units"] == result["partial_fills"] == 2
    assert result["expired"] == result["sold"] == 1
    assert result["drawdown"] == 5275 and result["pnl"] == -3925


def test_all_in_event_cap_and_portfolio_reservations():
    sim = Simulator(model="optimistic", cost="zero")
    for i in range(6):
        sim.step(quote(0, event=str(i), bid=200, ask=250))
    sim.step(quote(0, event="over", bid=201, ask=250))
    assert sim.reserved == 100_000
    for i in range(5):
        sim.step(quote(5, event=str(i), bid=200, ask=250))
    for i in range(5):
        sim.step(cross(6, event=str(i)))
    assert not sim.cash and not sim.reserved
    result = sim.finish()
    assert result["blocked_cap"] == result["blocked_cash"] == 1
    assert result["pnl"] == -100_000 and result["largest_spend_bps"] == 2000


def test_distressed_uses_only_recent_valid_same_tier_and_tick():
    sim = Simulator("distressed", "optimistic", rules=Rules(tick_cents=5))
    for q in (
        quote(0, ask=100),
        quote(41, ask=90),
        quote(42, a=0),
        quote(43, ask=80),
        quote(44, ask=65, tier="other"),
    ):
        sim.step(q)
    assert not sim.reserved
    sim.step(quote(45, ask=72))
    assert sim.events["x"].order.price == 5005
    sim.step(quote(50))
    sim.step(cross(51))
    assert sim.finish()["pnl"] == -5281


def test_validation_warmup_and_entry_boundary():
    t = 6 * 24 * 60
    sim = Simulator("distressed", "optimistic", start_from=BASE + t * MINUTE)
    start = BASE + (t + 48 * 60 + 10) * MINUTE
    sim.step(quote(t - 2, ask=100, start=start))
    sim.step(quote(t - 1, ask=90, start=start))
    assert not sim.reserved
    sim.step(quote(t, ask=80, start=start))
    sim.step(quote(t + 5, start=start))
    sim.step(cross(t + 11, start=start))
    result = sim.finish()
    assert result["cancel_timeout"] == 1 and result["bought"] == 0


def test_invalid_books_ordering_and_stressed_queue():
    for changes in (
        dict(bid=51.001),
        dict(b=0.1),
        dict(b=-1),
        dict(bid=51.01),
        dict(ask=50),
        dict(bid="NaN"),
    ):
        assert not parse(row(0, **changes), tick=5).valid
    sim = Simulator(model="optimistic", rules=Rules(extra_ahead=1))
    sim.step(quote(0))
    sim.step(quote(5))
    sim.step(cross(6))
    with pytest.raises(ValueError, match="out-of-order"):
        sim.step(quote(5))
    with pytest.raises(ValueError, match="conflicting"):
        sim.step(quote(6))
    assert sim.finish()["bought"] == 0


def test_cli_aggregate_and_exclusive_private_diagnostics(tmp_path, capsys):
    src = tmp_path / "synthetic.jsonl"
    private = tmp_path / "events.jsonl"
    src.write_text("".join(json.dumps(row(t, event="private-id")) + "\n" for t in (0, 5)))
    args = [str(src), "--diagnostics", str(private)]
    main(args)
    stdout = capsys.readouterr().out
    assert "private-id" not in stdout and "Example" not in stdout
    report = json.loads(stdout)
    assert report["cash_control"] == {"cash": 100000, "pnl": 0}
    assert len(report["results"]) == 18
    assert private.stat().st_mode & 0o777 == 0o600
    assert all(json.loads(line)["event"] == "private-id" for line in private.read_text().splitlines())
    with pytest.raises(SystemExit):
        main(args)


def test_gap_and_exclusive_upper_boundary():
    sim = Simulator(model="optimistic", start_before=START + MINUTE)
    sim.step(quote(0, event="later", start=START + MINUTE))
    sim.step(quote(0))
    sim.step(quote(5))
    sim.step(cross(46))
    result = sim.finish()
    assert result["events"] == result["cancel_gap"] == 1
    assert result["bought"] == 0


def test_single_unit_ambiguous_drop_is_not_a_moderate_fill():
    for pct, expected in [(50, 0), (100, 1)]:
        sim = Simulator(model="moderate", rules=Rules(depletion_pct=pct))
        for q in (quote(0), quote(5), quote(6, bid=49), quote(7, b=2), quote(8, b=1)):
            sim.step(q)
        assert sim.finish()["bought"] == expected
