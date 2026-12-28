import hashlib
from base64 import b64encode
from unittest.mock import create_autospec
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from media import auth as media_auth
from media.backfill import adopt_archive
from media.router import router
from media.storage import Blob, BlobStore, SignedPut, derivative_key
from supabase_auth import AuthVerificationError
from tests.fake_pg import FakePostgres

OWNER = str(uuid4())
OTHER = str(uuid4())
DEVICE = str(uuid4())
CREATED = "2026-05-01T12:00:00+00:00"
BODY = b"synthetic DJI footage"
SHA256 = hashlib.sha256(BODY).hexdigest()
MD5 = hashlib.md5(BODY, usedforsecurity=False)
UPLOAD = {
    "device_id": DEVICE,
    "filename": "DJI_20260501190000_0001_D.MP4",
    "sha256": SHA256,
    "size_bytes": len(BODY),
    "content_md5": b64encode(MD5.digest()).decode("ascii"),
}


def bearer(token="owner-jwt"):
    return {"Authorization": f"Bearer {token}"}


def _fake_verify(token: str) -> UUID:
    if token == "owner-jwt":
        return UUID(OWNER)
    if token == "other-jwt":
        return UUID(OTHER)
    raise AuthVerificationError("Invalid JWT")


@pytest.fixture
def setup(monkeypatch):
    monkeypatch.setenv("MEDIA_OWNER_ID", OWNER)
    monkeypatch.setattr(media_auth, "verify_supabase_token", _fake_verify)
    db = FakePostgres(created=CREATED)
    db.tables["media_devices"].append(
        {
            "id": DEVICE,
            "owner_id": OWNER,
            "name": "DJI",
            "auto_clear_verified": False,
            "created_at": CREATED,
        }
    )
    store = create_autospec(BlobStore, instance=True)
    app = FastAPI()
    app.state.db_pool = db
    app.state.media_blob_store = store
    app.include_router(router, prefix="/api/media")
    with TestClient(app, base_url="http://testserver/api/media/") as client:
        yield client, db, db.tables, store


def new_token(client, *scopes):
    response = client.post(
        "tokens", headers=bearer(), json={"name": "Mac", "scopes": scopes}
    )
    assert response.status_code == 201, response.text
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


def test_authentication_pairing_and_revocation(setup):
    client, _, tables, _ = setup
    for token, expected in ((None, 401), ("expired-jwt", 401), ("other-jwt", 403)):
        headers = bearer(token) if token else {}
        assert client.get("devices", headers=headers).status_code == expected
    assert (
        client.get("devices", headers=[(b"authorization", b"Bearer \xff")]).status_code
        == 401
    )

    response = client.post("devices", headers=bearer(), json={"name": "  Pocket  "})
    assert response.status_code == 201
    device = response.json()
    assert device["name"] == "Pocket"
    assert not device["auto_clear_verified"]
    device_url = f"devices/{device['id']}"
    assert client.patch(
        device_url, headers=bearer(), json={"auto_clear_verified": True}
    ).json()["auto_clear_verified"]
    assert (
        client.patch(
            device_url, headers=bearer(), json={"auto_clear_verified": None}
        ).status_code
        == 422
    )

    for scope in ("originals:delete", "camera:clear"):
        assert (
            client.post(
                "tokens", headers=bearer(), json={"name": "Mac", "scopes": [scope]}
            ).status_code
            == 422
        )
    record = new_token(client, "ingest:write")
    token = record.pop("token")
    assert token.startswith("dm_")
    assert (
        tables["media_api_tokens"][0]["token_hash"]
        == hashlib.sha256(token.encode()).hexdigest()
    )
    assert client.get("tokens", headers=bearer()).json() == {"tokens": [record]}
    assert client.get("devices", headers=bearer(token)).status_code == 200
    assert (
        client.patch(
            device_url, headers=bearer(token), json={"auto_clear_verified": False}
        ).status_code
        == 403
    )
    for url in ("assets", "jobs", "tokens"):
        assert client.get(url, headers=bearer(token)).status_code == 403
    assert (
        client.delete(
            "tokens", headers=bearer(), params={"token_id": record["id"]}
        ).status_code
        == 204
    )
    assert client.get("devices", headers=bearer(token)).status_code == 401


