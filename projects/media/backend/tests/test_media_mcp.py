import json
from unittest.mock import create_autospec
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from media import auth as media_auth
from media.router import router
from media.storage import BlobStore
from supabase_auth import AuthVerificationError
from tests.fake_pg import FakePostgres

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
    "get_transcript",
    "get_captions",
    "create_edit",
    "get_edit",
    "list_edits",
    "get_edit_captions",
    "list_speakers",
    "update_utterance",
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
    return client.post("mcp", headers=bearer(token), json=body)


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
    return json.loads(tool["content"][0]["text"])


# --- transport + lifecycle --------------------------------------------------


def test_unauthenticated_returns_401(setup):
    client, *_ = setup
    response = client.post(
        "mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"}
    )
    assert response.status_code == 401


def test_initialize(setup):
    client, *_ = setup
    response = rpc(client, "owner-jwt", "initialize")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "protocolVersion": "2024-11-05",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "jasonkeung-media", "version": "0.1.0"},
        },
    }


def test_notifications_initialized_returns_202_empty(setup):
    client, *_ = setup
    response = client.post(
        "mcp",
        headers=bearer("owner-jwt"),
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
    )
    assert response.status_code == 202
    assert response.content == b""


def test_ping(setup):
    client, *_ = setup
    body = rpc(client, "owner-jwt", "ping").json()
    assert body["id"] == 1
    assert body["result"] == {}


def test_tools_list_lists_all_ten_tools(setup):
    client, *_ = setup
    body = rpc(client, "owner-jwt", "tools/list").json()
    tools = body["result"]["tools"]
    assert {tool["name"] for tool in tools} == ALL_TOOLS
    assert len(tools) == 10
    for tool in tools:
        assert tool["inputSchema"]["type"] == "object"


# --- read tools -------------------------------------------------------------


def test_tools_call_search_media(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    data = tool_data(tool_call(client, read, "search_media", {"query": "first", "rerank": False}))
    assert data["query"] == "first"
    assert data["mode"] in ("keyword", "hybrid")
    assert len(data["results"]) >= 1


def test_tools_call_list_assets(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    data = tool_data(tool_call(client, read, "list_assets"))
    assert {asset["id"] for asset in data["assets"]} == {ASSET_A, ASSET_B}


def test_tools_call_get_transcript(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    data = tool_data(
        tool_call(client, read, "get_transcript", {"asset_id": ASSET_A})
    )
    assert data["asset_id"] == ASSET_A
    assert [u["text"] for u in data["utterances"]] == [
        "first words",
        "second sentence",
    ]
    by_text = {u["text"]: u for u in data["utterances"]}
    assert by_text["first words"]["speaker"] == "Mom"
    assert by_text["second sentence"]["speaker"] == "SPEAKER_01"


def test_tools_call_get_captions(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    data = tool_data(tool_call(client, read, "get_captions", {"asset_id": ASSET_A}))
    assert data["asset_id"] == ASSET_A
    assert "Mom: first words" in data["content"]


def test_tools_call_list_speakers(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    data = tool_data(tool_call(client, read, "list_speakers"))
    assert [speaker["name"] for speaker in data["speakers"]] == ["Alex", "Mom"]


# --- edits ------------------------------------------------------------------


def test_tools_call_create_edit(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "edits:write")["token"]
    data = tool_data(
        tool_call(
            client,
            write,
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


def test_tools_call_get_edit(setup):
    client, _, _, _, _ = setup
    write = new_token(client, "edits:write")["token"]
    read = new_token(client, "catalog:read")["token"]
    created = tool_data(
        tool_call(
            client,
            write,
            "create_edit",
            {"clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 1000}]},
        )
    )
    detail = tool_data(
        tool_call(client, read, "get_edit", {"edit_id": created["id"]})
    )
    assert detail["id"] == created["id"]
    assert detail["status"] == "queued"


# --- annotations ------------------------------------------------------------


def test_tools_call_update_utterance(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]
    target = next(
        u for u in tables["media_utterances"] if u["text"] == "second sentence"
    )
    updated = tool_data(
        tool_call(
            client,
            write,
            "update_utterance",
            {"utterance_id": target["id"], "speaker_id": SPEAKER_ALEX},
        )
    )
    assert updated["speaker_id"] == SPEAKER_ALEX
    assert target["speaker_id"] == SPEAKER_ALEX


# --- scope enforcement ------------------------------------------------------


def test_scope_enforcement_on_mutating_tools(setup):
    client, _, tables, _, _ = setup
    read = new_token(client, "catalog:read")["token"]

    # Read tools are allowed with catalog:read.
    assert tool_call(client, read, "search_media", {"query": "x"}).json()["result"][
        "isError"
    ] is False
    assert tool_call(client, read, "list_speakers").json()["result"][
        "isError"
    ] is False

    # create_edit requires edits:write.
    edit_tool = tool_call(
        client,
        read,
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
        read,
        "update_utterance",
        {"utterance_id": target["id"], "is_background": True},
    ).json()["result"]
    assert utterance_tool["isError"] is True
    assert "Token scope is insufficient" in utterance_tool["content"][0]["text"]
