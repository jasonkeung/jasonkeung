"""Invented quotes only."""

import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta

import pytest

from trading_research.tickets import forecast as f

NOW = datetime(2032, 1, 1, tzinfo=UTC)
MIN = timedelta(minutes=1)
HOUR = 60 * MIN
DAY = 24 * HOUR
START = NOW + 4 * DAY


def row(at=NOW, *, event="show", tier="floor", start=START, bid=80, ask=100, **extra):
    return (
        dict(
            event=event,
            tier=tier,
            title="Invented",
            venue="Hall",
            city="Example",
            start=start.isoformat(),
            at=at.isoformat(),
            bids=[dict(price=bid, qty=2)] if bid else [],
            asks=[dict(price=ask, qty=1)] if ask else [],
        )
        | extra
    )


def write(tmp_path, rows):
    path = tmp_path / "synthetic.jsonl"
    path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    return path


def first(*rows, cutoff=START):
    return next(f.samples([f.parse(r) for r in rows], cutoff))


def test_feature_prefix_is_frozen_and_competition_is_distinct_fresh_and_local():
    previous = [
        row(NOW - HOUR, ask=120),
        row(NOW - 41 * MIN, event="old"),
        row(NOW - 40 * MIN, event="other"),
        row(NOW - 39 * MIN, event="other", tier="vip"),
        row(NOW - 30 * MIN, event="different", city="elsewhere"),
        row(NOW - 29 * MIN, event="later", start=START + 5 * HOUR),
        row(NOW - 20 * MIN, event="invalidated"),
        row(NOW - 10 * MIN, event="invalidated", ask=None),
    ]
    decision = row(
        bids=[dict(price=79, qty=10), dict(price=80, qty=1), dict(price=80, qty=2)],
        asks=[dict(price=100, qty=2)],
        observed_until=START.isoformat(),
    )

    def features(rows):
        return next(
            x for q, x in f.decisions(list(map(f.parse, rows))) if q.event == "show" and q.at == NOW
        )

    frozen = features(previous + [decision])
    assert frozen["competing_shows"] == 1
    assert frozen["supply_demand"] == 1
    assert frozen["cheap_ticket"] == 2
    assert frozen["late_liquidation"] is None
    assert (
        features(previous + [row(event="tie"), decision, row(NOW + MIN, event="future")]) == frozen
    )


def test_invalid_update_resets_history_and_hourly_sampling_keeps_first_valid():
    start = NOW + DAY
    rows = [
        row(NOW - HOUR, start=start, bid=85),
        row(start=start),
        row(NOW + MIN, start=start, bid=65),
        row(NOW + 50 * MIN, start=start, bid=100),
        row(NOW + HOUR, start=start),
    ]
    data = list(f.decisions(list(map(f.parse, rows))))
    assert [q.at for q, _ in data] == [NOW - HOUR, NOW, NOW + HOUR]
    assert data[1][1]["late_liquidation"] == 1
    assert data[2][1]["cheap_ticket"] is None
    assert data[2][1]["late_liquidation"] is None


@pytest.mark.parametrize("minutes,qualifies", [(4, False), (5, True), (60, True), (61, False)])
def test_new_exact_tier_update_required(minutes, qualifies):
    result = first(row(), row(NOW + minutes * MIN, bid=81))
    assert result.outcomes["sale_opportunity_24h"] == qualifies
    assert result.outcomes["buy_fill"] == qualifies
    assert result.outcomes["executable_bid_24h_cents"] == (8100 if qualifies else None)


@pytest.mark.parametrize(
    "failed",
    [
        dict(ask=None),
        dict(bid=None),
        dict(bid=101),
        dict(bid=75, ask=110),
        dict(bids=[dict(price=81, qty=0)]),
    ],
)
def test_first_eligible_failure_cannot_be_skipped(failed):
    result = first(
        row(),
        row(NOW + 5 * MIN, tier="vip"),
        row(NOW + 6 * MIN, event="other"),
        row(NOW + 7 * MIN, **failed),
        row(NOW + 8 * MIN),
    )
    assert result.outcomes["buy_fill"] == 0
    assert result.outcomes["executable_bid_24h_cents"] is None
    assert result.outcomes["sale_opportunity_24h"] == 0
    assert result.outcomes["primary_sold_out_24h"] is None
    assert "liquidation_stress_cents" not in result.outcomes


