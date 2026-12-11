from pathlib import Path
from time import monotonic
from uuid import UUID

from backend.media.storage import BlobStore, StorageError

from ..queue import Job, MediaQueue
from .edit_overlays import Overlay, prepare_overlays, video_args
from .proxy import has_audio_stream
from .source import (
    RANGE_BYTES,
    MediaError,
    display_dimensions,
    ensure_space,
    input_args,
    probe,
    run_media,
    video_stream,
)

PROXY_WIDTH = 1280
PROXY_HEIGHT = 720
RENDER_CONTENT_TYPE = "video/mp4"
FPS = 30
SAMPLE_RATE = 48000
FADE_SAMPLES = SAMPLE_RATE * 15 // 1000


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
        w, h = display_dimensions(video_stream(info))
        width = max(width, w)
        height = max(height, h)
    return width + width % 2, height + height % 2


def _segment_command(
    source: Path, info: dict, clip: dict, frames: int, width: int, height: int, output: Path,
    overlays: list[Overlay], first_frame: int,
) -> list[str]:
    stream = video_stream(info)
    duration_ms = clip["end_ms"] - clip["start_ms"]
    samples = frames * (SAMPLE_RATE // FPS)
    fade = min(FADE_SAMPLES, samples // 2)
    command = [
        "ffmpeg", "-nostdin", "-v", "error", "-max_alloc", "134217728",
        "-threads", "2", "-filter_threads", "1", "-abort_on", "empty_output_stream",
        "-ss", f"{clip['start_ms']}ms", "-t", f"{duration_ms}ms",
        *input_args(source),
    ]
    audio = "0:a:0"
    has_audio = has_audio_stream(info)
    if not has_audio:
        command.extend(["-f", "lavfi", "-i", f"anullsrc=cl=stereo:r={SAMPLE_RATE}"])
        audio = "1:a:0"
    filters = (
        f"fps={FPS}:start_time=0,tpad=stop_mode=clone:stop=-1,trim=end_frame={frames},"
        f"scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )
    # The default x264 lookahead alone can exhaust the 1 GiB worker at 4K.
    encoder = (
        ["-tune", "zerolatency", "-refs", "2", "-crf", "20"]
        if width * height > 1920 * 1080 else ["-crf", "23"]
    )
    # Keep audio uncompressed until the final mux to pay AAC encoder delay only once.
    return [
        *command,
        *video_args(stream["index"], filters, overlays, first_frame, frames, first_input=1 if has_audio else 2),
        "-map", audio,
        "-map_metadata", "-1", "-map_chapters", "-1",
        "-af", (
            f"aresample={SAMPLE_RATE}:async=1:first_pts=0,apad=whole_len={samples},atrim=end_sample={samples},"
            f"afade=t=in:ns={fade},afade=t=out:ss={samples - fade}:ns={fade}"
        ),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2",
        "-preset", "fast", *encoder, "-c:a", "pcm_s16le", "-ac", "2",
        str(output),
    ]


def _render_segments(
    clips: list[dict], sources: list[Path], infos: list[dict], width: int, height: int, output: Path,
    overlays: list[Overlay],
) -> None:
    deadline = monotonic() + 3600
    manifest = output.parent / "segments.ffconcat"
    segments = []
    last_use = {source: index for index, source in enumerate(sources)}
    elapsed_ms = frame_count = 0
    for index, (clip, source, info) in enumerate(zip(clips, sources, infos, strict=True)):
        elapsed_ms += clip["end_ms"] - clip["start_ms"]
        # Round timeline boundaries, so fractional frames never accumulate across cuts.
        end_frame = (elapsed_ms * FPS + 500) // 1000
        frames = end_frame - frame_count
        duration = video_stream(info).get("duration") or info["format"]["duration"]
        if frames <= 0 or clip["end_ms"] > float(duration) * 1000 + 100:
            raise MediaError("invalid clip window")
        segment = output.parent / f"clip_{index}.mov"
        ensure_space(output.parent, frames * (SAMPLE_RATE // FPS) * 4)
        command = _segment_command(source, info, clip, frames, width, height, segment, overlays, frame_count)
        frame_count = end_frame
        run_media(command, max(0, int(deadline - monotonic())))
        if index == last_use[source]:
            source.unlink()
        segments.append(segment)

    ensure_space(output.parent, sum(segment.stat().st_size for segment in segments))
    manifest.write_text("".join(f"file {segment.name}\n" for segment in segments), encoding="ascii")
    run_media(
        [
            "ffmpeg", "-nostdin", "-v", "error", "-max_alloc", "134217728",
            "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", str(manifest),
            "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(output),
        ],
        max(0, int(deadline - monotonic())),
    )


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
        if quality == "original":
            width, height = _max_resolution(infos)
        else:
            width, height = PROXY_WIDTH, PROXY_HEIGHT
        output = scratch / "render.mp4"
        overlays = prepare_overlays(
            queue, store, job, scratch, edit["instructions"].get("overlays", []), width, height, FPS
        )
        _render_segments(clips, sources, infos, width, height, output, overlays)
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
