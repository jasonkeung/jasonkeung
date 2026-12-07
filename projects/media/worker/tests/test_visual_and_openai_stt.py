import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import UUID

import httpx

from backend.media.storage import Blob, keyframe_key
from worker.jobs.keyframes import (
    OpenAIVisionDescriber,
    describe_keyframes,
    extract_keyframes,
    _keyframe_timestamps,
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

    def replace_utterances(self, job, utterances, *, refresh_index=False):
        self.utterances[job.asset_id] = utterances
        if refresh_index:
            self.enqueue_asset_job(job, "index_transcript", requeue=True)

    def owner_speaker_hints(self, owner_id):
        assert owner_id == OWNER
        return ["Jason", "Mom", "媽咪", *(str(i) * 80 for i in range(10))]

    def replace_moments(self, job, source_kind, moments):
        self.moments[(job.asset_id, source_kind)] = moments

    def request_clip_understanding(self, job):
        self.enqueue_asset_job(job, "synthesize_clip", requeue=True)

    def enqueue_asset_job(self, job, job_type, payload=None, *, requeue=False):
        self.enqueued.append((job_type, requeue))


class FakeResponse:
    status_code = 200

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
    def test_numeric_zero_is_a_speaker_even_with_a_fallback_label(self):
        utterances = OpenAITranscriber._parse({
            "segments": [{"start": 0, "end": 1, "text": "Hi"}],
            "words": [{"start": 0, "end": 0.2, "word": "Hi", "speaker": 0, "speaker_label": "fallback"}],
        })
        self.assertEqual(utterances[0]["diarization_label"], "SPEAKER_00")

    def test_splits_supported_word_turns_and_joins_cjk(self):
        utterances = OpenAITranscriber._parse({
            "language": "yue",
            "segments": [{"start": 0, "end": 4, "text": "大家好呀，媽媽", "speaker": 0}],
            "words": [
                {"start": 0, "end": 0.3, "word": "大家", "speaker": 0},
                {"start": 0.3, "end": 0.6, "word": "好", "speaker": 0},
                {"start": 0.6, "end": 0.7, "word": "呀", "speaker": 9},
                {"start": 1.0, "end": 1.1, "word": "，", "speaker": 0},
                {"start": 1.5, "end": 2.2, "word": "媽媽", "speaker_label": 1},
            ],
        })
        self.assertEqual(
            [(u["diarization_label"], u["text"], u["start_ms"], u["end_ms"]) for u in utterances],
            [("SPEAKER_00", "大家好呀，", 0, 1100), ("SPEAKER_01", "媽媽", 1500, 2200)],
        )
        self.assertEqual([len(u["words"]) for u in utterances], [4, 1])

    def test_prompt_retries_once_without_hints_on_400_or_422(self):
        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-audio", "audio/mp4")
        for status in (400, 422):
            with self.subTest(status=status):
                requests = []

                def respond(request):
                    requests.append(request)
                    return httpx.Response(status if len(requests) == 1 else 200, json=OPENAI_RESPONSE)

                with httpx.Client(transport=httpx.MockTransport(respond)) as client:
                    transcriber = OpenAITranscriber("test-key", client=client)
                    result = transcriber.transcribe(store, audio_key, prompt="Names: Jason, Mom, 媽咪")
                self.assertEqual(len(result), 2)
                self.assertEqual(len(requests), 2)
                self.assertIn(b'name="prompt"', requests[0].content)
                self.assertIn("Names: Jason, Mom, 媽咪".encode(), requests[0].content)
                self.assertNotIn(b'name="prompt"', requests[1].content)
                self.assertIn(b"fake-audio", requests[1].content)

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
            {"OPENAI_API_KEY": "openai-key"},
            clear=True,
        ):
            transcriber = _select_transcriber()
        self.assertIsInstance(transcriber, OpenAITranscriber)
        self.assertEqual(transcriber.api_key, "openai-key")

    def test_auto_selection_prefers_gemini_or_openrouter_over_openai(self):
        from worker.jobs.transcribe import GeminiTranscriber

        with patch.dict(
            "os.environ",
            {
                "OPENAI_API_KEY": "openai-key",
                "MEDIA_EMBEDDING_API_KEY": "or-key",
                "MEDIA_EMBEDDING_BASE_URL": "https://openrouter.ai/api/v1",
            },
            clear=True,
        ):
            transcriber = _select_transcriber()
        self.assertIsInstance(transcriber, GeminiTranscriber)
        self.assertFalse(transcriber.google)
        self.assertEqual(transcriber.api_key, "or-key")
        self.assertEqual(transcriber.model, "google/gemini-3.1-flash-lite")

        with patch.dict(
            "os.environ",
            {"OPENAI_API_KEY": "openai-key", "GEMINI_API_KEY": "gem-key"},
            clear=True,
        ):
            direct = _select_transcriber()
        self.assertIsInstance(direct, GeminiTranscriber)
        self.assertTrue(direct.google)
        self.assertEqual(direct.api_key, "gem-key")
        self.assertEqual(direct.model, "gemini-3.1-flash-lite")

    def test_gemini_transcriber_openrouter_and_google_direct(self):
        from worker.jobs.transcribe import DEFAULT_GEMINI_STT_BASE_URL, GeminiTranscriber

        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-m4a-bytes", "audio/mp4")

        or_client = FakeClient(
            {
                "choices": [
                    {
                        "message": {
                            "content": (
                                '{"language":"en","utterances":['
                                '{"start_ms":1200,"end_ms":4500,"speaker":"SPEAKER_00","is_background":false,"language":"YUE","text":"去行山, hiking."},'
                                '{"start_ms":"00:05.500","end_ms":"00:08","speaker":"SPEAKER_01","is_background":true,"language":"en-US","text":"TV chatter"}'
                                "]}"
                            )
                        }
                    }
                ]
            }
        )
        with TemporaryDirectory() as scratch:
            utterances = GeminiTranscriber("or-key", client=or_client).transcribe(
                store, audio_key, Path(scratch)
            )
        self.assertEqual(len(utterances), 2)
        self.assertEqual(utterances[0]["start_ms"], 1200)
        self.assertEqual(utterances[0]["end_ms"], 4500)
        self.assertEqual(utterances[0]["diarization_label"], "SPEAKER_00")
        self.assertFalse(utterances[0]["is_background"])
        self.assertEqual(utterances[0]["language"], "zh-Hant")
        self.assertEqual(utterances[0]["text"], "去行山, hiking.")
        self.assertEqual(utterances[1]["language"], "en")
        self.assertEqual(utterances[1]["start_ms"], 5500)
        self.assertEqual(utterances[1]["end_ms"], 8000)
        self.assertTrue(utterances[1]["is_background"])
        url, kwargs = or_client.calls[0]
        self.assertEqual(url, "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer or-key")
        self.assertEqual(kwargs["json"]["model"], "google/gemini-3.1-flash-lite")
        self.assertEqual(kwargs["json"]["response_format"]["type"], "json_schema")
        self.assertTrue(kwargs["json"]["response_format"]["json_schema"]["strict"])
        or_item = kwargs["json"]["response_format"]["json_schema"]["schema"]["properties"]["utterances"]["items"]
        self.assertEqual(or_item["properties"]["language"], {"type": "string"})
        self.assertIn("language", or_item["required"])
        prompt = kwargs["json"]["messages"][0]["content"][0]["text"]
        self.assertIn("繁體中文", prompt)
        self.assertIn("Never use Simplified Chinese", prompt)
        self.assertIn("tag mixed Cantonese and English as zh-Hant", prompt)


        google_client = FakeClient(
            {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": '{"language":"zh","utterances":[{"start_ms":0,"end_ms":900,"speaker":"SPEAKER_00","text":"你好"}]}'
                                }
                            ]
                        }
                    }
                ]
            }
        )
        with TemporaryDirectory() as scratch:
            direct_utterances = GeminiTranscriber(
                "gem-key", base_url=DEFAULT_GEMINI_STT_BASE_URL, client=google_client
            ).transcribe(store, audio_key, Path(scratch))
        self.assertEqual(len(direct_utterances), 1)
        self.assertEqual(direct_utterances[0]["text"], "你好")
        self.assertEqual(direct_utterances[0]["language"], "zh-Hant")
        g_url, g_kwargs = google_client.calls[0]
        self.assertEqual(
            g_url,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent",
        )
        self.assertEqual(g_kwargs["headers"]["x-goog-api-key"], "gem-key")
        schema = g_kwargs["json"]["generationConfig"]["responseSchema"]
        google_item = schema["properties"]["utterances"]["items"]
        self.assertEqual(google_item["properties"]["language"], {"type": "STRING"})
        self.assertIn("language", google_item["required"])

    def test_decode_stt_json_recovers_wrapped_objects_and_bare_arrays(self):
        from worker.jobs.transcribe import GeminiTranscriber, _decode_stt_json

        self.assertEqual(
            _decode_stt_json('Sure, here is the JSON:\n{"language":"en","utterances":[]}'),
            {"language": "en", "utterances": []},
        )
        self.assertEqual(
            _decode_stt_json('[{"start_ms": 0, "end_ms": 500, "text": "Hi"}]'),
            {"language": "en", "utterances": [{"start_ms": 0, "end_ms": 500, "text": "Hi"}]},
        )
        with self.assertRaises(ValueError):
            _decode_stt_json("   ")

        parsed = GeminiTranscriber._parse(
            {
                "language": "yue",
                "utterances": [
                    {"start_ms": 0, "end_ms": 1500, "speaker": "SPEAKER_00", "language": "yue", "text": "这里讲广东话"}
                ],
            }
        )
        self.assertEqual(parsed[0]["language"], "zh-Hant")
        self.assertEqual(parsed[0]["text"], "這裏講廣東話")

    def test_openrouter_stt_mai_transcribe_diarization_words_and_canto(self):
        with patch.dict(
            "os.environ",
            {
                "MEDIA_STT_PROVIDER": "openrouter-stt",
                "MEDIA_EMBEDDING_API_KEY": "or-key",
                "MEDIA_EMBEDDING_BASE_URL": "https://openrouter.ai/api/v1",
            },
            clear=True,
        ):
            selected = _select_transcriber()
        self.assertIsInstance(selected, OpenAITranscriber)
        self.assertEqual(selected.base_url, "https://openrouter.ai/api/v1")
        self.assertEqual(selected.model, "microsoft/mai-transcribe-2.5")
        self.assertTrue(selected.diarize)

        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-m4a", "audio/mp4")
        client = FakeClient(
            {
                "language": "yue",
                "segments": [
                    {"id": 0, "start": 0.2, "end": 2.4, "text": "我哋去Costco买嘢", "speaker": 0},
                    {"id": 1, "start": 3.0, "end": 5.0, "text": "Sounds good!", "speaker": 1, "language": "en"},
                ],
                "words": [
                    {"word": "我哋", "start": 0.2, "end": 0.6, "speaker": 0},
                    {"word": "Costco", "start": 0.8, "end": 1.3, "speaker": 0},
                    {"word": "Sounds", "start": 3.0, "end": 3.6, "speaker": 1},
                    {"word": "good!", "start": 3.6, "end": 4.2, "speaker": 1},
                ],
            }
        )
        transcriber = OpenAITranscriber(
            "or-key",
            base_url="https://openrouter.ai/api/v1",
            model="microsoft/mai-transcribe-2.5",
            diarize=True,
            client=client,
        )
        utterances = transcriber.transcribe(store, audio_key)
        self.assertEqual(len(utterances), 2)
        self.assertEqual(utterances[0]["language"], "zh-Hant")
        self.assertEqual(utterances[0]["text"], "我哋去Costco買嘢")
        self.assertEqual(utterances[0]["diarization_label"], "SPEAKER_00")
        self.assertEqual(len(utterances[0]["words"]), 2)
        self.assertEqual(utterances[1]["language"], "en")
        self.assertEqual(utterances[1]["diarization_label"], "SPEAKER_01")
        self.assertEqual(len(utterances[1]["words"]), 2)
        url, kwargs = client.calls[0]
        self.assertEqual(url, "https://openrouter.ai/api/v1/audio/transcriptions")
        self.assertEqual(kwargs["data"]["diarize"], "true")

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

        with patch.dict("os.environ", {"MEDIA_EMBEDDING_API_KEY": "", "MEDIA_PRETRANSLATE_CAPTIONS": "1"}):
            transcribe(
                queue,
                store,
                make_job("transcribe"),
                {},
                Path(self.enterContext(TemporaryDirectory())),
                transcriber=transcriber,
            )

        self.assertEqual(len(queue.utterances[ASSET_ID_1]), 2)
        prompt = client.calls[0][1]["data"]["prompt"]
        self.assertTrue(prompt.startswith("Names: Jason, Mom, 媽咪"))
        self.assertLessEqual(len(prompt), 400)
        self.assertEqual(queue.enqueued, [("index_transcript", True), ("extract_voiceprints", True), ("generate_captions", True), ("synthesize_clip", True)])
        self.assertFalse(queue.moments)

    def test_whisper_normalizes_segment_and_filters_words(self):
        utterances = OpenAITranscriber._parse(
            {
                "language": " ",
                "segments": [{"start": 1, "end": 0, "text": " kept "}, {"text": " "}],
                "words": [{"word": "bad", "start": None}],
            }
        )
        self.assertEqual(len(utterances), 1)
        row = utterances[0]
        self.assertEqual((row["start_ms"], row["end_ms"], row["text"], row["language"]), (1000, 1001, "kept", "en"))
        self.assertEqual(row["words"], [])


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

    def embed_batch(self, texts):
        self.calls.append(texts)
        return [[0.5] * 1536 for _ in texts]


