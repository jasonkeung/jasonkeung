from __future__ import annotations

import io
import json
import math
import sqlite3
import subprocess
from dataclasses import replace
from statistics import NormalDist, stdev
import pytest
from trading_research.cli import main
from pathlib import Path

import duckdb

from trading_research.experiment_store import ExecutionRun, ExperimentStore
from trading_research.parquet_bridge import (
    inspect_parquet_summary,
    ParquetSource,
    stream_merged_normalized_parquet_to_ndjson,
    stream_pmdata_us_l2_parquet_to_ndjson,
    stream_kalshieye_l2_parquet_to_ndjson,
    stream_l2_deltas_parquet_to_ndjson,
    stream_trades_parquet_to_ndjson,
)
from trading_research.snapshots import (
    parse_kalshi_markets,
    parse_polymarket_intl_markets,
    parse_polymarket_us_markets,
)
from trading_research.stats import (
    clustered_t_stat,
    aggregate_event_clusters,
    GateAEvidence,
    GateBEvidence,
    evaluate_gate_b,
    sample_return_moments,
    deflated_sharpe_probability,
    evaluate_gate_a,
    newey_west_t_stat,
)


def test_duckdb_parquet_bridge_streams_normalized_events_for_replay(tmp_path: Path) -> None:
    trades_pq = tmp_path / "trades.parquet"
    deltas_pq = tmp_path / "deltas.parquet"

    con = duckdb.connect(":memory:")
    con.execute(
        f"""
        COPY (
            SELECT 'cpi-demo' AS market_symbol, 1800025200500::BIGINT AS exchange_ts_ms,
                   1800025200510::BIGINT AS recv_ts_ms, 'sell' AS aggressor_side,
                   0.49::DOUBLE AS price, 25.0::DOUBLE AS size
            UNION ALL
            SELECT 'other-mkt', 1800025200600::BIGINT, 1800025200610::BIGINT, 'buy', 0.51, 10.0
        ) TO '{trades_pq}' (FORMAT PARQUET)
        """
    )
    con.execute(
        f"""
        COPY (
            SELECT 'cpi-demo' AS market_symbol, 1800025200000::BIGINT AS exchange_ts_ms,
                   1800025200005::BIGINT AS recv_ts_ms, 1::BIGINT AS seq,
                   'bid' AS side, 0.49::DOUBLE AS price, 120.0::DOUBLE AS size
            UNION ALL
            SELECT 'cpi-demo', 1800025200000::BIGINT, 1800025200005::BIGINT, 2::BIGINT,
                   'ask', 0.51::DOUBLE, 120.0::DOUBLE
        ) TO '{deltas_pq}' (FORMAT PARQUET)
        """
    )
    con.close()

    summary = inspect_parquet_summary(str(trades_pq))
    assert summary.row_count == 2

    buf = io.StringIO()
    n_deltas = stream_l2_deltas_parquet_to_ndjson(
        str(deltas_pq),
        exchange="polymarket_us",
        market_id_prefix="polymarket_us",
        out_stream=buf,
        market_filter="cpi-demo",
    )
    n_trades = stream_trades_parquet_to_ndjson(
        str(trades_pq),
        exchange="polymarket_us",
        market_id_prefix="polymarket_us",
        out_stream=buf,
        market_filter="cpi-demo",
    )
    assert n_deltas.events_emitted == 2
    assert n_trades.events_emitted == 1

    lines = [json.loads(line) for line in buf.getvalue().strip().splitlines()]
    assert len(lines) == 3
    assert lines[0]["kind"] == "book_delta"
    assert lines[2]["kind"] == "trade"
    assert lines[2]["price_micros"] == 490_000


def test_public_snapshot_parsers() -> None:
    ts = "2026-12-29T07:00:00+00:00"
    pm_us = parse_polymarket_us_markets(
        {
            "markets": [
                {
                    "slug": "nfl-test",
                    "question": "Test?",
                    "bestBid": 0.49,
                    "bestAsk": 0.51,
                    "orderPriceMinTickSize": 0.001,
                }
            ]
        },
        ts,
    )
    assert pm_us[0].tick_size == 0.001
    assert pm_us[0].best_bid == 0.49

    kalshi = parse_kalshi_markets(
        {
            "markets": [
                {"ticker": "KXTEST", "title": "Kalshi Test", "yes_bid_dollars": "0.4800", "yes_ask_dollars": "0.5200"}
            ]
        },
        ts,
    )
    assert kalshi[0].best_bid == 0.48
    assert kalshi[0].best_ask == 0.52

    pm_intl = parse_polymarket_intl_markets(
        [{"slug": "intl-test", "question": "Intl?", "bestBid": 0.11, "bestAsk": 0.12, "orderPriceMinTickSize": 0.001}],
        ts,
    )
    assert pm_intl[0].best_ask == 0.12


