import hashlib
from abc import ABC, abstractmethod
from base64 import b64encode
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import BinaryIO
from urllib.parse import quote
from uuid import UUID

from botocore.exceptions import BotoCoreError, ClientError

DERIVATIVE_FILENAMES = {
    "thumbnail": "thumb.jpg",
    "proxy": "proxy_720p.mp4",
    "audio": "audio.m4a",
}


def original_key(sha256: str, filename: str) -> str:
    return f"originals/{sha256[:2]}/{sha256}{PurePosixPath(filename).suffix.lower()}"


def derivative_key(asset_id: UUID, kind: str) -> str:
    return f"derivatives/{asset_id}/{DERIVATIVE_FILENAMES[kind]}"


def portrait_key(speaker_id: UUID, portrait_id: UUID) -> str:
    return f"portraits/{speaker_id}/{portrait_id}.jpg"


def keyframe_key(asset_id: UUID, timestamp_ms: int) -> str:
    return f"derivatives/{asset_id}/keyframes/kf_{max(0, int(timestamp_ms))}.jpg"


def edit_output_key(edit_id: UUID, quality: str = "proxy") -> str:
    if quality == "proxy":
        return f"edits/{edit_id}/render_720p.mp4"
    if quality == "original":
        return f"edits/{edit_id}/render_original.mp4"
    raise ValueError(f"Unsupported edit render quality: {quality}")


def external_edit_output_key(edit_id: UUID) -> str:
    return f"edits/{edit_id}/external.mp4"


def normalized_etag(etag: str) -> str:
    return etag.removeprefix('"').removesuffix('"')


@dataclass(frozen=True)
class Blob:
    key: str
    size_bytes: int
    etag: str
    content_type: str | None = None
    sha256: str | None = None


@dataclass(frozen=True)
class SignedPut:
    url: str
    headers: dict[str, str]


class StorageError(Exception):
    """The blob service could not fulfill the request."""


class BlobStore(ABC):
    @abstractmethod
    def put_if_absent(
        self, key: str, body: BinaryIO, *, content_type: str, sha256: str | None = None
    ) -> bool:
        """Write from the stream's current position; return false if the key already exists."""

    @abstractmethod
    def head(self, key: str) -> Blob | None:
        """Return object metadata, or None if the key does not exist."""

    @abstractmethod
    def delete(self, key: str) -> None:
        """Delete the object if it exists."""

    @abstractmethod
    def get_range(self, key: str, start: int, end: int) -> bytes:
        """Read an inclusive byte range."""

    @abstractmethod
    def presign_get(
        self, key: str, *, expires_in: int, filename: str | None = None
    ) -> str:
        """Sign a read; a filename requests attachment disposition."""

    @abstractmethod
    def presign_put(
        self,
        key: str,
        *,
        expires_in: int,
        size_bytes: int,
        content_type: str,
        content_md5: str,
        sha256: str,
    ) -> SignedPut:
        """Sign a conditional write and return the headers the uploader must send."""

    def presign_put_output(
        self, key: str, *, expires_in: int, content_type: str
    ) -> SignedPut:
        """Sign an output upload whose final size and hash are computed by a remote worker."""
        raise NotImplementedError("BlobStore does not support unbounded presigned PUT")

    @abstractmethod
    def list_prefix(self, prefix: str) -> Iterator[Blob]:
        """Iterate the objects whose exact keys start with the prefix."""


class R2BlobStore(BlobStore):
    def __init__(self, client, bucket: str):
        self._client = client
        self._bucket = bucket

    def put_if_absent(
        self, key: str, body: BinaryIO, *, content_type: str, sha256: str | None = None
    ) -> bool:
        offset = body.tell()
        digest = hashlib.md5(usedforsecurity=False)
        try:
            for chunk in iter(lambda: body.read(1024 * 1024), b""):
                digest.update(chunk)
        finally:
            body.seek(offset)
        params = {
            "Bucket": self._bucket,
            "Key": key,
            "Body": body,
            "ContentType": content_type,
            "ContentMD5": b64encode(digest.digest()).decode("ascii"),
            "IfNoneMatch": "*",
        }
        if sha256 is not None:
            params["Metadata"] = {"sha256": sha256}
        try:
            self._client.put_object(**params)
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] == 412:
                return False
            raise StorageError("Could not put object") from None
        except BotoCoreError:
            raise StorageError("Could not put object") from None
        return True

    def head(self, key: str) -> Blob | None:
        try:
            result = self._client.head_object(Bucket=self._bucket, Key=key)
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                return None
            raise StorageError("Could not read object metadata") from None
        except BotoCoreError:
            raise StorageError("Could not read object metadata") from None
        return Blob(
            key,
            result["ContentLength"],
            normalized_etag(result["ETag"]),
            result.get("ContentType"),
            result.get("Metadata", {}).get("sha256"),
        )

    def delete(self, key: str) -> None:
        try:
            self._client.delete_object(Bucket=self._bucket, Key=key)
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
                raise StorageError("Could not delete object") from None
        except BotoCoreError:
            raise StorageError("Could not delete object") from None

    def get_range(self, key: str, start: int, end: int) -> bytes:
        if start < 0 or end < start:
            raise ValueError("Invalid byte range")
        try:
            result = self._client.get_object(
                Bucket=self._bucket, Key=key, Range=f"bytes={start}-{end}"
            )
            with result["Body"] as body:
                return body.read()
        except (ClientError, BotoCoreError):
            raise StorageError("Could not read object range") from None

    def _presign(self, method: str, key: str, expires_in: int, **params) -> str:
        try:
            return self._client.generate_presigned_url(
                method,
                Params={"Bucket": self._bucket, "Key": key, **params},
                ExpiresIn=expires_in,
            )
        except (ClientError, BotoCoreError):
            raise StorageError("Could not sign object URL") from None

    def presign_get(
        self, key: str, *, expires_in: int, filename: str | None = None
    ) -> str:
        if filename is None:
            return self._presign("get_object", key, expires_in)
        disposition = f"attachment; filename*=UTF-8''{quote(filename, safe='')}"
        return self._presign(
            "get_object", key, expires_in, ResponseContentDisposition=disposition
        )

    def presign_put(
        self,
        key: str,
        *,
        expires_in: int,
        size_bytes: int,
        content_type: str,
        content_md5: str,
        sha256: str,
    ) -> SignedPut:
        url = self._presign(
            "put_object",
            key,
            expires_in,
            ContentLength=size_bytes,
            ContentType=content_type,
            ContentMD5=content_md5,
            IfNoneMatch="*",
            Metadata={"sha256": sha256},
        )
        return SignedPut(
            url,
            {
                "Content-Length": str(size_bytes),
                "Content-Type": content_type,
                "Content-MD5": content_md5,
                "If-None-Match": "*",
                "x-amz-meta-sha256": sha256,
            },
        )

    def presign_put_output(
        self, key: str, *, expires_in: int, content_type: str
    ) -> SignedPut:
        url = self._presign(
            "put_object",
            key,
            expires_in,
            ContentType=content_type,
        )
        return SignedPut(url, {"Content-Type": content_type})

    def list_prefix(self, prefix: str) -> Iterator[Blob]:
        try:
            pages = self._client.get_paginator("list_objects_v2").paginate(
                Bucket=self._bucket, Prefix=prefix
            )
            for page in pages:
                for item in page.get("Contents", []):
                    yield Blob(item["Key"], item["Size"], normalized_etag(item["ETag"]))
        except (ClientError, BotoCoreError):
            raise StorageError("Could not list objects") from None
