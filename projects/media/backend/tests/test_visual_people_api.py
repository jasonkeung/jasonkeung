from io import BytesIO

import pytest
from PIL import Image

from media.storage import Blob, derivative_key, keyframe_key
from tests import test_media_mcp
from tests.test_media_mcp import (
    ASSET_A,
    ASSET_B,
    FOREIGN,
    FOREIGN_SPEAKER,
    OWNER,
    SPEAKER_ALEX,
    SPEAKER_MOM,
    bearer,
    new_token,
    rpc,
    tool_call,
    tool_data,
    tool_result,
    utterance,
)


setup = test_media_mcp.setup


def picture(size=(120, 80), *, orientation=1):
    image = Image.new("RGB", size, "red")
    exif = Image.Exif()
    exif[274] = orientation
    exif[315] = "Private author"
    encoded = BytesIO()
    image.save(encoded, "JPEG", exif=exif)
    return encoded.getvalue()


def mock_storage(store):
    objects = {}

    def put(key, body, *, content_type):
        assert content_type == "image/jpeg"
        objects[key] = body.read()
        return True

    store.put_if_absent.side_effect = put
    store.head.side_effect = lambda key: Blob(key, len(objects[key]), "test") if key in objects else None
    store.get_range.side_effect = lambda key, start, end: objects[key][start:end + 1]
    store.delete.side_effect = lambda key: objects.pop(key, None)
    store.presign_get.side_effect = lambda key, **_: f"https://media.example.test/{key}"
    return objects


def appearance(asset, frame, speaker, state, score=0.8):
    return dict(owner_id=OWNER, asset_id=asset, frame_ms=frame, speaker_id=speaker, state=state, score=score)


def photo(tables):
    row = next(asset for asset in tables["media_assets"] if asset["id"] == ASSET_B)
    row.update(media_type="image", filename="photo.jpg")
    key = derivative_key(ASSET_B, "thumbnail")
    tables["media_derivatives"].append(
        dict(owner_id=OWNER, asset_id=ASSET_B, kind="thumbnail", status="ready", storage_key=key)
    )
    return key


def test_portrait_multipart_limits_exif_and_scope(setup):
    client, _, tables, store, _ = setup
    objects = mock_storage(store)
    path = f"speakers/{SPEAKER_MOM}/portraits"
    jpeg = picture((1300, 900), orientation=6)
    result = client.post(path, headers=bearer(), files={"file": ("person.jpg", jpeg, "image/jpeg")})
    assert result.status_code == 201, result.text
    portrait = result.json()
    key, = objects
    assert portrait["status"] == "pending" and portrait["url"].endswith(key)
    assert key == f"portraits/{SPEAKER_MOM}/{portrait['id']}.jpg"
    with Image.open(BytesIO(objects[key])) as image:
        assert image.mode == "RGB" and image.size == (709, 1024) and not image.getexif()
    reader = bearer(new_token(client, "catalog:read")["token"])
    listed = client.get(path, headers=reader).json()["portraits"]
    assert {**listed[0], "url": portrait["url"]} == portrait
    assert "url" not in listed[0] and "storage_key" not in listed[0] and "embedding" not in listed[0]
    assert client.post(path, headers=reader, files={"file": ("a.jpg", jpeg)}).status_code == 403
    assert client.get(f"speakers/{FOREIGN_SPEAKER}/portraits", headers=reader).status_code == 404
    for data, status in (
        (b"x" * (10 * 1024**2 + 1), 413),
        (b"x" * (10 * 1024**2 + 70_000), 413),
        (picture((5001, 5000)), 413),
        (b"not an image", 422),
    ):
        assert client.post(path, headers=bearer(), files={"file": ("a.jpg", data)}).status_code == status
    assert len(tables["media_person_portraits"]) == 1