def test_moments_and_dsr():
    m = sample_return_moments([0, 1, 2])
    assert (m.mean, m.std, m.sharpe, m.skewness) == (1, 1, 1, 0)
    assert m.kurtosis == pytest.approx(1.5)
    normal = NormalDist()
    gamma = 0.5772156649015329
    benchmark = (1 - gamma) * normal.inv_cdf(1 - 1 / 13) + gamma * normal.inv_cdf(1 - 1 / (13 * math.e))
    for scale in [0, 0.1, 0.4]:
        expected = normal.cdf((0.3 - scale * benchmark) * math.sqrt(39 / (1 - 0.2 * 0.3 + 3 * 0.3**2 / 4)))
        assert deflated_sharpe_probability(0.3, 40, 13, scale, 0.2, 4) == pytest.approx(expected, abs=1e-14)
    assert deflated_sharpe_probability(0.3, 40, 1, 999) == pytest.approx(normal.cdf(0.3 * math.sqrt(39 / 1.045)))


@pytest.mark.parametrize(
    "args", [(1, 2, 1, 1), (1, 3, 0, 1), (1, 3, 1, -1), (math.nan, 4, 2, 1), (1, 4, 2, math.inf), (1, 4, 2, 1, 2, 1)]
)
def test_invalid_dsr(args):
    with pytest.raises(ValueError):
        deflated_sharpe_probability(*args)


def test_event_aggregation_and_hac():
    clusters = aggregate_event_clusters([("a", 0.1), ("b", 0.5), ("a", 0.2)])
    assert clusters == pytest.approx({"a": 0.3, "b": 0.5})
    assert clustered_t_stat(list(clusters.values())) == pytest.approx(4)
    hac = newey_west_t_stat([1, 2, 3, 4], 1)
    assert (hac.n, hac.bandwidth) == (4, 1)
    assert hac.se == pytest.approx(math.sqrt(5 + 1.25) / 4)
    assert hac.t_stat == pytest.approx(2.5 / hac.se)
    assert newey_west_t_stat([1, 2, 3], 0).se == pytest.approx(math.sqrt(2) / 3)
    for lag in [-1, 3, 1.5, True]:
        with pytest.raises(ValueError):
            newey_west_t_stat([1, 2, 3], lag)
    for fn in [newey_west_t_stat, clustered_t_stat, sample_return_moments]:
        for values in [[1, 2, math.nan], [1, 2, math.inf], [1, 1, 1]]:
            with pytest.raises(ValueError):
                fn(values)


def test_gate_a():
    e = GateAEvidence(
        frozen_candidate_id="v1",
        chronological_split_verified=True,
        split_train_val_test_ratios=(0.5, 0.25, 0.25),
        holdout_access_count=1,
        unrebated_2027_fees_verified=True,
        conservative_net_pnl_usd=20,
        double_latency_net_pnl_usd=1,
        completed_episodes=200,
        event_observations=[(str(i), i + 1.0) for i in range(30)] * 2,
        period_returns=[-0.01, 0.02, 0.03, 0.04] * 20,
        comparable_trial_sharpes=[0.1, 0.2, 0.3],
        walk_forward_block_pnls=[1, 2, -1, 3],
        maker_spread_capture_usd_per_contract=0.02,
        adverse_selection_usd_per_contract=0.01,
        net_cost_usd_per_contract=0.005,
        queue_sensitivity_monotonic=True,
    )
    result = evaluate_gate_a(e)
    assert result.passed and result.independent_events == 30 and result.trial_count == 3
    assert result.sr_std == pytest.approx(stdev(e.comparable_trial_sharpes))
    assert result.net_markout == pytest.approx(0.005)
    for changes in [
        dict(frozen_candidate_id=" "),
        dict(holdout_access_count=0),
        dict(holdout_access_count=2),
        dict(chronological_split_verified=False),
        dict(split_train_val_test_ratios=(0.5, 0.3, 0.2)),
        dict(comparable_trial_sharpes=[]),
        dict(period_returns=[1] * 100),
        dict(event_observations=[("same", 1)] * 200),
        dict(completed_episodes=199),
        dict(walk_forward_block_pnls=[1] * 3),
        dict(unrebated_2027_fees_verified=False),
    ]:
        assert evaluate_gate_a(replace(e, **changes)).status == "INSUFFICIENT_EVIDENCE"
    for changes in [
        dict(conservative_net_pnl_usd=0),
        dict(double_latency_net_pnl_usd=-1),
        dict(queue_sensitivity_monotonic=False),
        dict(net_cost_usd_per_contract=0.01),
        dict(comparable_trial_sharpes=[-5, 5]),
        dict(walk_forward_block_pnls=[1, 1, -1, -1]),
    ]:
        assert evaluate_gate_a(replace(e, **changes)).status == "FAIL"


