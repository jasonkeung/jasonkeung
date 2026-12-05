import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import UUID

from backend.media.storage import Blob
from worker.jobs.keyframes import (
    OpenAIVisionDescriber,
    describe_keyframes,
    extract_keyframes,
)
from worker.jobs.transcribe import (
    OpenAITranscriber,
    _select_transcriber,
    transcribe,
)
from worker.queue import Job

ASSET_ID_1 = UUID(int=1)
OWNER = "test-owner"


def make_job(job_type, asset_id=ASSET_ID_1):
    return Job(
        "test-job",
        OWNER,
        asset_id,
        job_type,
        1,
        3,
        "test-worker",
        "2026-01-01T00:00:00+00:00",
    )


def make_video(path: Path, duration: float) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=30",
            "-t",
            str(duration),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-threads",
            "2",
            str(path),
        ],
        check=True,
    )


class FakeBlobStore:
    def __init__(self):
        self.objects = {}

    def add(self, key, content, content_type="application/octet-stream"):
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
        return True

    def presign_get(self, key, *, expires_in, filename=None):
        return f"https://presigned.test/{key}"


class FakeQueue:
    def __init__(self):
        self.utterances = {}
        self.moments = {}
        self.enqueued = []

    def replace_utterances(self, job, utterances):
        self.utterances[job.asset_id] = utterances

    def replace_moments(self, job, source_kind, moments):
        self.moments[(job.asset_id, source_kind)] = moments

    def enqueue_asset_job(self, job, job_type, payload=None):
        self.enqueued.append((job_type, payload))


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class FakeClient:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        return FakeResponse(self.payload)


OPENAI_RESPONSE = {
    "language": "en",
    "segments": [
        {"start": 0.5, "end": 2.0, "text": "Hello world"},
        {"start": 2.2, "end": 3.5, "text": "How are you"},
    ],
    "words": [
        {"word": "Hello", "start": 0.5, "end": 0.9},
        {"word": "world", "start": 1.0, "end": 1.8},
        {"word": "How", "start": 2.2, "end": 2.5},
        {"word": "are", "start": 2.6, "end": 2.8},
        {"word": "you", "start": 2.9, "end": 3.4},
    ],
}


class OpenAITranscriberTest(TestCase):
    def test_parse_verbose_json_segments_and_word_alignment(self):
        utterances = OpenAITranscriber._parse(OPENAI_RESPONSE)
        self.assertEqual(len(utterances), 2)
        first, second = utterances
        self.assertEqual(first["start_ms"], 500)
        self.assertEqual(first["end_ms"], 2000)
        self.assertIsNone(first["diarization_label"])
        self.assertIsNone(first["confidence"])
        self.assertFalse(first["is_background"])
        self.assertEqual(first["language"], "en")
        self.assertEqual(first["text"], "Hello world")
        self.assertEqual(
            first["words"],
            [
                {"w": "Hello", "start_ms": 500, "end_ms": 900},
                {"w": "world", "start_ms": 1000, "end_ms": 1800},
            ],
        )
        self.assertEqual(second["text"], "How are you")
        self.assertEqual(len(second["words"]), 3)

    def test_transcribe_downloads_and_posts_multipart(self):
        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-audio-bytes", "audio/mp4")

        client = FakeClient(OPENAI_RESPONSE)
        transcriber = OpenAITranscriber("test-key", client=client)
        utterances = transcriber.transcribe(store, audio_key)

        self.assertEqual(len(utterances), 2)
        self.assertEqual(len(client.calls), 1)
        url, kwargs = client.calls[0]
        self.assertEqual(url, "https://api.openai.com/v1/audio/transcriptions")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer test-key")
        self.assertEqual(kwargs["data"]["model"], "whisper-1")
        self.assertEqual(kwargs["data"]["response_format"], "verbose_json")
        self.assertEqual(
            kwargs["data"]["timestamp_granularities[]"], ["segment", "word"]
        )
        filename, content, content_type = kwargs["files"]["file"]
        self.assertEqual(filename, "audio.m4a")
        self.assertEqual(content, b"fake-audio-bytes")
        self.assertEqual(content_type, "audio/mp4")

    def test_auto_selection_falls_back_to_openai(self):
        with patch.dict(
            "os.environ",
            {
                "OPENAI_API_KEY": "openai-key",
                "MEDIA_STT_PROVIDER": "",
                "MEDIA_STT_API_KEY": "",
                "DEEPGRAM_API_KEY": "",
            },
        ):
            transcriber = _select_transcriber()
        self.assertIsInstance(transcriber, OpenAITranscriber)
        self.assertEqual(transcriber.api_key, "openai-key")

    def test_auto_selection_prefers_deepgram_when_key_present(self):
        with patch.dict(
            "os.environ",
            {
                "OPENAI_API_KEY": "openai-key",
                "DEEPGRAM_API_KEY": "deepgram-key",
                "MEDIA_STT_PROVIDER": "",
                "MEDIA_STT_API_KEY": "",
            },
        ):
            transcriber = _select_transcriber()
        # Deepgram is preferred in auto mode.
        from worker.jobs.transcribe import DeepgramTranscriber

        self.assertIsInstance(transcriber, DeepgramTranscriber)
        self.assertEqual(transcriber.api_key, "deepgram-key")

    def test_transcribe_uses_openai_when_selected(self):
        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-audio-bytes", "audio/mp4")
        queue = FakeQueue()

        client = FakeClient(OPENAI_RESPONSE)
        transcriber = OpenAITranscriber("test-key", client=client)

        with patch.dict("os.environ", {"MEDIA_EMBEDDING_API_KEY": ""}):
            transcribe(
                queue,
                store,
                make_job("transcribe"),
                {},
                Path(self.enterContext(TemporaryDirectory())),
                transcriber=transcriber,
            )

        self.assertEqual(len(queue.utterances[ASSET_ID_1]), 2)
        moments = queue.moments[(ASSET_ID_1, "transcript")]
        self.assertEqual(len(moments), 1)
        self.assertEqual(moments[0]["description"], "Hello world How are you")
        self.assertIsNone(moments[0]["embedding"])


