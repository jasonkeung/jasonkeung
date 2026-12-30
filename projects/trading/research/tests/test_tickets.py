"""Synthetic only. Do not copy Tickr responses or private profiles into tests."""

import gzip
import io
import json
import sqlite3
import sys
from contextlib import closing
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from trading_research.cli import main
from trading_research.tickets import feed, runner, store
from trading_research.tickets.engine import Book, Costs, Engine, Frame, HOUR, Rules

BASE = datetime(2025, 1, 1, tzinfo=UTC)
START = BASE + 90 * HOUR
FEES = Costs(500, 25, 500, 25)
ASSUME = ["--assume-costs", "500", "25", "500", "25", "--assume-single-transferable"]


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "ROOT", tmp_path / "private")
    monkeypatch.setattr(feed, "_fetch_json", lambda *_: pytest.fail("unexpected network"))


def frame(hour=0, event="a", tier="ga", bid=9000, ask=10000, qty=2, signal=False, *, observed=None, start=START):
    at = BASE + hour * HOUR
    books = (Book(tier, observed or at, bid, 4, ask, qty),) if tier else ()
    return Frame(at, event, start, books, signal)


def raw(at=BASE, **changes):
    return (
        dict(
            ticket_type="ga",
            captured_at=at.isoformat(),
            observed_until=at.isoformat(),
            bid=[dict(price="90.00", qty=3)],
            ask=[dict(price=100.0, qty=2)],
        )
        | changes
    )


def read(name, sql):
    with closing(sqlite3.connect(store.location(name))) as db:
        return db.execute(sql).fetchall()


def test_fee_rounding_delayed_round_trip_and_payout():
    assert FEES.buy(10001) == 10527
    assert FEES.sell(10001) == 9475
    engine = Engine(FEES)
    engine.step(frame())
    engine.step(frame(0.02))
    engine.step(frame(0.25, observed=BASE + timedelta(minutes=2)))
    assert engine.reports()["clock"]["pending"] == 1
    assert engine.reports()["clock"]["bought"] == 0
    engine.step(frame(0.5, ask=9900))
    assert engine.reports()["clock"]["cash"] == 100000 - 10420
    engine.step(frame(24, bid=13000, ask=14000))
    assert not engine.journal
    engine.step(frame(25, bid=13000, ask=14000))
    engine.step(frame(25.5, bid=12900, ask=14000))
    assert engine.journal[0][3] == "cancel_sell"
    engine.step(frame(26, bid=13000, ask=14000))
    engine.step(frame(26.5, bid=13100, ask=14000))
    result = engine.reports()["clock"]
    assert result["held"] == 12420
    assert result["fees"] == 520 + 680
    assert result["realized"] == result["pnl"] == 2000
    assert result["inventory"] == 0
    engine.advance(START + 72 * HOUR)
    assert engine.reports()["clock"]["cash"] == 102000
    assert engine.reports()["cash"]["pnl"] == 0


@pytest.mark.parametrize(
    "later",
    [
        frame(0.5, tier=None),
        frame(0.5, tier="vip"),
        frame(0.5, event="b"),
        frame(0.5, ask=10001),
        frame(0.5, observed=BASE),
        frame(0.5, observed=BASE + HOUR),
        frame(0.5, observed=BASE - HOUR),
        frame(0.5, start=START + HOUR),
        frame(0.5, qty=0),
        frame(0.5, bid=10000),
        frame(1 + 1 / 3600),
    ],
)
def test_no_phantom_fill(later):
    engine = Engine(FEES)
    engine.step(frame())
    engine.step(later)
    assert engine.reports()["clock"]["bought"] == 0


def test_disappearing_inventory_expires_even_without_further_event_books():
    engine = Engine(FEES)
    engine.step(frame())
    engine.step(frame(0.5))
    engine.step(frame(67))
    assert engine.journal[0][-1] == "deadline"
    engine.step(frame(67.5, tier=None))
    assert engine.reports()["clock"]["mark"] == 0
    engine.step(frame(68, tier="vip", bid=20000, ask=21000))
    engine.advance(START)
    report = engine.reports()["clock"]
    assert report["expired"] == 1 and report["sold"] == 0
    assert report["realized"] == report["pnl"] == -10525
    with pytest.raises(ValueError):
        engine.step(frame())


