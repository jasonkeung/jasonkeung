import logging
import re
import secrets
from base64 import b64decode
from collections import defaultdict
from datetime import date
from hashlib import md5, sha256
from io import BytesIO
from math import ceil, floor
from pathlib import PurePosixPath
from tempfile import SpooledTemporaryFile
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.routing import APIRoute
from PIL import Image, ImageOps
from psycopg import errors as pg_errors
from psycopg.sql import SQL, Identifier
from psycopg.types.json import Jsonb
from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_validator,
)

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from .auth import (
    TOKEN_PREFIX,
    Authenticated,
    CatalogDB,
    Owner,
    Principal,
    Scope,
    require_scope,
    token_hash,
)
from .captions import (
    cached_track_has_language_leak,
    cached_track_stale,
    cues_from_utterances,
    format_srt,
    format_vtt,
    needs_translation,
    rebase_utterances_for_clips,
    split_long_cues,
    strip_single_unnamed_speaker,
)
from .catalog import AssetRegistration, AssetStatus, MediaType, media_format
from .config import configured_blob_store
from .indexing import (
    day_asset_anchor,
    invalidate_captions,
    lock_asset_for_transcript,
    lock_portrait_catalog,
    refresh_transcript_index,
    request_note_job,
    speaker_decision_matches,
    speaker_decisions,
)
from .languages import normalize_language
from .providers import (
    DecisionReranker,
    EmbeddingProvider,
    ProviderNotConfiguredError,
    TranslationProvider,
    translate_caption_cues,
)
from .storage import (
    DERIVATIVE_FILENAMES,
    Blob,
    BlobStore,
    StorageError,
    external_edit_output_key,
    keyframe_key,
    normalized_etag,
    original_key,
    portrait_key,
)

from .trips import suggest_trips, summarize_members
from .voiceprint_catalog import (
    apply_voice_assignment,
    confirmed_profiles,
    lock_voice_catalog,
    refresh_voice_assets,
    sample_clusters,
    suggested_speaker,
    unknown_samples,
    voice_label,
)
from .voiceprints import MODEL_VERSION, cluster_unknown_samples

LOGGER = logging.getLogger(__name__)
GET_TTL = 300
PUT_TTL = 3600
MAX_UPLOAD_BYTES = 5 * 1024**3 - 5 * 1024**2
WEB_UPLOAD_MAX_BYTES = 512 * 1024 * 1024
WEB_UPLOAD_OVERHEAD = 65536
_AWARE_DATETIME = TypeAdapter(AwareDatetime)
NAME = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
TITLE = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
SHA256_PATTERN = r"^[0-9a-f]{64}$"
TOKEN_FIELDS = ("id", "name", "scopes", "created_at")
DISPLAY_DERIVATIVES = ("thumbnail", "proxy")


class PrivateRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private_handler(request: Request) -> Response:
            try:
                response = await handler(request)
            except StorageError:
                raise HTTPException(503, "Media storage unavailable") from None
            except psycopg.Error:
                raise HTTPException(502, "Media catalog unavailable") from None
            response.headers["Cache-Control"] = "no-store"
            return response

        return private_handler


router = APIRouter(route_class=PrivateRoute)
IngestWriter = Annotated[Principal, Depends(require_scope("ingest:write"))]
CatalogReader = Annotated[Principal, Depends(require_scope("catalog:read"))]
UrlSigner = Annotated[Principal, Depends(require_scope("media:presign"))]
EditWriter = Annotated[Principal, Depends(require_scope("edits:write"))]
AnnotationWriter = Annotated[Principal, Depends(require_scope("annotations:write"))]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DeviceCreate(Input):
    name: NAME
    auto_clear_verified: bool = False


class DeviceUpdate(Input):
    name: NAME | None = None
    auto_clear_verified: bool | None = None

    @field_validator("name", "auto_clear_verified")
    @classmethod
    def reject_explicit_null(cls, value):
        if value is None:
            raise ValueError("Device fields cannot be null")
        return value


class TokenCreate(Input):
    name: NAME
    scopes: list[Scope] = Field(min_length=1, max_length=5)


class Clip(Input):
    asset_id: UUID
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)

    @model_validator(mode="after")
    def ordered_window(self):
        if self.end_ms <= self.start_ms:
            raise ValueError("end_ms must be greater than start_ms")
        return self


class CaptionOptions(Input):
    enabled: bool = True
    language: str | None = None
    burn_in: bool = False
    exclude_background: bool = True


def edit_frame(ms: int) -> int:
    return (ms * 30 + 500) // 1000


class OverlayPlacement(Input):
    start_ms: int = Field(ge=0, description="Start on the assembled timeline, in milliseconds.")
    end_ms: int = Field(gt=0, description="Exclusive end on the assembled timeline.")
    x: float = Field(default=0.1, ge=0, lt=1, description="Left edge as a fraction of frame width.")
    y: float = Field(default=0.1, ge=0, le=0.99, description="Top edge as a fraction of frame height.")
    width: float = Field(default=0.8, ge=0.05, le=1, description="Maximum fraction of frame width.")

    @model_validator(mode="after")
    def check_placement(self):
        if edit_frame(self.end_ms) <= edit_frame(self.start_ms):
            raise ValueError("Overlay must span at least one frame at 30 fps")
        if self.x + self.width > 1:
            raise ValueError("Overlay x + width must be at most 1")
        return self


class TextOverlay(OverlayPlacement):
    kind: Literal["text"]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
    font_size: float = Field(default=0.055, ge=0.02, le=0.2, description="Fraction of frame height.")
    color: Literal["white", "black"] = "white"
    background: Literal["black", "white", "none"] = "black"

    @model_validator(mode="after")
    def check_text(self):
        if self.color == self.background or any(ord(char) < 32 and char != "\n" for char in self.text):
            raise ValueError("Use contrasting text and background colors and plain text with optional newlines")
        return self


class ImageOverlay(OverlayPlacement):
    kind: Literal["image"]
    asset_id: UUID = Field(description="A verified image in this Drive, up to 64 MiB.")


Overlay = Annotated[TextOverlay | ImageOverlay, Field(discriminator="kind")]


class EditCreate(Input):
    title: TITLE
    clips: list[Clip] = Field(min_length=1, max_length=100)
    captions: CaptionOptions = Field(default_factory=CaptionOptions)
    quality: Literal["proxy", "original"] = "proxy"
    overlays: list[Overlay] = Field(default_factory=list, max_length=16)

    @model_validator(mode="after")
    def check_timeline(self):
        duration = 0
        for index, clip in enumerate(self.clips):
            end = duration + clip.end_ms - clip.start_ms
            if edit_frame(end) <= edit_frame(duration):
                raise ValueError(f"Clip {index} must span at least one frame at 30 fps")
            duration = end
        if any(layer.end_ms > duration for layer in self.overlays):
            raise ValueError("Overlay extends past the edit duration")
        return self


class SpeakerProfile(Input):
    aliases: list[str] = Field(default_factory=list)
    relationship: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""
    preferred_languages: list[str] = Field(default_factory=list, max_length=10)

    @field_validator("aliases")
    @classmethod
    def normalize_aliases(cls, value):
        aliases = {}
        for alias in value:
            if alias := alias.strip():
                if len(alias) > 80:
                    raise ValueError("Aliases must be at most 80 characters")
                aliases.setdefault(alias.casefold(), alias)
        if len(aliases) > 20:
            raise ValueError("At most 20 aliases are allowed")
        return list(aliases.values())


class SpeakerCreate(SpeakerProfile):
    name: NAME
    is_recurring: bool = True


class SpeakerUpdate(SpeakerProfile):
    name: NAME | None = None
    is_recurring: bool | None = None

    @field_validator("name", "is_recurring")
    @classmethod
    def reject_explicit_null(cls, value):
        if value is None:
            raise ValueError("Speaker fields cannot be null")
        return value


class UtteranceUpdate(Input):
    speaker_id: UUID | None = None
    is_background: bool | None = None


class SpeakerClusterUpdate(Input):
    diarization_label: Annotated[str, StringConstraints(min_length=1)]
    speaker_id: UUID | None = None
    override_manual: bool = False


class UploadManifest(Input):
    sha256: str = Field(pattern=SHA256_PATTERN)
    size_bytes: int = Field(gt=0, le=MAX_UPLOAD_BYTES, strict=True)
    content_md5: str = Field(pattern=r"^[A-Za-z0-9+/]{22}==$")

    @property
    def md5_hex(self) -> str:
        return b64decode(self.content_md5).hex()


class Upload(UploadManifest):
    device_id: UUID
    filename: str = Field(min_length=1, max_length=255)

    @field_validator("filename")
    @classmethod
    def media_filename(cls, filename: str) -> str:
        if (
            not filename.isprintable()
            or "/" in filename
            or "\\" in filename
            or not media_format(filename)
        ):
            raise ValueError(
                "Expected a supported media filename without directory components"
            )
        return filename

    @property
    def key(self) -> str:
        return original_key(self.sha256, self.filename)


SINGLE_PART_ETAG_PATTERN = r'^(?:[0-9a-fA-F]{32}|"[0-9a-fA-F]{32}")$'


class SinglePartETag(Input):
    etag: str = Field(min_length=32, max_length=34, json_schema_extra={"pattern": SINGLE_PART_ETAG_PATTERN})

    @field_validator("etag")
    @classmethod
    def single_part_etag(cls, etag: str) -> str:
        if not re.fullmatch(SINGLE_PART_ETAG_PATTERN, etag):
            raise ValueError("Expected a single-part ETag")
        return normalized_etag(etag).lower()


class UploadComplete(Upload, SinglePartETag):
    captured_at: AwareDatetime | None = None


class EditUploadBegin(UploadManifest):
    edit_id: UUID
    title: TITLE
    duration_ms: int | None = Field(default=None, gt=0)
    clips: list[Clip] = Field(default_factory=list, max_length=100)


class EditUploadComplete(SinglePartETag):
    edit_id: UUID


def _store(request: Request) -> BlobStore:
    return (
        getattr(request.app.state, "media_blob_store", None) or configured_blob_store()
    )


def _vector_literal(vector: list[float] | None) -> str | None:
    if vector is None:
        return None
    return "[" + ",".join(str(float(v)) for v in vector) + "]"