def test_exit_retries_and_uses_first_success_not_future_max():
    result = first(
        row(), row(NOW + 5 * MIN, bid=70), row(NOW + 10 * MIN, bid=72), row(NOW + 15 * MIN, bid=95)
    )
    assert result.outcomes["executable_bid_24h_cents"] == 7200


def test_purchase_transfer_and_fee_rounding_use_confirmed_prices():
    buy = NOW + 5 * MIN
    ready = buy + DAY
    result = first(
        row(),
        row(buy, ask=99.01),
        row(ready - 6 * MIN, bid=160, ask=180),
        row(ready - MIN, bid=170, ask=180),
        row(ready, bid=110, ask=120),
        row(ready + 5 * MIN, bid=111.01, ask=120),
    )
    assert result.outcomes["post_transfer_bid_cents"] == 11101
    assert result.outcomes["net_gain_zero_cents"] == 1200
    assert result.outcomes["net_gain_base_cents"] == 1200 - 496 - 556 - 50
    assert result.outcomes["net_gain_stress_cents"] == 1200 - 743 - 833 - 50
    assert result.outcomes["liquidation_stress_cents"] == 11101 - 833 - 25


def test_missing_exit_unknown_price_and_expired_ticket_are_distinct():
    rows = [row(), row(NOW + 10 * MIN, bid=75), row(START - 5 * MIN), row(START)]
    immature = first(*rows[:2], cutoff=NOW + HOUR)
    assert immature.outcomes == {"buy_fill": 1}
    mature = first(*rows)
    assert mature.outcomes["post_transfer_bid_cents"] is None
    assert mature.outcomes["net_gain_base_cents"] is None
    assert mature.outcomes["liquidation_base_cents"] == 0
    assert mature.outcomes["expiry_adjusted_gain_base_cents"] == -10525
    assert mature.outcomes["sale_opportunity_24h"] == 0


def test_purchase_eligibility_at_decision_and_fill():
    start = NOW + 2 * DAY + 5 * MIN
    assert first(row(start=start), row(NOW + 5 * MIN, start=start)).outcomes["buy_fill"] == 1
    assert first(row(start=start), row(NOW + 6 * MIN, start=start)).outcomes["buy_fill"] == 0
    assert "buy_fill" not in first(row(ask=190)).outcomes
    assert "buy_fill" not in first(row(start=NOW + DAY)).outcomes


@pytest.mark.parametrize("status,expected", [("available", 0), ("sold_out", 1)])
def test_only_new_explicit_event_level_primary_evidence_labels_sellout(status, expected):
    def evidence(at, status):
        return dict(
            source="https://example.org/box-office", observed_at=at.isoformat(), status=status
        )

    initial = row(primary=evidence(NOW, "sold_out"))
    missing = row(NOW + HOUR, ask=None, sold_out=True)
    assert first(initial, missing).outcomes["primary_sold_out_24h"] is None
    late = row(NOW + DAY, tier="vip", primary=evidence(NOW + DAY, status))
    assert first(initial, missing, late).outcomes["primary_sold_out_24h"] == expected
    with pytest.raises(ValueError):
        f.parse(row(primary=evidence(NOW + HOUR, "sold_out")))


def test_weighted_forecasts_share_one_vote_per_event_and_ignore_unlabeled():
    a = first(row(), row(NOW + 5 * MIN))
    b = first(row(event="other"))
    censored = first(row(event="pending"), cutoff=NOW + HOUR)
    target = "sale_opportunity_24h"
    report = f.score([a, a, a, b, censored], [a, b, b, censored], target)
    assert report["train"] == {"rows": 4, "events": 2}
    assert report["test"] == {"rows": 3, "events": 2}
    assert report["observed_mean"] == pytest.approx(0.5)
    assert report["scores"]["event_mean"]["predicted_mean"] == pytest.approx(0.5)
    assert report["scores"]["event_mean"]["brier"] == pytest.approx(0.25)
    assert report["signal_support"]["late_liquidation"]["rows"] == 0
    assert report["scores"]["late_liquidation"] is None
    assert f.score([a], [b], "executable_bid_24h_cents")["scores"] is None


