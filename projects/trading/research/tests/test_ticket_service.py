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