def test_gate_b():
    e = GateBEvidence(
        paper_days=21,
        regime_match=True,
        replay_fill_rate=0.5,
        paper_fill_rate=0.65,
        replay_markout_30s=-0.01,
        paper_markout_30s=-0.007,
        replay_expectancy=0,
        paper_expectancy=0.00009,
        critical_feed_incidents=0,
        accounting_incidents=0,
        max_drawdown_pct=14.99,
        risk_limit_breaches=0,
    )
    assert evaluate_gate_b(e).passed
    for key, value in dict(
        paper_days=20,
        regime_match=False,
        paper_fill_rate=0.651,
        paper_markout_30s=-0.006,
        paper_expectancy=0.00011,
        critical_feed_incidents=1,
        accounting_incidents=1,
        max_drawdown_pct=15,
        risk_limit_breaches=1,
    ).items():
        assert evaluate_gate_b(replace(e, **{key: value})).status == "FAIL"


def test_registry(tmp_path):
    db = tmp_path / "runs.sqlite"
    store = ExperimentStore(db)
    try:
        for family in ["a_%", "abc"]:
            store.create_family(family, "test family")
        a, b, c, d, other = [
            store.preregister_trial("abc" if i == 4 else "a_%", "maker", {"i": i}, "rev") for i in range(5)
        ]
        store.set_trial_status(c, "failed")
        store.set_trial_status(d, "abandoned")
        assert store.total_trial_count("a_%") == 4
        run = ExecutionRun(
            trial_id=a,
            dataset_slice="d",
            data_fingerprint="hash",
            split_kind="validation",
            queue_model="conservative",
            latency_ms=20,
            unrebated_2027_fees=True,
            net_pnl_usd=3,
            sharpe_per_period=0.2,
            max_drawdown_pct=2,
            fill_count=20,
            independent_events=10,
            mean_markout_30s=0.1,
        )
        store.record_run(run)
        store.record_run(replace(run, latency_ms=40, sharpe_per_period=0.9))
        store.record_run(replace(run, trial_id=b, sharpe_per_period=-0.1))
        store.record_run(replace(run, trial_id=other))
        assert store.comparable_trial_sharpes("a_%", "validation") == [0.2, -0.1]
        assert store.comparable_trial_sharpes("a_%", "train") == []
        with pytest.raises(ValueError):
            store.record_run(replace(run, split_kind="holdout"))
        with pytest.raises(ValueError):
            store.record_holdout_access(a, "d")
        access = store.record_holdout_access(a, "final")
        with pytest.raises(ValueError):
            store.record_run(replace(run, dataset_slice="final", split_kind="holdout", access_id=access))
        run = replace(run, dataset_slice="final", data_fingerprint="unseen")
        store.record_run(replace(run, split_kind="holdout", access_id=access))
        with pytest.raises(sqlite3.IntegrityError):
            store.record_run(replace(run, split_kind="holdout", trial_id=b, access_id=access))
        assert store.holdout_access_count(a) == 1
        for trial, label in ((a, "another"), (b, "final")):
            with pytest.raises(ValueError):
                store.record_holdout_access(trial, label)
        with pytest.raises(ValueError):
            store.record_run(replace(run, trial_id=b, dataset_slice="alias"))
        assert store.holdout_access_count(a) == 1 and store.holdout_access_count(b) == 0
        store.set_trial_status(a, "completed")
        with pytest.raises(ValueError):
            store.record_run(replace(run, trial_id=c))
    finally:
        store.close()
    with sqlite3.connect(db) as con:
        assert [x[0] for x in con.execute("SELECT status FROM candidate_trials ORDER BY trial_id")] == [
            "completed",
            "running",
            "failed",
            "abandoned",
            "running",
        ]


