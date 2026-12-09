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
            utterance(
                FOREIGN,
                0,
                1000,
                "foreign words",
                owner=OTHER,
            ),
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


# --- speakers CRUD ----------------------------------------------------------


def test_list_speakers_ordered_by_name_and_owner_scoped(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    response = client.get("speakers", headers=bearer(read))
    assert response.status_code == 200, response.text
    speakers = response.json()["speakers"]
    assert [s["name"] for s in speakers] == ["Alex", "Mom"]
    assert set(speakers[0]) == {
        "id", "name", "is_recurring", "created_at", "updated_at", "aliases",
        "relationship", "notes", "preferred_languages", "asset_count", "utterance_count",
        "visual_asset_count", "portrait_count",
    }
    assert speakers[0]["is_recurring"] is False
    assert speakers[1]["is_recurring"] is True


def test_create_speaker_trims_and_validates_name(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]

    assert (
        client.post("speakers", headers=bearer(write), json={"name": "   "}).status_code
        == 422
    )
    assert (
        client.post(
            "speakers", headers=bearer(write), json={"name": "x" * 101}
        ).status_code
        == 422
    )

    response = client.post(
        "speakers", headers=bearer(write), json={"name": "  Dad  "}
    )
    assert response.status_code == 201, response.text
    speaker = response.json()
    assert speaker["name"] == "Dad"
    assert speaker["is_recurring"] is True
    assert speaker["owner_id"] == OWNER

    recurring = client.post(
        "speakers",
        headers=bearer(write),
        json={"name": "Kid", "is_recurring": False},
    ).json()
    assert recurring["is_recurring"] is False
    assert len(tables["media_speakers"]) == 5


def test_update_speaker_requires_field_and_404s_foreign(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]

    assert (
        client.patch(f"speakers/{SPEAKER_MOM}", headers=bearer(write), json={}).status_code
        == 422
    )
    assert (
        client.patch(
            f"speakers/{FOREIGN_SPEAKER}",
            headers=bearer(write),
            json={"name": "Nope"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"speakers/{uuid4()}", headers=bearer(write), json={"name": "Nope"}
        ).status_code
        == 404
    )

    response = client.patch(
        f"speakers/{SPEAKER_MOM}",
        headers=bearer(write),
        json={"name": "Mother", "is_recurring": False},
    )
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Mother"
    assert response.json()["is_recurring"] is False
    assert tables["media_speakers"][0]["name"] == "Mother"


def test_delete_speaker_204_and_404s_foreign(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]

    assert (
        client.delete(f"speakers/{FOREIGN_SPEAKER}", headers=bearer(write)).status_code
        == 404
    )
    assert (
        client.delete(f"speakers/{uuid4()}", headers=bearer(write)).status_code == 404
    )

    response = client.delete(f"speakers/{SPEAKER_ALEX}", headers=bearer(write))
    assert response.status_code == 204
    assert len(tables["media_speakers"]) == 2
    assert all(s["id"] != SPEAKER_ALEX for s in tables["media_speakers"])


def test_speakers_require_scope(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    assert client.get("speakers", headers=bearer(read)).status_code == 200
    assert (
        client.post("speakers", headers=bearer(read), json={"name": "Nope"}).status_code
        == 403
    )
    assert (
        client.patch(
            f"speakers/{SPEAKER_MOM}", headers=bearer(read), json={"name": "Nope"}
        ).status_code
        == 403
    )
    assert client.delete(f"speakers/{SPEAKER_MOM}", headers=bearer(read)).status_code == 403


# --- utterance annotation ---------------------------------------------------


def test_assign_speaker_to_utterance_and_invalidate_captions(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]
    read = new_token(client, "catalog:read")["token"]

    # Prime the caption cache for ASSET_A.
    client.get(f"assets/{ASSET_A}/captions", headers=bearer(read))
    assert len(tables["media_caption_tracks"]) == 1

    target = tables["media_utterances"][1]  # "second sentence", no speaker yet
    response = client.patch(
        f"utterances/{target['id']}",
        headers=bearer(write),
        json={"speaker_id": SPEAKER_ALEX},
    )
    assert response.status_code == 200, response.text
    assert response.json()["speaker_id"] == SPEAKER_ALEX
    assert target["speaker_id"] == SPEAKER_ALEX

    # Caption cache for the utterance's asset was invalidated.
    assert len(tables["media_caption_tracks"]) == 0


def test_toggle_background_and_invalidate_captions(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]
    read = new_token(client, "catalog:read")["token"]

    client.get(f"assets/{ASSET_A}/captions", headers=bearer(read))
    assert len(tables["media_caption_tracks"]) == 1

    target = tables["media_utterances"][0]
    assert target["is_background"] is False
    response = client.patch(
        f"utterances/{target['id']}",
        headers=bearer(write),
        json={"is_background": True},
    )
    assert response.status_code == 200, response.text
    assert response.json()["is_background"] is True
    assert target["is_background"] is True
    assert len(tables["media_caption_tracks"]) == 0


def test_utterance_update_validation_and_ownership(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "annotations:write")["token"]

    # 422 when neither field is provided.
    assert (
        client.patch(
            f"utterances/{uuid4()}", headers=bearer(write), json={}
        ).status_code
        == 422
    )

    owned_utterance = next(
        u for u in tables["media_utterances"] if u["owner_id"] == OWNER
    )
    # 404 when the speaker belongs to another owner.
    assert (
        client.patch(
            f"utterances/{owned_utterance['id']}",
            headers=bearer(write),
            json={"speaker_id": FOREIGN_SPEAKER},
        ).status_code
        == 404
    )

    # 404 when the utterance belongs to another owner.
    foreign_utterance = next(
        u for u in tables["media_utterances"] if u["owner_id"] == OTHER
    )
    assert (
        client.patch(
            f"utterances/{foreign_utterance['id']}",
            headers=bearer(write),
            json={"is_background": True},
        ).status_code
        == 404
    )


def test_utterance_update_requires_scope(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    assert (
        client.patch(
            f"utterances/{uuid4()}", headers=bearer(read), json={"is_background": True}
        ).status_code
        == 403
    )


# --- speaker name resolution in transcripts & captions ---------------------


def test_transcript_resolves_speaker_names_and_falls_back(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    response = client.get(
        f"assets/{ASSET_A}/transcript",
        params={"include_background": True},
        headers=bearer(read),
    )
    assert response.status_code == 200, response.text
    utterances = response.json()["utterances"]
    by_text = {u["text"]: u for u in utterances}
    assert by_text["first words"]["speaker"] == "Mom"
    assert by_text["second sentence"]["speaker"] == "SPEAKER_01"
    assert by_text["background noise"]["speaker"] is None


def test_asset_captions_use_resolved_speaker_names(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    response = client.get(f"assets/{ASSET_A}/captions", headers=bearer(read))
    assert response.status_code == 200, response.text
    content = response.json()["content"]
    assert "Mom: first words" in content
    assert "SPEAKER_01: second sentence" in content


def test_edit_captions_use_resolved_speaker_names(setup):
    client, _, _, _, _ = setup
    write = new_token(client, "edits:write")["token"]
    read = new_token(client, "catalog:read")["token"]
    edit = client.post(
        "edits",
        headers=bearer(write),
        json={
            "title": "Cut",
            "clips": [{"asset_id": ASSET_B, "start_ms": 0, "end_ms": 1500}],
        },
    ).json()
    response = client.get(f"edits/{edit['id']}/captions", headers=bearer(read))
    assert response.status_code == 200, response.text
    assert "Alex: clip b start" in response.json()["content"]


def test_speaker_changes_invalidate_asset_and_edit_captions(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "edits:write", "annotations:write")["token"]
    read = new_token(client, "catalog:read")["token"]
    edit = client.post(
        "edits",
        headers=bearer(write),
        json={"title": "Cut", "clips": [{"asset_id": ASSET_B, "start_ms": 0, "end_ms": 1500}]},
    ).json()
    targets = (f"assets/{ASSET_B}/captions", f"edits/{edit['id']}/captions")
    for path in targets:
        assert client.get(path, headers=bearer(read)).status_code == 200
    assert len(tables["media_caption_tracks"]) == 2
    assert (
        client.patch(f"speakers/{SPEAKER_ALEX}", json={"name": "Alexandra"}, headers=bearer(write)).status_code == 200
    )
    assert tables["media_caption_tracks"] == []
    for path in targets:
        assert "Alexandra:" in client.get(path, headers=bearer(read)).json()["content"]
    assert client.delete(f"speakers/{SPEAKER_ALEX}", headers=bearer(write)).status_code == 204
    assert tables["media_caption_tracks"] == []


@pytest.fixture
def voice_samples(setup):
    _, _, tables, store, _ = setup
    next_voice = utterance(ASSET_B, 3000, 6000, "from another video", diarization_label="SPEAKER_01")
    tables["media_utterances"].append(next_voice)
    for asset_id in (ASSET_A, ASSET_B):
        tables["media_derivatives"].append({
            "owner_id": OWNER, "asset_id": asset_id, "kind": "proxy", "status": "ready", "storage_key": f"{asset_id}/proxy",
        })
    store.presign_get.side_effect = lambda key, **_: f"https://media.test/{key}"
    seeded = []
    for asset_id, label, start, end, extra in [
        (ASSET_A, "SPEAKER_01", 2500, 4000, {}),
        (ASSET_B, "SPEAKER_01", 3000, 6000, {}),
        (ASSET_A, "SPEAKER_00", 0, 2000, {"speaker_id": SPEAKER_MOM, "is_confirmed": True}),
        (FOREIGN, "SPEAKER_01", 0, 3000, {"owner_id": OTHER}),
        (ASSET_A, "SPEAKER_01", 2500, 4500, {"quality": 0.25}),
    ]:
        seeded.append({
            "id": str(uuid4()), "owner_id": OWNER, "asset_id": asset_id, "diarization_label": label,
            "model_version": "campplus_zh_en_v1", "embedding": [1.0] + [0.0] * 191, "quality": 1,
            "start_ms": start, "end_ms": end, **extra,
        })
    tables["media_voice_samples"].extend(seeded)
    return seeded


def test_inbox_and_cluster_suggestions_are_owner_scoped_and_presign_gated(setup, voice_samples):
    client, _, _, store, _ = setup
    read = bearer(new_token(client, "catalog:read")["token"])
    first, second, *_ = voice_samples
    response = client.get("people/inbox", headers=read)
    assert response.status_code == 200, response.text
    group, = response.json()["groups"]
    assert sorted(group["sample_ids"]) == sorted([first["id"], second["id"]])
    assert group["asset_count"] == group["utterance_count"] == 2
    assert group["suggested_speaker"] == {"id": SPEAKER_MOM, "name": "Mom", "confidence": 1}
    assert {preview["text"] for preview in group["previews"]} == {"second sentence", "from another video"}
    assert all(preview["proxy_url"] is None for preview in group["previews"])
    store.presign_get.assert_not_called()
    full_group, = client.get("people/inbox", headers=bearer()).json()["groups"]
    assert full_group["group_id"] == group["group_id"]
    assert all(preview["proxy_url"].startswith("https://media.test/") for preview in full_group["previews"])
    known, unknown = client.get(f"assets/{ASSET_A}/speaker-clusters", headers=read).json()["clusters"]
    assert known["suggested_speaker"] is None
    assert unknown["suggested_speaker"] == group["suggested_speaker"]


def test_inbox_assignment_and_undo_preserve_later_manual_changes(setup, voice_samples):
    client, _, tables, _, _ = setup
    first, second, *rest = voice_samples
    data = {"action": "assign", "sample_ids": [first["id"], second["id"]],
            "preview_sample_ids": [first["id"]], "new_speaker_name": "Auntie"}
    write = bearer(new_token(client, "annotations:write")["token"])
    response = client.post("people/inbox/resolve", headers=write, json=data)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["speaker"]["name"] == "Auntie"
    assert result["updated_assets"] == result["updated_utterances"] == 2
    assert first["is_confirmed"] is True and second["is_confirmed"] is False
    operation = result["operation_id"]
    rows = [row for row in tables["media_utterances"] if row.get("voice_operation_id") == operation]
    assert {row["asset_id"]: row["speaker_source"] for row in rows} == {ASSET_A: "manual", ASSET_B: "voice"}
    assert len([job for job in tables["media_jobs"] if job["job_type"] == "match_voiceprints"]) == 1
    line = next(row for row in rows if row["asset_id"] == ASSET_B)
    edit = client.patch(f"utterances/{line['id']}", headers=write, json={"speaker_id": SPEAKER_ALEX})
    assert edit.status_code == 200, edit.text
    undo = client.post(f"people/inbox/undo/{operation}", headers=write)
    assert undo.json() == {"reverted_utterances": 1, "reverted_assets": 1}
    assert first["speaker_id"] is None and second["speaker_id"] is None
    assert line["speaker_id"] == SPEAKER_ALEX
    assert rest[0]["speaker_id"] == SPEAKER_MOM
    assert client.post(f"people/inbox/undo/{operation}", headers=write).json()["reverted_utterances"] == 0


def test_inbox_split_ignore_and_stale_group(setup, voice_samples):
    client, _, tables, _, _ = setup
    first, second, _, foreign, _ = voice_samples
    ids = [first["id"], second["id"]]
    for _ in range(2):
        response = client.post("people/inbox/resolve", headers=bearer(), json={"action": "split", "sample_ids": ids})
        assert response.status_code == 200, response.text
    row, = tables["media_voice_rejections"]
    assert [row["sample_a"], row["sample_b"]] == sorted(ids)
    assert len(client.get("people/inbox", headers=bearer()).json()["groups"]) == 2
    ignored = client.post("people/inbox/resolve", headers=bearer(), json={"action": "ignore", "sample_ids": [first["id"]]})
    assert ignored.json() == {"ignored_samples": 1}
    assert client.post("people/inbox/resolve", headers=bearer(), json={"action": "ignore", "sample_ids": ids}).status_code == 409
    assert client.post("people/inbox/resolve", headers=bearer(), json={
        "action": "ignore", "sample_ids": [foreign["id"]],
    }).status_code == 409
    assert client.get("people/inbox", headers=bearer()).json()["groups"][0]["sample_ids"] == [second["id"]]


def test_cluster_assignment_updates_voice_samples_and_queues_matching(setup, voice_samples):
    client, _, tables, _, _ = setup
    first, *_, mixed = voice_samples
    body = {"diarization_label": "SPEAKER_01", "speaker_id": SPEAKER_MOM}
    path = f"assets/{ASSET_A}/speaker-clusters"
    assert client.patch(path, headers=bearer(), json=body).status_code == 200
    assert first["speaker_id"] == mixed["speaker_id"] == SPEAKER_MOM
    assert first["is_confirmed"] is True and mixed["is_confirmed"] is False
    assert client.patch(path, headers=bearer(), json={**body, "speaker_id": None}).status_code == 200
    assert first["speaker_id"] is None and first["is_confirmed"] is False
    assert len([job for job in tables["media_jobs"] if job["job_type"] == "match_voiceprints"]) == 1