def test_ingest_checks_remote_object_and_registers_only_once(setup):
    client, _, tables, store = setup
    headers = bearer(new_token(client, "ingest:write")["token"])
    store.presign_put.return_value = SignedPut(
        "https://blob.test/put", {"If-None-Match": "*"}
    )
    tables["media_devices"].append({"id": str(uuid4()), "owner_id": OTHER})
    assert (
        client.post(
            "ingest/presign",
            headers=headers,
            json={
                **UPLOAD,
                "device_id": tables["media_devices"][-1]["id"],
            },
        ).status_code
        == 404
    )

    response = client.post("ingest/presign", headers=headers, json=UPLOAD)
    assert response.status_code == 200
    key = f"originals/{SHA256[:2]}/{SHA256}.mp4"
    assert response.json() == {
        "storage_key": key,
        "already_exists": False,
        "url": "https://blob.test/put",
        "headers": {"If-None-Match": "*"},
        "expires_in": 3600,
    }
    store.presign_put.assert_called_once_with(
        key,
        expires_in=3600,
        size_bytes=len(BODY),
        content_type="video/mp4",
        content_md5=UPLOAD["content_md5"],
        sha256=SHA256,
    )

    payload = {**UPLOAD, "etag": f'"{MD5.hexdigest()}"'}
    blob = Blob(key, len(BODY), MD5.hexdigest(), "video/mp4", SHA256)
    for invalid in (
        None,
        Blob(key, len(BODY) - 1, blob.etag, sha256=SHA256),
        Blob(key, len(BODY), "0" * 32, sha256=SHA256),
        Blob(key, len(BODY), blob.etag),
    ):
        store.head.return_value = invalid
        assert (
            client.post("ingest/complete", headers=headers, json=payload).status_code
            == 409
        )
    assert tables["media_assets"] == tables["media_jobs"] == []

    store.head.return_value = blob
    row = client.post("ingest/complete", headers=headers, json=payload).json()
    assert row["status"] == "verified"
    assert row["storage_key"] == key and row["sha256"] == SHA256
    assert (
        client.post("ingest/complete", headers=headers, json=payload).json()["id"]
        == row["id"]
    )
    assert (
        client.get(f"assets/by-hash/{SHA256}", headers=headers).json()["id"]
        == row["id"]
    )
    assert client.post("ingest/presign", headers=headers, json=UPLOAD).json() == {
        "storage_key": key,
        "already_exists": True,
    }
    jobs = client.get("jobs", headers=bearer()).json()["jobs"]
    assert len(jobs) == 2 and {job["job_type"] for job in jobs} == {
        "extract_metadata",
        "generate_proxy",
    }

    store.head.return_value = None
    repair = client.post(
        "ingest/presign", headers=headers, json={**UPLOAD, "filename": "copy.mov"}
    ).json()
    assert repair["already_exists"] is False and repair["storage_key"] == key


@pytest.mark.parametrize(
    ("endpoint", "extra"),
    [("presign", {}), ("complete", {"etag": MD5.hexdigest()})],
)
def test_ingest_rejects_dji_preview_files(setup, endpoint, extra):
    client, _, tables, store = setup
    headers = bearer(new_token(client, "ingest:write")["token"])
    key = f"originals/{SHA256[:2]}/{SHA256}.lrf"
    store.presign_put.return_value = SignedPut("https://blob.test/put", {})
    store.head.return_value = Blob(key, len(BODY), MD5.hexdigest(), "video/mp4", SHA256)
    response = client.post(
        f"ingest/{endpoint}",
        headers=headers,
        json={**UPLOAD, **extra, "filename": "DJI_20260501190000_0001_D.LRF"},
    )

    assert response.status_code == 422
    assert [error["loc"] for error in response.json()["detail"]] == [
        ["body", "filename"]
    ]
    store.presign_put.assert_not_called()
    store.head.assert_not_called()
    assert tables["media_assets"] == tables["media_jobs"] == []