def parquet(tmp_path, query, name="sample"):
    path = str(tmp_path / f"{name}.parquet")
    with duckdb.connect() as con:
        con.execute(f"COPY ({query}) TO ? (FORMAT PARQUET)", [path])
    return path


def events(buf):
    return [json.loads(s) for s in buf.getvalue().splitlines()]


@pytest.mark.parametrize(
    "columns",
    [
        "1000999999 AS venue_ts_ns,1002000000 AS local_ts_ns,[[.45,2]] bids,[[.55,3]] asks",
        "make_timestamp_ns(1000999999) AS timestamp,make_timestamp_ns(1002000000) AS local_timestamp,[.45] bid_prices,[2] bid_sizes,[.55] offer_prices,[3] offer_sizes",
    ],
)
def test_pmdata(tmp_path, columns):
    uri = parquet(tmp_path, "SELECT 'm' market_slug," + columns)
    buf = io.StringIO()
    stats = stream_pmdata_us_l2_parquet_to_ndjson(uri, out_stream=buf)
    assert stats.rows_read == stats.events_emitted == 1
    assert events(buf) == [
        dict(
            kind="book_snapshot",
            market_id="polymarket_us:m",
            exchange="polymarket_us",
            exchange_ts_ms=1000,
            recv_ts_ms=1002,
            seq=None,
            bids=[dict(price_micros=450000, size_micros=2000000)],
            asks=[dict(price_micros=550000, size_micros=3000000)],
        )
    ]


def test_kalshieye(tmp_path):
    uri = parquet(
        tmp_path,
        """SELECT * FROM (VALUES
        ('x',NULL,1,10,true,'yes',.45,5),('x',NULL,1,10,true,'no',.42,7),
        ('x',2,3,11,false,'yes',.45,-2),('x',3,4,12,false,'no',.42,-3),
        ('y',4,5,13,false,'yes',.45,1),('x',5,6,14,false,'yes',.45,-3))
        t(ticker,exchange_ts_ms,recv_ts_ms,seq,is_snapshot,side,price,size)""",
    )
    buf = io.StringIO()
    stats = stream_kalshieye_l2_parquet_to_ndjson(uri, out_stream=buf)
    assert (stats.rows_read, stats.events_emitted, stats.venue_clock_from_receive) == (6, 5, 2)
    snapshot, *deltas = events(buf)
    assert snapshot["asks"] == [dict(price_micros=580000, size_micros=7000000)]
    assert [(r["side"], r["price_micros"], r["size_micros"]) for r in deltas] == [
        ("bid", 450000, 3000000),
        ("ask", 580000, 4000000),
        ("bid", 450000, 1000000),
        ("bid", 450000, 0),
    ]
    buf = io.StringIO()
    stream_kalshieye_l2_parquet_to_ndjson(uri, out_stream=buf, start_ts_ms=3)
    assert events(buf) == deltas[1:]


@pytest.mark.parametrize("recv", ["", "NULL AS recv_ts_ms,"])
def test_missing_clock_and_cli(tmp_path, capsys, recv):
    uri = parquet(
        tmp_path, f"SELECT 'x' market_symbol,100 exchange_ts_ms,{recv}'buy' aggressor_side,.5 price,2 AS size"
    )
    args = ["export-parquet", uri, "--kind", "trades", "--prefix", "k", "--exchange", "kalshi"]
    assert main(args) == 0
    out, err = capsys.readouterr()
    assert not out and json.loads(err)["rows_rejected"] == 1
    assert main(args + ["--allow-synthetic-recv-ts"]) == 0
    out, err = capsys.readouterr()
    assert json.loads(out)["recv_ts_ms"] == 100 and json.loads(err)["clock_synthesized"] == 1


