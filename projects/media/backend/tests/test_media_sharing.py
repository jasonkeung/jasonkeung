from unittest.mock import create_autospec
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

import supabase_auth
from main import app
from media import auth
from media.storage import BlobStore
from tests.fake_pg import FakePostgres

OWNER, GUEST, EDIT, OTHER, FOREIGN = (str(uuid4()) for _ in range(5))
SETTINGS = f"edits/{EDIT}/sharing"
VIEW = f"shared/edits/{EDIT}"
PRIVATE = {"mode": "private", "emails": []}
LINK = {"mode": "link", "emails": []}
PUBLIC = {"mode": "public", "emails": []}
INVITE = {"mode": "private", "emails": ["viewer@example.org"]}
INFO = {"id": EDIT, "title": "The Eighth Floor", "duration_ms": 60000}


def bearer(value):
    return {"Authorization": f"Bearer {value}"}


@pytest.fixture
def setup(monkeypatch):
    monkeypatch.setenv("MEDIA_OWNER_ID", OWNER)
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "publishable")
    monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", "internal")
    monkeypatch.setattr(auth, "verify_supabase_token", lambda token: UUID(OWNER if token == "owner" else GUEST))
    users = {
        "owner": {"id": OWNER},
        "guest": {"id": GUEST, "email": "Viewer@example.org", "email_confirmed_at": "2026-12-01T10:00:00Z"},
        "unverified": {"id": GUEST, "email": "viewer@example.org", "user_metadata": {"email_verified": True}},
        "spoof": {"id": GUEST, "email": "other@example.org", "email_confirmed_at": "2026-12-01T10:00:00Z",
                  "user_metadata": {"email": "viewer@example.org"}},
        "anonymous": {"id": GUEST, "email": "viewer@example.org", "is_anonymous": True,
                      "email_confirmed_at": "2026-12-01T10:00:00Z"},
    }

    def get_user(url, *, headers, timeout):
        assert url == "https://example.supabase.co/auth/v1/user"
        assert headers["apikey"] == "publishable"
        identity = headers["Authorization"].removeprefix("Bearer ")
        assert identity != "internal" and not identity.startswith("dm_")
        return httpx.Response(200, json=users[identity]) if identity in users else httpx.Response(401)

    monkeypatch.setattr(supabase_auth.httpx, "get", get_user)
    db = FakePostgres()
    ready = {**INFO, "owner_id": OWNER, "status": "ready", "output_storage_key": "output.mp4",
             "instructions": {"clips": ["private"]}, "error": None, "created_at": "2026-12-11"}
    db.tables["media_edits"].extend([ready, {**ready, "id": OTHER}, {**ready, "owner_id": GUEST, "id": FOREIGN}])
    store = create_autospec(BlobStore, instance=True)
    store.presign_get.return_value = "https://example.org/playback"
    monkeypatch.setattr(app.state, "db_pool", db, raising=False)
    monkeypatch.setattr(app.state, "media_blob_store", store, raising=False)
    with TestClient(app, base_url="http://testserver/api/media/") as client:
        yield client, db.tables, store


def test_private_by_default_and_only_owner_can_manage(setup):
    client, tables, store = setup
    dm = "dm_" + "x" * 43
    tables["media_api_tokens"].append({"owner_id": OWNER, "token_hash": auth.token_hash(dm),
                                      "scopes": ["catalog:read", "edits:write", "media:presign"]})
    assert client.get(SETTINGS, headers=bearer("owner")).json() == {**PRIVATE, "token": None}
    for headers, status in [({}, 401), (bearer("guest"), 403), (bearer(dm), 403), (bearer("internal"), 401)]:
        assert client.get(SETTINGS, headers=headers).status_code == status
        assert client.put(SETTINGS, headers=headers, json=PUBLIC).status_code == status
    for target in [EDIT, FOREIGN, uuid4()]:
        route = f"shared/edits/{target}"
        for headers in [{}, bearer(dm), bearer("internal"), bearer("expired")]:
            assert client.post(route, json={}, headers=headers).status_code == 401
        assert client.post(route, json={}, headers=bearer("guest")).status_code == 403
    assert client.put(f"edits/{FOREIGN}/sharing", headers=bearer("owner"), json=PUBLIC).status_code == 404
    store.presign_get.assert_not_called()
    assert client.post(VIEW, headers=bearer("owner"), json={}).status_code == 200


