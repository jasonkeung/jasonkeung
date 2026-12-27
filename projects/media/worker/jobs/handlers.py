import os
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory

from backend.media.storage import BlobStore, derivative_key

from ..queue import Job, MediaQueue
from .captions import generate_captions
from .edit_render import render_edit
from .keyframes import describe_keyframes
from .metadata import extract_metadata
from .proxy import JPEG, MP4, M4A, photo_preview, video_derivatives
from .remote_compute import configured_remote_compute
from .source import download
from .transcribe import index_transcript, transcribe
from .understand import refresh_day_note, synthesize_clip
from .visual_people import match_visual_people, visual_people_enabled
from .voiceprints import extract_voiceprints, match_voiceprints

Handler = Callable[[MediaQueue, BlobStore, Job, dict, Path], None]


def metadata(
    queue: MediaQueue, store: BlobStore, job: Job, asset: dict, scratch: Path
) -> None:
    source = download(store, asset, scratch)
    queue.update_asset(job, extract_metadata(source, asset))
    queue.request_clip_understanding(job)


def generate_proxy(
    queue: MediaQueue, store: BlobStore, job: Job, asset: dict, scratch: Path
) -> None:
    types = {"thumbnail": JPEG}
    if asset["media_type"] == "video":
        types["proxy"] = MP4
        types["audio"] = M4A
    elif asset["media_type"] != "image":
        return

    keys = {kind: derivative_key(job.asset_id, kind) for kind in types}
    paths = {
        kind: scratch / Path(key).name
        for kind, key in keys.items()
        if store.head(key) is None
    }
    if paths:
        remote = configured_remote_compute() if asset["media_type"] == "video" else None
        if remote is not None:
            ttl = 3600
            outputs = {}
            for kind in paths:
                signed_put = store.presign_put_output(
                    keys[kind], expires_in=ttl, content_type=types[kind]
                )
                outputs[kind] = {
                    "url": signed_put.url,
                    "headers": signed_put.headers,
                }
            remote.run_job(
                "media.generate_proxy@1",
                {
                    "source_url": store.presign_get(asset["storage_key"], expires_in=ttl),
                    "outputs": outputs,
                },
                idempotency_key=f"generate-proxy-{job.asset_id}-{job.id}-a{job.attempts}",
                timeout_seconds=1800,
            )
        else:
            source = download(store, asset, scratch)
            if asset["media_type"] == "video":
                video_derivatives(source, paths)
            else:
                photo_preview(source, asset["filename"], paths["thumbnail"])
            for kind, path in paths.items():
                if not path.exists():
                    continue
                with path.open("rb") as body:
                    store.put_if_absent(keys[kind], body, content_type=types[kind])
    ready = {kind: key for kind, key in keys.items() if store.head(key) is not None}
    queue.upsert_derivatives(job, ready)
    if asset["media_type"] == "image" and "thumbnail" in ready:
        if visual_people_enabled():
            queue.enqueue_asset_job(job, "match_visual_people", requeue=True)
        queue.request_clip_understanding(job)
    if "audio" in ready and os.getenv("MEDIA_ENABLE_TRANSCRIBE", "1") != "0":
        queue.enqueue_asset_job(job, "transcribe")
    if "proxy" in ready and os.getenv("MEDIA_ENABLE_KEYFRAMES", "1") != "0":
        queue.enqueue_asset_job(job, "describe_keyframes")


HANDLERS: dict[str, Handler] = {
    "extract_metadata": metadata,
    "generate_proxy": generate_proxy,
    "transcribe": transcribe,
    "extract_voiceprints": extract_voiceprints,
    "match_visual_people": match_visual_people,
    "match_voiceprints": match_voiceprints,
    "generate_captions": generate_captions,
    "index_transcript": index_transcript,
    "describe_keyframes": describe_keyframes,
    "render_edit": render_edit,
    "synthesize_clip": synthesize_clip,
    "refresh_day_note": refresh_day_note,
}


def process(queue: MediaQueue, store: BlobStore, job: Job, scratch_root: Path) -> None:
    if job.edit_id is not None:
        record = queue.edit(job)
    else:
        record = queue.asset(job)
    if record is not None:
        with TemporaryDirectory(dir=scratch_root) as workdir:
            HANDLERS[job.job_type](queue, store, job, record, Path(workdir))