def test_merged_order(tmp_path):
    sources = []
    for i, values in enumerate(["(2,4,2,4),(2,4,2,5),(2,5,1,7)", "(2,4,1,3),(1,3,9,1),(2,4,2,6),(2,3,9,2)"]):
        uri = parquet(
            tmp_path,
            f"""SELECT 'x' market_symbol,'bid' side,.5 price,* FROM (VALUES {values})
            t(exchange_ts_ms,recv_ts_ms,seq,size)""",
            str(i),
        )
        sources.append(ParquetSource(uri, "l2_deltas", "kalshi", str(i)))
    for _ in range(2):
        buf = io.StringIO()
        stats = stream_merged_normalized_parquet_to_ndjson(sources, buf)
        assert stats.events_emitted == stats.rows_read == 7
        assert [r["size_micros"] for r in events(buf)] == [i * 1000000 for i in range(1, 8)]


def test_kalshi_missing_update_invalidates_depth_until_next_snapshot(tmp_path):
    uri = parquet(
        tmp_path,
        """SELECT * FROM (VALUES
        ('m',1,2,1,true,'yes',.4,5),('m',2,NULL,2,false,'yes',.4,-1),
        ('m',3,4,3,false,'yes',.4,-2),('m',4,5,4,true,'no',.3,7),
        ('m',5,6,5,false,'yes',.4,1))
        t(ticker,exchange_ts_ms,recv_ts_ms,seq,is_snapshot,side,price,size)""",
    )
    buf = io.StringIO()
    stats = stream_kalshieye_l2_parquet_to_ndjson(uri, out_stream=buf)
    assert stats.rejected_count == 2
    assert [r["seq"] for r in events(buf)] == [1, 4, 5]
    assert events(buf)[-1]["size_micros"] == 1000000
    buf = io.StringIO()
    stats = stream_kalshieye_l2_parquet_to_ndjson(uri, out_stream=buf, allow_synthetic_recv_ts=True)
    assert stats.clock_synthesized == 1 and stats.events_emitted == 5
    assert events(buf)[2]["size_micros"] == 2000000


def test_reject_whole_pmdata_snapshot_on_mismatched_arrays(tmp_path):
    uri = parquet(
        tmp_path,
        """SELECT 'm' market_slug,1 exchange_ts_ms,2 recv_ts_ms,
        [.45,.44] bid_prices,[1] bid_sizes,[.55] offer_prices,[3] offer_sizes""",
    )
    buf = io.StringIO()
    stats = stream_pmdata_us_l2_parquet_to_ndjson(uri, out_stream=buf)
    assert stats.rows_rejected == 1 and not buf.getvalue()


def test_duckdb_parquet_streams_replay_through_rust_engine(tmp_path):
    pm_uri = parquet(
        tmp_path,
        """SELECT 'cpi-demo' market_slug, 1800025200000::BIGINT exchange_ts_ms,
        1800025200010::BIGINT recv_ts_ms, [.49] bid_prices, [120.0] bid_sizes,
        [.51] offer_prices, [120.0] offer_sizes""",
        "pm",
    )
    kalshi_uri = parquet(
        tmp_path,
        """SELECT * FROM (VALUES
        ('KXCPI-DEMO', 1800025200000::BIGINT, 1800025200005::BIGINT, 1::BIGINT, true, 'yes', .53, 200.0),
        ('KXCPI-DEMO', 1800025200000::BIGINT, 1800025200005::BIGINT, 1::BIGINT, true, 'no', .45, 200.0))
        t(ticker, exchange_ts_ms, recv_ts_ms, seq, is_snapshot, side, price, size)""",
        "kalshi",
    )
    buf = io.StringIO()
    stream_kalshieye_l2_parquet_to_ndjson(kalshi_uri, out_stream=buf)
    stream_pmdata_us_l2_parquet_to_ndjson(pm_uri, out_stream=buf)
    engine_manifest = Path(__file__).resolve().parents[2] / "engine" / "Cargo.toml"
    proc = subprocess.run(
        ["cargo", "run", "--quiet", "--manifest-path", str(engine_manifest), "--", "replay-ndjson", "-"],
        input=buf.getvalue(),
        text=True,
        capture_output=True,
        check=True,
    )
    replay_output = json.loads(proc.stdout)
    assert replay_output["processed_events"] == 2
    assert len(replay_output["reports"]) == 4
