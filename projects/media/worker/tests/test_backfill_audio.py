import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import UUID, uuid4

from backend.media.storage import Blob
from worker.backfill_audio import (
    backfill,
    eligible_assets,
    process_asset,
    run_startup_backfill,
)

OWNER = str(uuid4())
AUDIO_ASSET = UUID(int=101)
SILENT_ASSET = UUID(int=102)
NOAUDIO_ASSET = UUID(int=103)
HASAUDIO_ASSET = UUID(int=104)
NOPROXY_ASSET = UUID(int=105)
FAILING_ASSET = UUID(int=106)


def proxy_key(asset_id):
    return f"derivatives/{asset_id}/proxy_720p.mp4"


def audio_key(asset_id):
    return f"derivatives/{asset_id}/audio.m4a"


def make_proxy(path: Path, *, with_audio: bool) -> None:
    command = [
        "ffmpeg",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=24",
    ]
    if with_audio:
        command += ["-f", "lavfi", "-i", "sine=frequency=440"]
    command += [
        "-t",
        "1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "2",
        "-preset",
        "ultrafast",
    ]
    if with_audio:
        command += ["-c:a", "aac"]
    command += ["-movflags", "+faststart", str(path)]
    subprocess.run(command, check=True)


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class FakeStore:
    def __init__(self):
        self.objects = {}
        self.uploads = []

    def add(self, key, content, content_type="video/mp4"):
        self.objects[key] = (content, content_type)

    def head(self, key):
        if key in self.objects:
            content, content_type = self.objects[key]
            return Blob(key, len(content), "test-etag", content_type)
        return None

    def get_range(self, key, start, end):
        return self.objects[key][0][start : end + 1]

    def put_if_absent(self, key, body, *, content_type):
        if key in self.objects:
            return False
        self.objects[key] = (body.read(), content_type)
        self.uploads.append(key)
        return True


class FakeQueue:
    def __init__(self, assets, derivatives):
        self.assets = assets
        self.derivatives = derivatives
        self.upserts = []
        self.enqueued = []

    def ready_derivatives(self, owner_id, kind):
        result = {}
        for row in self.derivatives:
            if (
                str(row.get("owner_id")) == str(owner_id)
                and row.get("kind") == kind
                and row.get("status") == "ready"
                and row.get("asset_id")
                and row.get("storage_key")
            ):
                result[UUID(str(row["asset_id"]))] = row["storage_key"]
        return result

    def ready_derivative_ids(self, owner_id, kind):
        return {
            UUID(str(row["asset_id"]))
            for row in self.derivatives
            if str(row.get("owner_id")) == str(owner_id)
            and row.get("kind") == kind
            and row.get("status") == "ready"
            and row.get("asset_id")
        }

    def video_asset_ids(self, owner_id):
        return {
            UUID(str(row["id"]))
            for row in self.assets
            if str(row.get("owner_id")) == str(owner_id)
            and row.get("media_type") == "video"
            and row.get("id")
        }

    def upsert_derivatives(self, job, keys):
        self.upserts.append((job.owner_id, str(job.asset_id), dict(keys)))

    def enqueue_asset_job(
        self, job, job_type, payload=None, *, requeue=False, requeue_failed=True
    ):
        self.enqueued.append(
            (job.owner_id, str(job.asset_id), job_type, (requeue, requeue_failed) if requeue else payload)
        )

    def assets_missing_job(self, owner_id, kind, job_type):
        return []

    def assets_missing_transcript_index(self, owner_id, *, require_embeddings):
        return []

    def assets_missing_word_timestamps(self, owner_id):
        return []

    def library_stats(self, owner_id):
        return {"assets_by_type": {"video": len(self.assets)}}



