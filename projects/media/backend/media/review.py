import json
import wave
from base64 import b64encode
from collections import deque
from fractions import Fraction
from io import BytesIO, SEEK_CUR, SEEK_END, SEEK_SET
from threading import BoundedSemaphore
from time import monotonic
from uuid import UUID

import av
from fastapi import HTTPException, Request
from PIL import Image, ImageDraw, ImageFont

from .auth import Principal
from .router import _asset, _edit_row, _store
from .storage import BlobStore, StorageError

_REVIEW_SLOTS = BoundedSemaphore(2)
_BLOCK_BYTES = 1024 * 1024
_SAMPLE_RATE = 16000
_MAX_PIXELS = 4096 * 2160


class _BlobReader:
    """Seekable MP4 input with one cached range and a per-review transfer budget."""

    def __init__(self, store: BlobStore, key: str):
        self.deadline = monotonic() + 25
        self.store = store
        self.key = key
        blob = store.head(key)
        if not blob or not blob.size_bytes:
            raise HTTPException(404, "Review source is unavailable")
        self.size = blob.size_bytes
        self.remaining = 64
        self.position = self.offset = 0
        self.data = b""

    def seekable(self):
        return True

    def seek(self, offset, whence=SEEK_SET):
        position = {SEEK_SET: 0, SEEK_CUR: self.position, SEEK_END: self.size}[whence] + offset
        if position < 0:
            raise OSError("Invalid media offset")
        self.position = position
        return position

    def tell(self):
        return self.position

    def read(self, size):
        if self.position >= self.size:
            return b""
        if not self.offset <= self.position < self.offset + len(self.data):
            if not self.remaining or monotonic() > self.deadline:
                raise TimeoutError
            self.remaining -= 1
            self.offset = self.position
            stop = min(self.offset + _BLOCK_BYTES, self.size)
            self.data = self.store.get_range(self.key, self.offset, stop - 1)
            if len(self.data) != stop - self.offset:
                raise StorageError("Incomplete review source")
        start = self.position - self.offset
        result = self.data[start:start + size]
        self.position += len(result)
        return result


def _review_source(db, principal, asset_id, edit_id):
    if asset_id is not None:
        _asset(db, principal, asset_id)
        row = db.execute(
            """
            SELECT storage_key FROM media_derivatives
            WHERE owner_id = %s AND asset_id = %s AND kind = %s AND status = 'ready'
            LIMIT 1
            """,
            (str(principal.owner_id), str(asset_id), "proxy"),
        ).fetchone()
        if row is None:
            raise HTTPException(409, "Video proxy is not ready")
        return row["storage_key"], []
    edit = _edit_row(db, principal, edit_id)
    if not edit:
        raise HTTPException(404, "Media edit not found")
    if edit["status"] != "ready" or not edit.get("output_storage_key"):
        raise HTTPException(409, f"Edit cannot be reviewed yet (status: {edit['status']})")
    instructions = edit.get("instructions") or {}
    clips = [] if instructions.get("source") == "external" else instructions.get("clips", [])
    return edit["output_storage_key"], clips


def _source_windows(clips, start_ms, end_ms):
    cursor = 0
    for index, clip in enumerate(clips):
        end = cursor + clip["end_ms"] - clip["start_ms"]
        left, right = max(start_ms, cursor), min(end_ms, end)
        if left < right:
            yield {
                "index": index,
                "asset_id": clip["asset_id"],
                "timeline_start_ms": left,
                "timeline_end_ms": right,
                "source_start_ms": clip["start_ms"] + left - cursor,
                "source_end_ms": clip["start_ms"] + right - cursor,
            }
        cursor = end


def _sample(ms, frame, max_side):
    scale = min(1, max_side / max(frame.width, frame.height))
    image = frame.to_image(width=max(1, round(frame.width * scale)), height=max(1, round(frame.height * scale)))
    if frame.rotation:
        image = image.rotate(frame.rotation, expand=True)
    return ms, image


