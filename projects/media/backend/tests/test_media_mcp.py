import json
from unittest.mock import create_autospec
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.testclient import TestClient

from main import app as public_app
from media import auth as media_auth
from media.internal_mcp import create_internal_mcp_app
from media.router import router
from media.storage import Blob, BlobStore, SignedPut, keyframe_key
from media.voiceprints import MODEL_VERSION
from supabase_auth import AuthVerificationError
from tests.fake_pg import FakePostgres

SERVICE_SECRET = "test-media-mcp-secret"
OWNER = str(uuid4())
OTHER = str(uuid4())
CREATED = "2026-05-01T12:00:00+00:00"
ASSET_A = str(uuid4())
ASSET_B = str(uuid4())
FOREIGN = str(uuid4())
SPEAKER_MOM = str(uuid4())
SPEAKER_ALEX = str(uuid4())
FOREIGN_SPEAKER = str(uuid4())

ALL_TOOLS = {
    "search_media",
    "list_assets",
    "get_asset",
    "get_transcript",
    "get_captions",
    "create_edit",
    "review_media", "plan_edit", "revise_edit",
    "get_edit",
    "list_edits",
    "get_edit_captions",
    "list_speakers",
    "update_utterance",
    "list_day_notes", "get_clip_note", "list_speaker_clusters", "get_people_inbox",
    "list_collections", "get_collection", "list_trip_suggestions", "update_day_note",
    "update_clip_note", "update_speaker_cluster", "create_person", "update_person",
    "delete_person", "resolve_people_inbox", "undo_people_inbox", "create_collection",
    "update_collection", "delete_collection", "add_collection_item", "remove_collection_item",
    "list_person_portraits", "get_visual_inbox", "get_asset_people", "create_portrait_from_asset",
    "delete_person_portrait", "set_visible_person", "delete_visible_person",
    "save_trip_suggestion", "get_asset_url", "begin_edit_upload", "complete_edit_upload",
}


def bearer(token="owner-jwt"):
    return {"Authorization": f"Bearer {token}"}


def _fake_verify(token: str) -> UUID:
    if token == "owner-jwt":
        return UUID(OWNER)
    if token == "other-jwt":
        return UUID(OTHER)
    raise AuthVerificationError("Invalid JWT")


def asset_row(asset_id, owner=OWNER, filename="clip.mp4"):
    return {
        "id": asset_id,
        "owner_id": owner,
        "filename": filename,
        "media_type": "video",
        "status": "verified",
        "storage_key": f"originals/testing/{asset_id}.mp4",
        "content_type": "video/mp4",
        "size_bytes": 100,
        "etag": "etag",
        "created_at": CREATED,
    }


def speaker_row(speaker_id, name, owner=OWNER, is_recurring=True):
    return {
        "id": speaker_id,
        "owner_id": owner,
        "name": name,
        "is_recurring": is_recurring,
        "created_at": CREATED,
    }


def utterance(
    asset_id,
    start_ms,
    end_ms,
    text,
    *,
    speaker_id=None,
    diarization_label=None,
    is_background=False,
    language="en",
    owner=OWNER,
):
    return {
        "id": str(uuid4()),
        "owner_id": owner,
        "asset_id": asset_id,
        "start_ms": start_ms,
        "end_ms": end_ms,
        "speaker_id": speaker_id,
        "diarization_label": diarization_label,
        "is_background": is_background,
        "language": language,
        "text": text,
    }


