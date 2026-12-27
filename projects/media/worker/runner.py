import json
import logging
import os
import signal
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import contextmanager
from pathlib import Path
from shutil import rmtree
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic
from uuid import UUID, uuid4

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from backend.media.config import configured_blob_store
from backend.media.schema import ensure_media_schema
from backend.media.storage import BlobStore, StorageError

from .backfill_audio import run_startup_backfill
from .jobs.handlers import HANDLERS, process
from .jobs.remote_compute import configured_remote_compute
from .jobs.source import MediaError, ffmpeg_max_alloc, ffmpeg_threads, resolve_video_encoder
from .jobs.visual_people import process_pending_portraits
from .queue import Job, MediaQueue

LOGGER = logging.getLogger("media-worker")
POLL_SECONDS = 5


def _parse_job_type_list(raw: str, env_name: str) -> list[str]:
    names = [item.strip() for item in raw.split(",") if item.strip()]
    unknown = [name for name in names if name not in HANDLERS]
    if unknown:
        raise ValueError(f"Unknown job type(s) in {env_name}: {', '.join(unknown)}")
    return names


def configured_job_types() -> list[str]:
    include_raw = os.getenv("MEDIA_WORKER_JOB_TYPES", "").strip()
    exclude_raw = os.getenv("MEDIA_WORKER_EXCLUDE_JOB_TYPES", "").strip()
    selected = (
        _parse_job_type_list(include_raw, "MEDIA_WORKER_JOB_TYPES")
        if include_raw
        else list(HANDLERS)
    )
    if exclude_raw:
        excluded = set(_parse_job_type_list(exclude_raw, "MEDIA_WORKER_EXCLUDE_JOB_TYPES"))
        selected = [name for name in selected if name not in excluded]
    # Preserve canonical handler ordering and deduplicate.
    ordered = [name for name in HANDLERS if name in set(selected)]
    if not ordered:
        raise ValueError("Worker must subscribe to at least one job type")
    return ordered


def log(event: str, *, level: int = logging.INFO, **fields) -> None:
    LOGGER.log(level, json.dumps({"event": event, **fields}))


def execute(queue: MediaQueue, store: BlobStore, job: Job, scratch_root: Path) -> None:
    labels = {"job_id": job.id, "job_type": job.job_type, "attempt": job.attempts}
    log("job_started", **labels)
    error = None
    try:
        process(queue, store, job, scratch_root)
    except (MediaError, StorageError) as exc:
        error = str(exc)
    except Exception as exc:
        # Decoder and database exceptions can include private request or media data.
        error = type(exc).__name__
    try:
        if not queue.finish(job, error):
            log("claim_lost", level=logging.WARNING, **labels)
            return
    except (psycopg.Error, ValueError) as exc:
        log(
            "job_finish_failed", level=logging.ERROR, error=type(exc).__name__, **labels
        )
        return
    if error is None:
        log("job_succeeded", **labels)
    elif job.attempts < job.max_attempts:
        log("job_retry_scheduled", level=logging.WARNING, error=error, **labels)
    else:
        log("job_failed", level=logging.ERROR, error=error, **labels)


def poll(
    queue: MediaQueue,
    store: BlobStore,
    scratch_root: Path,
    shutdown: Event,
    concurrency: int,
    job_types: list[str] | None = None,
) -> None:
    worker_id = uuid4().hex
    active_job_types = list(HANDLERS) if job_types is None else list(job_types)
    tasks = set()
    next_recovery = 0.0
    next_portrait_check = 0.0
    with ThreadPoolExecutor(max_workers=concurrency) as executor:
        while not shutdown.is_set():
            tasks = {task for task in tasks if not task.done()}
            if monotonic() >= next_portrait_check:
                next_portrait_check = monotonic() + 10
                try:
                    process_pending_portraits(queue, store)
                except Exception as exc:
                    log("portrait_processing_failed", level=logging.ERROR, error=type(exc).__name__)
            if len(tasks) >= concurrency:
                wait(tasks, timeout=POLL_SECONDS, return_when=FIRST_COMPLETED)
                continue
            try:
                if monotonic() >= next_recovery:
                    next_recovery = monotonic() + 60
                    queue.recover_expired(active_job_types)
                if shutdown.is_set():
                    break
                job = queue.claim(worker_id, active_job_types)
            except (psycopg.Error, KeyError, TypeError, ValueError) as exc:
                log("queue_poll_failed", level=logging.ERROR, error=type(exc).__name__)
                shutdown.wait(POLL_SECONDS)
                continue
            if job is None:
                shutdown.wait(POLL_SECONDS)
            else:
                tasks.add(executor.submit(execute, queue, store, job, scratch_root))
        log("worker_draining")


