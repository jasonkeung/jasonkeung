import os
from contextlib import nullcontext
from pathlib import Path
from uuid import UUID

import jwt
import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

from main import app
from media import auth as media_auth

OWNER_ID = UUID("bc40f0de-a1db-44c1-a6c1-3bd09e0837bb")
OTHER_ID = UUID("11111111-2222-3333-4444-555555555555")


@pytest.fixture
def analytics_client(monkeypatch):
    database_url = os.getenv("MEDIA_TEST_DATABASE_URL")
    if not database_url:
        if os.getenv("CI") == "true":
            pytest.fail("Media CI must provide MEDIA_TEST_DATABASE_URL for analytics coverage")
        pytest.skip("Set MEDIA_TEST_DATABASE_URL to a disposable PostgreSQL database")
    monkeypatch.setenv("MEDIA_OWNER_ID", str(OWNER_ID))

    def fake_verify(token: str) -> UUID:
        if token == "owner-token":
            return OWNER_ID
        if token == "other-token":
            return OTHER_ID
        raise media_auth.AuthVerificationError("Invalid token")

    monkeypatch.setattr(media_auth, "verify_supabase_token", fake_verify)
    migration = Path(__file__).resolve().parents[1] / "migrations" / "0089_analytics_events.sql"
    with psycopg.connect(database_url, row_factory=dict_row) as conn, conn.transaction(force_rollback=True):
        conn.execute(migration.read_text())
        assert conn.execute("SELECT 1 FROM public.analytics_events LIMIT 1").fetchone() is None, (
            "Analytics tests require a disposable database with no existing analytics events"
        )

        class TestPool:
            def connection(self):
                return nullcontext(conn)

        monkeypatch.setattr(app.state, "db_pool", TestPool(), raising=False)
        yield TestClient(app)


def test_track_pageview_and_admin_queries(analytics_client):
    client = analytics_client
    owner_jwt = jwt.encode(
        {"sub": str(OWNER_ID), "email": "jason.keungg@gmail.com"},
        "unused",
        algorithm="HS256",
    )

    r1 = client.post(
        "/api/media/track/pageview",
        json={"app": "games", "label": "wordle", "path": "/games/wordle"},
        headers={"X-Session-Id": "sess-1", "Authorization": f"Bearer {owner_jwt}"},
    )
    assert r1.status_code == 204

    r2 = client.post(
        "/track/pageview",
        json={"app": "tickets", "label": "home", "path": "/"},
        headers={"X-Session-Id": "sess-2"},
    )
    assert r2.status_code == 204

    r3 = client.post(
        "/api/media/track/pageview",
        json={"app": "tickets", "label": "fred again", "path": "/tickets/search", "event_type": "search"},
        headers={"X-Session-Id": "sess-2"},
    )
    assert r3.status_code == 204

    assert client.get("/api/media/admin/summary").status_code == 401
    assert (
        client.get("/api/media/admin/summary", headers={"Authorization": "Bearer other-token"}).status_code
        == 403
    )

    headers = {"Authorization": "Bearer owner-token"}
    summary = client.get("/api/media/admin/summary?days=7", headers=headers)
    assert summary.status_code == 200
    body = summary.json()
    assert body["total_pageviews"] == 2
    assert body["total_searches"] == 1
    assert body["unique_sessions"] == 2
    assert body["unique_users"] == 1
    assert body["top_searches"] == [{"term": "fred again", "count": 1}]

    breakdown = client.get("/api/media/admin/breakdown?days=7", headers=headers)
    assert breakdown.status_code == 200
    assert {item["key"]: item["count"] for item in breakdown.json()["items"]} == {
        "games": 1,
        "tickets": 1,
    }

    events_all = client.get("/api/media/admin/events?days=7", headers=headers)
    assert events_all.status_code == 200
    assert events_all.json()["total"] == 3

    events_no_self = client.get("/api/media/admin/events?days=7&exclude_self=true", headers=headers)
    assert events_no_self.status_code == 200
    assert events_no_self.json()["total"] == 2
    assert all(e["email"] is None for e in events_no_self.json()["events"])

    users = client.get("/api/media/admin/users", headers=headers)
    assert users.status_code == 200
    assert users.json()["total"] == 1
    assert users.json()["users"][0]["email"] == "jason.keungg@gmail.com"

    jobs = client.get("/api/media/admin/jobs", headers=headers)
    assert jobs.status_code == 200
    assert jobs.json()["jobs"] == []


def test_track_pageview_noop_when_db_unconfigured():
    app.state.db_pool = None
    try:
        client = TestClient(app)
        response = client.post(
            "/api/media/track/pageview",
            json={"app": "site", "label": "home", "path": "/"},
        )
        assert response.status_code == 204
    finally:
        del app.state.db_pool