@pytest.fixture
def setup(monkeypatch):
    monkeypatch.setenv("MEDIA_RERANK_ENABLED", "0")
    monkeypatch.setenv("MEDIA_OWNER_ID", OWNER)
    monkeypatch.delenv("MEDIA_EMBEDDING_API_KEY", raising=False)
    monkeypatch.delenv("MEDIA_TRANSLATE_API_KEY", raising=False)
    monkeypatch.setattr(media_auth, "verify_supabase_token", _fake_verify)
    db = FakePostgres(created=CREATED)
    db.tables["media_assets"].extend(
        [
            asset_row(ASSET_A, filename="a.mp4"),
            asset_row(ASSET_B, filename="b.mp4"),
            asset_row(FOREIGN, owner=OTHER, filename="foreign.mp4"),
        ]
    )
    db.tables["media_speakers"].extend(
        [
            speaker_row(SPEAKER_MOM, "Mom"),
            speaker_row(SPEAKER_ALEX, "Alex", is_recurring=False),
            speaker_row(FOREIGN_SPEAKER, "Stranger", owner=OTHER),
        ]
    )
    db.tables["media_utterances"].extend(
        [
            utterance(
                ASSET_A,
                0,
                2000,
                "first words",
                speaker_id=SPEAKER_MOM,
                diarization_label="SPEAKER_00",
            ),
            utterance(
                ASSET_A,
                2500,
                4000,
                "second sentence",
                diarization_label="SPEAKER_01",
            ),
            utterance(ASSET_A, 5000, 6000, "background noise", is_background=True),
            utterance(
                ASSET_B,
                0,
                1500,
                "clip b start",
                speaker_id=SPEAKER_ALEX,
                diarization_label="SPEAKER_00",
            ),
            utterance(FOREIGN, 0, 1000, "foreign words", owner=OTHER),
        ]
    )
    db.tables["media_moments"].extend(
        [
            {
                "id": str(uuid4()),
                "owner_id": OWNER,
                "asset_id": ASSET_A,
                "start_ms": 0,
                "end_ms": 2000,
                "description": "first words",
                "source_kind": "transcript",
            },
            {
                "id": str(uuid4()),
                "owner_id": OWNER,
                "asset_id": ASSET_A,
                "start_ms": 2500,
                "end_ms": 4000,
                "description": "second sentence",
                "source_kind": "transcript",
            },
        ]
    )
    store = create_autospec(BlobStore, instance=True)
    app = FastAPI()
    app.state.db_pool = db
    app.state.media_blob_store = store
    app.include_router(router, prefix="/api/media")
    with TestClient(app, base_url="http://testserver/api/media/") as client:
        yield client, db, db.tables, store, app


@pytest.fixture
def internal_mcp(setup, monkeypatch):
    _, db, tables, store, _ = setup
    monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", SERVICE_SECRET)
    app = create_internal_mcp_app()
    app.state.db_pool = db
    app.state.http_client = None
    app.state.media_blob_store = store
    with TestClient(app) as client:
        yield client, db, tables, store, app


def new_token(client, *scopes):
    response = client.post(
        "tokens", headers=bearer(), json={"name": "Mac", "scopes": list(scopes)}
    )
    assert response.status_code == 201, response.text
    return response.json()


def rpc(client, token, method, params=None, req_id=1):
    body = {"jsonrpc": "2.0", "id": req_id, "method": method}
    if params is not None:
        body["params"] = params
    return client.post("/mcp", headers=bearer(token) if token is not None else {}, json=body)


def tool_call(client, token, name, arguments=None, req_id=1):
    return rpc(
        client,
        token,
        "tools/call",
        {"name": name, "arguments": arguments or {}},
        req_id,
    )


def tool_result(response):
    body = response.json()
    assert "result" in body, body
    return body["result"]


def tool_data(response, *, is_error=False):
    tool = tool_result(response)
    assert tool["isError"] is is_error, tool
    message = tool["content"][0]["text"]
    return message if is_error else json.loads(message)


# --- transport + lifecycle --------------------------------------------------


def test_unauthenticated_returns_401(internal_mcp):
    client, *_ = internal_mcp
    response = client.post(
        "/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"}
    )
    assert response.status_code == 401


def test_initialize(internal_mcp):
    client, *_ = internal_mcp
    response = rpc(client, SERVICE_SECRET, "initialize")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "protocolVersion": "2024-11-05",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "jasonkeung-media", "version": "0.2.0"},
        },
    }


