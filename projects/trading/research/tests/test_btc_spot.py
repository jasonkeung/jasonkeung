import gzip
import json
from math import sqrt
from statistics import NormalDist

import pytest

from btc.spot import evaluate, fixing, kraken_trades, lead_lag, nowcast, second_prices


def test_strictly_prior_print_with_stale_cutoff():
    prices = second_prices([(0.1, 100), (1.0, 101), (1.9, 102)], 12)
    assert prices[1] == 100
    assert prices[2] == prices[11] == 102
    assert 12 not in prices
    with pytest.raises(ValueError):
        second_prices([(5.2, 100), (5.1, 101)], 10)


def test_fixing_needs_all_60_seconds_and_rounds_half_up():
    prices = {i: 100 + 0.01 * (i > 30) for i in range(1, 61)}
    assert fixing(prices, 60) == 100.01
    del prices[1]
    assert fixing(prices, 60) is None


def test_final_minute_weights_observed_samples_and_projects_missing_tail():
    # At t=270 only seconds 241..268 are known given the two-second delay.
    prices = {i: 100.0 for i in range(-600, 269)}
    prices[268] = 99
    expected_sd = sqrt(1 + sum(i**2 for i in range(1, 33)) / (60**2 * 600))
    expected = NormalDist().cdf((0.005 - 33 / 60) / expected_sd)
    assert nowcast(prices, 300, 270, 1) == pytest.approx(expected)
    prices.update({i: 9999 for i in range(269, 301)})
    assert nowcast(prices, 300, 270, 1) == pytest.approx(expected)
    del prices[245]
    assert nowcast(prices, 300, 270, 1) is None


def test_yes_on_flat_tie_and_no_decisions_at_expiration():
    prices = dict.fromkeys(range(-600, 301), 100.0)
    assert nowcast(prices, 300, 240, 0) == 1
    assert nowcast(prices, 300, 240, 0, strike=100.01) == 0
    with pytest.raises(ValueError):
        nowcast(prices, 300, 300, 0)
    with pytest.raises(ValueError):
        nowcast(prices, 300, 299, 0, lag=-1)


def market(start):
    return dict(
        start=start,
        end=start + 300,
        yes=True,
        frames=[
            dict(at=start + 180, bid=49, ask=51),
            dict(at=start + 240, bid=59, ask=61),
        ],
    )


def test_lead_lag_uses_only_current_quote_and_lagged_spot():
    prices = {i: 1000 + i for i in range(-600, 179)}
    row = market(0)
    assert lead_lag(prices, row, 0.02) == pytest.approx(0.56)
    prices[179] = 1
    row["frames"].pop()
    row["yes"] = False
    assert lead_lag(prices, row, 0.02) == pytest.approx(0.56)
    row["frames"][0]["bid"] = 0
    assert lead_lag(prices, row, 0.02) is None


def test_no_label_leakage_or_future_quote_selection():
    prices = {i: 1000 + i for i in range(-600, 1201)}
    rows = [market(s) for s in (0, 300, 600, 900)]
    baseline = evaluate(prices, rows, 600)
    assert baseline["train"] == 1
    assert baseline["test"] == 2
    assert baseline["lead_lag"]["rmse_cents"] == pytest.approx(0)
    rows[1]["yes"] = rows[2]["yes"] = False
    rows[2]["frames"].pop()
    altered = evaluate(prices, rows, 600)
    assert baseline["fit"] == altered["fit"]
    assert altered["lead_lag"]["next_n"] == 1
    assert altered["lead_lag"]["settlement"]["n"] == 2
    assert altered["T-60"]["matched"]["n"] == 1
    assert altered["T-30"]["matched"]["n"] == 0
    assert altered["T-30"]["all"]["accuracy"] == 0.5


def test_settlement_only_rows_still_score_without_synthetic_quotes():
    rows = [dict(market(s), frames=[]) for s in (0, 600)]
    prices = {i: 1000 + i for i in range(-600, 901)}
    out = evaluate(prices, rows, 600)
    assert out["T-10"]["all"]["n"] == 1
    assert out["T-60"]["mid"]["n"] == 0
    assert out["lead_lag"] is None


def test_cached_kraken_pages_deduplicate_cursor_and_exclude_end(tmp_path):
    def page(first, cursor, trades):
        data = {"result": {"last": str(cursor), "XXBTZUSD": trades}}
        with gzip.open(tmp_path / f"xbtusd-{first}.json.gz", "wt") as dst:
            json.dump(data, dst)

    one = ["99", "1", 1.1, "b", "l", "", 101]
    two = ["100", "1", 1.2, "b", "l", "", 102]
    end = ["105", "1", 2.0, "b", "l", "", 103]
    page(10**9, 1100000000, [one])
    page(1100000000, 2000000000, [one, two, end])
    assert list(kraken_trades(1, 2, tmp_path, offline=True)) == [(1.1, 99.0), (1.2, 100.0)]
    page(1100000000, 2000000000, [one, end])
    with pytest.raises(ValueError, match="Missing Kraken trade"):
        list(kraken_trades(1, 2, tmp_path, offline=True))
