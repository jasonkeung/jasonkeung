from contextlib import closing
from datetime import UTC, datetime, timedelta

from trading_research.tickets import service, store


def test_private_match_and_receipt(monkeypatch, tmp_path):
    monkeypatch.setattr(store, "ROOT", tmp_path / "private")
    now = datetime(2030, 1, 1, 3, tzinfo=UTC)
    with closing(store.open_run("pilot", "live", None)) as db:

        def add(key):
            db.execute(
                "INSERT INTO events VALUES (?,?,?,?,?,NULL)",
                (key, now.isoformat(), (now + timedelta(days=4)).isoformat(), "Test Band Live", "Example"),
            )

        add("a")
        item = dict(
            artist="Test Band",
            venue="Example",
            date="2030-01-04",
            tag="sellout",
            published=now.isoformat(),
            source="https://example.org/news",
        )
        invalid = [
            None,
            {},
            item | {"source": "file:///tmp/test"},
            item | {"artist": "Ban"},
            item | {"date": "2030-01-05"},
            item | {"published": (now + timedelta(hours=1)).isoformat()},
        ]
        assert service.ingest(db, invalid, now) == 0
        assert service.ingest(db, [item, item], now) == 1
        assert store.confirmed(db, "a", now)
        assert not store.confirmed(db, "a", now - timedelta(seconds=1))
        add("b")
        assert service.ingest(db, [item | {"source": "https://example.org/other"}], now) == 0


def test_heartbeat(monkeypatch, tmp_path):
    monkeypatch.setattr(store, "ROOT", tmp_path / "private")
    now = datetime(2030, 1, 1, tzinfo=UTC)
    monkeypatch.setattr(service.runner, "clock", lambda: now)
    with closing(store.open_run(service.RUN, "live", None)) as db:
        db.execute("INSERT INTO health VALUES (?,1,0,0)", (now.isoformat(),))
        db.commit()
        assert not service.healthy()
        db.execute("INSERT INTO health VALUES (?,0,0,1)", (now.isoformat(),))
        db.commit()
        assert service.healthy()
        now += timedelta(minutes=31)
        assert not service.healthy()


def test_service_restores_legacy_run_and_labels_stress(monkeypatch, tmp_path, capsys):
    import json
    import sqlite3

    import pytest

    from trading_research.tickets.engine import Book, Costs, Frame, Rules

    monkeypatch.setattr(store, "ROOT", tmp_path / "private")
    at = datetime(2030, 1, 1, tzinfo=UTC)
    costs = Costs(500, 25, 500, 25)
    original = json.dumps({"costs": vars(costs), "rules": vars(Rules())}, sort_keys=True)
    with closing(sqlite3.connect(store.location(service.RUN))) as db, db:
        db.executescript(store.SCHEMA)
        db.execute("INSERT INTO config VALUES ('live', ?, 1)", (original,))
        for minute in (0, 15):
            now = at + timedelta(minutes=minute)
            book = Book("example", now, 9000, 2, 10000, 1)
            store.record(db, Frame(now, "synthetic", at + timedelta(hours=90), (book,)))

    def poll(db, engine, pages, limit):
        assert db.execute("SELECT settings, version FROM config").fetchone() == (original, 1)
        assert not db.execute("SELECT * FROM journal").fetchall()
        assert engine.reports()["clock"]["cash"] == 100000 - costs.buy(10000)
        db.execute("INSERT INTO health VALUES (?,0,0,1)", (at.isoformat(),))

    def stop(_):
        raise StopIteration

    monkeypatch.setattr(service.runner, "poll", poll)
    monkeypatch.setattr(service, "refresh", lambda _: 0)
    monkeypatch.setattr(service.experiments, "schedule", lambda *_: None)
    monkeypatch.setattr(service.time, "sleep", stop)
    with pytest.raises(StopIteration):
        service.serve()
    status = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert status["fee_model"] == "book-price-stress-v1"