class DescribeKeyframesTest(TestCase):
    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def test_long_video_spreads_frames_across_duration(self):
        times = _keyframe_timestamps(630)
        self.assertEqual(times, [30 * i for i in range(1, 21)])
        self.assertEqual(_keyframe_timestamps(12), [5, 10])

    def test_no_frame_files_replaces_moments_without_a_vision_provider(self):
        store = FakeBlobStore()
        proxy_key = f"derivatives/{ASSET_ID_1}/proxy_720p.mp4"
        store.add(proxy_key, b"proxy", "video/mp4")
        queue = FakeQueue()
        with (
            patch("worker.jobs.keyframes.probe", return_value={"format": {"duration": "0.5"}}),
            patch("worker.jobs.keyframes.run_media"),
            patch("worker.jobs.keyframes.configured_describer") as configure,
        ):
            describe_keyframes(queue, store, make_job("describe_keyframes"), {}, self.scratch)
        self.assertEqual(queue.moments[(ASSET_ID_1, "visual")], [])
        configure.assert_not_called()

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
        self.assertEqual(embedder.calls, [["scene at 5000", "scene at 10000"]])
        for moment in moments:
            key = keyframe_key(ASSET_ID_1, moment["start_ms"])
            self.assertEqual(moment["metadata"], {"frame_key": key, "visible": moment["description"]})
            content, content_type = store.objects[key]
            self.assertEqual(content_type, "image/jpeg")
            self.assertTrue(content.startswith(b"\xff\xd8"))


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
