import hashlib
from base64 import b64encode
from io import BytesIO
from urllib.parse import parse_qs, unquote, urlsplit

import boto3
import pytest
from botocore.config import Config
from botocore.response import StreamingBody
from botocore.stub import Stubber

from media.storage import Blob, R2BlobStore, StorageError

BUCKET = "archive-fixture"
KEY = "derivatives/fixture/thumb.jpg"


@pytest.fixture
def r2():
    client = boto3.client(
        "s3",
        endpoint_url="https://r2.test",
        region_name="auto",
        aws_access_key_id="synthetic-access-key",
        aws_secret_access_key="synthetic-secret-key",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )
    return client, R2BlobStore(client, BUCKET)


def test_conditional_put_sends_md5_and_does_not_retry_as_overwrite(r2):
    client, store = r2
    body = BytesIO(b"ignoreblob")
    body.seek(6)
    expected = {
        "Bucket": BUCKET,
        "Key": KEY,
        "Body": body,
        "ContentType": "image/jpeg",
        "ContentMD5": b64encode(
            hashlib.md5(b"blob", usedforsecurity=False).digest()
        ).decode(),
        "IfNoneMatch": "*",
    }
    with Stubber(client) as stub:
        stub.add_response("put_object", {}, expected)
        stub.add_client_error(
            "put_object",
            "PreconditionFailed",
            http_status_code=412,
            expected_params=expected,
        )
        assert store.put_if_absent(KEY, body, content_type="image/jpeg") is True
        assert body.tell() == 6
        assert store.put_if_absent(KEY, body, content_type="image/jpeg") is False
        stub.assert_no_pending_responses()


def test_presigned_put_requires_the_returned_headers(r2):
    _, store = r2
    signed = store.presign_put(
        KEY,
        expires_in=3600,
        size_bytes=4,
        content_type="image/jpeg",
        content_md5="x" * 22 + "==",
        sha256="a" * 64,
    )
    url = urlsplit(signed.url)
    query = parse_qs(url.query)
    assert unquote(url.path) == f"/{BUCKET}/{KEY}"
    assert query["X-Amz-Expires"] == ["3600"]
    assert set(query["X-Amz-SignedHeaders"][0].split(";")) == {
        "content-length",
        "content-md5",
        "content-type",
        "host",
        "if-none-match",
        "x-amz-meta-sha256",
    }
    assert signed.headers["If-None-Match"] == "*"
    assert signed.headers["Content-Length"] == "4"


def test_head_normalizes_etag_but_does_not_hide_permission_failure(r2):
    client, store = r2
    args = {"Bucket": BUCKET, "Key": KEY}
    with Stubber(client) as stub:
        stub.add_response(
            "head_object",
            {"ContentLength": 4, "ETag": '"etag"', "Metadata": {"sha256": "digest"}},
            args,
        )
        stub.add_client_error(
            "head_object", "NotFound", http_status_code=404, expected_params=args
        )
        stub.add_client_error(
            "head_object", "AccessDenied", http_status_code=403, expected_params=args
        )
        assert store.head(KEY) == Blob(KEY, 4, "etag", sha256="digest")
        assert store.head(KEY) is None
        with pytest.raises(StorageError):
            store.head(KEY)


def test_range_closes_body_and_listing_iterates_exact_keys(r2):
    client, store = r2
    prefix = "Trip/DCIM/"
    first = f"{prefix}with a space.MP4"
    second = f"{prefix}å.mp4"
    raw = BytesIO(b"contents")
    with Stubber(client) as stub:
        stub.add_response(
            "get_object",
            {"Body": StreamingBody(raw, 8)},
            {
                "Bucket": BUCKET,
                "Key": first,
                "Range": "bytes=2-9",
            },
        )
        stub.add_response(
            "list_objects_v2",
            {
                "Contents": [{"Key": first, "Size": 8, "ETag": '"first"'}],
                "IsTruncated": True,
                "NextContinuationToken": "next",
            },
            {"Bucket": BUCKET, "Prefix": prefix},
        )
        stub.add_response(
            "list_objects_v2",
            {"Contents": [{"Key": second, "Size": 4, "ETag": '"second"'}]},
            {"Bucket": BUCKET, "Prefix": prefix, "ContinuationToken": "next"},
        )
        assert store.get_range(first, 2, 9) == b"contents"
        assert raw.closed
        assert list(store.list_prefix(prefix)) == [
            Blob(first, 8, "first"),
            Blob(second, 4, "second"),
        ]
        stub.assert_no_pending_responses()


def test_presign_download_keeps_unicode_name_in_attachment_disposition(r2):
    _, store = r2
    query = parse_qs(
        urlsplit(store.presign_get(KEY, expires_in=300, filename='å".mp4')).query
    )
    assert query["response-content-disposition"] == [
        "attachment; filename*=UTF-8''%C3%A5%22.mp4"
    ]


def test_conditional_put_includes_sha256_metadata_when_supplied(r2):
    client, store = r2
    body = BytesIO(b"video-bytes")
    digest = hashlib.sha256(b"video-bytes").hexdigest()
    expected = {
        "Bucket": BUCKET,
        "Key": KEY,
        "Body": body,
        "ContentType": "video/mp4",
        "ContentMD5": b64encode(
            hashlib.md5(b"video-bytes", usedforsecurity=False).digest()
        ).decode(),
        "IfNoneMatch": "*",
        "Metadata": {"sha256": digest},
    }
    with Stubber(client) as stub:
        stub.add_response("put_object", {}, expected)
        assert (
            store.put_if_absent(KEY, body, content_type="video/mp4", sha256=digest)
            is True
        )
        stub.assert_no_pending_responses()
