from pathlib import Path
from time import monotonic
from uuid import UUID

from backend.media.storage import BlobStore, StorageError

from ..queue import Job, MediaQueue
from .edit_overlays import Overlay, prepare_overlays, video_args
from .proxy import has_audio_stream
from .remote_compute import RemoteComputeClient, configured_remote_compute
from .source import (
    RANGE_BYTES,
    MediaError,
    display_dimensions,
    ensure_space,
    ffmpeg_max_alloc,
    ffmpeg_threads,
    input_args,
    probe,
    run_media,
    video_encoder_args,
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
    max_alloc = ffmpeg_max_alloc()
    threads = ffmpeg_threads()
    command = [
        "ffmpeg", "-nostdin", "-v", "error", "-max_alloc", max_alloc,
        "-threads", threads, "-filter_threads", "1", "-abort_on", "empty_output_stream",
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
        *video_encoder_args(width, height),
        "-c:a", "pcm_s16le", "-ac", "2",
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
            "ffmpeg", "-nostdin", "-v", "error", "-max_alloc", ffmpeg_max_alloc(),
            "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", str(manifest),
            "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(output),
        ],
        max(0, int(deadline - monotonic())),
    )


def _resolve_source_keys(
    queue: MediaQueue, job: Job, clips: list[dict], quality: str
) -> list[tuple[UUID, str]]:
    asset_ids: list[UUID] = []
    for clip in clips:
        asset_id = UUID(clip["asset_id"])
        if asset_id not in asset_ids:
            asset_ids.append(asset_id)
    resolved: list[tuple[UUID, str]] = []
    for asset_id in asset_ids:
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
        resolved.append((asset_id, key))
    return resolved


def _render_edit_remote(
    remote: RemoteComputeClient,
    queue: MediaQueue,
    store: BlobStore,
    job: Job,
    edit: dict,
    clips: list[dict],
    quality: str,
) -> tuple[str, int]:
    ttl = 7200
    sources = [
        {"asset_id": str(asset_id), "url": store.presign_get(key, expires_in=ttl)}
        for asset_id, key in _resolve_source_keys(queue, job, clips, quality)
    ]
    overlays_payload: list[dict] = []
    for raw_overlay in edit["instructions"].get("overlays", []):
        if raw_overlay.get("kind") == "image":
            asset = queue.asset_by_id(job.owner_id, UUID(raw_overlay["asset_id"]))
            if asset is None or asset.get("media_type") != "image":
                raise MediaError("overlay image missing")
            entry = {k: v for k, v in raw_overlay.items() if k != "asset_id"}
            entry["url"] = store.presign_get(asset["storage_key"], expires_in=ttl)
            overlays_payload.append(entry)
        else:
            overlays_payload.append(dict(raw_overlay))
    output_key = _output_key(job.edit_id, quality)
    signed_put = store.presign_put_output(
        output_key, expires_in=ttl, content_type=RENDER_CONTENT_TYPE
    )
    result = remote.run_job(
        "media.render_edit@1",
        {
            "quality": quality,
            "sources": sources,
            "clips": clips,
            "overlays": overlays_payload,
            "output_put_url": signed_put.url,
            "output_put_headers": signed_put.headers,
        },
        idempotency_key=f"render-edit-{job.edit_id}-{job.id}-a{job.attempts}",
        timeout_seconds=3600,
    )
    blob = store.head(output_key)
    if blob is None or blob.size_bytes <= 0:
        raise MediaError("remote render output missing")
    duration_ms = int(result["duration_ms"])
    if duration_ms <= 0:
        raise MediaError("remote render returned invalid duration")
    return output_key, duration_ms


def render_edit(
    queue: MediaQueue, store: BlobStore, job: Job, edit: dict, scratch: Path
) -> None:
    queue.update_edit(job, {"status": "rendering"})
    try:
        clips = edit["instructions"]["clips"]
        quality = edit["instructions"].get("quality", "proxy")
        if not clips:
            raise MediaError("edit has no clips")
        remote = configured_remote_compute()
        if remote is not None:
            output_key, duration_ms = _render_edit_remote(
                remote, queue, store, job, edit, clips, quality
            )
        else:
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