def test_independent_signal_and_depth_strategies():
    for confirmed in (False, True):
        engine = Engine(FEES)
        engine.step(frame(qty=4))
        engine.step(frame(0.5, bid=9500, signal=confirmed))
        engine.step(frame(1, bid=9500, signal=confirmed))
        reports = engine.reports()
        assert reports["pressure"]["bought"] == reports["clock"]["bought"] == 1
        assert reports["confirmed"]["bought"] == int(confirmed)
        assert reports["cash"]["bought"] == 0


def test_reservations_age_and_opt_in():
    engine = Engine(FEES)
    for i in range(12):
        engine.step(frame(event=str(i)))
    assert engine.reports()["clock"]["pending"] == 9
    for i in range(12):
        engine.step(frame(0.5, event=str(i)))
    assert engine.reports()["clock"]["cash"] == 5275
    engine.advance(BASE + 2 * HOUR)
    assert engine.reports()["clock"]["mark"] == 0
    disabled = Engine(None)
    disabled.step(frame())
    disabled.step(frame(0.5))
    assert all(not p.bought and not p.orders for p in disabled.portfolios)


def test_normalization_side_price_depth_and_duplicate_tier():
    row = raw(ask=[dict(price="101", qty=5), dict(price=99.99, qty=2), dict(price="99.99", qty=1)])
    assert feed.normalize([row], BASE, live=True) == (Book("ga", BASE, 9000, 3, 9999, 3),)
    for invalid in [
        [],
        [row, row],
        [raw(ticket_type="Unknown")],
        [raw(bid=[])],
        *[[raw(ask=[dict(price=100, qty=q)])] for q in (0, -1, 1.5, True)],
        *[[raw(ask=[dict(price=p, qty=1)])] for p in ("100.001", "NaN", 0, "90", "89.99")],
    ]:
        assert not feed.normalize(invalid, BASE, live=True)
    future = raw(observed_until=START.isoformat())
    assert not feed.normalize([future], BASE, live=True)
    assert feed.normalize([future], BASE, live=False)[0].observed == BASE
    with pytest.raises(ValueError):
        feed.instant("2025-01-01")


def test_synthetic_demo_uses_no_private_files(capsys):
    assert main(["tickets", "demo"]) == 0
    result = json.loads(capsys.readouterr().out)["synthetic_cents"]
    assert result["pressure"]["sold"] == 1 and result["clock"]["fees"] > 0
    assert not store.ROOT.exists()


def test_live_restart_signal_and_identical_offline_replay(monkeypatch, capsys):
    at = BASE

    def request(endpoint, **params):
        if endpoint == "events_by_city":
            assert params["city"] == "New York"
            return {
                "events": [
                    dict(
                        event_uqid="a",
                        event_date=START.isoformat(),
                        city="New York",
                        location="dummy",
                        event_title="test-only",
                    )
                ],
                "has_more": False,
            }
        assert endpoint == "orderbook" and params == {"event_uqid": "a"}
        return dict(event_uqid="a", books=[raw(at)])

    monkeypatch.setattr(feed, "get", request)
    monkeypatch.setattr(runner, "clock", lambda: at)
    assert main(["tickets", "live", "sample", *ASSUME]) == 0
    at += HOUR / 4
    signal = dict(event="a", kind="social", published=BASE.isoformat(), score=1, source="https://example.org/post")
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(signal)))
    assert main(["tickets", "signal", "sample"]) == 0
    with closing(sqlite3.connect(store.location("sample"))) as db:
        assert not store.confirmed(db, "a", BASE)
        assert store.confirmed(db, "a", at)
        assert not store.confirmed(db, "a", BASE + 25 * HOUR)
        store.add_signal(db, signal | dict(kind="weather", score=-1), at)
        assert not store.confirmed(db, "a", at)
        for changes in [
            dict(published=START.isoformat()),
            dict(source="http://example.org"),
            dict(event="wrong"),
            dict(score=True),
            dict(kind="private"),
        ]:
            with pytest.raises(ValueError):
                store.add_signal(db, signal | changes, at)
    at += HOUR / 4
    assert main(["tickets", "live", "sample", *ASSUME]) == 0
    assert main(["tickets", "live", "sample"]) == 1
    assert read("sample", "SELECT count(*) FROM research_queue") == [(1,)]
    assert read("sample", "SELECT action FROM journal") == []
    assert read("sample", "SELECT COUNT(*) FROM frames WHERE json_extract(payload, '$.clock_retired')") == [(2,)]
    monkeypatch.setattr(feed, "get", lambda *_: pytest.fail("network on replay"))
    assert main(["tickets", "replay", "sample", "copy", *ASSUME]) == 0
    for table in ("frames", "journal", "performance", "signals"):
        assert read("sample", f"SELECT * FROM {table}") == read("copy", f"SELECT * FROM {table}")
    assert "test-only" not in str(capsys.readouterr())
    assert store.location("sample").stat().st_mode & 0o077 == 0


