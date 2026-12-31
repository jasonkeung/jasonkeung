from datetime import datetime

import pytest

from btc.capture import frame, settled
from btc.summary import summarize


def test_settlement_only_after_resolved_binary_result():
    phrase = "simple average of the sixty seconds of CF Benchmarks' BRTI"
    market = dict(
        ticker="KXBTC5M-26DEC311800-00",
        open_time="2026-12-31T22:55:00Z",
        close_time="2026-12-31T23:00:00Z",
        status="active",
        market_type="binary",
        price_level_structure="linear_cent",
        notional_value_dollars="1.0000",
        rules_primary=f"{phrase} is at least {phrase}",
        yes_bid_dollars="0.3900",
        yes_ask_dollars="0.4400",
        yes_bid_size_fp="6.21",
        yes_ask_size_fp="0.92",
    )
    at = int(datetime.fromisoformat(market["open_time"]).timestamp())
    q = frame(market, at)
    assert (q["bid_qty"], q["ask_qty"]) == (6, 0)
    assert frame(market, at + 300) is None
    assert not list(settled([q], lambda _: market))
    result = dict(market, status="finalized", result="no", settlement_value_dollars="0.0000")
    assert list(settled([q], lambda _: result))[0]["yes"] is False
    with pytest.raises(ValueError):
        list(settled([q], lambda _: dict(result, result="yes")))


def test_net_includes_unmatched_losses_and_isolates_depth():
    cents = dict(
        submitted=3, fills=3, fees=5, pairs=1, paired_net=9, residual_net=-32, net=-23, yes_units=2, no_units=1
    )
    row = dict(depth=False, delay=60, strategy="paired", start=300, frames=4, cents=cents)
    candle, depth = summarize([row, dict(row, start=600), dict(row, depth=True, delay=5)])
    assert candle["net"] == -46
    assert candle["unmatched_units"] == 2
    assert depth["settled_drawdown"] == 23
    assert depth["mean_daily_cents_95pct"] is None
    with pytest.raises(ValueError):
        list(summarize([row, row]))


def test_tape_never_uses_earlier_print_to_consume_later_quote():
    from btc.tape import tape

    q = dict(at=5, receipt_ms=5800, bid=49, ask=51, bid_fp=193, ask_fp=251)
    r = dict(ticker="KXBTC5M-test", start=0, end=300, yes=True, frames=[q])
    t = dict(
        ticker=r["ticker"],
        created_time="1970-01-01T00:00:05.200Z",
        trade_id="first",
        yes_price_dollars="0.49",
        count_fp="2.25",
        taker_outcome_side="no",
        is_block_trade=False,
    )
    trade, quote, result = tape(r, [t])
    assert trade["count_fp"] == 225 and trade["ts_ms"] < quote["ts_ms"]
    assert quote["yes_size_fp"] == 193 and result["winner"] == "yes"


def test_candles_exclude_final_minute_close_and_preserve_missing_offers():
    from collections import Counter
    from btc.kalshi import frames

    row = dict(ticker="KXBTC5M-test", start=0, end=300)
    bar = dict(end_period_ts=60, yes_bid={"close_dollars": "0.3100"}, volume_fp="3.09")
    settled_bar = dict(bar, end_period_ts=300, yes_bid={"close_dollars": "1.00"})
    assert frames(row, [settled_bar, bar], False, Counter()) == [dict(at=60, bid=31, ask=100, volume=3)]
    with pytest.raises(ValueError):
        frames(row, [bar, bar], False, Counter())
    with pytest.raises(ValueError):
        frames(row, [dict(bar, yes_ask={"close_dollars": "0.3000"})], False, Counter())


def test_spot_signals_ignore_outcome_and_future_spot():
    from copy import deepcopy
    from btc.signals import enrich

    def market(start):
        frames = [dict(at=start + t, bid=48, ask=51, volume=1) for t in (180, 240, 270)]
        return dict(start=start, end=start + 300, yes=True, frames=frames)

    history = [market(0), market(300), market(600)]
    prices = {t: 100 + t / 100 for t in range(-660, 901)}
    (first,) = enrich(prices, deepcopy(history), 600)
    history[-1]["yes"] = False
    prices.update({t: 20 for t in range(841, 901)})
    (second,) = enrich(prices, history, 600)
    assert first["frames"][0]["impulse_bps"] == second["frames"][0]["impulse_bps"]
    assert first["frames"][1]["nowcast_bps"] == second["frames"][1]["nowcast_bps"]
    assert first["frames"][2]["nowcast_bps"] != second["frames"][2]["nowcast_bps"]


def test_wallet_counts_fees_and_merged_payout_once():
    from btc.wallet import Market, Round

    r = Round("market", 0)
    market = Market("market", 0, 0, 300)
    # Activity is newest first. Two UP, one DOWN and a merged pair leave one winning UP.
    r.add(dict(condition_id="market", type="MERGE", usdc_size=1), False)
    for i, t, price in [(1, 30, 0.40), (0, 20, 0.70), (0, 10, 0.30)]:
        r.add(
            dict(
                condition_id="market",
                type="TRADE",
                side="BUY",
                usdc_size=price + 0.01,
                outcome_index=i,
                outcome=("Up", "Down")[i],
                size=1,
                price=price,
                timestamp=t,
            ),
            True,
        )
    assert r.settle("example", market, 299)["status"] == "live"
    assert r.settle("example", market, 301)["status"] == "mismatch"
    r.add(dict(condition_id="market", type="REDEEM", usdc_size=1), False)
    row = r.settle("example", market, 301)
    assert row["fee"] == pytest.approx(0.03)
    assert row["cash"] == pytest.approx(0.57)
    assert row["fifo"] == pytest.approx(0.28)
    assert row["pair_net"] == pytest.approx(0.08)
    assert row["pair_net"] + row["residual"] == pytest.approx(row["cash"])


def test_wallet_keeps_losing_single_side_without_redemption():
    from btc.wallet import Market, Round

    r = Round("market", 0)
    r.add(
        dict(
            condition_id="market",
            type="TRADE",
            side="BUY",
            usdc_size=0.06,
            outcome_index=1,
            outcome="Down",
            size=1,
            price=0.05,
            timestamp=33,
        ),
        True,
    )
    row = r.settle("example", Market("market", 0, 0, 300), 301)
    assert row["status"] == "complete" and row["residual"] == pytest.approx(-0.06)