def test_notifications_initialized_returns_202_empty(internal_mcp):
    client, *_ = internal_mcp
    response = client.post(
        "/mcp",
        headers=bearer(SERVICE_SECRET),
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
    )
    assert response.status_code == 202
    assert response.content == b""


def test_ping(internal_mcp):
    client, *_ = internal_mcp
    body = rpc(client, SERVICE_SECRET, "ping").json()
    assert body["id"] == 1
    assert body["result"] == {}


def test_tools_list_lists_media_tools(internal_mcp):
    client, *_ = internal_mcp
    body = rpc(client, SERVICE_SECRET, "tools/list").json()
    tools = body["result"]["tools"]
    assert {tool["name"] for tool in tools} == ALL_TOOLS
    assert len(tools) == len(ALL_TOOLS)
    for tool in tools:
        assert tool["inputSchema"]["type"] == "object"


# --- read tools -------------------------------------------------------------


def test_tools_call_search_media(internal_mcp):
    client, _, _, _, _ = internal_mcp
    data = tool_data(tool_call(client, SERVICE_SECRET, "search_media", {"query": "first", "rerank": False}))
    assert data["query"] == "first"
    assert data["mode"] in ("keyword", "hybrid")
    assert len(data["results"]) >= 1


def test_tools_call_list_assets(internal_mcp):
    client, _, _, _, _ = internal_mcp
    data = tool_data(tool_call(client, SERVICE_SECRET, "list_assets"))
    assert {asset["id"] for asset in data["assets"]} == {ASSET_A, ASSET_B}


def test_get_asset_respects_catalog_and_presign_scopes(internal_mcp, monkeypatch):
    client, _, tables, store, _ = internal_mcp
    tables["media_assets"][0]["metadata"] = {"duration_sec": 12.345}
    tables["media_derivatives"].append(dict(
        owner_id=OWNER, asset_id=ASSET_A, kind="proxy", status="ready", storage_key="proxy.mp4",
    ))
    store.presign_get.return_value = "https://blob.test/proxy"

    def lookup():
        return tool_call(client, SERVICE_SECRET, "get_asset", {"asset_id": ASSET_A})

    asset = tool_data(lookup())
    assert asset["id"] == ASSET_A
    assert asset["metadata"]["duration_sec"] == 12.345
    assert asset["derivatives"]["proxy"]["url"] == store.presign_get.return_value

    monkeypatch.setattr(media_auth, "INTERNAL_MCP_SCOPES", frozenset({"catalog:read"}))
    assert tool_data(lookup())["derivatives"]["proxy"] == {"status": "ready", "url": None}
    store.presign_get.assert_called_once()

    monkeypatch.setattr(media_auth, "INTERNAL_MCP_SCOPES", frozenset({"media:presign"}))
    assert tool_data(lookup(), is_error=True) == "Token scope is insufficient"


def test_get_asset_rejects_foreign_and_invalid_ids(internal_mcp):
    client, *_ = internal_mcp
    for asset_id in (FOREIGN, str(uuid4())):
        response = tool_call(client, SERVICE_SECRET, "get_asset", {"asset_id": asset_id})
        assert tool_data(response, is_error=True) == "Media asset not found"
    invalid = tool_call(client, SERVICE_SECRET, "get_asset", {"asset_id": "invalid"})
    assert "asset_id" in tool_data(invalid, is_error=True)


def test_tools_call_get_transcript(internal_mcp):
    client, _, _, _, _ = internal_mcp
    data = tool_data(
        tool_call(client, SERVICE_SECRET, "get_transcript", {"asset_id": ASSET_A})
    )
    assert data["asset_id"] == ASSET_A
    assert [u["text"] for u in data["utterances"]] == [
        "first words",
        "second sentence",
    ]
    by_text = {u["text"]: u for u in data["utterances"]}
    assert by_text["first words"]["speaker"] == "Mom"
    assert by_text["second sentence"]["speaker"] == "SPEAKER_01"