def _contact_sheet(samples):
    width, height = samples[0][1].size
    cols = min(len(samples), 3 if width >= height else 4)
    rows = (len(samples) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * width, rows * (height + 24)), "#161616")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=15)
    for index, (ms, image) in enumerate(samples):
        x, y = index % cols * width, index // cols * (height + 24)
        sheet.paste(image, (x, y))
        minutes, seconds = divmod(ms, 60000)
        draw.text((x + 6, y + height + 3), f"{minutes:02}:{seconds / 1000:06.3f}", "white", font=font)
    while True:
        output = BytesIO()
        sheet.save(output, "JPEG", quality=83)
        if output.tell() <= 256 * 1024:
            return b64encode(output.getvalue()).decode("ascii")
        sheet = sheet.resize((sheet.width * 3 // 4, sheet.height * 3 // 4), Image.Resampling.LANCZOS)


def _wav(pcm):
    output = BytesIO()
    with wave.open(output, "wb") as track:
        track.setnchannels(1)
        track.setsampwidth(2)
        track.setframerate(_SAMPLE_RATE)
        track.writeframes(pcm)
    return b64encode(output.getvalue()).decode("ascii")


class _AudioExcerpt:
    def __init__(self, origin, start_ms, end_ms):
        self.start = origin + Fraction(start_ms, 1000)
        self.pcm = bytearray((end_ms - start_ms) * (_SAMPLE_RATE // 1000) * 2)
        self.resampler = av.AudioResampler(format="s16", layout="mono", rate=_SAMPLE_RATE)
        self.has_samples = False

    def record(self, frame):
        for chunk in self.resampler.resample(frame):
            offset = 2 * round((chunk.pts * chunk.time_base - self.start) * _SAMPLE_RATE)
            left, right = max(0, offset), min(len(self.pcm), offset + 2 * chunk.samples)
            if right > left:
                self.pcm[left:right] = bytes(chunk.planes[0])[left - offset:right - offset]
                self.has_samples = True


def _decode(source, reader, start_ms, duration_ms, frames, include_audio, clips):
    video = next((v for v in source.streams.video if not (v.disposition & av.stream.Disposition.attached_pic)), None)
    if not video or not video.duration or not 0 < video.width * video.height <= _MAX_PIXELS:
        raise HTTPException(422, "Review requires a video with known duration up to 4K")
    total = round(video.duration * video.time_base * 1000)
    if start_ms >= total:
        raise HTTPException(422, f"Review starts beyond the video duration of {total} ms")
    end_ms = min(total, start_ms + duration_ms)
    origin = (video.start_time or 0) * video.time_base
    targets = deque(start_ms + (end_ms - start_ms) * (2 * i + 1) // (2 * frames) for i in range(frames))
    samples = []
    max_side = 960 if frames == 1 else 384
    audio = next(iter(source.streams.audio), None) if include_audio else None
    streams = [video, audio] if audio else [video]
    for stream in streams:
        stream.thread_count = 1
    excerpt = _AudioExcerpt(origin, start_ms, end_ms) if audio else None
    if start_ms:
        source.seek((video.start_time or 0) + int(Fraction(start_ms, 1000) / video.time_base), stream=video)
    previous = None
    video_done = audio_done = False
    for index, frame in enumerate(source.decode(*streams)):
        if index > 6000 or monotonic() > reader.deadline:
            raise TimeoutError
        if frame.pts is None:
            continue
        ms = round((frame.pts * frame.time_base - origin) * 1000)
        if isinstance(frame, av.AudioFrame):
            if ms < end_ms:
                excerpt.record(frame)
            else:
                audio_done = True
        else:
            if previous and targets and targets[0] < ms:
                samples.append(_sample(*previous, max_side))
                while targets and targets[0] < ms:
                    targets.popleft()
            if ms < end_ms:
                previous = (ms, frame)
            else:
                video_done = True
        if video_done and (not audio or audio_done):
            break
    if not previous:
        raise HTTPException(422, "No frames available in this review window")
    if targets:
        samples.append(_sample(*previous, max_side))
    if excerpt:
        excerpt.record(None)
    heard = excerpt is not None and excerpt.has_samples
    info = {
        "start_ms": start_ms,
        "end_ms": end_ms,
        "duration_ms": total,
        "frames_ms": [ms for ms, _ in samples],
        "audio": "included" if heard else "unavailable" if include_audio else "omitted",
    }
    if clips:
        info["source_windows"] = list(_source_windows(clips, start_ms, end_ms))
    content = [
        {"type": "text", "text": json.dumps(info)},
        {"type": "image", "mimeType": "image/jpeg", "data": _contact_sheet(samples)},
    ]
    if heard:
        content.append({"type": "audio", "mimeType": "audio/wav", "data": _wav(excerpt.pcm)})
    return {"content": content}


def review_media(
    request: Request,
    principal: Principal,
    db,
    *,
    asset_id: UUID | None = None,
    edit_id: UUID | None = None,
    start_ms: int = 0,
    duration_ms: int = 6000,
    frames: int = 6,
    include_audio: bool = True,
):
    if not principal.permits("catalog:read") or not principal.permits("media:presign"):
        raise HTTPException(403, "Token scope is insufficient")
    if (asset_id is None) == (edit_id is None):
        raise HTTPException(422, "Specify exactly one asset_id or edit_id")
    if not (0 <= start_ms and 500 <= duration_ms <= 15000 and 1 <= frames <= 12):
        raise HTTPException(422, "Invalid review window or frame count")
    key, clips = _review_source(db, principal, asset_id, edit_id)
    if not _REVIEW_SLOTS.acquire(blocking=False):
        raise HTTPException(429, "Review capacity reached. Try again shortly.")
    try:
        reader = _BlobReader(_store(request), key)
        with av.open(
            reader, format="mov",
            options={"max_pixels": str(_MAX_PIXELS), "threads": "1"},
            container_options={"protocol_whitelist": "none", "max_streams": "16", "probesize": "5000000"},
        ) as source:
            return _decode(source, reader, start_ms, duration_ms, frames, include_audio, clips)
    except TimeoutError:
        raise HTTPException(422, "Review exceeded the decoder budget. Try a shorter window.") from None
    except StorageError:
        raise HTTPException(503, "Could not load review source") from None
    except (av.FFmpegError, OSError, ValueError, OverflowError):
        raise HTTPException(422, "Could not decode the selected review window") from None
    finally:
        _REVIEW_SLOTS.release()