@contextmanager
def scratch():
    configured = os.getenv("MEDIA_WORKER_SCRATCH")
    if not configured:
        with TemporaryDirectory(prefix="media-worker-") as directory:
            yield Path(directory)
        return
    # One worker process owns this dedicated container directory.
    directory = Path(configured) / "jobs"
    if directory.exists():
        rmtree(directory)
    directory.mkdir(mode=0o700, parents=True)
    try:
        yield directory
    finally:
        rmtree(directory)


def _run_startup_backfill(
    pool: ConnectionPool, store: BlobStore, scratch_root: Path
) -> None:
    try:
        owner_id = UUID(os.environ["MEDIA_OWNER_ID"].strip())
        with TemporaryDirectory(dir=scratch_root) as workdir:
            run_startup_backfill(
                MediaQueue(pool), store, owner_id, Path(workdir), log,
                include_audio=os.getenv("MEDIA_BACKFILL_ON_START") == "1",
            )
    except Exception as exc:
        # Startup backfill must never crash the main worker poll loop.
        log("backfill_failed", level=logging.ERROR, error=type(exc).__name__)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    shutdown = Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: shutdown.set())
    try:
        concurrency = int(os.getenv("MEDIA_WORKER_CONCURRENCY", "1"))
        if not 1 <= concurrency <= 8:
            raise ValueError("MEDIA_WORKER_CONCURRENCY must be between 1 and 8")
        job_types = configured_job_types()
        threads = ffmpeg_threads()
        ffmpeg_max_alloc()
        video_encoder = resolve_video_encoder()
        remote_compute = configured_remote_compute()
        database_url = os.environ["DATABASE_URL"].strip()
        if not database_url:
            raise ValueError("Missing DATABASE_URL")
        store = configured_blob_store()
    except (ValueError, KeyError, StorageError) as exc:
        log(
            "worker_configuration_invalid",
            level=logging.ERROR,
            error=type(exc).__name__,
        )
        return 1
    with (
        ConnectionPool(
            conninfo=database_url,
            min_size=1,
            max_size=concurrency + 2,
            open=True,
            kwargs={"row_factory": dict_row, "autocommit": True},
        ) as pool,
        scratch() as scratch_root,
    ):
        ensure_media_schema(pool)
        log(
            "worker_started",
            concurrency=concurrency,
            video_encoder=video_encoder,
            ffmpeg_threads=threads,
            remote_compute=remote_compute is not None,
            job_types=job_types,
        )
        if (
            os.getenv("MEDIA_OWNER_ID")
            and (
                os.getenv("MEDIA_BACKFILL_ON_START") == "1"
                or os.getenv("MEDIA_PRETRANSLATE_CAPTIONS_ON_START") == "1"
                or os.getenv("MEDIA_SYNTHESIZE_NOTES_ON_START") == "1"
                or os.getenv("MEDIA_EXTRACT_VOICEPRINTS_ON_START") == "1"
                or os.getenv("MEDIA_MATCH_VISUAL_PEOPLE_ON_START") == "1"
                or os.getenv("MEDIA_GEOCODE_ON_START") == "1"
            )
        ):
            Thread(
                target=_run_startup_backfill,
                args=(pool, store, scratch_root),
                daemon=True,
                name="startup-backfill",
            ).start()
        poll(MediaQueue(pool), store, scratch_root, shutdown, concurrency, job_types)
    log("worker_stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