def test_library_pagination_scope_and_original_download(setup):
    client, _, tables, store = setup
    old_id, new_id, foreign_id = str(uuid4()), str(uuid4()), str(uuid4())
    old = {
        "id": old_id,
        "owner_id": OWNER,
        "filename": "old.mp4",
        "media_type": "video",
        "status": "adopted",
        "captured_at": "2026-04-30T00:00:00+00:00",
        "storage_key": "Trip/DCIM/folder/old.mp4",
        "created_at": CREATED,
        "device_id": DEVICE,
    }
    tables["media_assets"].extend(
        [
            old,
            {**old, "id": new_id, "captured_at": CREATED},
            {**old, "id": foreign_id, "owner_id": OTHER},
            {**old, "id": str(uuid4()), "media_type": "image"},
            {**old, "id": str(uuid4()), "status": "verified"},
            {**old, "id": str(uuid4()), "device_id": str(uuid4())},
        ]
    )
    thumbnail = derivative_key(UUID(new_id), "thumbnail")
    tables["media_derivatives"].extend(
        [
            {
                "owner_id": OWNER,
                "asset_id": new_id,
                "kind": "thumbnail",
                "status": "ready",
                "storage_key": thumbnail,
            },
            {
                "owner_id": OWNER,
                "asset_id": new_id,
                "kind": "proxy",
                "status": "failed",
                "storage_key": None,
            },
        ]
    )
    store.presign_get.return_value = "https://blob.test/media"
    first = client.get(
        "assets",
        params={
            "media_type": "video",
            "status": "adopted",
            "device_id": DEVICE,
            "limit": 1,
        },
        headers=bearer(),
    ).json()
    assert first["next_offset"] == 1
    [asset] = first["assets"]
    assert asset["id"] == new_id
    assert asset["derivatives"] == {
        "thumbnail": {"status": "ready", "url": "https://blob.test/media"},
        "proxy": {"status": "failed", "url": None},
    }
    store.presign_get.assert_called_once_with(thumbnail, expires_in=300)

    read_only = bearer(new_token(client, "catalog:read")["token"])
    second = client.get(
        "assets",
        params={
            "media_type": "video",
            "status": "adopted",
            "device_id": DEVICE,
            "limit": 1,
            "offset": 1,
        },
        headers=read_only,
    ).json()
    assert second["next_offset"] is None and second["assets"][0]["id"] == old_id
    assert (
        client.get(f"assets/{new_id}", headers=read_only).json()["derivatives"][
            "thumbnail"
        ]["url"]
        is None
    )
    assert client.get(f"assets/{foreign_id}", headers=read_only).status_code == 404
    assert client.get(f"assets/{old_id}/url", headers=read_only).status_code == 403
    assert (
        client.get(f"assets/{new_id}/url?kind=proxy", headers=bearer()).status_code
        == 404
    )

    url = client.get(f"assets/{old_id}/url?kind=original&download=1", headers=bearer())
    assert url.json() == {"url": "https://blob.test/media", "expires_in": 300}
    store.presign_get.assert_called_with(
        old["storage_key"], expires_in=300, filename="old.mp4"
    )


def test_backfill_preserves_keys_and_can_retry_without_moving_objects(setup):
    _, db, tables, store = setup
    stem = "Trips/East/DCIM/100MEDIA/DJI_20260501190000_0001_D"
    key = f"{stem}.MP4"
    store.list_prefix.side_effect = lambda prefix: iter(
        [
            Blob(key, 20, "multipart-etag-3"),
            Blob(f"{stem}.lrf", 20, "preview-etag"),
            Blob("Trip/DCIM/100MEDIA/._sample.MP4", 20, "ignored"),
            Blob("Trip/DCIM/100MEDIA/.DS_Store", 20, "ignored"),
            Blob("__dji-transfer-probe__/DCIM/fake.MP4", 20, "ignored"),
            Blob("originals/xx/outside.MP4", 20, "ignored"),
        ]
    )
    owner = UUID(OWNER)
    assert adopt_archive(store, None, owner) == 1
    assert tables["media_assets"] == []
    for _ in range(2):
        assert (
            adopt_archive(
                store, db, owner, camera_timezone=ZoneInfo("America/New_York")
            )
            == 1
        )
    [row] = tables["media_assets"]
    assert row["storage_key"] == key
    assert row["sha256"] is None
    assert row["status"] == "adopted" and row["etag"] == "multipart-etag-3"
    assert row["captured_at"] == "2026-05-01T19:00:00-04:00"
    assert len(tables["media_jobs"]) == 2
    store.get_range.assert_not_called()
    store.put_if_absent.assert_not_called()