def test_local_archive_ignores_final_observation_and_legacy_rows(tmp_path):
    payload = dict(
        format="tickr-ticket-event-archive",
        schema_version=1,
        event_uqid="a",
        event_date=START.isoformat(),
        row_counts={"orderbook_snapshots": 2},
        tables=dict(
            tickets_events=[dict(crowdvolt_id="a", city="New York", date=START.isoformat())],
            tickets_listings=[{"not": "usable"}],
            orderbook_snapshots=[
                raw(t, event_uqid="a", observed_until=START.isoformat()) for t in (BASE + HOUR / 2, BASE)
            ],
        ),
    )
    with gzip.open(tmp_path / "fake.json.gz", "wt") as dest:
        json.dump(payload, dest)
    assert main(["tickets", "archive", str(tmp_path), "arch", *ASSUME]) == 0
    assert read("arch", "SELECT action FROM journal") == [("submit_buy",), ("buy",), ("expire",)]
    assert read("arch", "SELECT count(*) FROM frames") == [(3,)]


def test_private_profiles_validate_and_change_execution(tmp_path):
    path = store.location("profile").with_suffix(".json")
    path.touch(mode=0o600)
    config = dict(rules=dict(max_cost_cents=5000), costs=vars(FEES), assume_single_transferable=True)
    path.write_text(json.dumps(config))
    engine = Engine(*store.profile("profile"))
    engine.step(frame())
    assert not engine.journal
    for changes in [
        dict(rules={"typo": 1}),
        dict(rules={"bid_rise_pct": True}),
        dict(rules={"delay_minutes": 60}),
        dict(costs={}),
        dict(costs=vars(FEES) | dict(sell_bps=-1)),
        dict(assume_single_transferable=1),
        dict(unknown=0),
    ]:
        path.write_text(json.dumps(config | changes))
        with pytest.raises((TypeError, ValueError)):
            store.profile("profile")
    with pytest.raises(ValueError):
        Rules(entry_min_hours=30)
    with pytest.raises(ValueError):
        store.location("../oops")
    (tmp_path / ".git").mkdir()
    with pytest.raises(ValueError):
        store.location("oops")


def test_discovery_outage_cancels_orders_and_preserves_input_order(monkeypatch, capsys):
    with closing(store.open_run("failure", "live", FEES)) as db:
        engine = Engine(FEES)
        first = frame()
        with db:
            store.record(db, first)
            store.apply(db, engine, first)

        def unavailable(*_):
            raise OSError("sensitive source details")

        monkeypatch.setattr(feed, "discover", unavailable)
        monkeypatch.setattr(runner, "clock", lambda: BASE + HOUR / 2)
        assert not runner.poll(db, engine, 1, 1)
        assert not engine.reports()["clock"]["pending"]
        assert db.execute("SELECT failed_requests FROM health").fetchone() == (1,)
        assert "sensitive" not in str(capsys.readouterr())


def test_repeated_observation_cannot_resurrect_a_missing_book():
    engine = Engine(FEES)
    engine.step(frame())
    engine.step(frame(0.1, tier=None))
    engine.step(frame(0.2, observed=BASE))
    assert not engine.reports()["clock"]["pending"]
    engine.step(frame(0.5))
    assert not engine.reports()["clock"]["bought"]


def test_private_profile_cli_and_fee_gate(monkeypatch, capsys):
    path = store.location("example").with_suffix(".json")
    path.touch(mode=0o600)
    path.write_text(json.dumps(dict(costs=vars(FEES), assume_single_transferable=True)))
    monkeypatch.setattr(feed, "discover", lambda _: [("a", START, "hidden", "hidden")])
    monkeypatch.setattr(feed, "fetch_books", lambda _: [raw()])
    monkeypatch.setattr(runner, "clock", lambda: BASE)
    assert main(["tickets", "live", "out", "--profile", "example"]) == 0
    assert read("out", "SELECT action FROM journal") == []
    assert json.loads(read("out", "SELECT settings FROM config")[0][0])["costs"] == vars(FEES)
    path.write_text('{"rules":{"secret_parameter":300000}}')
    assert main(["tickets", "live", "out", "--profile", "example"]) == 1
    assert "secret_parameter" not in str(capsys.readouterr())
    with pytest.raises(SystemExit):
        main(["tickets", "live", "other", *ASSUME[:-1]])
    assert not store.location("other").exists()


