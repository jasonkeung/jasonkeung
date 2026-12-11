import json
import subprocess
import wave
from base64 import b64decode
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import create_autospec
from uuid import uuid4

import pytest
from fastapi import HTTPException
from PIL import Image

from media.auth import Principal
from media.review import review_media
from media.storage import Blob, BlobStore
from tests.fake_pg import FakePostgres


@pytest.fixture(scope="module")
def movies(tmp_path_factory):
    directory = tmp_path_factory.mktemp("review")
    preview = directory / "preview.mp4"
    silent = directory / "silent.mp4"
    subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
        "color=red:s=160x90:r=10:d=3,drawbox=color=blue:t=fill:enable='gte(t,1.5)'",
        "-f", "lavfi", "-i", "sine=frequency=600:duration=3,volume=enable='lt(t,1.5)':volume=0",
        "-c:v", "libx264", "-g", "10", "-c:a", "aac", "-movflags", "+faststart", str(preview)
    ], check=True)
    subprocess.run([
        "ffmpeg", "-v", "error", "-i", str(preview), "-an", "-c:v", "copy", str(silent)
    ], check=True)
    return {"proxy": preview.read_bytes(), "render": silent.read_bytes()}


@pytest.fixture
def library(movies):
    principal = Principal(uuid4())
    owner = str(principal.owner_id)
    asset_id, edit_id = uuid4(), uuid4()
    db = FakePostgres()
    db.tables["media_assets"].append(dict(id=str(asset_id), owner_id=owner, storage_key="original"))
    db.tables["media_derivatives"].append(dict(
        asset_id=str(asset_id), owner_id=owner, kind="proxy", status="ready", storage_key="proxy"
    ))
    db.tables["media_edits"].append(dict(
        id=str(edit_id), owner_id=owner, output_storage_key="render", status="ready"
    ))
    store = create_autospec(BlobStore, instance=True)
    store.head.side_effect = lambda key: Blob(key, len(movies[key]), "test")
    store.get_range.side_effect = lambda key, start, end: movies[key][start:end + 1]
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(media_blob_store=store)))
    return request, principal, db, asset_id, edit_id, store


def test_audition_marks_frames_and_seeks_audio_in_same_window(library):
    request, principal, db, asset_id, _, store = library
    result = review_media(request, principal, db, asset_id=asset_id, start_ms=1000, duration_ms=1000, frames=2)
    info, image, audio = result["content"]
    assert json.loads(info["text"]) == {
        "start_ms": 1000, "end_ms": 2000, "duration_ms": 3000,
        "frames_ms": [1200, 1700], "audio": "included",
    }
    assert image["mimeType"] == "image/jpeg"
    with Image.open(BytesIO(b64decode(image["data"]))) as sheet:
        assert sheet.size == (320, 114)
        assert sheet.getpixel((80, 45))[0] > 240
        assert sheet.getpixel((240, 45))[2] > 240
    assert audio["mimeType"] == "audio/wav"
    with wave.open(BytesIO(b64decode(audio["data"]))) as track:
        assert track.getnchannels() == 1
        assert track.getframerate() == track.getnframes() == 16000
        samples = memoryview(track.readframes(16000)).cast("h")
        assert max(map(abs, samples[:6000])) < 50
        assert max(map(abs, samples[9000:])) > 1000
    store.head.assert_called_once_with("proxy")
    store.presign_get.assert_not_called()


def test_silent_edit_clamps_end_and_reports_actual_time(library):
    request, principal, db, _, edit_id, store = library
    result = review_media(request, principal, db, edit_id=edit_id, start_ms=2500, frames=1)
    info, image = result["content"]
    assert json.loads(info["text"]) == {
        "start_ms": 2500, "end_ms": 3000, "duration_ms": 3000,
        "frames_ms": [2700], "audio": "unavailable",
    }
    assert image["type"] == "image"
    store.head.assert_called_once_with("render")


def test_review_omits_audio_and_rejects_invalid_positions(library):
    request, principal, db, asset_id, _, _ = library
    result = review_media(request, principal, db, asset_id=asset_id, include_audio=False)
    assert [item["type"] for item in result["content"]] == ["text", "image"]
    assert json.loads(result["content"][0]["text"])["audio"] == "omitted"
    with pytest.raises(HTTPException, match="beyond"):
        review_media(request, principal, db, asset_id=asset_id, start_ms=3000)


def test_review_denies_foreign_pending_or_unscoped_media_before_read(library):
    request, principal, db, asset_id, edit_id, store = library
    for target in [{"asset_id": asset_id}, {"edit_id": edit_id}]:
        with pytest.raises(HTTPException, match="not found"):
            review_media(request, Principal(uuid4()), db, **target)
        for scope in ["catalog:read", "media:presign"]:
            with pytest.raises(HTTPException, match="scope"):
                review_media(request, Principal(principal.owner_id, frozenset({scope})), db, **target)
    db.tables["media_edits"][0]["status"] = "rendering"
    db.tables["media_derivatives"][0]["status"] = "pending"
    with pytest.raises(HTTPException, match="rendering"):
        review_media(request, principal, db, edit_id=edit_id)
    with pytest.raises(HTTPException, match="proxy"):
        review_media(request, principal, db, asset_id=asset_id)
    store.head.assert_not_called()


def test_review_reports_malformed_render_without_reading_external_resources(library):
    request, principal, db, _, edit_id, store = library
    data = b"#EXTM3U\n#EXTINF:10,\nhttps://invalid.test/video.ts\n"
    store.head.side_effect = lambda key: Blob(key, len(data), "test")
    store.get_range.side_effect = lambda *_: data
    with pytest.raises(HTTPException, match="Could not decode"):
        review_media(request, principal, db, edit_id=edit_id)


def test_review_range_io_is_bounded_and_seeks_are_supported(library, monkeypatch):
    request, principal, db, asset_id, _, store = library
    monkeypatch.setattr("media.review._BLOCK_BYTES", 2048)
    result = review_media(request, principal, db, asset_id=asset_id, start_ms=2000)
    assert json.loads(result["content"][0]["text"])["end_ms"] == 3000
    assert 1 < store.get_range.call_count <= 64
    for call in store.get_range.call_args_list:
        key, start, end = call.args
        assert key == "proxy"
        assert 0 < end - start + 1 <= 2048
    monkeypatch.setattr("media.review._BLOCK_BYTES", 8)
    store.get_range.reset_mock()
    with pytest.raises(HTTPException, match="budget"):
        review_media(request, principal, db, asset_id=asset_id)
    assert store.get_range.call_count == 64


def test_review_maps_both_sides_of_a_join_to_source_time(library):
    request, principal, db, asset_id, edit_id, _ = library
    db.tables["media_edits"][0]["instructions"] = {"clips": [
        {"asset_id": str(asset_id), "start_ms": 4000, "end_ms": 5500},
        {"asset_id": str(asset_id), "start_ms": 100, "end_ms": 1600},
    ]}
    result = review_media(request, principal, db, edit_id=edit_id, start_ms=1200, duration_ms=700)
    assert json.loads(result["content"][0]["text"])["source_windows"] == [
        {"index": 0, "asset_id": str(asset_id), "timeline_start_ms": 1200, "timeline_end_ms": 1500,
         "source_start_ms": 5200, "source_end_ms": 5500},
        {"index": 1, "asset_id": str(asset_id), "timeline_start_ms": 1500, "timeline_end_ms": 1900,
         "source_start_ms": 100, "source_end_ms": 500},
    ]