class BackfillAudioTest(TestCase):
    @classmethod
    def setUpClass(cls):
        with TemporaryDirectory() as directory:
            directory = Path(directory)
            with_audio = directory / "with_audio.mp4"
            silent = directory / "silent.mp4"
            make_proxy(with_audio, with_audio=True)
            make_proxy(silent, with_audio=False)
            cls.proxy_with_audio = with_audio.read_bytes()
            cls.proxy_silent = silent.read_bytes()

    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def video_assets(self, *asset_ids):
        return [
            {"id": str(asset_id), "owner_id": OWNER, "media_type": "video"}
            for asset_id in asset_ids
        ]

    def test_eligible_selection_requires_ready_proxy_and_no_ready_audio(self):
        assets = self.video_assets(NOAUDIO_ASSET, HASAUDIO_ASSET, NOPROXY_ASSET)
        assets.append({"id": str(uuid4()), "owner_id": OWNER, "media_type": "image"})
        derivatives = [
            {
                "owner_id": OWNER,
                "asset_id": str(NOAUDIO_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(NOAUDIO_ASSET),
            },
            {
                "owner_id": OWNER,
                "asset_id": str(HASAUDIO_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(HASAUDIO_ASSET),
            },
            {
                "owner_id": OWNER,
                "asset_id": str(HASAUDIO_ASSET),
                "kind": "audio",
                "status": "ready",
                "storage_key": audio_key(HASAUDIO_ASSET),
            },
            {
                "owner_id": OWNER,
                "asset_id": str(NOPROXY_ASSET),
                "kind": "proxy",
                "status": "pending",
                "storage_key": proxy_key(NOPROXY_ASSET),
            },
        ]
        queue = FakeQueue(assets, derivatives)
        eligible = eligible_assets(queue, UUID(OWNER))
        self.assertEqual(eligible, [(NOAUDIO_ASSET, proxy_key(NOAUDIO_ASSET))])

        summary = backfill(queue, None, UUID(OWNER), apply=False, scratch=self.scratch)
        self.assertEqual(summary, {"eligible": 1, "processed": 0, "silent": 0, "failed": 0, "retried_failed": 0})
        self.assertEqual(queue.upserts, [])
        self.assertEqual(queue.enqueued, [])

    def test_apply_backfills_audio_and_enqueues_transcribe(self):
        assets = self.video_assets(AUDIO_ASSET, SILENT_ASSET)
        derivatives = [
            {
                "owner_id": OWNER,
                "asset_id": str(AUDIO_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(AUDIO_ASSET),
            },
            {
                "owner_id": OWNER,
                "asset_id": str(SILENT_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(SILENT_ASSET),
            },
        ]
        store = FakeStore()
        store.add(proxy_key(AUDIO_ASSET), self.proxy_with_audio)
        store.add(proxy_key(SILENT_ASSET), self.proxy_silent)
        queue = FakeQueue(assets, derivatives)

        summary = backfill(queue, store, UUID(OWNER), limit=10, apply=True, scratch=self.scratch)
        self.assertEqual(summary, {"eligible": 2, "processed": 1, "silent": 1, "failed": 0, "retried_failed": 0})
        self.assertEqual(store.uploads, [audio_key(AUDIO_ASSET)])
        self.assertEqual(
            queue.upserts,
            [(OWNER, str(AUDIO_ASSET), {"audio": audio_key(AUDIO_ASSET)})],
        )
        self.assertEqual(
            queue.enqueued,
            [
                (OWNER, str(AUDIO_ASSET), "transcribe", None),
                (OWNER, str(AUDIO_ASSET), "describe_keyframes", None),
                (OWNER, str(SILENT_ASSET), "describe_keyframes", None),
            ],
        )

        content, content_type = store.objects[audio_key(AUDIO_ASSET)]
        self.assertEqual(content_type, "audio/mp4")
        path = self.scratch / "extracted.m4a"
        path.write_bytes(content)
        streams = json.loads(
            subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)]
            )
        )["streams"]
        self.assertEqual(len(streams), 1)
        self.assertEqual(streams[0]["codec_name"], "aac")
        self.assertEqual(streams[0]["sample_rate"], "16000")
        self.assertEqual(streams[0]["channels"], 1)

    def test_process_asset_silent_proxy_enqueues_keyframes_without_audio(self):
        store = FakeStore()
        store.add(proxy_key(SILENT_ASSET), self.proxy_silent)
        queue = FakeQueue([], [])

        result = process_asset(
            queue,
            store,
            UUID(OWNER),
            SILENT_ASSET,
            proxy_key(SILENT_ASSET),
            self.scratch,
        )
        self.assertFalse(result)
        self.assertEqual(store.uploads, [])
        self.assertEqual(queue.upserts, [])
        self.assertEqual(
            queue.enqueued,
            [(OWNER, str(SILENT_ASSET), "describe_keyframes", None)],
        )

    def test_process_asset_audio_proxy_enqueues_transcribe_and_keyframes(self):
        store = FakeStore()
        store.add(proxy_key(AUDIO_ASSET), self.proxy_with_audio)
        queue = FakeQueue([], [])

        result = process_asset(
            queue,
            store,
            UUID(OWNER),
            AUDIO_ASSET,
            proxy_key(AUDIO_ASSET),
            self.scratch,
        )
        self.assertTrue(result)
        self.assertEqual(store.uploads, [audio_key(AUDIO_ASSET)])
        self.assertEqual(
            queue.upserts,
            [(OWNER, str(AUDIO_ASSET), {"audio": audio_key(AUDIO_ASSET)})],
        )
        self.assertEqual(
            queue.enqueued,
            [
                (OWNER, str(AUDIO_ASSET), "transcribe", None),
                (OWNER, str(AUDIO_ASSET), "describe_keyframes", None),
            ],
        )

    def test_backfill_continues_past_asset_failure(self):
        assets = self.video_assets(AUDIO_ASSET, FAILING_ASSET)
        derivatives = [
            {
                "owner_id": OWNER,
                "asset_id": str(AUDIO_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(AUDIO_ASSET),
            },
            {
                "owner_id": OWNER,
                "asset_id": str(FAILING_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(FAILING_ASSET),
            },
        ]
        store = FakeStore()
        store.add(proxy_key(AUDIO_ASSET), self.proxy_with_audio)
        # FAILING_ASSET's proxy key is missing from the store, so _download raises.
        queue = FakeQueue(assets, derivatives)

        summary = backfill(queue, store, UUID(OWNER), limit=10, apply=True, scratch=self.scratch)
        self.assertEqual(summary, {"eligible": 2, "processed": 1, "silent": 0, "failed": 1, "retried_failed": 0})
        self.assertEqual(store.uploads, [audio_key(AUDIO_ASSET)])
        self.assertEqual(
            queue.enqueued,
            [
                (OWNER, str(AUDIO_ASSET), "transcribe", None),
                (OWNER, str(AUDIO_ASSET), "describe_keyframes", None),
            ],
        )

    def test_backfill_repairs_existing_derivatives_and_transcript_index(self):
        queue = FakeQueue([], [])
        with (
            patch.dict(
                "os.environ",
                {"MEDIA_EMBEDDING_API_KEY": "key", "MEDIA_ENABLE_TRANSCRIBE": "1", "MEDIA_ENABLE_KEYFRAMES": "1"},
            ),
            patch.object(queue, "assets_missing_job", side_effect=[[AUDIO_ASSET], [SILENT_ASSET]]) as missing_jobs,
            patch.object(queue, "assets_missing_transcript_index", return_value=[AUDIO_ASSET]) as missing_index,
            patch.object(queue, "retry_failed_indexing_jobs", create=True, return_value=2) as retry,
        ):
            summary = backfill(queue, FakeStore(), UUID(OWNER), apply=True, retry_failed=True, scratch=self.scratch)
        self.assertEqual(summary["retried_failed"], 2)
        retry.assert_called_once_with(UUID(OWNER))
        missing_index.assert_called_once_with(UUID(OWNER), require_embeddings=True)
        self.assertEqual(missing_jobs.call_count, 2)
        self.assertEqual(
            queue.enqueued,
            [
                (OWNER, str(AUDIO_ASSET), "transcribe", None),
                (OWNER, str(SILENT_ASSET), "describe_keyframes", None),
                (OWNER, str(AUDIO_ASSET), "index_transcript", (True, True)),
            ],
        )

    def test_backfill_without_retry_failed_preserves_failed_index_jobs(self):
        queue = FakeQueue([], [])
        with (
            patch.dict("os.environ", {"MEDIA_EMBEDDING_API_KEY": "key"}),
            patch.object(queue, "assets_missing_transcript_index", return_value=[AUDIO_ASSET]),
        ):
            summary = backfill(queue, FakeStore(), UUID(OWNER), apply=True, retry_failed=False, scratch=self.scratch)
        self.assertEqual(summary["retried_failed"], 0)
        self.assertEqual(
            queue.enqueued,
            [(OWNER, str(AUDIO_ASSET), "index_transcript", (True, False))],
        )

    def test_run_startup_backfill_logs_events_and_survives_failures(self):
        assets = self.video_assets(AUDIO_ASSET, FAILING_ASSET)
        derivatives = [
            {
                "owner_id": OWNER,
                "asset_id": str(AUDIO_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(AUDIO_ASSET),
            },
            {
                "owner_id": OWNER,
                "asset_id": str(FAILING_ASSET),
                "kind": "proxy",
                "status": "ready",
                "storage_key": proxy_key(FAILING_ASSET),
            },
        ]
        store = FakeStore()
        store.add(proxy_key(AUDIO_ASSET), self.proxy_with_audio)
        queue = FakeQueue(assets, derivatives)
        events = []

        summary = run_startup_backfill(
            queue,
            store,
            UUID(OWNER),
            self.scratch,
            lambda event, **fields: events.append((event, fields)),
        )
        self.assertEqual(summary, {"eligible": 2, "processed": 1, "silent": 0, "failed": 1, "retried_failed": 0})
        self.assertEqual(
            [event for event, _ in events],
            ["library_stats", "backfill_started", "backfill_asset_failed", "backfill_complete"],
        )
        self.assertEqual(events[0][1], {"owner": OWNER, "assets_by_type": {"video": 2}})
        self.assertEqual(events[1][1], {"owner": OWNER})
        self.assertEqual(events[2][1], {"asset_id": str(FAILING_ASSET), "error": "MediaError"})
        self.assertEqual(
            events[3][1],
            {"eligible": 2, "processed": 1, "silent": 0, "failed": 1, "retried_failed": 0},
        )