def test_legacy_stress_restore_and_same_settings_replay(capsys):
    rules = Rules(transfer_hours=12)
    legacy = json.dumps({"costs": vars(FEES), "rules": vars(rules)}, sort_keys=True)
    with closing(sqlite3.connect(store.location("legacy"))) as db, db:
        db.executescript(store.SCHEMA)
        db.execute("INSERT INTO config VALUES ('live', ?, 1)", (legacy,))
        engine = Engine(FEES, rules)
        for f in (frame(), frame(0.5), frame(13, bid=13500, ask=14000), frame(13.5, bid=13500, ask=14000)):
            store.record(db, f)
            store.apply(db, engine, f)
        assert engine.reports()["clock"]["sold"] == 1

    with closing(store.open_run("legacy", "live", FEES, rules)) as db:
        restored = Engine(FEES, rules)
        store.replay(db, restored, write=False)
        assert restored.reports() == engine.reports()
    with pytest.raises(ValueError):
        store.open_run("legacy", "live", Costs(0, 0, 0, 0), rules)
    assert main(["tickets", "replay", "legacy", "copy", "--same-settings"]) == 0
    assert "book-price-stress-v1" in capsys.readouterr().err
    assert read("legacy", "SELECT * FROM config") == [("live", legacy, 1)]
    for table in ("frames", "journal", "performance"):
        assert read("copy", f"SELECT * FROM {table}") == read("legacy", f"SELECT * FROM {table}")
    ((raw_config, version),) = read("copy", "SELECT settings, version FROM config")
    assert version == 2
    assert json.loads(raw_config) == json.loads(legacy) | {
        "fee_model": "book-price-stress-v1",
        "ask_basis": "unknown",
        "bid_basis": "unknown",
    }
    with pytest.raises(SystemExit):
        main(["tickets", "replay", "legacy", "conflict", "--same-settings", *ASSUME])
    assert not store.location("conflict").exists()


@pytest.mark.parametrize("change", [{"fee_model": "other"}, {"ask_basis": "all-in"}, {"bid_basis": "net"}])
def test_unknown_fee_model_or_basis_cannot_restore_or_replay(change):
    with closing(store.open_run("source", "live", FEES)) as db, db:
        store.record(db, frame())
        (raw_config,) = db.execute("SELECT settings FROM config").fetchone()
        db.execute("UPDATE config SET settings=?", (json.dumps(json.loads(raw_config) | change, sort_keys=True),))
    with pytest.raises(ValueError):
        store.open_run("source", "live", FEES)
    assert main(["tickets", "replay", "source", "copy", *ASSUME]) == 1
    assert not store.location("copy").exists()


def test_unverified_metadata_cannot_activate_trading_or_reprice_book():
    rows = [raw(event_price="120.00", seller_total="0.50", metadata_at=START.isoformat())]
    books = feed.normalize(rows, BASE, live=True)
    assert books == feed.normalize([raw()], BASE, live=True)
    with closing(store.open_run("observed", "live", None)) as db, db:
        store.record(db, Frame(BASE, "a", START, books))
        store.record(db, frame(0.5))
    assert main(["tickets", "replay", "observed", "copy", "--same-settings"]) == 0
    assert read("copy", "SELECT * FROM journal") == []
    assert json.loads(read("copy", "SELECT settings FROM config")[0][0])["fee_model"] == "observation-only"


def test_sweep_chronological_cutoff_pagination_and_private_source():
    from trading_research.tickets.experiments import run

    with closing(store.open_run("sample", "live", FEES)) as db, db:
        for i in range(501):
            store.record(db, replace(frame(0, event=str(i)), clock_retired=True))
        store.record(db, frame(0.5, event="0"))
        store.record(db, frame(1, event="future"))
    result = run("sample", BASE, BASE + HOUR / 2)
    assert result == run("sample", BASE, BASE + HOUR / 2)
    assert result["frames"] == 502 and result["events"] == 501
    assert result["scenarios"]["base"]["reports"]["clock"]["bought"] == 1
    assert result["scenarios"]["later_entry"]["reports"]["clock"]["bought"] == 0
    with closing(store.open_run("sample", "live", FEES)) as db:
        assert db.execute("SELECT COUNT(*) FROM journal").fetchone()[0] == 0