def test_public_metrics_only(tmp_path):
    import json
    from trading_research.tickets.engine import Engine, Costs

    engine = Engine(Costs(500, 25, 500, 25))
    service.publish(engine, "2030-01-01T00:00:00Z", 0, 3, tmp_path)
    data = json.loads((tmp_path / "tickets.json").read_text())
    assert set(data) == {"active_ids", "source", "as_of_ms", "strategies", "usable_books", "failures"}
    assert {row["strategy_id"] for row in data["strategies"]} == {"ticket-pressure", "ticket-confirmed"}
    assert not {"ticket-cash", "ticket-clock"}.intersection(data["active_ids"])
    for row in data["strategies"]:
        assert row["final_equity_usd"] == 1000
        assert set(row) == {
            "diagnostics",
            "strategy_id",
            "final_equity_usd",
            "net_pnl_usd",
            "fees_paid_usd",
            "return_on_capital_pct",
            "max_drawdown_usd",
            "fill_count",
            "bought",
            "sold",
            "expired",
            "inventory",
            "realized_usd",
        }


def test_deployment_waits_for_exclusive_writer(monkeypatch, tmp_path):
    import fcntl
    import pytest

    monkeypatch.setattr(store, "ROOT", tmp_path / "private")

    class Waiting(Exception):
        pass

    def acquire(lock, flags):
        assert lock.name.endswith(".lock")
        assert flags == fcntl.LOCK_EX
        raise Waiting

    monkeypatch.setattr(fcntl, "flock", acquire)
    with pytest.raises(Waiting):
        service.serve()
    assert not store.location(service.RUN).exists()


def test_activity_uses_strategy_frame_pnl_and_redacts_ticket(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "ROOT", tmp_path / "private")
    at = "2030-01-01T00:00:00+00:00"
    with closing(store.open_run("pilot", "live", None)) as db:
        db.execute(
            "INSERT INTO journal VALUES (?,?,?,?,?,?,?,?)",
            (at, "clock", "private-event", "private-tier", "buy", 10200, 521, "clock"),
        )
        for strategy, pnl in [("clock", -123), ("cash", 0)]:
            db.execute("INSERT INTO performance VALUES (?,?,?,?)", (at, "", strategy, '{"pnl":%d}' % pnl))
        result = service.activity(db, "clock")
        assert result["activity"] == [dict(at=1893456000000, action="buy", reason="clock", fee=5.21, pnl=-1.23, side="buy", price_usd=102, quantity=1)]
        assert result["history"] == [[1893456000000, -1.23]]
        assert service.activity(db, "cash")["activity"] == []


def test_closed_ticket_pnl_includes_entry_and_exit_costs(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "ROOT", tmp_path / "private")
    with closing(store.open_run("pilot", "live", None)) as db:
        for i, (event, action, price, fee) in enumerate(
            [("a", "buy", 10000, 525), ("b", "buy", 5000, 275), ("a", "sell", 12000, 625), ("b", "expire", 0, 0)]
        ):
            at = f"2030-01-0{i + 1}T00:00:00+00:00"
            db.execute(
                "INSERT INTO journal VALUES (?,?,?,?,?,?,?,?)",
                (at, "clock", event, "tier", action, price, fee, "clock"),
            )
            db.execute("INSERT INTO performance VALUES (?,?,?,?)", (at, event, "clock", '{"pnl":0}'))
        db.execute("INSERT INTO events VALUES (?,?,?,?,?,?)", ("a", at, at, "Public show", "venue", None))
        rows = service.activity(db, "clock")["activity"]
        assert rows[1]["instrument"] == "Public show"
        assert rows[1]["price_usd"] == 120 and rows[1]["side"] == "sell" and rows[1]["quantity"] == 1
        assert "price_usd" not in rows[0]
        assert rows[0]["trade_pnl"] == -52.75
        assert rows[1]["trade_pnl"] == 8.50
