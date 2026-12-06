from pathlib import Path
from uuid import UUID

from backend.media.storage import BlobStore, StorageError

from ..queue import Job, MediaQueue
from .proxy import has_audio_stream
from .source import (
    RANGE_BYTES,
    MediaError,
    ensure_space,
    input_args,
    probe,
    run_media,
    video_stream,
)

PROXY_WIDTH = 1280
PROXY_HEIGHT = 720
RENDER_CONTENT_TYPE = "video/mp4"


def _output_key(edit_id: UUID, quality: str) -> str:
    if quality == "original":
        return f"edits/{edit_id}/render_original.mp4"
    return f"edits/{edit_id}/render_720p.mp4"


def _sanitize_error(exc: Exception) -> str:
    if isinstance(exc, (MediaError, StorageError)):
        return str(exc)
    return type(exc).__name__


def _download_blob(store: BlobStore, key: str, scratch: Path, name: str) -> Path:
    blob = store.head(key)
    if blob is None:
        raise MediaError("source object missing")
    ensure_space(scratch, blob.size_bytes)
    destination = scratch / name
    with destination.open("wb") as output:
        for start in range(0, blob.size_bytes, RANGE_BYTES):
            size = min(RANGE_BYTES, blob.size_bytes - start)
            data = store.get_range(key, start, start + size - 1)
            if len(data) != size:
                raise MediaError("source range size mismatch")
            output.write(data)
    return destination


def _download_sources(
    queue: MediaQueue,
    store: BlobStore,
    job: Job,
    clips: list[dict],
    quality: str,
    scratch: Path,
) -> list[Path]:
    asset_ids: list[UUID] = []
    for clip in clips:
        asset_id = UUID(clip["asset_id"])
        if asset_id not in asset_ids:
            asset_ids.append(asset_id)
    source_by_asset: dict[UUID, Path] = {}
    for index, asset_id in enumerate(asset_ids):
        if quality == "original":
            asset = queue.asset_by_id(job.owner_id, asset_id)
            if asset is None:
                raise MediaError("asset missing")
            key = asset["storage_key"]
        else:
            derivative = queue.derivative(job.owner_id, asset_id, "proxy")
            if derivative is None or derivative.get("status") != "ready":
                raise MediaError("proxy derivative not ready")
            key = derivative["storage_key"]
        source_by_asset[asset_id] = _download_blob(
            store, key, scratch, f"source_{index}"
        )
    return [source_by_asset[UUID(clip["asset_id"])] for clip in clips]


def _max_resolution(infos: list[dict]) -> tuple[int, int]:
    width = height = 0
    for info in infos:
        stream = video_stream(info)
        width = max(width, stream.get("width", 0))
        height = max(height, stream.get("height", 0))
    if width <= 0 or height <= 0:
        raise MediaError("video stream missing")
    return width + width % 2, height + height % 2


def _build_filter_complex(
    clips: list[dict], has_audio: list[bool], width: int, height: int
) -> str:
    parts: list[str] = []
    labels: list[str] = []
    for index, (clip, audio) in enumerate(zip(clips, has_audio)):
        start = clip["start_ms"] / 1000
        end = clip["end_ms"] / 1000
        duration = end - start
        parts.append(
            f"[{index}:v]trim=start={start}:end={end},setpts=PTS-STARTPTS,"
            f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,"
            f"format=yuv420p[v{index}]"
        )
        if audio:
            parts.append(
                f"[{index}:a]atrim=start={start}:end={end},asetpts=PTS-STARTPTS,"
                f"aresample=48000,aformat=sample_fmts=fltp:"
                f"channel_layouts=stereo[a{index}]"
            )
        else:
            parts.append(
                f"anullsrc=channel_layout=stereo:sample_rate=48000,"
                f"atrim=duration={duration},asetpts=PTS-STARTPTS,"
                f"aformat=sample_fmts=fltp:channel_layouts=stereo[a{index}]"
            )
        labels.append(f"[v{index}][a{index}]")
    parts.append(f"{''.join(labels)}concat=n={len(clips)}:v=1:a=1[v][a]")
    return ";".join(parts)


def _render_command(
    sources: list[Path], filter_complex: str, output: Path
) -> list[str]:
    command = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-max_alloc",
        "134217728",
        "-threads",
        "2",
        "-filter_threads",
        "1",
    ]
    for source in sources:
        command.extend(input_args(source))
    command.extend(
        [
            "-filter_complex",
            filter_complex,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "fast",
            "-crf",
            "23",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            str(output),
        ]
    )
    return command


def render_edit(
    queue: MediaQueue, store: BlobStore, job: Job, edit: dict, scratch: Path
) -> None:
    queue.update_edit(job, {"status": "rendering"})
    try:
        clips = edit["instructions"]["clips"]
        quality = edit["instructions"].get("quality", "proxy")
        if not clips:
            raise MediaError("edit has no clips")
        sources = _download_sources(queue, store, job, clips, quality, scratch)
        probe_cache: dict[Path, dict] = {}
        for source in sources:
            if source not in probe_cache:
                probe_cache[source] = probe(source)
        infos = [probe_cache[source] for source in sources]
        has_audio = [has_audio_stream(info) for info in infos]
        if quality == "original":
            width, height = _max_resolution(infos)
        else:
            width, height = PROXY_WIDTH, PROXY_HEIGHT
        filter_complex = _build_filter_complex(clips, has_audio, width, height)
        output = scratch / "render.mp4"
        run_media(_render_command(sources, filter_complex, output), 3600)
        info = probe(output)
        video_stream(info)
        duration_ms = int(round(float(info["format"]["duration"]) * 1000))
        output_key = _output_key(job.edit_id, quality)
        with output.open("rb") as body:
            store.put_if_absent(output_key, body, content_type=RENDER_CONTENT_TYPE)
        queue.update_edit(
            job,
            {
                "status": "ready",
                "output_storage_key": output_key,
                "duration_ms": duration_ms,
                "error": None,
            },
        )
    except Exception as exc:
        queue.update_edit(job, {"status": "failed", "error": _sanitize_error(exc)})
        raise