def test_clock_retirement_cancels_buys_and_preserves_exits():
    pending = Engine(FEES)
    pending.step(frame())
    pending.step(replace(frame(0.5), clock_retired=True))
    assert pending.journal[0][3:] == ("cancel_buy", 10000, 0, "retired")
    pending.step(replace(frame(1), clock_retired=True))
    assert not pending.reports()["clock"]["pending"]

    held = Engine(FEES)
    held.step(frame())
    held.step(frame(0.5))
    for hour in (25, 25.5):
        held.step(replace(frame(hour, bid=13000, ask=14000), clock_retired=True))
    assert held.reports()["clock"]["sold"] == 1


def test_forward_strategy_never_backfills_and_replays_its_retirement(monkeypatch):
    from trading_research.tickets import engine as module

    monkeypatch.setitem(module.SIGNALS, "depth-v2", lambda *_: True)
    monkeypatch.setattr(module, "STRATEGIES", (*module.STRATEGIES, "depth-v2"))
    engine = Engine(FEES)
    with closing(store.open_run("pilot", "live", FEES)) as db, db:
        for f in (frame(), frame(0.5), replace(frame(1), active=("depth-v2",)), frame(1.5)):
            store.record(db, f)
            store.apply(db, engine, f)
        restored = Engine(FEES)
        store.replay(db, restored, write=False)
        assert restored.reports() == engine.reports()
        assert list(db.execute("SELECT action FROM journal WHERE strategy='depth-v2'")) == [
            ("submit_buy",), ("cancel_buy",)
        ]


def test_private_metrics_are_filtered_and_converted_to_dollars():
    from trading_research.tickets import experiments

    with closing(store.open_run("pilot", "live", FEES)) as db, db:
        store.record(db, frame(event="private"))
        store.record(db, frame(0.5, event="private"))
    result = experiments.run("pilot", BASE, BASE + HOUR)
    directory = store.location("pilot").parent / "experiments"
    directory.mkdir()
    (directory / "pilot-1.json").write_text(json.dumps(result))
    summary, = experiments.summaries("pilot")
    assert summary["scenarios"]["base"]["ticket-clock"]["fees_usd"] == 5.25
    assert not any(key in json.dumps(summary) for key in ("private", "rules", "costs", "sha256"))
    assert "cash" not in summary["scenarios"]["base"]["ticket-clock"]


def test_audit_separates_unfilled_stress_from_losses_and_rejects_future_books():
    from dataclasses import asdict
    from trading_research.tickets.experiments import evaluate, audit

    base = dict(pnl_usd=10, sold=2, inventory=1)
    results = audit({
        "base": {"ticket-pressure": base},
        "higher_cost": {"ticket-pressure": dict(base, pnl_usd=-4)},
        "param_plus": {"ticket-pressure": dict(base, sold=0)},
    })
    assert results["ticket-pressure"] == [
        "sparse_closes", "open_inventory", "param_minus_inconclusive",
        "param_plus_inconclusive", "higher_cost_reversal", "slower_transfer_inconclusive",
    ]
    with pytest.raises(ValueError, match="future observation"):
        evaluate([json.dumps(asdict(frame(observed=BASE + HOUR)), default=datetime.isoformat)], FEES)


def test_entry_diagnostics_count_only_fresh_distinct_observations():
    engine = Engine(FEES)
    engine.step(frame(qty=4))
    engine.step(frame(qty=4))
    assert engine.diagnostics("pressure")["paired"] == 0
    engine.step(frame(0.25, bid=9500, qty=2))
    assert engine.diagnostics("pressure")["covered"] == 1
    assert engine.diagnostics("confirmed")["confirmed"] == 0
    engine.advance(BASE + HOUR)
    assert engine.diagnostics("pressure")["fresh"] == 0


def test_hour_window_quantity_only_fills_and_stale_marks():
    engine = Engine(FEES)
    engine.step(frame(qty=2))
    engine.step(frame(1, qty=1))
    assert engine.reports()["clock"]["bought"] == 1
    engine.advance(BASE + 1.75 * HOUR)
    assert engine.reports()["clock"]["pnl"] == -FEES.buy(10000)
    sell = frame(25, bid=13000, ask=14000)
    engine.step(sell)
    later = frame(26, bid=13000, ask=14000)
    engine.step(replace(later, books=(replace(later.books[0], bid_qty=1),)))
    assert engine.reports()["clock"]["sold"] == 1


def test_recorded_order_window_survives_restart():
    from dataclasses import asdict

    for legacy in (True, False):
        data = asdict(frame())
        if legacy:
            del data["order_minutes"]
        engine = Engine(FEES)
        engine.step(store.unpack(json.dumps(data, default=datetime.isoformat)))
        engine.step(frame(0.75))
        assert engine.reports()["clock"]["bought"] == int(not legacy)