def test_tools_call_get_captions(internal_mcp):
    client, _, _, _, _ = internal_mcp
    data = tool_data(tool_call(client, SERVICE_SECRET, "get_captions", {"asset_id": ASSET_A}))
    assert data["asset_id"] == ASSET_A
    assert "Mom: first words" in data["content"]


def test_tools_call_list_speakers(internal_mcp):
    client, _, _, _, _ = internal_mcp
    data = tool_data(tool_call(client, SERVICE_SECRET, "list_speakers"))
    assert [speaker["name"] for speaker in data["speakers"]] == ["Alex", "Mom"]


# --- edits ------------------------------------------------------------------


def test_tools_call_create_edit(internal_mcp):
    client, _, tables, _, _ = internal_mcp
    data = tool_data(
        tool_call(
            client,
            SERVICE_SECRET,
            "create_edit",
            {
                "title": "Highlights",
                "clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 2000}],
            },
        )
    )
    assert data["title"] == "Highlights"
    assert data["status"] == "queued"
    [job] = tables["media_jobs"]
    assert job["owner_id"] == OWNER
    assert job["edit_id"] == data["id"]
    assert job["job_type"] == "render_edit"


def test_tools_call_get_edit(internal_mcp):
    client, _, _, _, _ = internal_mcp
    created = tool_data(
        tool_call(
            client,
            SERVICE_SECRET,
            "create_edit",
            {"clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 1000}]},
        )
    )
    detail = tool_data(
        tool_call(client, SERVICE_SECRET, "get_edit", {"edit_id": created["id"]})
    )
    assert detail["id"] == created["id"]
    assert detail["status"] == "queued"


# --- annotations ------------------------------------------------------------


def test_tools_call_update_utterance(internal_mcp):
    client, _, tables, _, _ = internal_mcp
    target = next(
        u for u in tables["media_utterances"] if u["text"] == "second sentence"
    )
    updated = tool_data(
        tool_call(
            client,
            SERVICE_SECRET,
            "update_utterance",
            {"utterance_id": target["id"], "speaker_id": SPEAKER_ALEX},
        )
    )
    assert updated["speaker_id"] == SPEAKER_ALEX
    assert target["speaker_id"] == SPEAKER_ALEX


# --- scope enforcement ------------------------------------------------------


def test_scope_enforcement_on_mutating_tools(internal_mcp, monkeypatch):
    client, _, tables, _, _ = internal_mcp

    monkeypatch.setattr(media_auth, "INTERNAL_MCP_SCOPES", frozenset({"catalog:read"}))

    assert tool_call(client, SERVICE_SECRET, "search_media", {"query": "x"}).json()["result"][
        "isError"
    ] is False
    assert tool_call(client, SERVICE_SECRET, "list_speakers").json()["result"][
        "isError"
    ] is False

    # create_edit requires edits:write.
    edit_tool = tool_call(
        client,
        SERVICE_SECRET,
        "create_edit",
        {"clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 100}]},
    ).json()["result"]
    assert edit_tool["isError"] is True
    assert "Token scope is insufficient" in edit_tool["content"][0]["text"]

    # update_utterance requires annotations:write.
    target = next(
        u for u in tables["media_utterances"] if u["text"] == "second sentence"
    )
    utterance_tool = tool_call(
        client,
        SERVICE_SECRET,
        "update_utterance",
        {"utterance_id": target["id"], "is_background": True},
    ).json()["result"]
    assert utterance_tool["isError"] is True
    assert "Token scope is insufficient" in utterance_tool["content"][0]["text"]


def test_notes_clusters_and_people_tools(internal_mcp):
    client, *_ = internal_mcp

    def call(tool_name, **args):
        return tool_data(tool_call(client, SERVICE_SECRET, tool_name, args))

    day = call("update_day_note", day_date="2026-05-01", user_note="Day out")
    assert call("list_day_notes")["notes"] == [day]
    note = call("update_clip_note", asset_id=ASSET_A, user_note="Favorite")
    assert call("get_clip_note", asset_id=ASSET_A) == note
    person = call("create_person", name="Taylor", aliases=["Tay"], preferred_languages=["en"])
    speaker_id = person["id"]
    assert call("update_person", speaker_id=speaker_id, notes="Friend")["notes"] == "Friend"
    args = {"asset_id": ASSET_A, "diarization_label": "SPEAKER_01", "speaker_id": speaker_id}
    assert call("update_speaker_cluster", **args)["updated_count"] == 1
    assert any(cluster["speaker_id"] == speaker_id for cluster in call("list_speaker_clusters", asset_id=ASSET_A)["clusters"])
    assert call("delete_person", speaker_id=speaker_id) == {"deleted": True}


def test_people_inbox_tools_with_presigned_previews(internal_mcp):
    client, _, tables, store, _ = internal_mcp
    sample_id = str(uuid4())
    tables["media_voice_samples"].append(dict(
        id=sample_id, owner_id=OWNER, asset_id=ASSET_A, diarization_label="SPEAKER_01",
        model_version=MODEL_VERSION, embedding=[1.0] + [0.0] * 191, quality=1, start_ms=2500, end_ms=4000,
    ))
    tables["media_derivatives"].append(dict(
        owner_id=OWNER, asset_id=ASSET_A, kind="proxy", status="ready", storage_key="proxy.mp4",
    ))
    store.presign_get.return_value = "https://blob.test/proxy"
    group, = tool_data(tool_call(client, SERVICE_SECRET, "get_people_inbox"))["groups"]
    assert group["sample_ids"] == [sample_id]
    assert group["previews"][0]["proxy_url"] == store.presign_get.return_value
    resolved = tool_data(tool_call(client, SERVICE_SECRET, "resolve_people_inbox", {
        "action": "assign", "sample_ids": [sample_id], "speaker_id": SPEAKER_MOM,
    }))
    assert resolved["updated_utterances"] == 1
    undo = tool_data(tool_call(client, SERVICE_SECRET, "undo_people_inbox", {"operation_id": resolved["operation_id"]}))
    assert undo["reverted_utterances"] == 1


def test_collection_and_trip_tools_with_presigned_covers(internal_mcp):
    client, _, tables, store, _ = internal_mcp

    def call(tool_name, **args):
        return tool_data(tool_call(client, SERVICE_SECRET, tool_name, args))

    tables["media_derivatives"].append(dict(
        owner_id=OWNER, asset_id=ASSET_A, kind="thumbnail", status="ready", storage_key="thumbnail.jpg",
    ))
    store.presign_get.return_value = "https://blob.test/thumb"
    collection = call("create_collection", name="Clips", asset_ids=[ASSET_A])
    ids = {"collection_id": collection["id"]}
    assert call("update_collection", **ids, description="Notes")["description"] == "Notes"
    assert call("add_collection_item", **ids, asset_id=ASSET_B) == {"ok": True}
    assert call("remove_collection_item", **ids, asset_id=ASSET_B) == {"ok": True}
    listed, = call("list_collections", kind="collection", limit=1)["collections"]
    assert listed["cover_thumbnail_url"] == store.presign_get.return_value
    detail = call("get_collection", **ids, offset=0)
    assert detail["assets"][0]["derivatives"]["thumbnail"]["url"] == store.presign_get.return_value
    assert call("delete_collection", **ids) == {"deleted": True}

    third = asset_row(str(uuid4()))
    tables["media_assets"].append(third)
    for row, day, location in zip(
        (tables["media_assets"][0], tables["media_assets"][1], third),
        (1, 3, 4), ("Tokyo, Japan", "Kyoto, Japan", "Kyoto, Japan"), strict=True,
    ):
        row.update(captured_at=f"2026-01-0{day}T02:00:00Z", metadata={"location_label": location})
    suggestion, = call("list_trip_suggestions")["suggestions"]
    assert suggestion["cover_thumbnail_url"] == store.presign_get.return_value
    args = {key: suggestion[key] for key in ("key", "revision")}
    trip = call("save_trip_suggestion", **args, name="Japan")
    assert (trip["kind"], trip["name"]) == ("trip", "Japan")
    assert call("save_trip_suggestion", **args)["id"] == trip["id"]


def test_presign_and_external_upload_tools(internal_mcp):
    client, _, tables, store, _ = internal_mcp
    frame = {"asset_id": ASSET_A, "kind": "keyframe", "frame_ms": 4000, "download": True}
    key = keyframe_key(ASSET_A, 4000)
    tables["media_moments"].append(dict(
        owner_id=OWNER, asset_id=ASSET_A, source_kind="visual", start_ms=4000, metadata={"frame_key": key},
    ))
    store.presign_get.return_value = "https://blob.test/signed"
    assert tool_data(tool_call(client, SERVICE_SECRET, "get_asset_url", frame))["url"] == store.presign_get.return_value
    store.presign_get.assert_called_once_with(key, expires_in=300, filename="kf_4000.jpg")

    edit_id = str(uuid4())
    body = dict(edit_id=edit_id, title="Render", size_bytes=100, content_md5="A" * 22 + "==", sha256="a" * 64)
    store.head.return_value = None
    store.presign_put.return_value = SignedPut("https://blob.test/upload", {"If-None-Match": "*"})
    assert tool_data(tool_call(client, SERVICE_SECRET, "begin_edit_upload", body))["status"] == "draft"
    etag = "0" * 32
    store.head.return_value = Blob(f"edits/{edit_id}/external.mp4", 100, etag, "video/mp4", "a" * 64)
    finished = tool_data(tool_call(client, SERVICE_SECRET, "complete_edit_upload", {"edit_id": edit_id, "etag": etag}))
    assert finished["status"] == "ready"
    assert tool_data(tool_call(client, SERVICE_SECRET, "get_edit", {"edit_id": edit_id}))["output_url"] == store.presign_get.return_value


@pytest.mark.parametrize("version", ["2024-11-05", "2025-03-26", "2025-06-18", "future"])
def test_initialize_negotiates_protocol(internal_mcp, version):
    client, *_ = internal_mcp
    result = tool_result(rpc(client, SERVICE_SECRET, "initialize", {"protocolVersion": version}))
    assert result["protocolVersion"] == ("2024-11-05" if version == "future" else version)


def test_internal_mcp_rejects_rest_credentials(setup, internal_mcp):
    rest, *_ = setup
    client, *_ = internal_mcp
    dm_token = new_token(rest, "catalog:read")["token"]
    for token in ("wrong", "owner-jwt", dm_token):
        response = rpc(client, token, "initialize")
        assert response.status_code == 401
        assert response.headers["WWW-Authenticate"] == "Bearer"


@pytest.mark.parametrize("secret", [None, "  "])
def test_internal_mcp_disabled_without_secret(internal_mcp, monkeypatch, secret):
    client, *_ = internal_mcp
    if secret is None:
        monkeypatch.delenv("MEDIA_MCP_SERVICE_SECRET")
    else:
        monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", secret)
    response = rpc(client, SERVICE_SECRET, "initialize")
    assert response.status_code == 503
    assert response.json() == {"detail": "Internal MCP is not configured"}
    health = client.get("/health").json()
    assert health["status"] == "ok"
    assert isinstance(health["git_sha"], str) and health["git_sha"]
    assert client.get("/openapi.json").status_code == 404


def test_internal_principal_is_owner_with_explicit_scopes(internal_mcp):
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=SERVICE_SECRET)
    principal = media_auth.authenticate_internal_mcp(credentials)
    assert principal.owner_id == UUID(OWNER)
    assert principal.scopes == frozenset({"catalog:read", "annotations:write", "edits:write", "media:presign"})
    assert not principal.permits("ingest:write")


def test_internal_mcp_rejects_non_ascii_credentials(internal_mcp):
    client, *_ = internal_mcp
    response = client.post(
        "/mcp",
        headers={"Authorization": b"Bearer caf\xe9"},
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
    )
    assert response.status_code == 401


def test_public_app_rejects_mcp_route_and_service_secret(setup, internal_mcp, monkeypatch):
    rest, db, *_ = setup
    dm_token = new_token(rest, "catalog:read")["token"]
    monkeypatch.setattr(public_app.state, "db_pool", db, raising=False)
    monkeypatch.setattr(public_app.state, "http_client", None, raising=False)
    with TestClient(public_app) as client:
        for token in ("owner-jwt", dm_token, SERVICE_SECRET):
            assert client.post("/api/media/mcp", headers=bearer(token), json={}).status_code == 404
        for token in ("owner-jwt", dm_token):
            assert client.get("/api/media/assets", headers=bearer(token)).status_code == 200
        assert client.get("/api/media/assets", headers=bearer(SERVICE_SECRET)).status_code == 401

        monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", dm_token)
        assert client.get("/api/media/assets", headers=bearer(dm_token)).status_code == 401


def test_plan_and_revise_keep_parent_and_report_speech_cuts(internal_mcp):
    client, _, tables, _, _ = internal_mcp
    original = {"asset_id": ASSET_A, "start_ms": 100, "end_ms": 5000}
    replacement = {"asset_id": ASSET_B, "start_ms": 0, "end_ms": 2500}
    image_id = str(uuid4())
    tables["media_assets"].append(dict(asset_row(image_id), media_type="image"))
    layers = [
        {"kind": "text", "start_ms": 0, "end_ms": 2000, "text": "Good morning 食飯"},
        {"kind": "image", "start_ms": 1000, "end_ms": 2400, "asset_id": image_id, "width": 0.3},
    ]

    def call(name, **args):
        return tool_data(tool_call(client, SERVICE_SECRET, name, args))

    plan = call("plan_edit", clips=[original, replacement], target_ms=60000, overlays=layers)
    assert plan["duration_ms"] == 7400
    assert plan["render_frames"] == 222
    assert plan["proxy_unavailable"] == [ASSET_A, ASSET_B]
    assert plan["over_target_ms"] == -52600
    assert plan["timeline"][1]["timeline_start_ms"] == 4900
    assert plan["timeline"][0]["cuts_inside_speech"] == [
        {"edge": "in", "speech_start_ms": 0, "speech_end_ms": 2000, "text": "first words"}
    ]
    assert not tables["media_jobs"] and not tables["media_edits"]
    parent = call("create_edit", clips=[original, replacement], overlays=layers)
    assert parent["drive_url"] == f"https://drive.jasonkeung.com/?edit={parent['id']}"
    assert parent["instructions"]["overlays"][0]["font_size"] == 0.055
    change = {"edit_id": parent["id"], "splice": {"index": 0, "delete_count": 1}}
    assert call("plan_edit", **change)["duration_ms"] == 2500
    child = call("revise_edit", **change, quality="original")
    assert child["id"] != parent["id"]
    instructions = child["instructions"]
    assert instructions["parent_edit_id"] == parent["id"]
    assert instructions["clips"] == [replacement]
    assert instructions["overlays"] == parent["instructions"]["overlays"]
    assert instructions["quality"] == "original"
    assert call("get_edit", edit_id=parent["id"])["instructions"] == parent["instructions"]
    assert call("revise_edit", edit_id=child["id"], overlays=[])["instructions"]["overlays"] == []
    assert len(tables["media_jobs"]) == 3


def test_bad_layer_or_revision_never_enqueues(internal_mcp):
    client, _, tables, _, _ = internal_mcp
    clip = {"asset_id": ASSET_A, "start_ms": 0, "end_ms": 1000}
    for props in [
        {"kind": "text", "text": " "},
        {"kind": "text", "text": "Oops", "end_ms": 1},
        {"kind": "text", "text": "Oops", "x": 0.9},
        {"kind": "text", "text": "Oops", "end_ms": 1001},
        {"kind": "text", "text": "Oops", "color": "black"},
        {"kind": "image", "asset_id": FOREIGN},
        {"kind": "image", "asset_id": ASSET_A},
        {"kind": "image", "url": "https://example.test/a.jpg"},
    ]:
        layer = {"start_ms": 0, "end_ms": 1000, **props}
        tool_data(tool_call(client, SERVICE_SECRET, "create_edit", {"clips": [clip], "overlays": [layer]}), is_error=True)
    tool_data(tool_call(client, SERVICE_SECRET, "revise_edit", {"edit_id": FOREIGN}), is_error=True)
    assert not tables["media_jobs"] and not tables["media_edits"]


def test_review_requires_exactly_one_source_and_returns_native_blocks(internal_mcp, monkeypatch):
    client, _, _, _, _ = internal_mcp
    blocks = [{"type": "text", "text": "{}"}, {"type": "image", "mimeType": "image/jpeg", "data": "YQ=="},
              {"type": "audio", "mimeType": "audio/wav", "data": "Yg=="}]
    monkeypatch.setattr("media.mcp.review_media", lambda *args, **kwargs: {"content": blocks})
    for args in [{}, {"asset_id": ASSET_A, "edit_id": ASSET_B}, {"asset_id": ASSET_A, "duration_ms": 15001}]:
        tool_data(tool_call(client, SERVICE_SECRET, "review_media", args), is_error=True)
    response = tool_call(client, SERVICE_SECRET, "review_media", {"asset_id": ASSET_A})
    assert tool_result(response) == {"isError": False, "content": blocks}
    for scope in ("media:presign", "catalog:read"):
        monkeypatch.setattr(media_auth, "INTERNAL_MCP_SCOPES", frozenset({scope}))
        result = tool_call(client, SERVICE_SECRET, "review_media", {"asset_id": ASSET_A})
        assert tool_data(result, is_error=True) == "Token scope is insufficient"


def test_list_assets_and_search_media_filter_by_collection_id(internal_mcp):
    client, _, tables, _, _ = internal_mcp
    col = tool_data(
        tool_call(
            client,
            SERVICE_SECRET,
            "create_collection",
            {"name": "Geometric Physics 2D", "asset_ids": [ASSET_A]},
        )
    )
    collection_id = col["id"]

    listed = tool_data(
        tool_call(
            client,
            SERVICE_SECRET,
            "list_assets",
            {"media_type": "video", "collection_id": collection_id},
        )
    )
    assert [a["id"] for a in listed["assets"]] == [ASSET_A]

    tables["media_moments"].append(
        {
            "id": str(uuid4()),
            "owner_id": OWNER,
            "asset_id": ASSET_B,
            "start_ms": 0,
            "end_ms": 2000,
            "source_kind": "visual",
            "description": "bouncing geometric ring simulation",
            "metadata": {},
        }
    )
    tables["media_moments"].append(
        {
            "id": str(uuid4()),
            "owner_id": OWNER,
            "asset_id": ASSET_A,
            "start_ms": 0,
            "end_ms": 2000,
            "source_kind": "visual",
            "description": "bouncing geometric ring simulation",
            "metadata": {},
        }
    )
    searched = tool_data(
        tool_call(
            client,
            SERVICE_SECRET,
            "search_media",
            {"query": "geometric ring", "collection_id": collection_id, "rerank": False},
        )
    )
    assert [r["asset_id"] for r in searched["results"]] == [ASSET_A]