def test_portrait_asset_crop_provenance_and_removing_last_ready(setup):
    client, _, tables, store, _ = setup
    objects = mock_storage(store)
    objects[photo(tables)] = picture()
    path = f"speakers/{SPEAKER_MOM}/portraits"
    payload = {"asset_id": ASSET_B, "crop": {"x": .25, "y": .5, "width": .5, "height": .5}}
    response = client.post(path, headers=bearer(), json=payload)
    assert response.status_code == 201, response.text
    portrait, = tables["media_person_portraits"]
    with Image.open(BytesIO(objects[portrait["storage_key"]])) as image:
        assert image.size == (60, 40) and not image.getexif()
    assert client.post(path, headers=bearer(), json={**payload, "frame_ms": 1}).status_code == 404
    assert client.post(path, headers=bearer(), json={**payload, "asset_id": FOREIGN}).status_code == 404
    assert client.post(path, headers=bearer(), json={**payload, "crop": {**payload["crop"], "width": .9}}).status_code == 422

    frame_key = keyframe_key(ASSET_A, 4000)
    objects[frame_key] = picture()
    frame = dict(owner_id=OWNER, asset_id=ASSET_A, source_kind="visual", start_ms=4000,
                 metadata={"frame_key": portrait["storage_key"]})
    tables["media_moments"].append(frame)
    video = {"asset_id": ASSET_A, "frame_ms": 4000}
    assert client.post(path, headers=bearer(), json=video).status_code == 404
    frame["metadata"] = {"frame_key": frame_key}
    second = client.post(path, headers=bearer(), json=video)
    assert second.status_code == 201, second.text
    for row in tables["media_person_portraits"]:
        row["status"] = "ready"
    tables["media_visual_people"].extend([
        appearance(ASSET_A, 4000, SPEAKER_MOM, "suggested"),
        appearance(ASSET_A, 5000, SPEAKER_MOM, "confirmed"),
        appearance(ASSET_B, 0, SPEAKER_MOM, "rejected"),
        appearance(ASSET_B, 0, SPEAKER_ALEX, "suggested"),
    ])
    assert client.delete(f"{path}/{portrait['id']}", headers=bearer()).status_code == 204
    assert portrait["storage_key"] not in objects
    assert len(tables["media_visual_people"]) == 4
    assert client.delete(f"{path}/{second.json()['id']}", headers=bearer()).status_code == 204
    assert {(row["speaker_id"], row["state"]) for row in tables["media_visual_people"]} == {
        (SPEAKER_MOM, "confirmed"), (SPEAKER_MOM, "rejected"), (SPEAKER_ALEX, "suggested"),
    }


def test_inbox_and_explicit_review_keep_presence_separate(setup):
    client, _, tables, store, _ = setup
    mock_storage(store)
    thumbnail = photo(tables)
    key = keyframe_key(ASSET_A, 0)
    tables["media_moments"][0].update(source_kind="visual", metadata={"frame_key": key})
    tables["media_visual_people"].extend([
        appearance(ASSET_A, 0, SPEAKER_MOM, "suggested", .9),
        appearance(ASSET_B, 0, SPEAKER_ALEX, "suggested", .8),
        {**appearance(FOREIGN, 0, FOREIGN_SPEAKER, "suggested", .999), "owner_id": "foreign"},
    ])
    reader = bearer(new_token(client, "catalog:read")["token"])
    writer = bearer(new_token(client, "annotations:write")["token"])
    inbox = "people/visual-inbox"
    assert client.get(inbox, headers=writer).status_code == 403
    page = client.get(f"{inbox}?limit=1", headers=reader).json()
    assert page["suggestions"][0]["asset_id"] == ASSET_A
    assert "frame_url" not in page["suggestions"][0] and page["next_offset"] == 1
    assert client.get(inbox, headers=bearer()).json()["suggestions"][0]["frame_url"].endswith(key)
    last = client.get(f"{inbox}?limit=1&offset=1", headers=bearer()).json()
    assert last["suggestions"][0]["frame_url"].endswith(thumbnail) and last["next_offset"] is None

    path = f"assets/{ASSET_A}/visible-people/0/{SPEAKER_MOM}"
    for _ in range(2):
        response = client.put(path, headers=writer, json={"state": "confirmed"})
        assert response.status_code == 200 and response.json()["score"] == .9
    report = client.get(f"assets/{ASSET_A}/people", headers=reader).json()
    assert report["visible"][0]["name"] == report["heard"][0]["name"] == "Mom"
    assert report["suggestions"] == []
    mom = next(row for row in client.get("speakers", headers=reader).json()["speakers"] if row["id"] == SPEAKER_MOM)
    assert mom["visual_asset_count"] == mom["asset_count"] == 1
    assert client.put(path, headers=writer, json={"state": "suggested"}).status_code == 422
    assert client.put(f"assets/{FOREIGN}/visible-people/0/{SPEAKER_MOM}", headers=writer,
                      json={"state": "confirmed"}).status_code == 404
    assert client.delete(path, headers=writer).status_code == 204
    assert client.get(f"assets/{ASSET_A}/people", headers=reader).json()["visible"] == []
    assert {(row["asset_id"], row["job_type"]) for row in tables["media_jobs"]} == {
        (ASSET_A, "synthesize_clip"), (ASSET_A, "refresh_day_note"),
    }