def test_web_upload_is_owner_only_and_deduplicates_with_collection_and_note(setup):
    client, _, tables, store = setup
    store.put_if_absent.return_value = True

    ingest_token = new_token(client, "ingest:write")["token"]
    for headers, expected in (
        ({}, 401),
        (bearer("other-jwt"), 403),
        (bearer(ingest_token), 403),
    ):
        resp = client.post(
            "upload",
            headers=headers,
            files={"file": ("bounce.mp4", b"video-data", "video/mp4")},
        )
        assert resp.status_code == expected

    # Create a collection first
    col_resp = client.post(
        "collections",
        headers=bearer(),
        json={"name": "Geometric Physics 2D", "description": "2D sim refs"},
    )
    assert col_resp.status_code == 201
    collection_id = col_resp.json()["id"]

    # Reject non-multipart, unsupported extensions, empty files, unknown collection
    assert client.post("upload", headers=bearer(), json={"x": 1}).status_code == 415
    assert (
        client.post(
            "upload",
            headers=bearer(),
            files={"file": ("script.txt", b"hello", "text/plain")},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "upload",
            headers=bearer(),
            files={"file": ("empty.mp4", b"", "video/mp4")},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "upload",
            headers=bearer(),
            files={"file": ("clip.mp4", b"video-data", "video/mp4")},
            data={"collection_id": str(uuid4())},
        ).status_code
        == 404
    )

    payload = b"synthetic 2d geometric physics reference video"
    expected_sha = hashlib.sha256(payload).hexdigest()
    expected_md5 = hashlib.md5(payload, usedforsecurity=False).hexdigest()

    upload_resp = client.post(
        "upload",
        headers=bearer(),
        files={"file": ("/nested/ring-escape.webm", payload, "video/webm")},
        data={
            "collection_id": collection_id,
            "note": "  Ball accelerates 5% per bounce  ",
        },
    )
    assert upload_resp.status_code == 201, upload_resp.text
    body = upload_resp.json()
    assert body["already_exists"] is False
    assert body["collection_id"] == collection_id
    asset = body["asset"]
    assert asset["filename"] == "ring-escape.webm"
    assert asset["media_type"] == "video"
    assert asset["content_type"] == "video/webm"
    assert asset["sha256"] == expected_sha
    assert asset["etag"] == expected_md5
    assert asset["device_id"] is None
    assert asset["derivatives"]["proxy"]["status"] == "pending"
    store.put_if_absent.assert_called_once()
    call_kwargs = store.put_if_absent.call_args.kwargs
    assert call_kwargs["content_type"] == "video/webm"
    assert call_kwargs["sha256"] == expected_sha

    # Asset is attached to collection and note is stored
    col_detail = client.get(f"collections/{collection_id}", headers=bearer()).json()
    assert [a["id"] for a in col_detail["assets"]] == [asset["id"]]
    note_resp = client.get(f"assets/{asset['id']}/note", headers=bearer()).json()
    assert note_resp["user_note"] == "Ball accelerates 5% per bounce"

    # Re-uploading identical bytes deduplicates without calling put_if_absent again
    dup_resp = client.post(
        "upload",
        headers=bearer(),
        files={"file": ("copy.mp4", payload, "video/mp4")},
        data={"collection_id": collection_id},
    )
    assert dup_resp.status_code == 201, dup_resp.text
    assert dup_resp.json()["already_exists"] is True
    assert dup_resp.json()["asset"]["id"] == asset["id"]
    assert store.put_if_absent.call_count == 1

    # Listing assets filtered by collection_id returns only collection members
    other_resp = client.post(
        "upload",
        headers=bearer(),
        files={"file": ("standalone.mp4", b"other-video-bytes", "video/mp4")},
    )
    assert other_resp.status_code == 201
    filtered = client.get(
        f"assets?collection_id={collection_id}", headers=bearer()
    ).json()
    assert [a["id"] for a in filtered["assets"]] == [asset["id"]]
