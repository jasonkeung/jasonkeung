import io
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, patch
from uuid import UUID

from backend.media.storage import Blob, BlobStore, SignedPut
from worker.jobs.edit_render import _segment_command, render_edit
from worker.jobs.handlers import HANDLERS, generate_proxy
from worker.jobs.remote_compute import (
    RemoteComputeClient,
    configured_remote_compute,
    validate_compute_url,
)
from worker.jobs.source import (
    MediaError,
    _probe_nvenc,
    ffmpeg_max_alloc,
    ffmpeg_threads,
    resolve_video_encoder,
    video_encoder_args,
)
from worker.queue import Job
from worker.runner import configured_job_types


OWNER = UUID("00000000-0000-0000-0000-000000000001")
ASSET_ID = UUID("00000000-0000-0000-0000-000000000010")
EDIT_ID = UUID("00000000-0000-0000-0000-000000000020")


class _FakeHTTPResponse:
    def __init__(self, payload: dict):
        self._data = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class EncoderConfigTest(TestCase):
    def setUp(self):
        _probe_nvenc.cache_clear()

    def tearDown(self):
        _probe_nvenc.cache_clear()

    def test_defaults_preserve_legacy_vps_settings(self):
        with patch.dict(os.environ, {}, clear=False):
            for key in (
                "MEDIA_FFMPEG_THREADS",
                "MEDIA_FFMPEG_MAX_ALLOC",
                "MEDIA_VIDEO_ENCODER",
            ):
                os.environ.pop(key, None)
            self.assertEqual(ffmpeg_threads(), "2")
            self.assertEqual(ffmpeg_max_alloc(), "134217728")
            with patch("worker.jobs.source._probe_nvenc", return_value=False):
                self.assertEqual(resolve_video_encoder(), "libx264")
                args_720 = video_encoder_args(1280, 720)
                self.assertIn("libx264", args_720)
                self.assertIn("-crf", args_720)
                self.assertIn("23", args_720)
                self.assertNotIn("-tune", args_720)

                args_4k = video_encoder_args(3840, 2160)
                self.assertIn("libx264", args_4k)
                self.assertIn("-tune", args_4k)
                self.assertIn("zerolatency", args_4k)
                self.assertIn("20", args_4k)

    def test_auto_selects_nvenc_when_probe_succeeds(self):
        completed = subprocess.CompletedProcess(["ffmpeg"], 0)
        with (
            patch.dict(os.environ, {"MEDIA_VIDEO_ENCODER": "auto"}, clear=False),
            patch("worker.jobs.source.subprocess.run", return_value=completed) as run_mock,
        ):
            self.assertEqual(resolve_video_encoder(), "h264_nvenc")
            self.assertEqual(resolve_video_encoder(), "h264_nvenc")
            self.assertEqual(run_mock.call_count, 1)

        args_4k = video_encoder_args(3840, 2160, encoder="h264_nvenc")
        self.assertEqual(
            args_4k,
            ["-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-preset", "p4", "-rc", "vbr", "-cq", "20", "-b:v", "0"],
        )
        args_720 = video_encoder_args(1280, 720, encoder="h264_nvenc")
        self.assertIn("23", args_720)

    def test_custom_threads_and_max_alloc_validation(self):
        with patch.dict(
            os.environ,
            {"MEDIA_FFMPEG_THREADS": "0", "MEDIA_FFMPEG_MAX_ALLOC": "536870912"},
            clear=False,
        ):
            self.assertEqual(ffmpeg_threads(), "0")
            self.assertEqual(ffmpeg_max_alloc(), "536870912")

        with patch.dict(os.environ, {"MEDIA_FFMPEG_THREADS": "99"}, clear=False):
            with self.assertRaises(ValueError):
                ffmpeg_threads()

        with patch.dict(os.environ, {"MEDIA_FFMPEG_MAX_ALLOC": "1024"}, clear=False):
            with self.assertRaises(ValueError):
                ffmpeg_max_alloc()

        with patch.dict(os.environ, {"MEDIA_VIDEO_ENCODER": "invalid"}, clear=False):
            with self.assertRaises(ValueError):
                resolve_video_encoder()

    def test_segment_command_uses_nvenc_when_configured(self):
        info = {
            "streams": [
                {"index": 0, "codec_type": "video", "width": 3840, "height": 2160},
                {"index": 1, "codec_type": "audio"},
            ]
        }
        with patch.dict(
            os.environ,
            {
                "MEDIA_VIDEO_ENCODER": "h264_nvenc",
                "MEDIA_FFMPEG_THREADS": "4",
                "MEDIA_FFMPEG_MAX_ALLOC": "268435456",
            },
            clear=False,
        ):
            cmd = _segment_command(
                Path("/tmp/src.mp4"),
                info,
                {"start_ms": 0, "end_ms": 1000},
                30,
                3840,
                2160,
                Path("/tmp/out.mov"),
                [],
                0,
            )
        self.assertIn("h264_nvenc", cmd)
        self.assertNotIn("libx264", cmd)
        self.assertIn("268435456", cmd)
        self.assertIn("4", cmd)

    def test_configured_job_types_filters(self):
        with patch.dict(
            os.environ,
            {"MEDIA_WORKER_JOB_TYPES": "render_edit, generate_proxy"},
            clear=False,
        ):
            os.environ.pop("MEDIA_WORKER_EXCLUDE_JOB_TYPES", None)
            self.assertEqual(configured_job_types(), ["generate_proxy", "render_edit"])

        with patch.dict(
            os.environ,
            {"MEDIA_WORKER_EXCLUDE_JOB_TYPES": "render_edit"},
            clear=False,
        ):
            os.environ.pop("MEDIA_WORKER_JOB_TYPES", None)
            types = configured_job_types()
            self.assertNotIn("render_edit", types)
            self.assertEqual(len(types), len(HANDLERS) - 1)

        with patch.dict(
            os.environ, {"MEDIA_WORKER_JOB_TYPES": "nonexistent"}, clear=False
        ):
            with self.assertRaises(ValueError):
                configured_job_types()