def test_signal_predictions_and_unseen_category_fallback():
    a = first(row(), row(NOW + 5 * MIN))
    b = first(row(event="other", asks=[dict(price=100, qty=5)]))
    target = "sale_opportunity_24h"
    model = f.fit(f.weighted([a, b], target), target)
    high = model.predict(a.features)
    low = model.predict(b.features)
    assert high["supply_demand"] > high["book_clock"] > low["supply_demand"]
    unseen = model.predict(a.features | {"supply_demand": 0})
    assert unseen["supply_demand"] == unseen["book_clock"]


def test_cli_event_split_warmup_and_coverage_without_identifiers(tmp_path):
    split = START + DAY
    end = split + 3 * DAY
    path = write(
        tmp_path,
        [
            row(),
            row(NOW + 5 * MIN),
            row(split - HOUR, event="unseen", start=end),
            row(split, event="unseen", start=end),
            row(split + 5 * MIN, event="unseen", start=end, bid=82),
            row(split + HOUR, event="unseen", start=end),
        ],
    )
    result = subprocess.run(
        [
            sys.executable,
            "-B",
            "-m",
            "trading_research.tickets.forecast",
            str(path),
            "--split-at",
            split.isoformat(),
            "--as-of",
            end.isoformat(),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    assert "unseen" not in result.stdout
    report = json.loads(result.stdout)
    assert report["warmup_decisions_excluded"] == 1
    assert report["train_events"] == report["test_events"] == 1
    assert report["test"]["decisions"]["rows"] == 2
    assert report["test"]["mature_24h_with_update"]["rows"] == 1
    targets = report["targets"]
    assert targets["primary_sold_out_24h"]["scores"] is None
    assert targets["executable_bid_24h_cents"]["scores"]["current_book"]["mae"] == 200
    assert targets["sale_opportunity_24h"]["scores"]["event_mean"]["brier"] == 0.5
    assert targets["liquidation_stress_cents"]["observed_mean"] == 0
    limited = f.evaluate(path, split, split + 6 * MIN)
    assert limited["updates"] == 5
    assert limited["test"]["mature_24h"]["rows"] == 0
    assert limited["targets"]["buy_fill"]["test"]["rows"] == 0
    assert f.evaluate(path)["test"]["mature_24h"]["rows"] == 0


@pytest.mark.parametrize(
    "bad",
    [
        row(),
        row(NOW - MIN),
        row(NOW + MIN, start=START + HOUR),
        row(at=NOW.replace(tzinfo=None)),
        row(tier=""),
    ],
)
def test_ambiguous_or_unordered_input_rejected_without_printing_records(tmp_path, bad):
    with pytest.raises(ValueError, match="line 2"):
        f.evaluate(write(tmp_path, [row(), bad]))


def test_full_window_must_mature_and_confirmation_deadline_is_inclusive():
    end = NOW + DAY
    order = row(end - 5 * MIN, bid=81)
    assert "sale_opportunity_24h" not in first(row(), order, cutoff=end - MIN).outcomes
    assert first(row(), order, row(end, bid=82)).outcomes["executable_bid_24h_cents"] == 8200
    late = first(row(), order, row(end + MIN, bid=82))
    assert late.outcomes["sale_opportunity_24h"] == 0
    assert late.outcomes["executable_bid_24h_cents"] is None


def test_default_cli_groups_equal_start_dates_and_scores_without_flags(tmp_path):
    split = START + 2 * DAY
    end = split + 18 * HOUR
    path = write(
        tmp_path,
        [
            row(),
            row(NOW + 5 * MIN),
            row(START, event="second", start=START + DAY),
            row(split, event="third", start=end),
            row(split, event="fourth", start=end + HOUR),
            row(split + 5 * MIN, event="third", start=end),
            row(end + HOUR, event="fourth", start=end + HOUR),
        ],
    )
    result = subprocess.run(
        [sys.executable, "-B", "-m", "trading_research.tickets.forecast", str(path)],
        check=True,
        capture_output=True,
        text=True,
    )
    report = json.loads(result.stdout)
    assert report["split_at"] == split.isoformat()
    assert report["train_events"] == report["test_events"] == 2
    target = report["targets"]["sale_opportunity_24h"]
    assert target["train"]["events"] == target["test"]["events"] == 2
    assert target["scores"]["event_mean"]["brier"] == 0.25
