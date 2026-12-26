from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import UUID

import jwt
import pytest
from fastapi.testclient import TestClient

from main import app
from media import auth as media_auth

OWNER_ID = UUID("bc40f0de-a1db-44c1-a6c1-3bd09e0837bb")
OTHER_ID = UUID("11111111-2222-3333-4444-555555555555")


class FakeAnalyticsDB:
    def __init__(self):
        self.rows = []
        self._next_id = 1

    @contextmanager
    def connection(self):
        yield self

    def execute(self, sql, params=None):
        params = list(params or ())
        normalized = " ".join(sql.split()).lower()

        if normalized.startswith("insert into public.analytics_events"):
            app_name, event_type, label, path, user_id, email, session_id, ip_address = params
            self.rows.append({
                "id": self._next_id,
                "created_at": datetime.now(timezone.utc),
                "app": app_name,
                "event_type": event_type,
                "label": label,
                "path": path,
                "user_id": user_id,
                "email": email,
                "session_id": session_id,
                "ip_address": ip_address,
            })
            self._next_id += 1
            return _Result([])

        if "select event_type, label, created_at, session_id, user_id" in normalized:
            filtered = self._filter(normalized, params)
            return _Result(filtered)

        if "group by app" in normalized or "group by label" in normalized:
            group_col = "label" if "group by label" in normalized else "app"
            filtered = [r for r in self._filter(normalized, params) if r["event_type"] == "pageview"]
            counts = {}
            for row in filtered:
                key = row.get(group_col)
                if key:
                    counts[key] = counts.get(key, 0) + 1
            items = sorted(
                [{"key": k, "count": v} for k, v in counts.items()],
                key=lambda item: (-item["count"], item["key"]),
            )
            return _Result(items)

        if normalized.startswith("select count(*)::int as total from public.analytics_events"):
            filtered = self._filter(normalized, params)
            return _Result([{"total": len(filtered)}])

        if "select id, created_at, app, event_type, label, path, email, session_id" in normalized:
            limit, offset = params[-2], params[-1]
            filtered = self._filter(normalized, params[:-2])
            ordered = sorted(filtered, key=lambda r: (r["created_at"], r["id"]), reverse=True)
            return _Result(ordered[offset : offset + limit])

        if "select count(distinct user_id)::int as total" in normalized:
            users = {r["user_id"] for r in self.rows if r["user_id"] is not None}
            return _Result([{"total": len(users)}])

        if "select user_id::text as user_id" in normalized:
            limit = params[0]
            by_user = {}
            for row in self.rows:
                uid = row["user_id"]
                if uid is None:
                    continue
                entry = by_user.setdefault(
                    str(uid),
                    {"user_id": str(uid), "email": row["email"], "created_at": row["created_at"]},
                )
                if row["email"]:
                    entry["email"] = row["email"]
                if row["created_at"] < entry["created_at"]:
                    entry["created_at"] = row["created_at"]
            return _Result(list(by_user.values())[:limit])

        raise AssertionError(f"Unhandled SQL in FakeAnalyticsDB: {sql}")

    def _filter(self, normalized, params):
        idx = 0
        since = params[idx]
        idx += 1
        rows = [r for r in self.rows if r["created_at"] >= since]
        if "app = %s" in normalized:
            app_val = params[idx]
            idx += 1
            rows = [r for r in rows if r["app"] == app_val]
        if "label = %s" in normalized:
            label_val = params[idx]
            idx += 1
            rows = [r for r in rows if r["label"] == label_val]
        if "user_id <> %s" in normalized:
            excluded = params[idx]
            idx += 1
            rows = [r for r in rows if r["user_id"] is None or r["user_id"] != excluded]
        return rows


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        return self._rows[0] if self._rows else None


@pytest.fixture
def analytics_client(monkeypatch):
    fake_db = FakeAnalyticsDB()
    monkeypatch.setenv("MEDIA_OWNER_ID", str(OWNER_ID))

    def fake_verify(token: str) -> UUID:
        if token == "owner-token":
            return OWNER_ID
        if token == "other-token":
            return OTHER_ID
        raise media_auth.AuthVerificationError("Invalid token")

    monkeypatch.setattr(media_auth, "verify_supabase_token", fake_verify)
    app.state.db_pool = fake_db
    try:
        yield TestClient(app), fake_db
    finally:
        del app.state.db_pool


def test_track_pageview_and_admin_queries(analytics_client):
    client, _db = analytics_client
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