def test_person_deletion_refreshes_speech_and_visual_only_assets_and_day_response(setup):
    client, _, tables, _, _ = setup
    tables["media_visual_people"].append(appearance(ASSET_B, 0, SPEAKER_MOM, "confirmed"))
    tables["media_day_notes"].append(dict(
        owner_id=OWNER, day_date="2026-05-01", people_ids=[SPEAKER_MOM], visible_people_ids=[SPEAKER_ALEX],
    ))
    day = client.get("days/notes", headers=bearer()).json()["notes"][0]
    assert day["heard_people_ids"] == day["people_ids"] == [SPEAKER_MOM]
    assert day["visible_people_ids"] == [SPEAKER_ALEX]
    assert client.delete(f"speakers/{SPEAKER_MOM}", headers=bearer()).status_code == 204
    assert tables["media_visual_people"] == []
    jobs = {(row["asset_id"], row["job_type"]) for row in tables["media_jobs"]}
    assert {(asset, job) for asset in (ASSET_A, ASSET_B) for job in ("synthesize_clip", "refresh_day_note")} <= jobs
    assert tables["media_utterances"][0]["speaker_id"] is None


@pytest.mark.parametrize("hybrid", [False, True])
def test_search_filter_and_names_follow_frame_and_speech_overlap(setup, hybrid):
    client, _, tables, _, app = setup
    tables["media_visual_people"].extend([
        appearance(ASSET_B, 0, SPEAKER_MOM, "confirmed"),
        appearance(ASSET_A, 0, SPEAKER_MOM, "suggested"),
    ])
    tables["media_utterances"].append(utterance(
        ASSET_B, 0, 1000, "noise", speaker_id=SPEAKER_MOM, is_background=True,
    ))
    tables["media_moments"].extend([
        dict(tables["media_moments"][0], id=f"photo-{index}", asset_id=ASSET_B, start_ms=index * 1000,
             end_ms=(index + 1) * 1000, source_kind="visual")
        for index in range(2)
    ])
    if hybrid:
        from unittest.mock import Mock

        app.state.media_embedding_provider = Mock()
        app.state.media_embedding_provider.embed.return_value = [1., 0.]
        for row in tables["media_moments"]:
            row["embedding"] = [1., 0.]

    for presence, expected in (
        ("visible", {(ASSET_B, 0)}), ("heard", {(ASSET_A, 0)}), ("either", {(ASSET_B, 0), (ASSET_A, 0)}),
    ):
        response = client.get("search", headers=bearer(), params={
            "q": "first words", "person_id": SPEAKER_MOM, "presence": presence, "rerank": False,
        })
        assert response.status_code == 200, response.text
        rows = response.json()["results"]
        assert {(row["asset_id"], row["start_ms"]) for row in rows} == expected
        for row in rows:
            expected_person = [{"speaker_id": SPEAKER_MOM, "name": "Mom"}]
            if row["asset_id"] == ASSET_A:
                assert row["heard_people"] == expected_person and row["visible_people"] == []
            else:
                assert row["visible_people"] == expected_person
                assert all(person["speaker_id"] != SPEAKER_MOM for person in row["heard_people"])
    assert client.get("search", headers=bearer(), params={"q": "first", "presence": "wrong"}).status_code == 422


def test_hosted_visual_people_tools_and_scopes(setup):
    client, _, tables, store, _ = setup
    objects = mock_storage(store)
    objects[photo(tables)] = picture()
    read = new_token(client, "catalog:read")["token"]
    listed = tool_result(rpc(client, read, "tools/list"))
    names = {tool["name"] for tool in listed["tools"]}
    assert {"get_asset_people", "get_visual_inbox", "list_person_portraits"} <= names
    args = {"asset_id": ASSET_B, "speaker_id": SPEAKER_MOM}
    assert tool_data(tool_call(client, read, "create_portrait_from_asset", args), is_error=True)
    created = tool_data(tool_call(client, "owner-jwt", "create_portrait_from_asset", args))
    assert created["status"] == "pending"
    portraits = tool_data(tool_call(client, read, "list_person_portraits", {"speaker_id": SPEAKER_MOM}))
    assert portraits["portraits"][0]["id"] == created["id"] and "url" not in portraits["portraits"][0]
    tables["media_visual_people"].append(appearance(ASSET_B, 0, SPEAKER_MOM, "suggested"))
    inbox = tool_data(tool_call(client, read, "get_visual_inbox"))["suggestions"]
    assert len(inbox) == 1 and "frame_url" not in inbox[0]
    tool_data(tool_call(client, "owner-jwt", "set_visible_person", {**args, "frame_ms": 0, "state": "confirmed"}))
    assert tool_data(tool_call(client, read, "get_asset_people", {"asset_id": ASSET_B}))["visible"][0]["name"] == "Mom"
    assert tool_data(tool_call(client, read, "search_media", {
        "query": "first words", "person_id": SPEAKER_MOM, "presence": "visible",
    }))["results"] == []
    assert tool_data(tool_call(client, "owner-jwt", "delete_person_portrait", {
        "speaker_id": SPEAKER_MOM, "portrait_id": created["id"],
    })) == {"deleted": True}