class RemoteComputeTest(TestCase):
    def test_validate_compute_url(self):
        self.assertEqual(
            validate_compute_url("https://compute.cozycommons.dev/"),
            "https://compute.cozycommons.dev",
        )
        self.assertEqual(
            validate_compute_url("http://100.116.62.108:8011"),
            "http://100.116.62.108:8011",
        )
        self.assertEqual(
            validate_compute_url("http://127.0.0.1:8011"),
            "http://127.0.0.1:8011",
        )
        with self.assertRaises(ValueError):
            validate_compute_url("http://example.com:8011")

    def test_configured_remote_compute_requires_both_vars(self):
        with patch.dict(os.environ, {"MEDIA_COMPUTE_URL": "https://compute.cozycommons.dev"}, clear=False):
            os.environ.pop("MEDIA_COMPUTE_TOKEN", None)
            with self.assertRaises(ValueError):
                configured_remote_compute()

    def test_run_job_polls_until_succeeded(self):
        responses = iter([
            _FakeHTTPResponse({"id": "abc123", "status": "queued"}),
            _FakeHTTPResponse({"id": "abc123", "status": "running"}),
            _FakeHTTPResponse({"id": "abc123", "status": "succeeded", "result": {"duration_ms": 4200}}),
        ])
        calls = []

        def fake_open(req, timeout=20):
            calls.append((req.get_method(), req.full_url, req.get_header("Authorization")))
            return next(responses)

        client = RemoteComputeClient(
            "https://compute.cozycommons.dev",
            "tok-secret",
            poll_seconds=0.01,
            opener=fake_open,
            sleep_fn=lambda _: None,
        )
        result = client.run_job(
            "media.render_edit@1",
            {"quality": "proxy"},
            idempotency_key="idem-1",
        )
        self.assertEqual(result, {"duration_ms": 4200})
        self.assertEqual(calls[0], ("POST", "https://compute.cozycommons.dev/compute/jobs", "Bearer tok-secret"))
        self.assertEqual(calls[1][0], "GET")
        self.assertEqual(calls[1][1], "https://compute.cozycommons.dev/compute/jobs/abc123")

    def test_run_job_raises_on_remote_failure(self):
        responses = iter([
            _FakeHTTPResponse({"id": "abc123", "status": "failed", "error": "nvenc oom"}),
        ])
        client = RemoteComputeClient(
            "https://compute.cozycommons.dev",
            "tok-secret",
            opener=lambda req, timeout=20: next(responses),
            sleep_fn=lambda _: None,
        )
        with self.assertRaisesRegex(MediaError, "nvenc oom"):
            client.run_job("media.render_edit@1", {}, idempotency_key="idem-fail")

    def test_render_edit_offloads_to_remote_compute(self):
        class StubStore(BlobStore):
            def __init__(self):
                self.objects = {}

            def put_if_absent(self, key, body, *, content_type):
                return True

            def head(self, key):
                return self.objects.get(key)

            def delete(self, key):
                pass

            def get_range(self, key, start, end):
                return b""

            def presign_get(self, key, *, expires_in, filename=None):
                return f"https://r2.test/get/{key}"

            def presign_put(self, key, *, expires_in, size_bytes, content_type, content_md5, sha256):
                raise NotImplementedError

            def presign_put_output(self, key, *, expires_in, content_type):
                return SignedPut(f"https://r2.test/put/{key}", {"Content-Type": content_type})

            def list_prefix(self, prefix):
                return iter(())

        store = StubStore()
        queue = MagicMock()
        queue.derivative.return_value = {"status": "ready", "storage_key": "derivatives/a/proxy_720p.mp4"}

        captured = {}

        class StubRemote:
            def run_job(self, job_type, payload, *, idempotency_key, timeout_seconds=3600):
                captured["job_type"] = job_type
                captured["payload"] = payload
                captured["idempotency_key"] = idempotency_key
                out_key = f"edits/{EDIT_ID}/render_720p.mp4"
                store.objects[out_key] = Blob(out_key, 123456, "etag123", "video/mp4")
                return {"duration_ms": 15000, "size_bytes": 123456, "encoder": "h264_nvenc"}

        job = Job(
            id="job-1",
            owner_id=OWNER,
            asset_id=None,
            job_type="render_edit",
            attempts=1,
            max_attempts=3,
            worker_id="worker-1",
            claimed_at="2026-12-27T00:00:00Z",
            edit_id=EDIT_ID,
        )
        edit = {
            "id": str(EDIT_ID),
            "owner_id": str(OWNER),
            "instructions": {
                "clips": [{"asset_id": str(ASSET_ID), "start_ms": 0, "end_ms": 15000}],
                "quality": "proxy",
                "overlays": [],
            },
        }
        with (
            patch("worker.jobs.edit_render.configured_remote_compute", return_value=StubRemote()),
            TemporaryDirectory() as tmp,
        ):
            render_edit(queue, store, job, edit, Path(tmp))

        self.assertEqual(captured["job_type"], "media.render_edit@1")
        self.assertEqual(captured["payload"]["sources"][0]["url"], "https://r2.test/get/derivatives/a/proxy_720p.mp4")
        self.assertEqual(captured["payload"]["output_put_url"], f"https://r2.test/put/edits/{EDIT_ID}/render_720p.mp4")
        queue.update_edit.assert_any_call(
            job,
            {
                "status": "ready",
                "output_storage_key": f"edits/{EDIT_ID}/render_720p.mp4",
                "duration_ms": 15000,
                "error": None,
            },
        )
