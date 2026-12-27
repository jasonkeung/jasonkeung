from functools import lru_cache
import json
import os
import subprocess
from pathlib import Path
from shutil import disk_usage
from time import monotonic

from backend.media.storage import BlobStore

RANGE_BYTES = 8 * 1024 * 1024
MAX_SOURCE_BYTES = 5 * 1024**3
MAX_PROXY_BYTES = 512 * 1024**2
SCRATCH_RESERVE_BYTES = 1024**3
DEFAULT_FFMPEG_THREADS = 2
DEFAULT_FFMPEG_MAX_ALLOC = 134_217_728
VALID_VIDEO_ENCODERS = ("auto", "libx264", "h264_nvenc")


def ffmpeg_threads() -> str:
    raw = os.getenv("MEDIA_FFMPEG_THREADS", "").strip()
    if not raw:
        return str(DEFAULT_FFMPEG_THREADS)
    value = int(raw)
    if not 0 <= value <= 64:
        raise ValueError("MEDIA_FFMPEG_THREADS must be between 0 and 64")
    return str(value)


def ffmpeg_max_alloc() -> str:
    raw = os.getenv("MEDIA_FFMPEG_MAX_ALLOC", "").strip()
    if not raw:
        return str(DEFAULT_FFMPEG_MAX_ALLOC)
    value = int(raw)
    if value < DEFAULT_FFMPEG_MAX_ALLOC:
        raise ValueError(
            f"MEDIA_FFMPEG_MAX_ALLOC must be at least {DEFAULT_FFMPEG_MAX_ALLOC}"
        )
    return str(value)


@lru_cache(maxsize=1)
def _probe_nvenc() -> bool:
    try:
        result = subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.1",
                "-frames:v",
                "1",
                "-c:v",
                "h264_nvenc",
                "-f",
                "null",
                "-",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0


def resolve_video_encoder() -> str:
    configured = os.getenv("MEDIA_VIDEO_ENCODER", "auto").strip().lower() or "auto"
    if configured not in VALID_VIDEO_ENCODERS:
        raise ValueError(
            f"MEDIA_VIDEO_ENCODER must be one of {', '.join(VALID_VIDEO_ENCODERS)}"
        )
    if configured == "auto":
        return "h264_nvenc" if _probe_nvenc() else "libx264"
    return configured


def video_encoder_args(
    width: int, height: int, *, encoder: str | None = None
) -> list[str]:
    selected = encoder if encoder is not None else resolve_video_encoder()
    high_res = width * height > 1920 * 1080
    if selected == "h264_nvenc":
        return [
            "-c:v",
            "h264_nvenc",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "p4",
            "-rc",
            "vbr",
            "-cq",
            "20" if high_res else "23",
            "-b:v",
            "0",
        ]
    if selected == "libx264":
        # The default x264 lookahead alone can exhaust the 1 GiB worker at 4K.
        extra = (
            ["-tune", "zerolatency", "-refs", "2", "-crf", "20"]
            if high_res
            else ["-crf", "23"]
        )
        return [
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-threads",
            ffmpeg_threads(),
            "-preset",
            "fast",
            *extra,
        ]
    raise ValueError(f"Unsupported video encoder: {selected}")


class MediaError(Exception):
    """A processing failure whose message contains no source details."""


def ensure_space(scratch: Path, needed: int) -> None:
    if disk_usage(scratch).free < needed + SCRATCH_RESERVE_BYTES:
        raise MediaError("insufficient scratch space")


def download(store: BlobStore, asset: dict, scratch: Path) -> Path:
    blob = store.head(asset["storage_key"])
    if (
        blob is None
        or blob.size_bytes != asset["size_bytes"]
        or blob.etag != asset["etag"]
    ):
        raise MediaError("original object missing or changed")
    if not 0 < blob.size_bytes <= MAX_SOURCE_BYTES:
        raise MediaError("original exceeds scratch limit")
    ensure_space(scratch, blob.size_bytes)
    source = scratch / "source"
    deadline = monotonic() + 900
    with source.open("wb") as output:
        for start in range(0, blob.size_bytes, RANGE_BYTES):
            if monotonic() >= deadline:
                raise MediaError("original download timed out")
            size = min(RANGE_BYTES, blob.size_bytes - start)
            ensure_space(scratch, size)
            data = store.get_range(blob.key, start, start + size - 1)
            if len(data) != size:
                raise MediaError("original range size mismatch")
            output.write(data)
    if store.head(blob.key) != blob:
        raise MediaError("original object changed during download")
    return source


def input_args(source: Path) -> list[str]:
    return [
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp3,wav",
        "-probesize",
        "10000000",
        "-analyzeduration",
        "10000000",
        "-i",
        str(source),
    ]


def run_media(command: list[str], timeout: int, *, capture: bool = False) -> bytes:
    try:
        result = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise MediaError(f"{command[0]} timed out") from None
    except (OSError, subprocess.CalledProcessError):
        raise MediaError(f"{command[0]} failed") from None
    return result.stdout if capture else b""


def probe(source: Path) -> dict:
    return json.loads(
        run_media(
            [
                "ffprobe",
                "-v",
                "error",
                "-max_alloc",
                "134217728",
                "-of",
                "json",
                "-show_entries",
                (
                    "format=duration:format_tags=creation_time,com.apple.quicktime.creationdate,"
                    "com.apple.quicktime.location.iso6709,location,location-eng:"
                    "stream=index,codec_type,width,height,duration:stream_disposition=attached_pic:"
                    "stream_tags=creation_time:stream_side_data=rotation"
                ),
                *input_args(source),
            ],
            60,
            capture=True,
        )
    )


def video_stream(info: dict) -> dict:
    for stream in info.get("streams", []):
        if stream["codec_type"] == "video" and not stream.get("disposition", {}).get(
            "attached_pic"
        ):
            return stream
    raise MediaError("video stream missing")


def display_dimensions(stream: dict) -> tuple[int, int]:
    width, height = stream.get("width", 0), stream.get("height", 0)
    if not (0 < width <= 8192 and 0 < height <= 8192 and width * height <= 36_000_000):
        raise MediaError("unsupported video dimensions")
    if any(
        abs(item.get("rotation", 0)) % 180 == 90
        for item in stream.get("side_data_list", [])
    ):
        return height, width
    return width, height