class OpenAIVisionDescriberTest(TestCase):
    def test_describe_batches_keyframes_as_data_urls(self):
        with TemporaryDirectory() as directory:
            directory = Path(directory)
            frame1 = directory / "a.jpg"
            frame1.write_bytes(b"\xff\xd8fake1")
            frame2 = directory / "b.jpg"
            frame2.write_bytes(b"\xff\xd8fake2")
            frames = [(5000, frame1), (10000, frame2)]
            client = FakeClient(
                {
                    "choices": [
                        {"message": {"content": '{"descriptions": ["one", "two"]}'}}
                    ]
                }
            )
            describer = OpenAIVisionDescriber("key", client=client)
            result = describer.describe(frames)

        self.assertEqual(
            result,
            [
                {"timestamp_ms": 5000, "description": "one"},
                {"timestamp_ms": 10000, "description": "two"},
            ],
        )
        url, kwargs = client.calls[0]
        self.assertEqual(url, "https://api.openai.com/v1/chat/completions")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer key")
        self.assertEqual(kwargs["json"]["model"], "gpt-4o-mini")
        content = kwargs["json"]["messages"][0]["content"]
        self.assertEqual(content[0]["type"], "text")
        image_urls = [
            item["image_url"]["url"]
            for item in content
            if item["type"] == "image_url"
        ]
        self.assertEqual(len(image_urls), 2)
        self.assertTrue(image_urls[0].startswith("data:image/jpeg;base64,"))


class ExtractKeyframesTest(TestCase):
    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def test_extract_keyframes_timestamps_and_jpegs(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"
            make_video(path, 12.0)
            frames = extract_keyframes(path, self.scratch / "frames")

        self.assertEqual(len(frames), 2)
        self.assertEqual([ts for ts, _ in frames], [5000, 10000])
        for _, frame_path in frames:
            self.assertTrue(frame_path.exists())
            self.assertEqual(frame_path.read_bytes()[:2], b"\xff\xd8")

    def test_short_video_yields_single_midpoint_frame(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "short.mp4"
            make_video(path, 1.0)
            frames = extract_keyframes(path, self.scratch / "frames")

        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0][0], 500)
        self.assertTrue(frames[0][1].exists())


class FakeDescriber:
    def __init__(self):
        self.calls = []

    def describe(self, frames):
        self.calls.append(frames)
        return [
            {"timestamp_ms": ts, "description": f"scene at {ts}"}
            for ts, _ in frames
        ]


class FakeEmbedder:
    def __init__(self):
        self.calls = []

    def embed(self, text):
        self.calls.append(text)
        return [0.5] * 1536


class DescribeKeyframesTest(TestCase):
    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def test_describe_keyframes_end_to_end(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"
            make_video(path, 12.0)
            content = path.read_bytes()

        store = FakeBlobStore()
        proxy_key = f"derivatives/{ASSET_ID_1}/proxy_720p.mp4"
        store.add(proxy_key, content, "video/mp4")
        queue = FakeQueue()

        describer = FakeDescriber()
        embedder = FakeEmbedder()

        describe_keyframes(
            queue,
            store,
            make_job("describe_keyframes"),
            {},
            self.scratch,
            describer=describer,
            embedder=embedder,
        )

        moments = queue.moments[(ASSET_ID_1, "visual")]
        self.assertEqual(len(moments), 2)
        self.assertEqual(moments[0]["start_ms"], 5000)
        self.assertEqual(moments[0]["end_ms"], 10000)
        self.assertEqual(moments[0]["description"], "scene at 5000")
        self.assertEqual(moments[0]["embedding"], [0.5] * 1536)
        self.assertEqual(moments[1]["start_ms"], 10000)
        self.assertGreaterEqual(moments[1]["end_ms"], 10000)
        self.assertLessEqual(moments[1]["end_ms"], 15000)
        self.assertEqual(moments[1]["description"], "scene at 10000")
        self.assertEqual(embedder.calls, ["scene at 5000", "scene at 10000"])

    def test_describe_keyframes_returns_cleanly_without_proxy(self):
        store = FakeBlobStore()
        queue = FakeQueue()
        describe_keyframes(
            queue,
            store,
            make_job("describe_keyframes"),
            {},
            self.scratch,
            describer=FakeDescriber(),
            embedder=FakeEmbedder(),
        )
        self.assertNotIn((ASSET_ID_1, "visual"), queue.moments)

    def test_describe_keyframes_raises_without_vision_provider(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"
            make_video(path, 2.0)
            content = path.read_bytes()

        store = FakeBlobStore()
        proxy_key = f"derivatives/{ASSET_ID_1}/proxy_720p.mp4"
        store.add(proxy_key, content, "video/mp4")
        queue = FakeQueue()

        with patch.dict(
            "os.environ",
            {
                "MEDIA_VISION_API_KEY": "",
                "MEDIA_EMBEDDING_API_KEY": "",
                "OPENAI_API_KEY": "",
            },
        ):
            with self.assertRaises(Exception) as ctx:
                describe_keyframes(
                    queue,
                    store,
                    make_job("describe_keyframes"),
                    {},
                    self.scratch,
                )
        self.assertEqual(str(ctx.exception), "Vision provider not configured")
