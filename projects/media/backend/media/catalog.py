from dataclasses import dataclass
from datetime import datetime
from pathlib import PurePosixPath
from typing import Literal
from uuid import UUID

from psycopg import Connection

MediaType = Literal["video", "image", "audio"]
AssetStatus = Literal["adopted", "verified"]

_MEDIA_TYPES: dict[str, tuple[MediaType, str]] = {
    ".mp4": ("video", "video/mp4"),
    ".mov": ("video", "video/quicktime"),
    ".m4v": ("video", "video/mp4"),
    ".webm": ("video", "video/webm"),
    ".jpg": ("image", "image/jpeg"),
    ".jpeg": ("image", "image/jpeg"),
    ".png": ("image", "image/png"),
    ".heic": ("image", "image/heic"),
    ".dng": ("image", "image/x-adobe-dng"),
    ".m4a": ("audio", "audio/mp4"),
    ".wav": ("audio", "audio/wav"),
    ".mp3": ("audio", "audio/mpeg"),
}


def media_format(filename: str) -> tuple[MediaType, str] | None:
    return _MEDIA_TYPES.get(PurePosixPath(filename).suffix.lower())


@dataclass(frozen=True, kw_only=True)
class AssetRegistration:
    storage_key: str
    filename: str
    media_type: MediaType
    content_type: str
    size_bytes: int
    etag: str
    status: AssetStatus
    captured_at: datetime | None = None
    sha256: str | None = None
    device_id: UUID | None = None

    def register(self, db: Connection, owner_id: UUID) -> dict:
        row = db.execute(
            """
            SELECT * FROM public.register_media_asset(
                %s::uuid, %s, %s, %s, %s, %s, %s, %s, %s, %s::timestamptz, %s::uuid
            )
            """,
            (
                str(owner_id),
                self.storage_key,
                self.sha256,
                self.filename,
                self.media_type,
                self.content_type,
                self.size_bytes,
                self.etag,
                self.status,
                self.captured_at.isoformat() if self.captured_at else None,
                str(self.device_id) if self.device_id else None,
            ),
        ).fetchone()
        if row is None:
            raise RuntimeError("register_media_asset returned no row")
        return dict(row)