def test_invitation_checks_current_confirmed_address_only_for_this_edit(setup):
    client, _, store = setup
    response = client.put(SETTINGS, headers=bearer("owner"), json={
        "mode": "private", "emails": [" Viewer@Example.org ", "viewer@example.org"]
    })
    assert response.json() == {**INVITE, "token": None}
    assert response.headers["Cache-Control"] == "no-store"
    for token in ["spoof", "unverified", "anonymous"]:
        assert client.post(VIEW, headers=bearer(token), json={}).status_code == 403
    assert client.post(VIEW, json={}).status_code == 401
    assert client.get("shared/edits").json() == {"edits": []}
    assert client.post(f"shared/edits/{OTHER}", json={}, headers=bearer("guest")).status_code == 403
    assert client.get(f"edits/{EDIT}", headers=bearer("guest")).status_code == 403
    store.presign_get.assert_not_called()
    view = client.post(VIEW, json={}, headers=bearer("guest"))
    assert view.json() == {**INFO, "output_url": store.presign_get.return_value, "expires_in": 300}
    assert view.headers["Cache-Control"] == "no-store"
    store.presign_get.assert_called_once_with("output.mp4", expires_in=300)
    assert client.put(SETTINGS, headers=bearer("owner"), json=PRIVATE).status_code == 200
    assert client.post(VIEW, json={}, headers=bearer("guest")).status_code == 403


def test_unlisted_link_is_scoped_rotatable_and_revocable(setup):
    client, *_ = setup

    def save(data):
        return client.put(SETTINGS, headers=bearer("owner"), json=data).json()["token"]

    first = save(LINK)
    assert len(first) == 43 and save(LINK) == first
    assert client.get(SETTINGS, headers=bearer("owner")).json()["token"] == first
    assert client.get("shared/edits").json() == {"edits": []}
    assert client.post(VIEW, json={}).status_code == 401
    assert client.post(VIEW, json={"token": first}, headers=bearer("expired")).status_code == 200
    assert client.post(VIEW, json={"token": first}).status_code == 200
    assert client.post(f"shared/edits/{OTHER}", json={"token": first}).status_code == 401
    second = save({**LINK, "rotate": True})
    assert second != first
    assert client.post(VIEW, json={"token": first}).status_code == 401
    assert client.post(VIEW, json={"token": second}).status_code == 200
    assert save(PRIVATE) is None
    assert client.post(VIEW, json={"token": second}).status_code == 401
    assert save(LINK) not in {first, second}


def test_edit_list_reports_visibility_without_viewer_keys_or_emails(setup):
    client, _, _ = setup
    for settings in (PUBLIC, LINK, INVITE, PRIVATE):
        response = client.put(SETTINGS, headers=bearer("owner"), json=settings)
        assert response.status_code == 200
        listed = client.get("edits", headers=bearer("owner")).json()["edits"]
        edit = next(row for row in listed if row["id"] == EDIT)
        assert edit["sharing_mode"] == settings["mode"]
        assert "token" not in edit and "emails" not in edit


def test_only_public_ready_edits_are_listed_without_credentials(setup):
    client, tables, _ = setup
    tables["media_edit_sharing"].append({**PUBLIC, "owner_id": GUEST, "edit_id": FOREIGN})
    assert client.put(SETTINGS, headers=bearer("owner"), json=PUBLIC).json() == {**PUBLIC, "token": None}
    assert client.get("shared/edits").json() == {"edits": [INFO]}
    assert client.post(VIEW, json={}, headers=bearer("expired")).status_code == 200
    assert client.post(VIEW, json={}).status_code == 200
    tables["media_edits"][0]["status"] = "failed"
    assert client.get("shared/edits").json() == {"edits": []}
    assert client.post(VIEW, json={}).status_code == 401
    for settings in [LINK, PUBLIC, INVITE]:
        assert client.put(SETTINGS, headers=bearer("owner"), json=settings).status_code == 409
    assert client.put(SETTINGS, headers=bearer("owner"), json=PRIVATE).status_code == 200
    tables["media_edits"][0]["status"] = "ready"
    assert client.post(VIEW, json={}).status_code == 401


def test_invalid_settings_are_rejected(setup):
    client, *_ = setup
    for settings in [
        {**PUBLIC, "rotate": True}, {**LINK, "emails": ["guest@example.org"]}, {**LINK, "token": "chosen"},
        {**PRIVATE, "emails": ["guest"]}, {**PRIVATE, "emails": ["*@example.com"]},
        {**PRIVATE, "emails": ["guest@example.org\r\nCC: other@example.org"]},
    ]:
        assert client.put(SETTINGS, headers=bearer("owner"), json=settings).status_code == 422