def _asset(db, principal: Principal, asset_id: UUID) -> dict:
    row = db.execute(
        "SELECT * FROM media_assets WHERE owner_id = %s AND id = %s LIMIT 1",
        (str(principal.owner_id), str(asset_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Media asset not found")
    return dict(row)


def _device(db, principal: Principal, device_id: UUID) -> dict:
    row = db.execute(
        "SELECT * FROM media_devices WHERE owner_id = %s AND id = %s LIMIT 1",
        (str(principal.owner_id), str(device_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Media device not found")
    return dict(row)


def _by_hash(db, principal: Principal, sha256: str) -> dict | None:
    row = db.execute(
        "SELECT * FROM media_assets WHERE owner_id = %s AND sha256 = %s LIMIT 1",
        (str(principal.owner_id), sha256),
    ).fetchone()
    return dict(row) if row is not None else None


def _matches_upload(blob: Blob, data: Upload) -> bool:
    return (
        blob.size_bytes == data.size_bytes
        and blob.etag.lower() == data.md5_hex
        and blob.sha256 == data.sha256
    )


@router.get("/devices")
def list_devices(principal: Authenticated, db: CatalogDB):
    if not (principal.permits("catalog:read") or principal.permits("ingest:write")):
        raise HTTPException(403, "Token scope is insufficient")
    rows = db.execute(
        "SELECT * FROM media_devices WHERE owner_id = %s ORDER BY created_at",
        (str(principal.owner_id),),
    ).fetchall()
    return {"devices": [dict(row) for row in rows]}


@router.post("/devices", status_code=201)
def create_device(data: DeviceCreate, principal: Owner, db: CatalogDB):
    row = db.execute(
        """
        INSERT INTO media_devices (owner_id, name, auto_clear_verified)
        VALUES (%s, %s, %s)
        RETURNING *
        """,
        (str(principal.owner_id), data.name, data.auto_clear_verified),
    ).fetchone()
    return dict(row)


@router.patch("/devices/{device_id}")
def update_device(device_id: UUID, data: DeviceUpdate, principal: Owner, db: CatalogDB):
    changes = data.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "At least one device field is required")
    assignments = SQL(", ").join(
        SQL("{} = %s").format(Identifier(column)) for column in changes
    )
    query = SQL(
        "UPDATE media_devices SET {} WHERE owner_id = %s AND id = %s RETURNING *"
    ).format(assignments)
    row = db.execute(
        query,
        (*changes.values(), str(principal.owner_id), str(device_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Media device not found")
    return dict(row)


@router.post("/ingest/presign")
def presign_ingest(
    request: Request, data: Upload, principal: IngestWriter, db: CatalogDB
):
    _device(db, principal, data.device_id)
    existing = _by_hash(db, principal, data.sha256)
    store = _store(request)
    key = data.key
    _, content_type = media_format(data.filename)
    if existing:
        if (
            existing["status"] != "verified"
            or existing["size_bytes"] != data.size_bytes
            or existing["etag"] != data.md5_hex
        ):
            raise HTTPException(409, "Digest conflicts with an existing catalog entry")
        key, content_type = existing["storage_key"], existing["content_type"]
        blob = store.head(key)
        if blob:
            if not _matches_upload(blob, data):
                raise HTTPException(409, "Stored object did not pass verification")
            return {"storage_key": key, "already_exists": True}
    signed = store.presign_put(
        key,
        expires_in=PUT_TTL,
        size_bytes=data.size_bytes,
        content_type=content_type,
        content_md5=data.content_md5,
        sha256=data.sha256,
    )
    return {
        "storage_key": key,
        "already_exists": False,
        "url": signed.url,
        "headers": signed.headers,
        "expires_in": PUT_TTL,
    }


@router.post("/ingest/complete")
def complete_ingest(
    request: Request, data: UploadComplete, principal: IngestWriter, db: CatalogDB
):
    _device(db, principal, data.device_id)
    existing = _by_hash(db, principal, data.sha256)
    key = (
        existing["storage_key"]
        if existing and existing["status"] == "verified"
        else data.key
    )
    blob = _store(request).head(key)
    if blob is None or data.etag != data.md5_hex or not _matches_upload(blob, data):
        raise HTTPException(409, "Uploaded object did not pass verification")

    media_type, content_type = media_format(data.filename)
    try:
        return AssetRegistration(
            storage_key=key,
            filename=data.filename,
            media_type=media_type,
            content_type=content_type,
            size_bytes=data.size_bytes,
            etag=data.etag,
            status="verified",
            captured_at=data.captured_at,
            sha256=data.sha256,
            device_id=data.device_id,
        ).register(db, principal.owner_id)
    except pg_errors.UniqueViolation:
        raise HTTPException(
            409, "Digest conflicts with an existing catalog entry"
        ) from None


def _safe_upload_filename(raw_name: str | None) -> str:
    if not raw_name:
        raise HTTPException(422, "Provide a supported media filename")
    name = PurePosixPath(raw_name.replace("\\", "/")).name.strip()
    if (
        not name
        or len(name) > 255
        or not name.isprintable()
        or "/" in name
        or "\\" in name
        or not media_format(name)
    ):
        raise HTTPException(
            422, "Expected a supported media filename without directory components"
        )
    return name


def _parse_optional_uuid(value: object, field_name: str) -> UUID | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(422, f"{field_name} must be a UUID")
    text = value.strip()
    if not text:
        return None
    try:
        return UUID(text)
    except ValueError:
        raise HTTPException(422, f"{field_name} must be a valid UUID") from None


def _parse_optional_captured_at(value: object):
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(422, "captured_at must be an ISO 8601 timestamp with timezone")
    text = value.strip()
    if not text:
        return None
    try:
        return _AWARE_DATETIME.validate_python(text)
    except ValidationError:
        raise HTTPException(
            422, "captured_at must be an ISO 8601 timestamp with timezone"
        ) from None


def _finish_web_upload(
    request: Request,
    principal: Principal,
    db,
    *,
    tmp: SpooledTemporaryFile,
    filename: str,
    sha256_hex: str,
    md5_hex: str,
    size_bytes: int,
    collection_id: UUID | None,
    note: str | None,
    captured_at,
) -> dict:
    owner_id = str(principal.owner_id)
    if collection_id is not None:
        _collection(db, owner_id, str(collection_id))

    existing = _by_hash(db, principal, sha256_hex)
    media_type, content_type = media_format(filename)
    already_exists = False
    if existing:
        if (
            existing["status"] != "verified"
            or existing["size_bytes"] != size_bytes
            or existing["etag"] != md5_hex
        ):
            raise HTTPException(409, "Digest conflicts with an existing catalog entry")
        asset = existing
        already_exists = True
    else:
        key = original_key(sha256_hex, filename)
        store = _store(request)
        tmp.seek(0)
        created = store.put_if_absent(
            key, tmp, content_type=content_type, sha256=sha256_hex
        )
        if not created:
            blob = store.head(key)
            if (
                blob is None
                or blob.size_bytes != size_bytes
                or blob.etag.lower() != md5_hex
                or (blob.sha256 is not None and blob.sha256 != sha256_hex)
            ):
                raise HTTPException(409, "Stored object did not pass verification")
        try:
            asset = AssetRegistration(
                storage_key=key,
                filename=filename,
                media_type=media_type,
                content_type=content_type,
                size_bytes=size_bytes,
                etag=md5_hex,
                status="verified",
                captured_at=captured_at,
                sha256=sha256_hex,
                device_id=None,
            ).register(db, principal.owner_id)
        except pg_errors.UniqueViolation:
            raise HTTPException(
                409, "Digest conflicts with an existing catalog entry"
            ) from None

    asset_uuid = UUID(str(asset["id"]))
    if collection_id is not None:
        add_collection_item(collection_id, asset_uuid, principal, db)
    if note:
        patch_asset_note(asset_uuid, NoteEdit(user_note=note), principal, db)

    enriched = _with_derivatives(request, [dict(asset)], principal, db)[0]
    return {
        "asset": enriched,
        "already_exists": already_exists,
        "collection_id": str(collection_id) if collection_id is not None else None,
    }


@router.post("/upload", status_code=201)
async def upload_media(request: Request, principal: Owner, db: CatalogDB):
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "multipart/form-data":
        raise HTTPException(415, "Send multipart/form-data")

    async def limited_stream():
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
            if total > WEB_UPLOAD_MAX_BYTES + WEB_UPLOAD_OVERHEAD:
                raise MultiPartException("Upload file exceeds maximum allowed size")
            yield chunk

    try:
        parser = MultiPartParser(
            request.headers, limited_stream(), max_files=1, max_fields=4
        )
        form = await parser.parse()
    except MultiPartException as exc:
        status = 413 if exc.message == "Upload file exceeds maximum allowed size" else 422
        raise HTTPException(status, exc.message) from None

    tmp = SpooledTemporaryFile(max_size=4 * 1024 * 1024)
    try:
        file = form.get("file")
        if not isinstance(file, UploadFile):
            raise HTTPException(422, "Provide a media file")
        filename = _safe_upload_filename(file.filename)
        collection_id = _parse_optional_uuid(form.get("collection_id"), "collection_id")
        captured_at = _parse_optional_captured_at(form.get("captured_at"))
        raw_note = form.get("note")
        if raw_note is not None and not isinstance(raw_note, str):
            raise HTTPException(422, "note must be a string")
        note = raw_note.strip() if isinstance(raw_note, str) else ""
        if len(note) > 2000:
            raise HTTPException(422, "note must be at most 2000 characters")

        sha_hasher = sha256()
        md5_hasher = md5(usedforsecurity=False)
        size_bytes = 0
        while chunk := await file.read(1024 * 1024):
            size_bytes += len(chunk)
            if size_bytes > WEB_UPLOAD_MAX_BYTES:
                raise HTTPException(413, "Upload file exceeds maximum allowed size")
            sha_hasher.update(chunk)
            md5_hasher.update(chunk)
            tmp.write(chunk)
        if size_bytes == 0:
            raise HTTPException(422, "Uploaded file is empty")
    finally:
        await form.close()

    try:
        return await run_in_threadpool(
            _finish_web_upload,
            request,
            principal,
            db,
            tmp=tmp,
            filename=filename,
            sha256_hex=sha_hasher.hexdigest(),
            md5_hex=md5_hasher.hexdigest(),
            size_bytes=size_bytes,
            collection_id=collection_id,
            note=note or None,
            captured_at=captured_at,
        )
    finally:
        tmp.close()


def _with_derivatives(
    request: Request, rows: list[dict], principal: Principal, db, *, kinds=DISPLAY_DERIVATIVES
) -> list[dict]:
    if not rows:
        return rows
    asset_ids = [str(row["id"]) for row in rows]
    by_asset_kind = derivative_rows(db, principal, asset_ids, kinds)
    store = None
    for asset in rows:
        asset["derivatives"] = {}
        asset_id_str = str(asset["id"])
        for kind in kinds:
            derivative = by_asset_kind.get((asset_id_str, kind), {"status": "pending"})
            url = None
            if derivative["status"] == "ready" and principal.permits("media:presign"):
                if store is None:
                    store = _store(request)
                url = store.presign_get(derivative["storage_key"], expires_in=GET_TTL)
            asset["derivatives"][kind] = {"status": derivative["status"], "url": url}
    return rows


def derivative_rows(db, principal, asset_ids, kinds):
    derivatives = db.execute(
        """
        SELECT asset_id, kind, status, storage_key
        FROM media_derivatives
        WHERE owner_id = %s
          AND asset_id = ANY(%s::uuid[])
          AND kind = ANY(%s)
        """,
        (str(principal.owner_id), asset_ids, list(kinds)),
    ).fetchall()
    return {(str(row["asset_id"]), row["kind"]): row for row in derivatives}


CollectionKind = Literal["collection", "trip"]
CollectionDescription = Annotated[str, Field(max_length=2000)]


class CollectionCreate(Input):
    name: TITLE
    kind: CollectionKind = "collection"
    description: CollectionDescription = ""
    asset_ids: list[UUID] = Field(default_factory=list, max_length=500)


class CollectionUpdate(Input):
    name: TITLE | None = None
    description: CollectionDescription | None = None

    @model_validator(mode="after")
    def check_fields(self):
        if not self.model_fields_set or any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Provide a name or description")
        return self


class TripSave(Input):
    key: Annotated[str, Field(min_length=1, max_length=100)]
    revision: Annotated[str, Field(min_length=1, max_length=100)]
    name: TITLE | None = None


def _collection(db, owner_id, collection_id, *, lock=False):
    row = db.execute(
        "SELECT * FROM media_collections WHERE owner_id = %s AND id = %s"
        + (" FOR UPDATE" if lock else ""),
        (owner_id, collection_id),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Collection not found")
    return row


def _collection_members(db, owner_id, collection_ids):
    members = defaultdict(list)
    if collection_ids:
        for row in db.execute(
            """
            SELECT i.collection_id, a.id, a.captured_at, a.metadata, d.storage_key AS thumbnail_key
            FROM media_collection_items i
            JOIN media_assets a ON a.owner_id = i.owner_id AND a.id = i.asset_id
            LEFT JOIN media_derivatives d ON d.owner_id = a.owner_id AND d.asset_id = a.id
                AND d.kind = 'thumbnail' AND d.status = 'ready'
            WHERE i.owner_id = %s AND i.collection_id = ANY(%s::uuid[])
            ORDER BY i.collection_id, i.position, i.asset_id
            """,
            (owner_id, collection_ids),
        ).fetchall():
            members[str(row["collection_id"])].append(row)
    return members


def _sign_cover(request, principal, summary, members):
    cover_id = summary["cover_asset_id"]
    key = next((row.get("thumbnail_key") for row in members if str(row["id"]) == cover_id), None)
    summary["cover_thumbnail_url"] = (
        _store(request).presign_get(key, expires_in=GET_TTL)
        if key and principal.permits("media:presign") else None
    )
    return summary


def _collection_summary(request, principal, row, members):
    summary = {field: row[field] for field in (
        "id", "name", "kind", "description", "suggestion_key", "created_at", "updated_at"
    )}
    return _sign_cover(request, principal, {**summary, **summarize_members(members)}, members)


def _summarize_collection(request, principal, db, row):
    collection_id = str(row["id"])
    members = _collection_members(db, str(principal.owner_id), [collection_id])
    return _collection_summary(request, principal, row, members[collection_id])


def _insert_collection(db, owner_id, name, kind, description, asset_ids, suggestion_key=None):
    if asset_ids:
        owned = db.execute(
            "SELECT id FROM media_assets WHERE owner_id = %s AND id = ANY(%s::uuid[]) FOR KEY SHARE",
            (owner_id, asset_ids),
        ).fetchall()
        if len(owned) != len(asset_ids):
            raise HTTPException(404, "Media asset not found")
    row = db.execute(
        """
        INSERT INTO media_collections (owner_id, name, kind, description, suggestion_key)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (owner_id, suggestion_key) WHERE suggestion_key IS NOT NULL DO NOTHING
        RETURNING *
        """,
        (owner_id, name, kind, description, suggestion_key),
    ).fetchone()
    if row and asset_ids:
        db.execute(
            """
            INSERT INTO media_collection_items (owner_id, collection_id, asset_id, position)
            SELECT %s, %s, item.asset_id, item.ordinality - 1
            FROM unnest(%s::uuid[]) WITH ORDINALITY AS item(asset_id, ordinality)
            """,
            (owner_id, str(row["id"]), asset_ids),
        )
    return row


@router.get("/collections")
def list_collections(
    request: Request, principal: CatalogReader, db: CatalogDB,
    kind: CollectionKind | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    asset_id: UUID | None = None,
):
    owner_id = str(principal.owner_id)
    rows = db.execute(
        """
        SELECT * FROM media_collections WHERE owner_id = %s
        AND (%s::text IS NULL OR kind = %s)
        ORDER BY updated_at DESC, id DESC LIMIT %s OFFSET %s
        """,
        (owner_id, kind, kind, limit + 1, offset),
    ).fetchall()
    members = _collection_members(db, owner_id, [str(row["id"]) for row in rows[:limit]])
    collections = []
    for row in rows[:limit]:
        items = members[str(row["id"])]
        summary = _collection_summary(request, principal, row, items)
        if asset_id is not None:
            summary["contains_asset"] = any(str(item["id"]) == str(asset_id) for item in items)
        collections.append(summary)
    return {"collections": collections, "next_offset": offset + limit if len(rows) > limit else None}


@router.post("/collections", status_code=201)
def create_collection(data: CollectionCreate, request: Request, principal: AnnotationWriter, db: CatalogDB):
    with db.transaction():
        row = _insert_collection(
            db, str(principal.owner_id), data.name, data.kind, data.description,
            list(dict.fromkeys(map(str, data.asset_ids))),
        )
    return _summarize_collection(request, principal, db, row)


@router.get("/collections/{collection_id}")
def get_collection(
    collection_id: UUID, request: Request, principal: CatalogReader, db: CatalogDB,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
):
    owner_id, collection_id_str = str(principal.owner_id), str(collection_id)
    row = _collection(db, owner_id, collection_id_str)
    assets = db.execute(
        """
        SELECT a.* FROM media_collection_items i
        JOIN media_assets a ON a.owner_id = i.owner_id AND a.id = i.asset_id
        WHERE i.owner_id = %s AND i.collection_id = %s
        ORDER BY i.position, i.asset_id LIMIT %s OFFSET %s
        """,
        (owner_id, collection_id_str, limit + 1, offset),
    ).fetchall()
    return {
        **_summarize_collection(request, principal, db, row),
        "assets": _with_derivatives(request, assets[:limit], principal, db),
        "next_offset": offset + limit if len(assets) > limit else None,
    }


@router.patch("/collections/{collection_id}")
def update_collection(
    collection_id: UUID, data: CollectionUpdate, request: Request, principal: AnnotationWriter, db: CatalogDB,
):
    row = db.execute(
        """
        UPDATE media_collections SET name = coalesce(%s, name), description = coalesce(%s, description),
            updated_at = clock_timestamp()
        WHERE owner_id = %s AND id = %s RETURNING *
        """,
        (data.name, data.description, str(principal.owner_id), str(collection_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Collection not found")
    return _summarize_collection(request, principal, db, row)


@router.delete("/collections/{collection_id}", status_code=204)
def delete_collection(collection_id: UUID, principal: AnnotationWriter, db: CatalogDB):
    row = db.execute(
        "DELETE FROM media_collections WHERE owner_id = %s AND id = %s RETURNING id",
        (str(principal.owner_id), str(collection_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Collection not found")


def _touch_collection(db, owner_id, collection_id):
    db.execute(
        "UPDATE media_collections SET updated_at = clock_timestamp() WHERE owner_id = %s AND id = %s",
        (owner_id, collection_id),
    )


@router.put("/collections/{collection_id}/items/{asset_id}", status_code=204)
def add_collection_item(collection_id: UUID, asset_id: UUID, principal: AnnotationWriter, db: CatalogDB):
    owner_id, collection_id_str, asset_id_str = str(principal.owner_id), str(collection_id), str(asset_id)
    with db.transaction():
        _collection(db, owner_id, collection_id_str, lock=True)
        owned = db.execute(
            "SELECT id FROM media_assets WHERE owner_id = %s AND id = ANY(%s::uuid[]) FOR KEY SHARE",
            (owner_id, [asset_id_str]),
        ).fetchone()
        if owned is None:
            raise HTTPException(404, "Media asset not found")
        inserted = db.execute(
            """
            INSERT INTO media_collection_items (owner_id, collection_id, asset_id, position)
            SELECT %s, %s, %s, coalesce(max(position) + 1, 0)
            FROM media_collection_items WHERE owner_id = %s AND collection_id = %s
            ON CONFLICT (owner_id, collection_id, asset_id) DO NOTHING RETURNING asset_id
            """,
            (owner_id, collection_id_str, asset_id_str, owner_id, collection_id_str),
        ).fetchone()
        if inserted:
            _touch_collection(db, owner_id, collection_id_str)


@router.delete("/collections/{collection_id}/items/{asset_id}", status_code=204)
def remove_collection_item(collection_id: UUID, asset_id: UUID, principal: AnnotationWriter, db: CatalogDB):
    owner_id, collection_id_str = str(principal.owner_id), str(collection_id)
    with db.transaction():
        _collection(db, owner_id, collection_id_str, lock=True)
        deleted = db.execute(
            """
            DELETE FROM media_collection_items WHERE owner_id = %s AND collection_id = %s AND asset_id = %s
            RETURNING asset_id
            """,
            (owner_id, collection_id_str, str(asset_id)),
        ).fetchone()
        if deleted:
            _touch_collection(db, owner_id, collection_id_str)


def _trip_suggestions(db, owner_id):
    assets = db.execute(
        """
        SELECT a.id, a.captured_at, a.metadata, d.storage_key AS thumbnail_key
        FROM media_assets a
        LEFT JOIN media_derivatives d ON d.owner_id = a.owner_id AND d.asset_id = a.id
            AND d.kind = 'thumbnail' AND d.status = 'ready'
        WHERE a.owner_id = %s AND a.captured_at IS NOT NULL
        """,
        (owner_id,),
    ).fetchall()
    trips = db.execute(
        "SELECT id, suggestion_key FROM media_collections WHERE owner_id = %s AND kind = 'trip'",
        (owner_id,),
    ).fetchall()
    members = _collection_members(db, owner_id, [str(trip["id"]) for trip in trips])
    for trip in trips:
        trip["asset_ids"] = [asset["id"] for asset in members[str(trip["id"])]]
    return suggest_trips(assets, trips), assets


@router.get("/trips/suggestions")
def list_trip_suggestions(request: Request, principal: CatalogReader, db: CatalogDB):
    suggestions, assets = _trip_suggestions(db, str(principal.owner_id))
    by_id = {str(asset["id"]): asset for asset in assets}
    for suggestion in suggestions:
        _sign_cover(request, principal, suggestion, [by_id[suggestion["cover_asset_id"]]])
    return {"suggestions": suggestions}


def _saved_suggestion(db, owner_id, key):
    return db.execute(
        "SELECT * FROM media_collections WHERE owner_id = %s AND suggestion_key = %s",
        (owner_id, key),
    ).fetchone()


@router.post("/trips/suggestions/save")
def save_trip(data: TripSave, request: Request, response: Response, principal: AnnotationWriter, db: CatalogDB):
    owner_id = str(principal.owner_id)
    with db.transaction():
        row = _saved_suggestion(db, owner_id, data.key)
        if row is None:
            suggestions, _ = _trip_suggestions(db, owner_id)
            suggestion = next((item for item in suggestions if item["key"] == data.key), None)
            if suggestion and suggestion["revision"] == data.revision:
                try:
                    row = _insert_collection(
                        db, owner_id, data.name or suggestion["name"], "trip", "", suggestion["asset_ids"], data.key,
                    )
                except HTTPException as exc:
                    if exc.status_code != 404:
                        raise
                    row = None
                if row is not None:
                    response.status_code = 201
            if row is None:
                row = _saved_suggestion(db, owner_id, data.key)
            if row is None:
                raise HTTPException(409, "Trip suggestion changed. Refresh suggestions and try again.")
    return _summarize_collection(request, principal, db, row)


@router.get("/assets")
def list_assets(
    request: Request,
    principal: CatalogReader,
    db: CatalogDB,
    media_type: MediaType | None = None,
    device_id: UUID | None = None,
    collection_id: UUID | None = None,
    status: AssetStatus | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
):
    clauses = ["owner_id = %s"]
    params: list = [str(principal.owner_id)]
    if media_type is not None:
        clauses.append("media_type = %s")
        params.append(media_type)
    if device_id is not None:
        clauses.append("device_id = %s")
        params.append(str(device_id))
    if collection_id is not None:
        clauses.append(
            "id IN (SELECT asset_id FROM media_collection_items WHERE owner_id = %s AND collection_id = %s)"
        )
        params.extend([str(principal.owner_id), str(collection_id)])
    if status is not None:
        clauses.append("status = %s")
        params.append(status)
    params.extend([limit + 1, offset])
    rows = [
        dict(row)
        for row in db.execute(
            f"""
            SELECT *
            FROM media_assets
            WHERE {' AND '.join(clauses)}
            ORDER BY captured_at DESC NULLS LAST, created_at DESC, id DESC
            LIMIT %s OFFSET %s
            """,
            params,
        ).fetchall()
    ]
    return {
        "assets": _with_derivatives(request, rows[:limit], principal, db),
        "next_offset": offset + limit if len(rows) > limit else None,
    }


@router.get("/assets/by-hash/{sha256}")
def asset_by_hash(
    sha256: Annotated[str, Path(pattern=SHA256_PATTERN)],
    principal: Authenticated,
    db: CatalogDB,
):
    if not (principal.permits("catalog:read") or principal.permits("ingest:write")):
        raise HTTPException(403, "Token scope is insufficient")
    row = _by_hash(db, principal, sha256)
    if row is None:
        raise HTTPException(404, "Media asset not found")
    return row


@router.get("/assets/{asset_id}")
def get_asset(
    request: Request, asset_id: UUID, principal: CatalogReader, db: CatalogDB
):
    return _with_derivatives(request, [_asset(db, principal, asset_id)], principal, db)[
        0
    ]


@router.get("/assets/{asset_id}/url")
def get_asset_url(
    request: Request,
    asset_id: UUID,
    principal: UrlSigner,
    db: CatalogDB,
    kind: Literal["original", "proxy", "thumbnail", "keyframe"] = "original",
    download: Annotated[int, Query(ge=0, le=1)] = 0,
    frame_ms: Annotated[int | None, Query(ge=0)] = None,
):
    if (kind == "keyframe") != (frame_ms is not None):
        raise HTTPException(422, "frame_ms is required for keyframes and only valid for keyframes")
    asset = _asset(db, principal, asset_id)
    if kind == "original":
        key, filename = asset["storage_key"], asset["filename"]
    elif kind == "keyframe":
        key = keyframe_key(asset_id, frame_ms)
        frames = db.execute(
            """
            SELECT metadata FROM media_moments
            WHERE owner_id = %s AND asset_id = %s AND source_kind = 'visual' AND start_ms = %s
            """,
            (str(principal.owner_id), str(asset_id), frame_ms),
        ).fetchall()
        if not any((row["metadata"] or {}).get("frame_key") == key for row in frames):
            raise HTTPException(404, "Media keyframe not found")
        filename = f"kf_{frame_ms}.jpg"
    else:
        row = db.execute(
            """
            SELECT storage_key
            FROM media_derivatives
            WHERE owner_id = %s AND asset_id = %s AND kind = %s AND status = 'ready'
            LIMIT 1
            """,
            (str(principal.owner_id), str(asset_id), kind),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Media derivative is not ready")
        key, filename = row["storage_key"], DERIVATIVE_FILENAMES[kind]
    url = _store(request).presign_get(
        key, expires_in=GET_TTL, filename=filename if download else None
    )
    return {"url": url, "expires_in": GET_TTL}


@router.get("/tokens")
def list_tokens(principal: Owner, db: CatalogDB):
    columns = ", ".join(TOKEN_FIELDS)
    rows = db.execute(
        f"SELECT {columns} FROM media_api_tokens WHERE owner_id = %s ORDER BY created_at",
        (str(principal.owner_id),),
    ).fetchall()
    return {"tokens": [dict(row) for row in rows]}


@router.post("/tokens", status_code=201)
def create_token(data: TokenCreate, principal: Owner, db: CatalogDB):
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    columns = ", ".join(TOKEN_FIELDS)
    row = db.execute(
        f"""
        INSERT INTO media_api_tokens (owner_id, name, scopes, token_hash)
        VALUES (%s, %s, %s, %s)
        RETURNING {columns}
        """,
        (
            str(principal.owner_id),
            data.name,
            sorted(set(data.scopes)),
            token_hash(token),
        ),
    ).fetchone()
    return {**{field: row[field] for field in TOKEN_FIELDS}, "token": token}


@router.delete("/tokens", status_code=204)
@router.delete("/tokens/{token_id}", status_code=204)
def delete_token(token_id: UUID, principal: Owner, db: CatalogDB):
    row = db.execute(
        """
        DELETE FROM media_api_tokens
        WHERE owner_id = %s AND id = %s
        RETURNING id
        """,
        (str(principal.owner_id), str(token_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Media token not found")


@router.get("/jobs")
def list_jobs(
    principal: Owner, db: CatalogDB, limit: Annotated[int, Query(ge=1, le=100)] = 50
):
    rows = db.execute(
        """
        SELECT *
        FROM media_jobs
        WHERE owner_id = %s
        ORDER BY created_at DESC
        LIMIT %s
        """,
        (str(principal.owner_id), limit),
    ).fetchall()
    return {"jobs": [dict(row) for row in rows]}


def _http_client(request: Request) -> httpx.Client | None:
    return getattr(request.app.state, "http_client", None)


def _embedding_provider(request: Request) -> EmbeddingProvider:
    return (
        getattr(request.app.state, "media_embedding_provider", None)
        or EmbeddingProvider.from_env(client=_http_client(request))
    )


def _translation_provider(request: Request) -> TranslationProvider:
    return (
        getattr(request.app.state, "media_translation_provider", None)
        or TranslationProvider.from_env(client=_http_client(request))
    )


def _utterances(db, principal: Principal, asset_id: UUID) -> list[dict]:
    rows = db.execute(
        """
        SELECT *
        FROM media_utterances
        WHERE owner_id = %s AND asset_id = %s
        ORDER BY start_ms, end_ms, id
        """,
        (str(principal.owner_id), str(asset_id)),
    ).fetchall()
    return [dict(row) for row in rows]


def _attach_speakers(
    db, principal: Principal, utterances: list[dict]
) -> list[dict]:
    """Resolve ``speaker_id`` to a real speaker name, falling back to the
    diarization label, and store the result on each utterance's ``speaker``."""
    speaker_ids = [str(u["speaker_id"]) for u in utterances if u.get("speaker_id")]
    names: dict[str, str] = {}
    if speaker_ids:
        rows = db.execute(
            """
            SELECT id, name
            FROM media_speakers
            WHERE owner_id = %s AND id = ANY(%s::uuid[])
            """,
            (str(principal.owner_id), list(set(speaker_ids))),
        ).fetchall()
        names = {str(row["id"]): row["name"] for row in rows}
    for utterance in utterances:
        speaker_id = utterance.get("speaker_id")
        resolved = names.get(str(speaker_id)) if speaker_id else None
        utterance["speaker"] = (
            resolved or utterance.get("diarization_label") or utterance.get("speaker")
        )
    return utterances


def _speech(rows: list[dict], include_background: bool) -> list[dict]:
    if include_background:
        return rows
    return [row for row in rows if not (row.get("is_background") or row.get("background"))]


def _source_language(utterances: list[dict]) -> str:
    for utterance in utterances:
        language = utterance.get("language")
        if language:
            return language
    return "en"


def _caption_track(
    db,
    principal: Principal,
    *,
    asset_id: UUID | None,
    edit_id: UUID | None,
    language: str,
    format: str,
    include_background: bool,
) -> dict | None:
    clauses = [
        "owner_id = %s",
        "language = %s",
        "format = %s",
        "include_background = %s",
    ]
    params: list = [str(principal.owner_id), language, format, include_background]
    if asset_id is not None:
        clauses.append("asset_id = %s")
        params.append(str(asset_id))
    if edit_id is not None:
        clauses.append("edit_id = %s")
        params.append(str(edit_id))
    row = db.execute(
        f"SELECT * FROM media_caption_tracks WHERE {' AND '.join(clauses)} LIMIT 1",
        params,
    ).fetchone()
    return dict(row) if row is not None else None


def _attach_moment_proxy_urls(
    request: Request, principal: Principal, db, results: list[dict]
) -> list[dict]:
    by_asset_kind = {}
    can_sign = principal.permits("media:presign")
    asset_ids = list({str(row["asset_id"]) for row in results})
    if can_sign and asset_ids:
        derivatives = db.execute(
            """
            SELECT asset_id, kind, storage_key
            FROM media_derivatives
            WHERE owner_id = %s
              AND asset_id = ANY(%s::uuid[])
              AND kind IN ('proxy', 'thumbnail')
              AND status = 'ready'
            """,
            (str(principal.owner_id), asset_ids),
        ).fetchall()
        by_asset_kind = {
            (str(row["asset_id"]), row["kind"]): row["storage_key"] for row in derivatives
        }
    signed_urls = {}
    store = None
    for row in results:
        asset_id = str(row["asset_id"])
        frame_key = (row.get("metadata") or {}).get("frame_key")
        frame_prefix = f"derivatives/{asset_id}/keyframes/"
        valid_frame = (
            can_sign
            and isinstance(frame_key, str)
            and frame_key.startswith(frame_prefix)
            and frame_key[len(frame_prefix):] not in {"", ".", ".."}
            and "/" not in frame_key[len(frame_prefix):]
        )
        keys = {
            "proxy": by_asset_kind.get((asset_id, "proxy")),
            "thumbnail": by_asset_kind.get((asset_id, "thumbnail")),
            "frame": frame_key if valid_frame else None,
        }
        for kind, key in keys.items():
            if key and key not in signed_urls:
                if store is None:
                    store = _store(request)
                signed_urls[key] = store.presign_get(key, expires_in=GET_TTL)
            row[f"{kind}_url"] = signed_urls.get(key)
    return results


VISIBLE_IN_MOMENT = """
    vp.owner_id = m.owner_id AND vp.asset_id = m.asset_id AND vp.state = 'confirmed'
    AND (
        (m.source_kind = 'visual' AND vp.frame_ms = m.start_ms)
        OR (m.source_kind <> 'visual' AND vp.frame_ms < m.end_ms AND vp.frame_ms + 5000 > m.start_ms)
    )
"""
HEARD_IN_MOMENT = """
    u.owner_id = m.owner_id AND u.asset_id = m.asset_id AND NOT u.is_background
    AND u.start_ms < m.end_ms AND u.end_ms > m.start_ms
"""


def _search_moments(
    db,
    owner_id,
    query,
    vector,
    source_kind,
    asset_id,
    limit,
    person_id,
    presence,
    collection_id=None,
):
    filters = "m.owner_id = %(owner_id)s"
    if source_kind is not None:
        filters += " AND m.source_kind = %(source_kind)s"
    if asset_id is not None:
        filters += " AND m.asset_id = %(asset_id)s"
    if collection_id is not None:
        filters += """ AND EXISTS (
            SELECT 1 FROM public.media_collection_items ci
            WHERE ci.owner_id = m.owner_id
              AND ci.collection_id = %(collection_id)s
              AND ci.asset_id = m.asset_id
        )"""

    if person_id is not None:
        visible = f"""EXISTS (
            SELECT 1 FROM public.media_visual_people vp
            WHERE {VISIBLE_IN_MOMENT} AND vp.speaker_id = %(person_id)s
        )"""
        heard = f"""EXISTS (
            SELECT 1 FROM public.media_utterances u
            WHERE {HEARD_IN_MOMENT} AND u.speaker_id = %(person_id)s
        )"""
        person_filter = {"visible": visible, "heard": heard, "either": f"({visible} OR {heard})"}[presence]
        filters += f" AND {person_filter}"

    vector_candidates = "SELECT NULL::uuid AS id, NULL::double precision AS distance WHERE false"
    if vector is not None:
        vector_candidates = f"""
            SELECT m.id, m.embedding <=> %(embedding)s::vector AS distance
            FROM public.media_moments m
            WHERE {filters} AND m.embedding IS NOT NULL
            ORDER BY m.embedding <=> %(embedding)s::vector
            LIMIT %(limit)s
        """
    return [
        dict(row)
        for row in db.execute(
            f"""
            WITH vector_candidates AS ({vector_candidates}),
            vector_hits AS (
                SELECT id, 1.0 - distance AS cosine_sim,
                       row_number() OVER (ORDER BY distance, id) AS rn
                FROM vector_candidates
            ),
            lexical_candidates AS (
                SELECT m.id, m.start_ms,
                       ts_rank_cd(m.search_text, websearch_to_tsquery('simple'::regconfig, %(query)s)) AS relevance
                FROM public.media_moments m
                WHERE {filters} AND m.search_text @@ websearch_to_tsquery('simple'::regconfig, %(query)s)
                ORDER BY relevance DESC, m.start_ms, m.id
                LIMIT %(limit)s
            ),
            lexical_hits AS (
                SELECT id, row_number() OVER (ORDER BY relevance DESC, start_ms, id) AS rn
                FROM lexical_candidates
            )
            SELECT m.id, m.asset_id, m.start_ms, m.end_ms, m.source_kind, m.description, m.metadata,
                   a.filename, a.captured_at, a.metadata->>'location_label' AS location_label,
                   an.auto_summary AS clip_summary,
                   ARRAY(
                       SELECT DISTINCT jsonb_build_object('speaker_id', s.id, 'name', s.name)
                       FROM public.media_visual_people vp
                       JOIN public.media_speakers s ON s.owner_id = vp.owner_id AND s.id = vp.speaker_id
                       WHERE {VISIBLE_IN_MOMENT}
                       ORDER BY 1
                   ) AS visible_people,
                   ARRAY(
                       SELECT DISTINCT jsonb_build_object('speaker_id', s.id, 'name', s.name)
                       FROM public.media_utterances u
                       JOIN public.media_speakers s ON s.owner_id = u.owner_id AND s.id = u.speaker_id
                       WHERE {HEARD_IN_MOMENT}
                       ORDER BY 1
                   ) AS heard_people,
                   l.id IS NOT NULL AND m.search_text @@ phraseto_tsquery('simple'::regconfig, %(query)s)
                       AS exact_lexical,
                   (coalesce(1.0 / (60.0 + v.rn), 0.0) + coalesce(1.0 / (60.0 + l.rn), 0.0))
                       ::double precision AS score
            FROM vector_hits v FULL JOIN lexical_hits l ON v.id = l.id
            JOIN public.media_moments m ON m.id = coalesce(v.id, l.id)
            JOIN public.media_assets a ON a.id = m.asset_id AND a.owner_id = m.owner_id
            LEFT JOIN public.media_asset_notes an ON an.owner_id = m.owner_id AND an.asset_id = m.asset_id
            WHERE v.cosine_sim >= 0.20 OR l.id IS NOT NULL
            ORDER BY score DESC, m.start_ms, m.id
            LIMIT %(limit)s
            """,
            {
                "owner_id": str(owner_id),
                "query": query,
                "embedding": _vector_literal(vector),
                "source_kind": source_kind,
                "asset_id": str(asset_id) if asset_id else None,
                "collection_id": str(collection_id) if collection_id else None,
                "limit": limit,
                "person_id": str(person_id) if person_id else None,
                "presence": presence,
            },
        ).fetchall()
    ]


def _dedupe_adjacent_moments(rows: list[dict], *, gap_ms: int = 5000) -> list[dict]:
    """Collapse overlapping or near-adjacent moments from the same asset and source."""
    kept: list[dict] = []
    seen_by_key: dict[tuple[str, str], list[tuple[int, int]]] = {}
    for row in rows:
        key = (str(row.get("asset_id") or ""), str(row.get("source_kind") or ""))
        start = row.get("start_ms")
        end = row.get("end_ms")
        if isinstance(start, int) and isinstance(end, int):
            spans = seen_by_key.setdefault(key, [])
            if any(start <= prev_end + gap_ms and end + gap_ms >= prev_start for prev_start, prev_end in spans):
                continue
            spans.append((start, end))
        kept.append(row)
    return kept


@router.get("/search")
def search_media(
    request: Request,
    principal: CatalogReader,
    db: CatalogDB,
    q: Annotated[str, Query(min_length=1, max_length=500)],
    source_kind: Literal["transcript", "visual", "annotation"] | None = None,
    asset_id: UUID | None = None,
    collection_id: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    rerank: bool = True,
    person_id: UUID | None = None,
    presence: Literal["visible", "heard", "either"] = "either",
):
    query = q.strip()
    if not query:
        raise HTTPException(422, "Search query must not be empty")
    provider = _embedding_provider(request)
    try:
        vector = provider.embed(query) if provider is not None else None
    except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
        LOGGER.warning("Media query embedding failed (%s)", type(exc).__name__)
        vector = None
    mode = "hybrid" if vector is not None else "keyword"
    reranker = None
    if rerank:
        try:
            reranker = getattr(request.app.state, "media_decision_reranker", None) or DecisionReranker.from_env(
                client=_http_client(request)
            )
        except (httpx.InvalidURL, ValueError) as exc:
            LOGGER.warning("Media reranker configuration invalid (%s)", type(exc).__name__)
    stage1_limit = max(limit * 2, 60)
    results = _search_moments(
        db,
        principal.owner_id,
        query,
        vector,
        source_kind,
        asset_id,
        stage1_limit,
        person_id,
        presence,
        collection_id,
    )
    if reranker and results:
        try:
            reranked = reranker.rerank(query, results[:40])
        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
            LOGGER.warning("Media reranking failed (%s)", type(exc).__name__)
        else:
            results = reranked
            mode += "+rerank"
    results = _dedupe_adjacent_moments(results)[:limit]
    for row in results:
        row.pop("exact_lexical", None)
    return {
        "query": query,
        "mode": mode,
        "results": _attach_moment_proxy_urls(request, principal, db, results),
    }


class NoteEdit(BaseModel):
    user_note: Annotated[str, Field(max_length=2000)]


ASSET_NOTE_FIELDS = "asset_id, title, auto_summary, user_note, updated_at"
DAY_NOTE_FIELDS = (
    "day_date, locations, people_ids, people_ids AS heard_people_ids, visible_people_ids, "
    "auto_summary, user_note, updated_at"
)


def _request_note_refresh(db, owner_id, asset_id, job_type, payload=None):
    try:
        with db.transaction():
            request_note_job(db, owner_id, asset_id, job_type, payload)
    except pg_errors.UndefinedTable:
        LOGGER.info("Media job queue unavailable for %s", job_type)


@router.get("/assets/{asset_id}/note")
def get_asset_note(asset_id: UUID, principal: CatalogReader, db: CatalogDB):
    _asset(db, principal, asset_id)
    row = db.execute(
        f"SELECT {ASSET_NOTE_FIELDS} FROM media_asset_notes WHERE owner_id = %s AND asset_id = %s",
        (str(principal.owner_id), str(asset_id)),
    ).fetchone()
    return row or {"asset_id": str(asset_id), "title": "", "auto_summary": "", "user_note": "", "updated_at": None}


@router.patch("/assets/{asset_id}/note")
def patch_asset_note(asset_id: UUID, data: NoteEdit, principal: AnnotationWriter, db: CatalogDB):
    owner_id = str(principal.owner_id)
    with db.transaction():
        _asset(db, principal, asset_id)
        row = db.execute(
            f"""
            INSERT INTO media_asset_notes (owner_id, asset_id, user_note)
            VALUES (%s, %s, %s)
            ON CONFLICT (owner_id, asset_id) DO UPDATE SET user_note = EXCLUDED.user_note, updated_at = now()
            RETURNING {ASSET_NOTE_FIELDS}
            """,
            (owner_id, str(asset_id), data.user_note),
        ).fetchone()
        _request_note_refresh(db, owner_id, asset_id, "synthesize_clip")
    return row


@router.get("/days/notes")
def list_day_notes(principal: CatalogReader, db: CatalogDB):
    rows = db.execute(
        f"SELECT {DAY_NOTE_FIELDS} FROM media_day_notes WHERE owner_id = %s ORDER BY day_date DESC",
        (str(principal.owner_id),),
    ).fetchall()
    return {"notes": rows}


@router.patch("/days/{day_date}/note")
def patch_day_note(day_date: date, data: NoteEdit, principal: AnnotationWriter, db: CatalogDB):
    owner_id = str(principal.owner_id)
    with db.transaction():
        row = db.execute(
            f"""
            INSERT INTO media_day_notes (owner_id, day_date, user_note)
            VALUES (%s, %s, %s)
            ON CONFLICT (owner_id, day_date) DO UPDATE SET user_note = EXCLUDED.user_note, updated_at = now()
            RETURNING {DAY_NOTE_FIELDS}
            """,
            (owner_id, day_date, data.user_note),
        ).fetchone()
        anchor = day_asset_anchor(db, owner_id, day_date)
        if anchor:
            _request_note_refresh(
                db, owner_id, anchor["id"], "refresh_day_note",
                {"day_date": day_date.isoformat(), "user_note_updated": True},
            )
    return row


@router.get("/assets/{asset_id}/transcript")
def get_asset_transcript(
    asset_id: UUID,
    principal: CatalogReader,
    db: CatalogDB,
    include_background: bool = False,
):
    _asset(db, principal, asset_id)
    utterances = _attach_speakers(db, principal, _utterances(db, principal, asset_id))
    utterances = _speech(utterances, include_background)
    return {"asset_id": str(asset_id), "utterances": utterances}


def _render_caption_track(
    request,
    db,
    principal,
    *,
    target,
    target_id,
    language,
    format,
    include_background,
    load_utterances,
    prepare_cues=cues_from_utterances,
):
    utterances = None if language else load_utterances()
    resolved_language = normalize_language(language if utterances is None else _source_language(utterances))
    cached = _caption_track(
        db,
        principal,
        asset_id=target_id if target == "asset_id" else None,
        edit_id=target_id if target == "edit_id" else None,
        language=resolved_language,
        format=format,
        include_background=include_background,
    )
    response = {target: str(target_id), "language": resolved_language, "format": format}
    if cached is not None and not cached_track_stale(cached["content"], resolved_language):
        return {**response, "content": cached["content"]}

    if utterances is None:
        utterances = load_utterances()
    cues = prepare_cues(utterances)
    formatter = format_vtt if format == "vtt" else format_srt
    if not cues:
        return {**response, "content": formatter([])}

    should_cache = True
    language_stale = cached is not None and cached_track_has_language_leak(
        cached["content"], resolved_language
    )
    if language_stale or needs_translation(utterances, cues, resolved_language):
        source_cues = cues
        try:
            cues = translate_caption_cues(
                _translation_provider(request), utterances, cues, resolved_language,
                force_all=language_stale,
            )
        except ProviderNotConfiguredError:
            raise HTTPException(503, "Translation provider is not configured") from None
        should_cache = prepare_cues(load_utterances()) == source_cues

    content = formatter(split_long_cues(cues))
    if should_cache:
        db.execute(
            SQL(
                """
                INSERT INTO media_caption_tracks (
                    owner_id, {target}, language, format, include_background, content
                )
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (owner_id, {target}, language, format, include_background)
                WHERE {target} IS NOT NULL DO UPDATE SET content = EXCLUDED.content
                """
            ).format(target=Identifier(target)),
            (str(principal.owner_id), str(target_id), resolved_language, format, include_background, content),
        )
    return {**response, "content": content}


@router.get("/assets/{asset_id}/captions")
def get_asset_captions(
    request: Request,
    asset_id: UUID,
    principal: CatalogReader,
    db: CatalogDB,
    language: str | None = None,
    format: Literal["vtt", "srt"] = "vtt",
    include_background: bool = False,
):
    _asset(db, principal, asset_id)

    def _load_asset_utterances():
        rows = _attach_speakers(db, principal, _utterances(db, principal, asset_id))
        return _speech(rows, include_background)

    return _render_caption_track(
        request,
        db,
        principal,
        target="asset_id",
        target_id=asset_id,
        language=language,
        format=format,
        include_background=include_background,
        load_utterances=_load_asset_utterances,
    )


PORTRAIT_MAX_BYTES = 10 * 1024**2
PORTRAIT_MAX_PIXELS = 25_000_000
MAX_FRAME_MS = 2**63 - 1
PortraitFrame = Annotated[int, Field(ge=0, le=MAX_FRAME_MS)]


class PortraitCrop(Input):
    x: Annotated[float, Field(ge=0, le=1)]
    y: Annotated[float, Field(ge=0, le=1)]
    width: Annotated[float, Field(gt=0, le=1)]
    height: Annotated[float, Field(gt=0, le=1)]

    @model_validator(mode="after")
    def check_bounds(self):
        if self.x + self.width > 1 or self.y + self.height > 1:
            raise ValueError("Crop must fit inside the image")
        return self


class PortraitFromAsset(Input):
    asset_id: UUID
    frame_ms: PortraitFrame | None = None
    crop: PortraitCrop | None = None


class VisualPersonUpdate(Input):
    state: Literal["confirmed", "rejected"]


PORTRAIT_FIELDS = "id, speaker_id, status, model_version, error, created_at, updated_at"


def _portrait_jpeg(data, crop):
    if len(data) > PORTRAIT_MAX_BYTES:
        raise HTTPException(413, "Portrait file must be at most 10 MiB")
    try:
        with Image.open(BytesIO(data)) as original:
            if original.width * original.height > PORTRAIT_MAX_PIXELS:
                raise HTTPException(413, "Portrait must be at most 25 megapixels")
            image = ImageOps.exif_transpose(original).convert("RGB")
            if crop is not None:
                width, height = image.size
                image = image.crop((
                    floor(crop.x * width), floor(crop.y * height),
                    ceil((crop.x + crop.width) * width), ceil((crop.y + crop.height) * height),
                ))
            image.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            image.info.clear()
            encoded = BytesIO()
            image.save(encoded, "JPEG", quality=90)
            encoded.seek(0)
            return encoded
    except Image.DecompressionBombError:
        raise HTTPException(413, "Portrait must be at most 25 megapixels") from None
    except (OSError, ValueError, SyntaxError):
        raise HTTPException(422, "Portrait must be a readable image") from None


def _portrait_source_key(db, principal, data):
    asset = _asset(db, principal, data.asset_id)
    owner_id, asset_id = str(principal.owner_id), str(data.asset_id)
    frame_ms = data.frame_ms or 0
    if asset["media_type"] == "image" and frame_ms == 0:
        row = db.execute(
            """
            SELECT storage_key FROM media_derivatives
            WHERE owner_id = %s AND asset_id = %s AND kind = %s AND status = 'ready' LIMIT 1
            """,
            (owner_id, asset_id, "thumbnail"),
        ).fetchone()
        if row:
            return row["storage_key"]
    if asset["media_type"] == "video":
        key = keyframe_key(data.asset_id, frame_ms)
        frames = db.execute(
            """
            SELECT metadata FROM media_moments
            WHERE owner_id = %s AND asset_id = %s AND source_kind = 'visual' AND start_ms = %s
            """,
            (owner_id, asset_id, frame_ms),
        ).fetchall()
        if any((row["metadata"] or {}).get("frame_key") == key for row in frames):
            return key
    raise HTTPException(404, "Portrait source frame is unavailable")


def _save_portrait(speaker_id, request, principal, db, jpeg):
    owner_id = str(principal.owner_id)
    portrait_id = uuid4()
    key = portrait_key(speaker_id, portrait_id)
    store = _store(request)
    uploaded = False
    try:
        with db.transaction():
            _checked_speaker_id(db, owner_id, speaker_id)
            uploaded = store.put_if_absent(key, jpeg, content_type="image/jpeg")
            if not uploaded:
                raise HTTPException(409, "Portrait already exists")
            row = db.execute(
                f"""
                INSERT INTO media_person_portraits (id, owner_id, speaker_id, storage_key)
                VALUES (%s, %s, %s, %s) RETURNING {PORTRAIT_FIELDS}
                """,
                (str(portrait_id), owner_id, str(speaker_id), key),
            ).fetchone()
    except Exception:
        if uploaded:
            try:
                store.delete(key)
            except StorageError:
                LOGGER.warning("Could not clean up portrait upload")
        raise
    if principal.permits("media:presign"):
        row["url"] = store.presign_get(key, expires_in=GET_TTL)
    return row


def create_portrait_from_asset(speaker_id, data, request, principal, db):
    key = _portrait_source_key(db, principal, data)
    store = _store(request)
    blob = store.head(key)
    if blob is None or blob.size_bytes == 0:
        raise HTTPException(404, "Portrait source frame is unavailable")
    if blob.size_bytes > PORTRAIT_MAX_BYTES:
        raise HTTPException(413, "Portrait source exceeds 10 MiB")
    jpeg = _portrait_jpeg(store.get_range(key, 0, blob.size_bytes - 1), data.crop)
    return _save_portrait(speaker_id, request, principal, db, jpeg)


@router.get("/speakers/{speaker_id}/portraits")
def list_person_portraits(speaker_id: UUID, request: Request, principal: CatalogReader, db: CatalogDB):
    owner_id = str(principal.owner_id)
    _checked_speaker_id(db, owner_id, speaker_id)
    rows = db.execute(
        f"""
        SELECT {PORTRAIT_FIELDS}, storage_key FROM media_person_portraits
        WHERE owner_id = %s AND speaker_id = %s ORDER BY created_at, id
        """,
        (owner_id, str(speaker_id)),
    ).fetchall()
    for row in rows:
        key = row.pop("storage_key")
        if principal.permits("media:presign"):
            row["url"] = _store(request).presign_get(key, expires_in=GET_TTL)
    return {"portraits": rows}


@router.post("/speakers/{speaker_id}/portraits", status_code=201)
async def upload_person_portrait(speaker_id: UUID, request: Request, principal: AnnotationWriter, db: CatalogDB):
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type == "application/json":
        chunks = bytearray()
        async for chunk in request.stream():
            chunks.extend(chunk)
            if len(chunks) > 65536:
                raise HTTPException(413, "Portrait request body is too large")
        try:
            data = PortraitFromAsset.model_validate_json(bytes(chunks))
        except ValidationError:
            raise HTTPException(422, "Provide an asset ID and a valid frame or normalized crop") from None
        return await run_in_threadpool(create_portrait_from_asset, speaker_id, data, request, principal, db)
    if content_type != "multipart/form-data":
        raise HTTPException(415, "Send multipart/form-data or application/json")

    async def limited_stream():
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
            if total > PORTRAIT_MAX_BYTES + 65536:
                raise MultiPartException("Portrait file must be at most 10 MiB")
            yield chunk

    try:
        parser = MultiPartParser(request.headers, limited_stream(), max_files=1, max_fields=0)
        form = await parser.parse()
    except MultiPartException as exc:
        status = 413 if exc.message == "Portrait file must be at most 10 MiB" else 422
        raise HTTPException(status, exc.message) from None
    try:
        file = form.get("file")
        if not isinstance(file, UploadFile):
            raise HTTPException(422, "Provide a portrait file")
        data = await file.read(PORTRAIT_MAX_BYTES + 1)
    finally:
        await form.close()
    jpeg = await run_in_threadpool(_portrait_jpeg, data, None)
    return await run_in_threadpool(_save_portrait, speaker_id, request, principal, db, jpeg)


@router.delete("/speakers/{speaker_id}/portraits/{portrait_id}", status_code=204)
def delete_person_portrait(
    speaker_id: UUID, portrait_id: UUID, request: Request, principal: AnnotationWriter, db: CatalogDB,
):
    owner_id = str(principal.owner_id)
    with db.transaction():
        lock_portrait_catalog(db, owner_id)
        row = db.execute(
            """
            DELETE FROM media_person_portraits WHERE owner_id = %s AND speaker_id = %s AND id = %s
            RETURNING storage_key
            """,
            (owner_id, str(speaker_id), str(portrait_id)),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Portrait not found")
        db.execute(
            """
            DELETE FROM media_visual_people vp
            WHERE vp.owner_id = %s AND vp.speaker_id = %s AND vp.state = 'suggested' AND NOT EXISTS (
                SELECT 1 FROM media_person_portraits p
                WHERE p.owner_id = vp.owner_id AND p.speaker_id = vp.speaker_id AND p.status = 'ready'
            )
            """,
            (owner_id, str(speaker_id)),
        )
        rematch_rows = db.execute(
            """
            SELECT DISTINCT asset_id FROM media_visual_people
            WHERE owner_id = %s AND speaker_id = %s AND state = 'suggested'
            """,
            (owner_id, str(speaker_id)),
        ).fetchall()
        for rematch in rematch_rows:
            _request_note_refresh(db, owner_id, rematch["asset_id"], "match_visual_people")
    _store(request).delete(row["storage_key"])


@router.get("/people/visual-inbox")
def get_visual_inbox(
    request: Request, principal: CatalogReader, db: CatalogDB,
    limit: Annotated[int, Query(ge=1, le=100)] = 50, offset: Annotated[int, Query(ge=0)] = 0,
):
    rows = db.execute(
        """
        SELECT vp.asset_id, vp.frame_ms, vp.speaker_id, vp.score, s.name, a.filename, a.media_type,
               d.storage_key AS thumbnail_key, frame.frame_key
        FROM media_visual_people vp
        JOIN media_speakers s ON s.owner_id = vp.owner_id AND s.id = vp.speaker_id
        JOIN media_assets a ON a.owner_id = vp.owner_id AND a.id = vp.asset_id
        LEFT JOIN media_derivatives d ON d.owner_id = a.owner_id AND d.asset_id = a.id
            AND a.media_type = 'image' AND d.kind = 'thumbnail' AND d.status = 'ready'
        LEFT JOIN LATERAL (
            SELECT m.metadata->>'frame_key' AS frame_key FROM media_moments m
            WHERE m.owner_id = vp.owner_id AND m.asset_id = vp.asset_id AND m.source_kind = 'visual'
              AND m.start_ms = vp.frame_ms AND m.metadata->>'frame_key' IS NOT NULL
            ORDER BY m.id LIMIT 1
        ) frame ON a.media_type = 'video'
        WHERE vp.owner_id = %s AND vp.state = 'suggested'
        ORDER BY vp.score DESC NULLS LAST, vp.asset_id, vp.frame_ms, vp.speaker_id
        LIMIT %s OFFSET %s
        """,
        (str(principal.owner_id), limit + 1, offset),
    ).fetchall()
    suggestions = rows[:limit]
    for row in suggestions:
        key, thumbnail = row.pop("frame_key"), row.pop("thumbnail_key")
        if row["media_type"] == "image":
            key = thumbnail
        elif key != keyframe_key(row["asset_id"], row["frame_ms"]):
            key = None
        if key and principal.permits("media:presign"):
            row["frame_url"] = _store(request).presign_get(key, expires_in=GET_TTL)
    return {"suggestions": suggestions, "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/assets/{asset_id}/people")
def get_asset_people(asset_id: UUID, principal: CatalogReader, db: CatalogDB):
    _asset(db, principal, asset_id)
    key = (str(principal.owner_id), str(asset_id))
    appearances = db.execute(
        """
        SELECT vp.frame_ms, vp.speaker_id, vp.state, vp.score, s.name
        FROM media_visual_people vp
        JOIN media_speakers s ON s.owner_id = vp.owner_id AND s.id = vp.speaker_id
        WHERE vp.owner_id = %s AND vp.asset_id = %s AND vp.state IN ('confirmed', 'suggested')
        ORDER BY vp.frame_ms, s.name, s.id
        """,
        key,
    ).fetchall()
    heard = db.execute(
        """
        SELECT DISTINCT s.id AS speaker_id, s.name FROM media_utterances u
        JOIN media_speakers s ON s.owner_id = u.owner_id AND s.id = u.speaker_id
        WHERE u.owner_id = %s AND u.asset_id = %s AND NOT u.is_background
        ORDER BY s.name, s.id
        """, key,
    ).fetchall()
    return {
        "asset_id": asset_id,
        "visible": [row for row in appearances if row["state"] == "confirmed"],
        "suggestions": [row for row in appearances if row["state"] == "suggested"],
        "heard": heard,
    }


def _refresh_visual_notes(db, owner_id, asset_id):
    _request_note_refresh(db, owner_id, asset_id, "synthesize_clip")
    _request_note_refresh(db, owner_id, asset_id, "refresh_day_note")


@router.put("/assets/{asset_id}/visible-people/{frame_ms}/{speaker_id}")
def set_visible_person(
    asset_id: UUID, frame_ms: Annotated[int, Path(ge=0, le=MAX_FRAME_MS)], speaker_id: UUID,
    data: VisualPersonUpdate, principal: AnnotationWriter, db: CatalogDB,
):
    owner_id = str(principal.owner_id)
    with db.transaction():
        _checked_speaker_id(db, owner_id, speaker_id)
        if not lock_asset_for_transcript(db, owner_id, asset_id):
            raise HTTPException(404, "Media asset not found")
        row = db.execute(
            """
            INSERT INTO media_visual_people (owner_id, asset_id, frame_ms, speaker_id, state)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (owner_id, asset_id, frame_ms, speaker_id) DO UPDATE SET
                state = EXCLUDED.state, updated_at = now()
            RETURNING asset_id, frame_ms, speaker_id, state, score, model_version
            """,
            (owner_id, str(asset_id), frame_ms, str(speaker_id), data.state),
        ).fetchone()
        _refresh_visual_notes(db, owner_id, asset_id)
    return row


@router.delete("/assets/{asset_id}/visible-people/{frame_ms}/{speaker_id}", status_code=204)
def delete_visible_person(
    asset_id: UUID, frame_ms: Annotated[int, Path(ge=0, le=MAX_FRAME_MS)], speaker_id: UUID,
    principal: AnnotationWriter, db: CatalogDB,
):
    owner_id = str(principal.owner_id)
    with db.transaction():
        _checked_speaker_id(db, owner_id, speaker_id)
        if not lock_asset_for_transcript(db, owner_id, asset_id):
            raise HTTPException(404, "Media asset not found")
        db.execute(
            """
            DELETE FROM media_visual_people WHERE owner_id = %s AND asset_id = %s AND frame_ms = %s AND speaker_id = %s
            """,
            (owner_id, str(asset_id), frame_ms, str(speaker_id)),
        )
        _refresh_visual_notes(db, owner_id, asset_id)


@router.get("/speakers")
def list_speakers(principal: CatalogReader, db: CatalogDB):
    rows = db.execute(
        """
        SELECT s.id, s.name, s.is_recurring, s.aliases, s.relationship, s.notes,
               s.preferred_languages, s.created_at, s.updated_at,
               count(DISTINCT u.asset_id) FILTER (WHERE NOT u.is_background) AS asset_count,
               count(u.id) AS utterance_count,
               (SELECT count(DISTINCT vp.asset_id) FROM media_visual_people vp
                WHERE vp.owner_id = s.owner_id AND vp.speaker_id = s.id AND vp.state = 'confirmed') AS visual_asset_count,
               (SELECT count(*) FROM media_person_portraits p
                WHERE p.owner_id = s.owner_id AND p.speaker_id = s.id) AS portrait_count
        FROM media_speakers s
        LEFT JOIN media_utterances u ON u.owner_id = s.owner_id AND u.speaker_id = s.id
        WHERE s.owner_id = %s
        GROUP BY s.id
        ORDER BY s.name, s.id
        """,
        (str(principal.owner_id),),
    ).fetchall()
    return {"speakers": [dict(row) for row in rows]}


@router.post("/speakers", status_code=201)
def create_speaker(data: SpeakerCreate, principal: AnnotationWriter, db: CatalogDB):
    row = db.execute(
        """
        INSERT INTO media_speakers (
            owner_id, name, is_recurring, aliases, relationship, notes, preferred_languages
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        RETURNING *
        """,
        (
            str(principal.owner_id), data.name, data.is_recurring,
            data.aliases, data.relationship, data.notes, data.preferred_languages,
        ),
    ).fetchone()
    return dict(row)


def _speaker_asset_ids(db, owner_id, speaker_id):
    return [
        str(row["asset_id"])
        for row in db.execute(
            "SELECT DISTINCT asset_id FROM media_utterances WHERE owner_id = %s AND speaker_id = %s",
            (str(owner_id), str(speaker_id)),
        ).fetchall()
    ]


def _speaker_visual_asset_ids(db, owner_id, speaker_id):
    return [
        str(row["asset_id"])
        for row in db.execute(
            "SELECT DISTINCT asset_id FROM media_visual_people WHERE owner_id = %s AND speaker_id = %s",
            (str(owner_id), str(speaker_id)),
        ).fetchall()
    ]


@router.patch("/speakers/{speaker_id}")
def update_speaker(
    speaker_id: UUID, data: SpeakerUpdate, principal: AnnotationWriter, db: CatalogDB
):
    changes = data.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "At least one speaker field is required")
    assignments = SQL(", ").join(SQL("{} = %s").format(Identifier(column)) for column in changes)
    query = SQL(
        "UPDATE media_speakers SET {}, updated_at = clock_timestamp() WHERE owner_id = %s AND id = %s RETURNING *"
    ).format(assignments)
    with db.transaction():
        row = db.execute(
            query,
            (*changes.values(), str(principal.owner_id), str(speaker_id)),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Speaker not found")
        if "name" in changes:
            asset_ids = _speaker_asset_ids(db, principal.owner_id, speaker_id)
            invalidate_captions(db, principal.owner_id, asset_ids)
            for asset_id in asset_ids:
                refresh_transcript_index(db, principal.owner_id, asset_id)
            for asset_id in _speaker_visual_asset_ids(db, principal.owner_id, speaker_id):
                _refresh_visual_notes(db, principal.owner_id, asset_id)
    return dict(row)


@router.delete("/speakers/{speaker_id}", status_code=204)
def delete_speaker(speaker_id: UUID, request: Request, principal: AnnotationWriter, db: CatalogDB):
    portrait_keys: list[str] = []
    with db.transaction():
        lock_portrait_catalog(db, principal.owner_id)
        speaker = db.execute(
            "SELECT id FROM media_speakers WHERE owner_id = %s AND id = %s FOR UPDATE",
            (str(principal.owner_id), str(speaker_id)),
        ).fetchone()
        if speaker is None:
            raise HTTPException(404, "Speaker not found")
        asset_ids = _speaker_asset_ids(db, principal.owner_id, speaker_id)
        visual_ids = _speaker_visual_asset_ids(db, principal.owner_id, speaker_id)
        portrait_keys = [
            row["storage_key"]
            for row in db.execute(
                "SELECT storage_key FROM media_person_portraits WHERE owner_id = %s AND speaker_id = %s",
                (str(principal.owner_id), str(speaker_id)),
            ).fetchall()
            if row.get("storage_key")
        ]
        db.execute(
            "DELETE FROM media_speakers WHERE owner_id = %s AND id = %s",
            (str(principal.owner_id), str(speaker_id)),
        )
        invalidate_captions(db, principal.owner_id, asset_ids)
        for asset_id in asset_ids:
            refresh_transcript_index(db, principal.owner_id, asset_id)
        for asset_id in sorted(set(asset_ids) | set(visual_ids)):
            _refresh_visual_notes(db, principal.owner_id, asset_id)
    if portrait_keys:
        store = _store(request)
        for key in portrait_keys:
            store.delete(key)


def _preview_lines(utterances):
    ranked = sorted(
        (u for u in utterances if u["text"].strip()),
        key=lambda u: not 2000 <= u["end_ms"] - u["start_ms"] <= 8000,
    )
    previews = []
    seen = set()
    for u in ranked:
        if u["start_ms"] in seen:
            continue
        seen.add(u["start_ms"])
        previews.append({
            "utterance_id": str(u["id"]), "start_ms": u["start_ms"],
            "end_ms": u["end_ms"], "text": u["text"],
        })
        if len(previews) == 2:
            break
    return previews


@router.get("/assets/{asset_id}/speaker-clusters")
def list_speaker_clusters(asset_id: UUID, principal: CatalogReader, db: CatalogDB):
    _asset(db, principal, asset_id)
    utterances = _attach_speakers(db, principal, _speech(_utterances(db, principal, asset_id), False))
    groups = defaultdict(list)
    for utterance in utterances:
        groups[voice_label(utterance)].append(utterance)
    owner_id = str(principal.owner_id)
    samples = sample_clusters(unknown_samples(db, owner_id, str(asset_id)))
    profiles, names = confirmed_profiles(db, owner_id) if samples else ({}, {})
    clusters = []
    for number, (label, lines) in enumerate(groups.items(), 1):
        assigned = {str(u["speaker_id"]): u["speaker"] for u in lines if u.get("speaker_id")}
        speaker_id, name = next(iter(assigned.items())) if len(assigned) == 1 else (None, None)
        sources = {u.get("speaker_source") for u in lines}
        clusters.append({
            "diarization_label": label,
            "display_label": f"Voice {number}",
            "utterance_count": len(lines),
            "total_duration_ms": sum(u["end_ms"] - u["start_ms"] for u in lines),
            "speaker_id": speaker_id,
            "speaker_name": name,
            "speaker_source": next((source for source in ("manual", "voice", "context") if source in sources), "diarization"),
            "mixed": len(assigned) > 1,
            "previews": _preview_lines(lines),
            "suggested_speaker": suggested_speaker(samples.get((str(asset_id), label), []), profiles, names)
            if not assigned else None,
        })
    return {"clusters": clusters}


def _checked_speaker_id(db, owner_id, speaker_id):
    if speaker_id is None:
        return None
    row = db.execute(
        "SELECT id FROM media_speakers WHERE owner_id = %s AND id = %s FOR KEY SHARE",
        (owner_id, str(speaker_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Speaker not found")
    return str(speaker_id)


def _record_speaker_decision(db, owner_id, asset_id, utterance, speaker_id, scope):
    db.execute(
        """
        INSERT INTO media_speaker_decisions (
            owner_id, asset_id, start_ms, end_ms, diarization_label, speaker_id, action, scope, created_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, clock_timestamp())
        """,
        (
            owner_id, str(asset_id), utterance["start_ms"], utterance["end_ms"],
            utterance.get("diarization_label"), speaker_id,
            "assign" if speaker_id else "clear", scope,
        ),
    )


@router.patch("/assets/{asset_id}/speaker-clusters")
def update_speaker_cluster(
    asset_id: UUID, data: SpeakerClusterUpdate, principal: AnnotationWriter, db: CatalogDB
):
    owner_id = str(principal.owner_id)
    with db.transaction():
        lock_voice_catalog(db, owner_id)
        if lock_asset_for_transcript(db, owner_id, asset_id) is None:
            raise HTTPException(404, "Media asset not found")
        speaker_id = _checked_speaker_id(db, owner_id, data.speaker_id)
        lines = [
            u for u in _speech(_utterances(db, principal, asset_id), False)
            if voice_label(u) == data.diarization_label
        ]
        if not lines:
            raise HTTPException(404, "Voice not found")
        line_decisions = [d for d in speaker_decisions(db, owner_id, asset_id) if d["scope"] == "line"]
        eligible = []
        for u in lines:
            protected = any(speaker_decision_matches(u, d) for d in line_decisions)
            if protected and not data.override_manual:
                continue
            eligible.append(u)
            _record_speaker_decision(db, owner_id, asset_id, u, speaker_id, "cluster")
            if protected:
                _record_speaker_decision(db, owner_id, asset_id, u, speaker_id, "line")
        if eligible:
            db.execute(
                """
                UPDATE media_utterances SET speaker_id = %s, speaker_source = %s, speaker_confidence = NULL,
                    voice_operation_id = NULL
                WHERE owner_id = %s AND asset_id = %s AND id = ANY(%s::uuid[])
                """,
                (
                    speaker_id, "manual" if speaker_id else "diarization",
                    owner_id, str(asset_id), [str(u["id"]) for u in eligible],
                ),
            )
            db.execute(
                """
                UPDATE media_voice_samples
                SET speaker_id = %s, is_confirmed = %s::uuid IS NOT NULL AND quality >= 0.5,
                    ignored = CASE WHEN %s::uuid IS NOT NULL THEN false ELSE ignored END,
                    batch_operation_id = NULL
                WHERE owner_id = %s AND asset_id = %s AND diarization_label = %s
                """,
                (speaker_id, speaker_id, speaker_id, owner_id, str(asset_id), data.diarization_label),
            )
            request_note_job(db, owner_id, asset_id, "match_voiceprints")
        invalidate_captions(db, owner_id, [str(asset_id)])
        refresh_transcript_index(db, owner_id, asset_id)
    return {
        "updated_count": len(eligible), "protected_count": len(lines) - len(eligible),
        "diarization_label": data.diarization_label, "speaker_id": speaker_id,
    }


class InboxResolution(Input):
    action: Literal["assign", "ignore", "split"]
    sample_ids: list[UUID] = Field(min_length=1)
    preview_sample_ids: list[UUID] = Field(default_factory=list, max_length=3)
    speaker_id: UUID | None = None
    new_speaker_name: NAME | None = None

    @model_validator(mode="after")
    def validate_resolution(self):
        if self.action == "assign" and (self.speaker_id is None) == (self.new_speaker_name is None):
            raise ValueError("Choose an existing or new person")
        if not set(self.preview_sample_ids) <= set(self.sample_ids):
            raise ValueError("Preview samples must be part of the group")
        if self.action == "split" and len(set(self.sample_ids)) < 2:
            raise ValueError("Select at least two samples to split")
        return self


def _inbox_previews(group, assets, lines):
    previews = []
    seen_assets = set()
    seen_dates = set()
    remaining = sorted(group, key=lambda sample: (-sample["quality"], str(sample["id"])))
    while remaining and len(previews) < 3:
        remaining = [sample for sample in remaining if str(sample["asset_id"]) not in seen_assets]
        if not remaining:
            break

        def captured_date(sample):
            captured_at = assets[str(sample["asset_id"])]["captured_at"]
            return str(captured_at)[:10] if captured_at else None

        sample = next((sample for sample in remaining if captured_date(sample) not in seen_dates), remaining[0])
        asset_id = str(sample["asset_id"])
        asset = assets[asset_id]
        seen_assets.add(asset_id)
        seen_dates.add(captured_date(sample))
        overlap = [
            line["text"] for line in lines[asset_id, sample["diarization_label"]]
            if line["start_ms"] < sample["end_ms"] and line["end_ms"] > sample["start_ms"]
        ]
        previews.append({
            "sample_id": str(sample["id"]), "asset_id": asset_id,
            "filename": asset["filename"], "captured_at": asset["captured_at"],
            "proxy_url": None,
            "start_ms": sample["start_ms"], "end_ms": sample["end_ms"],
            "text": " ".join(overlap),
        })
    return previews


@router.get("/people/inbox")
def people_inbox(request: Request, principal: CatalogReader, db: CatalogDB):
    owner_id = str(principal.owner_id)
    samples = unknown_samples(db, owner_id)
    if not samples:
        return {"groups": []}
    rejected = db.execute(
        "SELECT sample_a, sample_b FROM media_voice_rejections WHERE owner_id = %s",
        (owner_id,),
    ).fetchall()
    groups = cluster_unknown_samples(samples, {(str(row["sample_a"]), str(row["sample_b"])) for row in rejected})
    groups.sort(key=lambda group: (-len({sample["asset_id"] for sample in group}), -len(group)))
    groups = groups[:10]
    asset_ids = sorted({str(sample["asset_id"]) for group in groups for sample in group})
    rows = db.execute(
        "SELECT id, filename, captured_at FROM media_assets WHERE owner_id = %s AND id = ANY(%s::uuid[])",
        (owner_id, asset_ids),
    ).fetchall()
    assets = {str(row["id"]): row for row in rows}
    lines = defaultdict(list)
    for row in db.execute(
        """
        SELECT asset_id, diarization_label, start_ms, end_ms, text FROM media_utterances
        WHERE owner_id = %s AND asset_id = ANY(%s::uuid[]) AND NOT is_background
        ORDER BY start_ms, end_ms, id
        """,
        (owner_id, asset_ids),
    ).fetchall():
        lines[str(row["asset_id"]), voice_label(row)].append(row)
    profiles, names = confirmed_profiles(db, owner_id)
    result = []
    for group in groups:
        group = [sample for sample in group if str(sample["asset_id"]) in assets]
        if not group:
            continue
        sample_ids = sorted(str(sample["id"]) for sample in group)
        result.append({
            "group_id": sha256(",".join(sample_ids).encode()).hexdigest(),
            "sample_ids": sample_ids,
            "asset_count": len({sample["asset_id"] for sample in group}),
            "utterance_count": sum(len(lines[key]) for key in sample_clusters(group)),
            "suggested_speaker": suggested_speaker(group, profiles, names),
            "previews": _inbox_previews(group, assets, lines),
        })
    if principal.permits("media:presign"):
        previews = [preview for group in result for preview in group["previews"]]
        preview_assets = [assets[asset_id] for asset_id in {preview["asset_id"] for preview in previews}]
        proxies = {
            str(asset["id"]): asset["derivatives"]["proxy"]["url"]
            for asset in _with_derivatives(request, preview_assets, principal, db, kinds=("proxy",))
        }
        for preview in previews:
            preview["proxy_url"] = proxies[preview["asset_id"]]
    return {"groups": result}


@router.post("/people/inbox/resolve")
def resolve_people_inbox(data: InboxResolution, principal: AnnotationWriter, db: CatalogDB):
    owner_id = str(principal.owner_id)
    sample_ids = list(dict.fromkeys(str(sample_id) for sample_id in data.sample_ids))
    with db.transaction():
        lock_voice_catalog(db, owner_id)
        samples = db.execute(
            """
            SELECT id, asset_id, diarization_label FROM media_voice_samples
            WHERE owner_id = %s AND id = ANY(%s::uuid[]) AND model_version = %s
              AND speaker_id IS NULL AND NOT ignored AND quality >= 0.5
            """,
            (owner_id, sample_ids, MODEL_VERSION),
        ).fetchall()
        if len(samples) != len(sample_ids):
            raise HTTPException(409, "Voice group changed. Reload the People Inbox.")
        if data.action == "ignore":
            db.execute(
                "UPDATE media_voice_samples SET ignored = true WHERE owner_id = %s AND id = ANY(%s::uuid[])",
                (owner_id, sample_ids),
            )
            return {"ignored_samples": len(sample_ids)}
        if data.action == "split":
            db.execute(
                """
                WITH samples AS (SELECT unnest(%s::uuid[]) AS id)
                INSERT INTO media_voice_rejections (owner_id, sample_a, sample_b)
                SELECT %s, a.id, b.id FROM samples a JOIN samples b ON a.id < b.id
                ON CONFLICT DO NOTHING
                """,
                (sample_ids, owner_id),
            )
            return {"split_samples": len(sample_ids)}

        clusters = sample_clusters(samples)
        for asset_id in sorted({asset_id for asset_id, _ in clusters}):
            if lock_asset_for_transcript(db, owner_id, asset_id) is None:
                raise HTTPException(409, "Voice group changed. Reload the People Inbox.")
        if data.new_speaker_name:
            speaker = create_speaker(SpeakerCreate(name=data.new_speaker_name), principal, db)
        else:
            speaker = db.execute(
                "SELECT * FROM media_speakers WHERE owner_id = %s AND id = %s FOR KEY SHARE",
                (owner_id, str(data.speaker_id)),
            ).fetchone()
            if speaker is None:
                raise HTTPException(404, "Speaker not found")

        speaker_id = str(speaker["id"])
        operation_id = str(uuid4())
        preview_ids = {str(sample_id) for sample_id in data.preview_sample_ids} or set(sample_ids[:3])
        updated_assets = set()
        updated_utterances = 0
        for (asset_id, label), cluster in sorted(clusters.items()):
            cluster_ids = [str(sample["id"]) for sample in cluster]
            confirmed = bool(preview_ids.intersection(cluster_ids))
            updated = apply_voice_assignment(
                db, owner_id, asset_id, label, speaker_id, "manual" if confirmed else "voice",
                operation_id=operation_id,
            )
            if not updated:
                raise HTTPException(409, "Voice group changed. Reload the People Inbox.")
            db.execute(
                """
                UPDATE media_voice_samples
                SET speaker_id = %s, is_confirmed = id = ANY(%s::uuid[]), batch_operation_id = %s
                WHERE owner_id = %s AND id = ANY(%s::uuid[])
                """,
                (speaker_id, sorted(preview_ids), operation_id, owner_id, cluster_ids),
            )
            updated_assets.add(asset_id)
            updated_utterances += len(updated)
        refresh_voice_assets(db, owner_id, updated_assets)
        request_note_job(db, owner_id, min(updated_assets), "match_voiceprints")
    return {
        "operation_id": operation_id, "speaker": dict(speaker),
        "updated_assets": len(updated_assets), "updated_utterances": updated_utterances,
    }


@router.post("/people/inbox/undo/{operation_id}")
def undo_people_inbox(operation_id: UUID, principal: AnnotationWriter, db: CatalogDB):
    owner_id, operation_id = str(principal.owner_id), str(operation_id)
    with db.transaction():
        lock_voice_catalog(db, owner_id)
        asset_ids = db.execute(
            "SELECT DISTINCT asset_id FROM media_utterances WHERE owner_id = %s AND voice_operation_id = %s",
            (owner_id, operation_id),
        ).fetchall()
        for asset_id in sorted(str(row["asset_id"]) for row in asset_ids):
            lock_asset_for_transcript(db, owner_id, asset_id)
        db.execute(
            """
            UPDATE media_voice_samples SET speaker_id = NULL, is_confirmed = false, batch_operation_id = NULL
            WHERE owner_id = %s AND batch_operation_id = %s
            """,
            (owner_id, operation_id),
        )
        rows = db.execute(
            """
            UPDATE media_utterances
            SET speaker_id = NULL, speaker_source = 'diarization', speaker_confidence = NULL, voice_operation_id = NULL
            WHERE owner_id = %s AND voice_operation_id = %s
            RETURNING asset_id
            """,
            (owner_id, operation_id),
        ).fetchall()
        affected = {row["asset_id"] for row in rows}
        refresh_voice_assets(db, owner_id, affected)
    return {"reverted_utterances": len(rows), "reverted_assets": len(affected)}


@router.patch("/utterances/{utterance_id}")
def update_utterance(
    utterance_id: UUID, data: UtteranceUpdate, principal: AnnotationWriter, db: CatalogDB
):
    changes = data.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "At least one utterance field is required")
    owner_id = str(principal.owner_id)
    speaker_changed = "speaker_id" in changes
    with db.transaction():
        existing = db.execute(
            "SELECT asset_id FROM media_utterances WHERE owner_id = %s AND id = %s",
            (owner_id, str(utterance_id)),
        ).fetchone()
        if existing is None or lock_asset_for_transcript(db, owner_id, existing["asset_id"]) is None:
            raise HTTPException(404, "Utterance not found")
        if speaker_changed:
            speaker_id = _checked_speaker_id(db, owner_id, changes["speaker_id"])
            changes.update(
                speaker_id=speaker_id,
                speaker_source="manual" if speaker_id else "diarization",
                speaker_confidence=None,
                voice_operation_id=None,
            )
        assignments = SQL(", ").join(SQL("{} = %s").format(Identifier(column)) for column in changes)
        query = SQL("UPDATE media_utterances SET {} WHERE owner_id = %s AND id = %s RETURNING *").format(assignments)
        row = db.execute(
            query,
            (*changes.values(), owner_id, str(utterance_id)),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Utterance not found")
        utterance = dict(row)
        asset_id = str(utterance["asset_id"])
        if speaker_changed:
            _record_speaker_decision(db, owner_id, asset_id, utterance, speaker_id, "line")
        invalidate_captions(db, owner_id, [asset_id])
        refresh_transcript_index(db, owner_id, asset_id)
    return utterance


def validate_edit_sources(data: EditCreate, principal: Principal, db):
    assets = {asset_id: _asset(db, principal, asset_id) for asset_id in dict.fromkeys(c.asset_id for c in data.clips)}
    for index, clip in enumerate(data.clips):
        asset = assets[clip.asset_id]
        if asset["media_type"] != "video":
            raise HTTPException(422, f"Clip {index} must be a video")
        seconds = (asset.get("metadata") or {}).get("duration_sec")
        if isinstance(seconds, (float, int)) and seconds > 0 and clip.end_ms > seconds * 1000 + 100:
            raise HTTPException(422, f"Clip {index} exceeds source duration of {round(seconds * 1000)} ms")
    for layer in data.overlays:
        if isinstance(layer, ImageOverlay):
            image = _asset(db, principal, layer.asset_id)
            if image["media_type"] != "image" or image["status"] != "verified" or image["size_bytes"] > 64 * 1024**2:
                raise HTTPException(422, "Overlay requires a verified Drive image up to 64 MiB")


@router.post("/edits", status_code=201)
def create_edit(data: EditCreate, principal: EditWriter, db: CatalogDB):
    return enqueue_edit(data, principal, db)


def enqueue_edit(data: EditCreate, principal: Principal, db, *, parent_edit_id: UUID | None = None):
    validate_edit_sources(data, principal, db)
    instructions = data.model_dump(mode="json", exclude={"title"})
    if parent_edit_id is not None:
        instructions["parent_edit_id"] = str(parent_edit_id)
    with db.transaction():
        edit = dict(
            db.execute(
                """
                INSERT INTO media_edits (owner_id, title, status, instructions)
                VALUES (%s, %s, 'queued', %s)
                RETURNING *
                """,
                (str(principal.owner_id), data.title, Jsonb(instructions)),
            ).fetchone()
        )
        db.execute(
            """
            INSERT INTO media_jobs (owner_id, edit_id, job_type, payload)
            VALUES (%s, %s, 'render_edit', %s)
            """,
            (str(principal.owner_id), str(edit["id"]), Jsonb({"quality": data.quality})),
        )
    return edit


def _edit_row(db, principal: Principal, edit_id: UUID) -> dict | None:
    return db.execute(
        "SELECT * FROM media_edits WHERE owner_id = %s AND id = %s LIMIT 1",
        (str(principal.owner_id), str(edit_id)),
    ).fetchone()


def _matches_edit_upload(blob: Blob, manifest: UploadManifest) -> bool:
    return (
        blob.size_bytes == manifest.size_bytes
        and normalized_etag(blob.etag).lower() == manifest.md5_hex
        and blob.sha256 == manifest.sha256
        and blob.content_type == "video/mp4"
    )


@router.post("/edits/uploads")
def begin_edit_upload(data: EditUploadBegin, request: Request, principal: EditWriter, db: CatalogDB):
    for asset_id in {clip.asset_id for clip in data.clips}:
        _asset(db, principal, asset_id)
    manifest = UploadManifest(size_bytes=data.size_bytes, content_md5=data.content_md5, sha256=data.sha256)
    instructions = {
        "source": "external",
        "upload": manifest.model_dump(),
        "clips": [clip.model_dump(mode="json") for clip in data.clips],
    }
    edit_id = str(data.edit_id)
    with db.transaction():
        edit = db.execute(
            """
            INSERT INTO media_edits (id, owner_id, title, status, instructions, duration_ms)
            VALUES (%s, %s, %s, 'draft', %s, %s)
            ON CONFLICT (id) DO NOTHING RETURNING *
            """,
            (edit_id, str(principal.owner_id), data.title, Jsonb(instructions), data.duration_ms),
        ).fetchone()
        if edit is None:
            edit = _edit_row(db, principal, data.edit_id)
            if (
                edit is None or edit["instructions"] != instructions
                or edit["title"] != data.title or edit["duration_ms"] != data.duration_ms
            ):
                raise HTTPException(409, "Edit upload conflicts with an existing edit")

    key = external_edit_output_key(data.edit_id)
    store = _store(request)
    blob = store.head(key)
    if edit["status"] == "ready":
        if blob is None or not _matches_edit_upload(blob, manifest):
            raise HTTPException(409, "Stored render does not match the upload manifest")
        return {"edit_id": edit_id, "status": "ready", "already_exists": True, "etag": blob.etag}
    if blob is not None:
        if not _matches_edit_upload(blob, manifest):
            raise HTTPException(409, "Stored render does not match the upload manifest")
        return {"edit_id": edit_id, "status": "draft", "already_exists": True, "etag": blob.etag}
    signed = store.presign_put(
        key, expires_in=PUT_TTL, size_bytes=data.size_bytes, content_type="video/mp4",
        content_md5=data.content_md5, sha256=data.sha256,
    )
    return {
        "edit_id": edit_id, "status": "draft", "already_exists": False,
        "url": signed.url, "headers": signed.headers, "expires_in": PUT_TTL,
    }


@router.post("/edits/uploads/complete")
def complete_edit_upload(data: EditUploadComplete, request: Request, principal: EditWriter, db: CatalogDB):
    edit = _edit_row(db, principal, data.edit_id)
    if edit is None:
        raise HTTPException(404, "Media edit not found")
    instructions = edit.get("instructions") or {}
    if instructions.get("source") != "external":
        raise HTTPException(409, "Edit is not an external render")

    manifest = UploadManifest.model_validate(instructions["upload"])
    key = external_edit_output_key(data.edit_id)
    store = _store(request)
    blob = store.head(key)
    if blob is None or not _matches_edit_upload(blob, manifest) or data.etag != manifest.md5_hex:
        raise HTTPException(409, "Stored render does not match the upload manifest")

    if edit["status"] == "draft":
        edit = db.execute(
            """
            UPDATE media_edits SET status = 'ready', output_storage_key = %s, updated_at = clock_timestamp()
            WHERE owner_id = %s AND id = %s AND status = 'draft' RETURNING *
            """,
            (key, str(principal.owner_id), str(data.edit_id)),
        ).fetchone() or _edit_row(db, principal, data.edit_id)
    if edit is None or edit["status"] != "ready" or edit.get("output_storage_key") != key:
        raise HTTPException(409, "Edit is not ready")
    if principal.permits("media:presign"):
        return {**edit, "output_url": store.presign_get(key, expires_in=GET_TTL)}
    return edit


@router.get("/edits")
def list_edits(
    principal: CatalogReader,
    db: CatalogDB,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
):
    rows = [
        dict(row)
        for row in db.execute(
            """
            SELECT *
            FROM media_edits
            WHERE owner_id = %s
            ORDER BY created_at DESC, id DESC
            LIMIT %s OFFSET %s
            """,
            (str(principal.owner_id), limit + 1, offset),
        ).fetchall()
    ]
    if principal.scopes is None and rows:
        access = db.execute(
            "SELECT edit_id, mode FROM media_edit_sharing WHERE owner_id = %s AND edit_id = ANY(%s::uuid[])",
            (str(principal.owner_id), [str(row["id"]) for row in rows[:limit]]),
        ).fetchall()
        modes = {str(item["edit_id"]): item["mode"] for item in access}
        for row in rows[:limit]:
            row["sharing_mode"] = modes.get(str(row["id"]), "private")
    return {
        "edits": rows[:limit],
        "next_offset": offset + limit if len(rows) > limit else None,
    }


@router.get("/edits/{edit_id}")
def get_edit(
    request: Request, edit_id: UUID, principal: CatalogReader, db: CatalogDB
):
    row = _edit_row(db, principal, edit_id)
    if row is None:
        raise HTTPException(404, "Media edit not found")
    edit = dict(row)
    output_url = None
    if edit.get("status") == "ready" and principal.permits("media:presign"):
        key = edit.get("output_storage_key")
        if key:
            output_url = _store(request).presign_get(key, expires_in=GET_TTL)
    return {**edit, "output_url": output_url}


@router.get("/edits/{edit_id}/url")
def get_edit_url(
    request: Request,
    edit_id: UUID,
    principal: UrlSigner,
    db: CatalogDB,
    download: Annotated[int, Query(ge=0, le=1)] = 0,
):
    row = db.execute(
        "SELECT * FROM media_edits WHERE owner_id = %s AND id = %s LIMIT 1",
        (str(principal.owner_id), str(edit_id)),
    ).fetchone()
    edit = dict(row) if row is not None else None
    key = edit.get("output_storage_key") if edit else None
    if edit is None or edit.get("status") != "ready" or not key:
        raise HTTPException(404, "Media edit is not ready")
    quality = ((edit.get("instructions") or {}).get("quality")) or "proxy"
    filename = "render_720p.mp4" if quality == "proxy" else "render_original.mp4"
    if key.endswith("/external.mp4"):
        filename = "render_external.mp4"
    url = _store(request).presign_get(
        key, expires_in=GET_TTL, filename=filename if download else None
    )
    return {"url": url, "expires_in": GET_TTL}


@router.get("/edits/{edit_id}/captions")
def get_edit_captions(
    request: Request,
    edit_id: UUID,
    principal: CatalogReader,
    db: CatalogDB,
    language: str | None = None,
    format: Literal["vtt", "srt"] = "vtt",
    include_background: bool = False,
):
    row = db.execute(
        "SELECT * FROM media_edits WHERE owner_id = %s AND id = %s LIMIT 1",
        (str(principal.owner_id), str(edit_id)),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Media edit not found")
    edit = dict(row)

    clips = (edit.get("instructions") or {}).get("clips", [])

    def _load_edit_cues():
        by_asset = {
            asset_id: _utterances(db, principal, UUID(asset_id))
            for asset_id in dict.fromkeys(clip["asset_id"] for clip in clips)
        }
        _attach_speakers(db, principal, [row for rows in by_asset.values() for row in rows])
        return strip_single_unnamed_speaker(
            rebase_utterances_for_clips(clips, by_asset, exclude_background=not include_background, split=True)
        )

    return _render_caption_track(
        request,
        db,
        principal,
        target="edit_id",
        target_id=edit_id,
        language=language,
        format=format,
        include_background=include_background,
        load_utterances=_load_edit_cues,
        prepare_cues=lambda cues: cues,
    )
