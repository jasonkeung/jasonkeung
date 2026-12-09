"""Backfill 16 kHz mono audio derivatives from already-archived 720p proxies.

Archived videos that already have a ready ``proxy`` derivative can produce their
``audio`` derivative without re-downloading the 4K original: the small
``proxy_720p.mp4`` is fetched, its audio track is extracted, and ``transcribe``
and ``describe_keyframes`` jobs are enqueued. Silent videos still get a
``describe_keyframes`` job because keyframes do not depend on an audio track.

Usage::

    python -m worker.backfill_audio --owner-id <uuid> [--apply] [--limit 100]

Dry-run (the default) only reports how many videos are eligible.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from backend.media.config import configured_blob_store
from backend.media.storage import BlobStore, StorageError, derivative_key
from worker.jobs.captions import pretranslation_languages
from worker.jobs.proxy import M4A, video_derivatives
from worker.jobs.source import RANGE_BYTES, MediaError, ensure_space
from worker.jobs.transcribe import configured_embedder
from worker.queue import Job, MediaQueue


def eligible_assets(
    queue: MediaQueue, owner_id: UUID, *, limit: int | None = None
) -> list[tuple[UUID, str]]:
    """Assets with a ready proxy and no ready audio, in stable id order."""
    proxies = queue.ready_derivatives(owner_id, "proxy")
    with_audio = queue.ready_derivative_ids(owner_id, "audio")
    videos = queue.video_asset_ids(owner_id)
    eligible: list[tuple[UUID, str]] = []
    for asset_id in sorted(videos, key=str):
        if asset_id in proxies and asset_id not in with_audio:
            eligible.append((asset_id, proxies[asset_id]))
    return eligible[:limit] if limit is not None else eligible


def _download(store: BlobStore, key: str, scratch: Path, filename: str) -> Path:
    blob = store.head(key)
    if blob is None:
        raise MediaError("proxy derivative missing")
    ensure_space(scratch, blob.size_bytes)
    destination = scratch / filename
    with destination.open("wb") as output:
        for start in range(0, blob.size_bytes, RANGE_BYTES):
            size = min(RANGE_BYTES, blob.size_bytes - start)
            data = store.get_range(key, start, start + size - 1)
            if len(data) != size:
                raise MediaError("proxy range size mismatch")
            output.write(data)
    return destination


def _job(owner_id: UUID, asset_id: UUID) -> Job:
    return Job(
        id="backfill-audio",
        owner_id=str(owner_id),
        asset_id=asset_id,
        job_type="transcribe",
        attempts=0,
        max_attempts=1,
        worker_id="backfill",
        claimed_at="",
    )


def process_asset(
    queue: MediaQueue,
    store: BlobStore,
    owner_id: UUID,
    asset_id: UUID,
    proxy_key: str,
    scratch: Path,
) -> bool:
    """Backfill one asset's audio derivative; return False when it is silent.

    ``describe_keyframes`` is always enqueued (when enabled) even when the proxy
    has no audio track, because visual keyframes do not depend on audio.
    """
    source = _download(store, proxy_key, scratch, "proxy_720p.mp4")
    audio = scratch / "audio.m4a"
    video_derivatives(source, {"audio": audio})
    if audio.exists():
        audio_key = derivative_key(asset_id, "audio")
        with audio.open("rb") as body:
            store.put_if_absent(audio_key, body, content_type=M4A)
        queue.upsert_derivatives(_job(owner_id, asset_id), {"audio": audio_key})
        if os.getenv("MEDIA_ENABLE_TRANSCRIBE", "1") != "0":
            queue.enqueue_asset_job(_job(owner_id, asset_id), "transcribe")
    if os.getenv("MEDIA_ENABLE_KEYFRAMES", "1") != "0":
        queue.enqueue_asset_job(_job(owner_id, asset_id), "describe_keyframes")
    return audio.exists()


def backfill(
    queue: MediaQueue,
    store: BlobStore | None,
    owner_id: UUID,
    *,
    limit: int | None = None,
    apply: bool = False,
    scratch: Path,
    on_error=None,
    retry_failed: bool = False,
    retranscribe_missing_words: bool = False,
) -> dict[str, int]:
    eligible = eligible_assets(queue, owner_id, limit=limit)
    processed = silent = failed = 0
    retried_failed = 0
    if apply:
        assert store is not None
        if retry_failed:
            retried_failed = queue.retry_failed_indexing_jobs(owner_id)
        for asset_id, proxy_key in eligible:
            with TemporaryDirectory(dir=scratch) as workdir:
                try:
                    ok = process_asset(
                        queue, store, owner_id, asset_id, proxy_key, Path(workdir)
                    )
                except Exception as exc:
                    # One corrupt or missing proxy must not abort the batch.
                    failed += 1
                    if on_error is not None:
                        on_error(asset_id, type(exc).__name__)
                    continue
                if ok:
                    processed += 1
                else:
                    silent += 1
        for kind, job_type, flag in (
            ("audio", "transcribe", "MEDIA_ENABLE_TRANSCRIBE"),
            ("proxy", "describe_keyframes", "MEDIA_ENABLE_KEYFRAMES"),
        ):
            if os.getenv(flag, "1") != "0":
                for asset_id in queue.assets_missing_job(owner_id, kind, job_type):
                    queue.enqueue_asset_job(_job(owner_id, asset_id), job_type)
        if retranscribe_missing_words and os.getenv("MEDIA_ENABLE_TRANSCRIBE", "1") != "0":
            for asset_id in queue.assets_missing_word_timestamps(owner_id):
                queue.enqueue_asset_job(
                    _job(owner_id, asset_id),
                    "transcribe",
                    requeue=True,
                    requeue_failed=retry_failed,
                )
        for asset_id in queue.assets_missing_transcript_index(
            owner_id, require_embeddings=configured_embedder() is not None
        ):
            queue.enqueue_asset_job(
                _job(owner_id, asset_id),
                "index_transcript",
                requeue=True,
                requeue_failed=retry_failed,
            )
    return {
        "eligible": len(eligible),
        "processed": processed,
        "silent": silent,
        "failed": failed,
        "retried_failed": retried_failed,
    }


def run_startup_backfill(
    queue: MediaQueue,
    store: BlobStore,
    owner_id: UUID,
    scratch: Path,
    logger,
    *,
    include_audio: bool = True,
) -> dict[str, int]:
    """Run one apply backfill, logging structured events and surviving failures."""
    logger("library_stats", owner=str(owner_id), **queue.library_stats(owner_id))
    if os.getenv("MEDIA_PRETRANSLATE_CAPTIONS_ON_START", "0") == "1":
        enqueued = queue.enqueue_missing_captions(owner_id, pretranslation_languages())
        logger("caption_backfill_enqueued", owner=str(owner_id), enqueued=enqueued)
    if os.getenv("MEDIA_SYNTHESIZE_NOTES_ON_START") == "1" and os.getenv("MEDIA_ENABLE_UNDERSTAND", "1") != "0":
        enqueued = queue.enqueue_missing_notes(owner_id)
        logger("notes_backfill_enqueued", owner=str(owner_id), enqueued=enqueued)
    if os.getenv("MEDIA_EXTRACT_VOICEPRINTS_ON_START") == "1" and os.getenv("MEDIA_ENABLE_VOICEPRINTS", "1") != "0":
        enqueued = queue.enqueue_missing_voiceprints(owner_id)
        logger("voiceprint_backfill_enqueued", owner=str(owner_id), enqueued=enqueued)
    if os.getenv("MEDIA_MATCH_VISUAL_PEOPLE_ON_START") == "1" and os.getenv("MEDIA_ENABLE_VISUAL_PEOPLE") != "0":
        enqueued = queue.enqueue_visual_assets(owner_id)
        logger("visual_people_backfill_enqueued", owner=str(owner_id), enqueued=enqueued)
    if os.getenv("MEDIA_GEOCODE_ON_START") == "1":
        summary = queue.geocode_existing_assets(owner_id)
        logger("geocode_backfill_complete", owner=str(owner_id), **summary)
    if not include_audio:
        return {}
    logger("backfill_started", owner=str(owner_id))
    summary = backfill(
        queue,
        store,
        owner_id,
        apply=True,
        scratch=scratch,
        retry_failed=os.getenv("MEDIA_RETRY_FAILED_ON_START") == "1",
        retranscribe_missing_words=os.getenv("MEDIA_RETRANSCRIBE_MISSING_WORDS_ON_START") == "1",
        on_error=lambda asset_id, error: logger("backfill_asset_failed", asset_id=str(asset_id), error=error),
    )
    logger("backfill_complete", **summary)
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Backfill audio derivatives from existing 720p proxies."
    )
    parser.add_argument(
        "--owner-id", type=UUID, required=True, help="Supabase Auth user ID"
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Extract audio, upsert derivatives, and enqueue transcription",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=100,
        help="Maximum number of audio extractions (default: 100)",
    )
    parser.add_argument("--retry-failed", action="store_true", help="Reset failed indexing jobs with --apply")
    args = parser.parse_args()

    try:
        database_url = os.environ["DATABASE_URL"].strip()
        if not database_url:
            raise ValueError("Missing DATABASE_URL")
    except (KeyError, ValueError) as exc:
        parser.exit(
            1, f"backfill-audio: configuration invalid: {type(exc).__name__}\n"
        )

    try:
        with (
            psycopg.connect(
                database_url, row_factory=dict_row, autocommit=True
            ) as conn,
            TemporaryDirectory(prefix="media-backfill-audio-") as scratch_root,
        ):
            queue = MediaQueue(conn)
            print(json.dumps({"event": "library_stats", **queue.library_stats(args.owner_id)}), flush=True)
            store = configured_blob_store() if args.apply else None
            summary = backfill(
                queue,
                store,
                args.owner_id,
                limit=args.limit,
                apply=args.apply,
                retry_failed=args.retry_failed,
                scratch=Path(scratch_root),
            )
    except (psycopg.Error, StorageError, MediaError) as exc:
        parser.exit(
            1,
            f"Media audio backfill failed ({type(exc).__name__}); safe to rerun.\n",
        )

    if args.apply:
        print(
            f"Eligible: {summary['eligible']}  processed: {summary['processed']}"
            f"  silent-skipped: {summary['silent']}  failed: {summary['failed']}  retried-failed: {summary['retried_failed']}"
        )
    else:
        print(f"Eligible videos: {summary['eligible']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
