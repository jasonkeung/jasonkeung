import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, patch
from uuid import UUID

import httpx
import numpy as np
from PIL import Image
from psycopg import Connection

from backend.media.storage import Blob
from worker.jobs.edit_overlays import Overlay, prepare_overlays, video_args
from worker.jobs.edit_render import _max_resolution, _segment_command, render_edit
from worker.jobs.handlers import generate_proxy
from worker.jobs.source import MediaError, probe
from worker.jobs.transcribe import (
    DeepgramTranscriber,
    OpenAIEmbedder,
    _normalize_language,
    index_transcript,
    chunk_utterances_for_moments,
    transcribe,
)
from worker.queue import Job, MediaQueue

ASSET_ID_1 = UUID(int=1)
ASSET_ID_2 = UUID(int=2)
EDIT_ID = UUID(int=3)
OWNER = "test-owner"


def make_job(job_type, asset_id=ASSET_ID_1, edit_id=None):
    return Job(
        "test-job",
        OWNER,
        asset_id,
        job_type,
        1,
        3,
        "test-worker",
        "2026-01-01T00:00:00+00:00",
        edit_id=edit_id,
    )


def make_video(path: Path, duration: float, with_audio: bool = True) -> None:
    command = [
        "ffmpeg",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=30",
    ]
    if with_audio:
        command += ["-f", "lavfi", "-i", "sine=frequency=440"]
    command += ["-t", str(duration), "-c:v", "libx264", "-threads", "2"]
    if with_audio:
        command += ["-c:a", "aac"]
    command.append(str(path))
    subprocess.run(command, check=True)


class FakeBlobStore:
    def __init__(self):
        self.objects = {}
        self.uploads = []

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
        self.uploads.append(key)
        return True

    def presign_get(self, key, *, expires_in, filename=None):
        return f"https://presigned.test/{key}"


class FakeQueue:
    def __init__(self):
        self.assets = {}
        self.derivatives = {}
        self.edits = {}
        self.utterances = {}
        self.moments = {}
        self.enqueued = []
        self.edit_updates = []

    def asset(self, job):
        return self.assets.get(job.asset_id)

    def asset_by_id(self, owner_id, asset_id):
        return self.assets.get(asset_id)

    def derivative(self, owner_id, asset_id, kind):
        return self.derivatives.get((asset_id, kind))

    def edit(self, job):
        return self.edits.get(job.edit_id)

    def update_edit(self, job, values):
        self.edits[job.edit_id].update(values)
        self.edit_updates.append((job.edit_id, values))

    def update_asset(self, job, values):
        self.assets[job.asset_id].update(values)

    def upsert_derivatives(self, job, keys):
        for kind, key in keys.items():
            self.derivatives[(job.asset_id, kind)] = {
                "owner_id": job.owner_id,
                "asset_id": str(job.asset_id),
                "kind": kind,
                "storage_key": key,
                "status": "ready",
            }

    def request_clip_understanding(self, job):
        self.enqueue_asset_job(job, "synthesize_clip", requeue=True)

    def enqueue_asset_job(self, job, job_type, payload=None, *, requeue=False):
        self.enqueued.append((job_type, requeue if requeue else payload))

    def speech_utterances(self, job):
        return [row for row in self.utterances[job.asset_id] if not row["is_background"]]

    def replace_utterances(self, job, utterances, *, refresh_index=False):
        self.utterances[job.asset_id] = utterances
        if refresh_index:
            self.enqueue_asset_job(job, "index_transcript", requeue=True)

    def replace_moments(self, job, source_kind, moments):
        self.moments[(job.asset_id, source_kind)] = moments

    def finish(self, job, error):
        return True


def register_asset(queue, store, asset_id, content, media_type, filename):
    key = f"originals/{asset_id}/source"
    store.add(key, content)
    queue.assets[asset_id] = {
        "id": str(asset_id),
        "storage_key": key,
        "size_bytes": len(content),
        "etag": "test-etag",
        "media_type": media_type,
        "filename": filename,
        "metadata": {},
    }
    return key


class FakeTranscriber:
    def __init__(self, utterances):
        self.utterances = utterances
        self.calls = []

    def transcribe(self, audio_url):
        self.calls.append(audio_url)
        return self.utterances


class FakeEmbedder:
    def __init__(self):
        self.calls = []

    def embed_batch(self, texts):
        self.calls.append(texts)
        return [[0.1] * 1536 for _ in texts]


DEEPGRAM_RESPONSE = {
    "results": {
        "channels": [{"detected_language": "en"}],
        "utterances": [
            {
                "start": 0.5,
                "end": 2.0,
                "confidence": 0.95,
                "speaker": 0,
                "transcript": "Hello world",
                "words": [
                    {"word": "Hello", "start": 0.5, "end": 0.9},
                    {"word": "world", "start": 1.0, "end": 1.8},
                ],
            },
            {
                "start": 2.2,
                "end": 3.5,
                "confidence": 0.9,
                "speaker": 1,
                "transcript": "How are you",
                "words": [
                    {"word": "How", "start": 2.2, "end": 2.5},
                    {"word": "are", "start": 2.6, "end": 2.8},
                    {"word": "you", "start": 2.9, "end": 3.4},
                ],
            },
        ],
    }
}


class GenerateProxyTest(TestCase):
    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def test_video_produces_thumbnail_proxy_and_audio(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"
            make_video(path, 2.0, with_audio=True)
            content = path.read_bytes()

        queue = FakeQueue()
        store = FakeBlobStore()
        register_asset(queue, store, ASSET_ID_1, content, "video", "clip.mp4")

        generate_proxy(
            queue, store, make_job("generate_proxy"), queue.assets[ASSET_ID_1],
            self.scratch,
        )

        thumb = f"derivatives/{ASSET_ID_1}/thumb.jpg"
        proxy = f"derivatives/{ASSET_ID_1}/proxy_720p.mp4"
        audio = f"derivatives/{ASSET_ID_1}/audio.m4a"
        for key in (thumb, proxy, audio):
            self.assertIn(key, store.objects, key)
        self.assertEqual(
            set(queue.derivatives),
            {(ASSET_ID_1, "thumbnail"), (ASSET_ID_1, "proxy"), (ASSET_ID_1, "audio")},
        )
        self.assertEqual(
            queue.enqueued, [("transcribe", None), ("describe_keyframes", None)]
        )

        # The audio derivative is 16 kHz mono AAC.
        audio_path = self.scratch / "audio.m4a"
        audio_path.write_bytes(store.objects[audio][0])
        streams = json.loads(
            subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(audio_path)]
            )
        )["streams"]
        self.assertEqual(len(streams), 1)
        self.assertEqual(streams[0]["codec_name"], "aac")
        self.assertEqual(streams[0]["sample_rate"], "16000")
        self.assertEqual(streams[0]["channels"], 1)

    def test_silent_video_skips_audio_cleanly(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "silent.mp4"
            make_video(path, 2.0, with_audio=False)
            content = path.read_bytes()

        queue = FakeQueue()
        store = FakeBlobStore()
        register_asset(queue, store, ASSET_ID_1, content, "video", "silent.mp4")

        generate_proxy(
            queue, store, make_job("generate_proxy"), queue.assets[ASSET_ID_1],
            self.scratch,
        )

        thumb = f"derivatives/{ASSET_ID_1}/thumb.jpg"
        proxy = f"derivatives/{ASSET_ID_1}/proxy_720p.mp4"
        audio = f"derivatives/{ASSET_ID_1}/audio.m4a"
        self.assertIn(thumb, store.objects)
        self.assertIn(proxy, store.objects)
        self.assertNotIn(audio, store.objects)
        self.assertEqual(
            set(queue.derivatives),
            {(ASSET_ID_1, "thumbnail"), (ASSET_ID_1, "proxy")},
        )
        self.assertEqual(queue.enqueued, [("describe_keyframes", None)])


class TranscribeTest(TestCase):
    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def test_parse_deepgram_response(self):
        utterances = DeepgramTranscriber._parse(DEEPGRAM_RESPONSE)
        self.assertEqual(len(utterances), 2)
        first, second = utterances
        self.assertEqual(first["start_ms"], 500)
        self.assertEqual(first["end_ms"], 2000)
        self.assertEqual(first["diarization_label"], "SPEAKER_00")
        self.assertEqual(first["confidence"], 0.95)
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
        self.assertEqual(second["diarization_label"], "SPEAKER_01")

    def test_deepgram_normalizes_language_utterances_and_words(self):
        rows = DeepgramTranscriber._parse(
            {
                "results": {
                    "channels": [{"detected_language": " "}],
                    "utterances": [
                        {
                            "start": 2,
                            "end": 1,
                            "transcript": " keep ",
                            "words": [
                                {"word": "bad", "start": None, "end": 2},
                                {"word": " keep ", "start": 1.99, "end": 2.01},
                                {"word": " ", "start": 2, "end": 2.01},
                            ],
                        },
                        {"transcript": " "},
                    ],
                }
            }
        )
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["text"], rows[0]["language"], rows[0]["end_ms"]), ("keep", "en", 2001))
        self.assertEqual(rows[0]["words"], [{"w": "keep", "start_ms": 2000, "end_ms": 2001}])

    def test_canonical_language_codes(self):
        for raw, expected in {
            "yue": "zh-Hant", "zh": "zh-Hant", "Zh-HK": "zh-Hant",
            "zh-TW": "zh-Hant", "zh_Hant": "zh-Hant", "zh-yue": "zh-Hant",
            "en-GB": "en", "vi-VN": "vi", "fr-CA": "fr-CA", "zh-Hans": "zh-Hans",
            "not a tag": "en", None: "en",
        }.items():
            with self.subTest(raw=raw):
                self.assertEqual(_normalize_language(raw), expected)

        rows = DeepgramTranscriber._parse({
            "results": {
                "channels": [{"detected_language": "yue"}],
                "utterances": [
                    {
                        "start": 0, "end": 1, "transcript": "广东话",
                        "words": [{"word": "广东话", "start": 0, "end": 1}],
                    },
                    {"start": 1, "end": 2, "transcript": "Hello", "language": "en-US"},
                ],
            },
        })
        self.assertEqual([row["language"] for row in rows], ["zh-Hant", "en"])
        self.assertEqual(rows[0]["text"], "廣東話")
        self.assertEqual(rows[0]["words"], [{"w": "廣東話", "start_ms": 0, "end_ms": 1000}])

    def test_overlap_and_long_utterance_split(self):
        rows = [{"start_ms": i * 5000, "end_ms": (i + 1) * 5000, "text": str(i)} for i in range(8)]
        moments = chunk_utterances_for_moments(rows)
        self.assertEqual([(m["start_ms"], m["end_ms"]) for m in moments], [(0, 25000), (20000, 40000)])
        words = [{"w": f"word{i}", "start_ms": i * 5000} for i in range(12)]
        long = {"start_ms": 0, "end_ms": 60000, "text": " ".join(w["w"] for w in words)}
        for timestamps in (words, []):
            windows = chunk_utterances_for_moments([{**long, "words": timestamps}])
            self.assertEqual(
                [(m["start_ms"], m["end_ms"]) for m in windows], [(0, 30000), (25000, 55000), (50000, 60000)]
            )
            self.assertIn("word11", windows[-1]["description"])

    def test_embedding_batches_restore_response_index_order(self):
        def respond(url, **kwargs):
            batch = kwargs["json"]["input"]
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "data": [
                        {"index": index, "embedding": [int(item)]} for index, item in reversed(list(enumerate(batch)))
                    ],
                },
            )

        with patch("worker.jobs.transcribe.httpx.post", side_effect=respond) as post:
            embedder = OpenAIEmbedder("key")
            self.assertEqual(embedder.embed_batch(["0", "1", "2"], batch_size=2), [[0], [1], [2]])
            self.assertEqual(embedder.embed("3"), [3])
            self.assertEqual(embedder.embed_batch([]), [])
        self.assertEqual(post.call_count, 3)

    def test_chunk_utterances_splits_on_gap(self):
        utterances = [
            {
                "start_ms": 0, "end_ms": 1000, "diarization_label": "SPEAKER_00",
                "text": "a", "speaker": "Ada", "speaker_id": UUID(int=4),
            },
            {"start_ms": 1200, "end_ms": 2000, "diarization_label": "SPEAKER_00", "text": "b"},
            {"start_ms": 9000, "end_ms": 10000, "diarization_label": "SPEAKER_01", "text": "c"},
        ]
        moments = chunk_utterances_for_moments(utterances)
        self.assertEqual(len(moments), 2)
        self.assertEqual(moments[0]["start_ms"], 0)
        self.assertEqual(moments[0]["end_ms"], 2000)
        self.assertEqual(moments[0]["metadata"]["utterance_count"], 2)
        self.assertEqual(moments[0]["metadata"]["speakers"], ["Ada", "SPEAKER_00"])
        self.assertEqual(moments[0]["metadata"]["speaker_ids"], [str(UUID(int=4))])
        self.assertEqual(moments[1]["start_ms"], 9000)
        self.assertEqual(moments[1]["metadata"]["speakers"], ["SPEAKER_01"])

    def test_transcribe_enqueues_separate_batched_index_job(self):
        queue = FakeQueue()
        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-audio")

        transcriber = FakeTranscriber(DeepgramTranscriber._parse(DEEPGRAM_RESPONSE))
        embedder = FakeEmbedder()

        with patch.dict("os.environ", {"MEDIA_PRETRANSLATE_CAPTIONS": "1"}):
            transcribe(
                queue,
                store,
                make_job("transcribe"),
                queue.assets.get(ASSET_ID_1, {}),
                self.scratch,
                transcriber=transcriber,
            )

        self.assertEqual(len(transcriber.calls), 1)
        self.assertEqual(transcriber.calls[0], f"https://presigned.test/{audio_key}")
        self.assertEqual(len(queue.utterances[ASSET_ID_1]), 2)
        self.assertEqual(queue.enqueued, [("index_transcript", True), ("extract_voiceprints", True), ("generate_captions", True), ("synthesize_clip", True)])
        self.assertFalse(queue.moments)
        queue.utterances[ASSET_ID_1].append({**queue.utterances[ASSET_ID_1][0], "is_background": True})
        index_transcript(queue, store, make_job("index_transcript"), {}, self.scratch, embedder=embedder)

        moments = queue.moments[(ASSET_ID_1, "transcript")]
        self.assertEqual(len(moments), 1)
        self.assertEqual(moments[0]["description"], "Hello world How are you")
        self.assertEqual(moments[0]["metadata"]["utterance_count"], 2)
        self.assertEqual(moments[0]["embedding"], [0.1] * 1536)
        self.assertEqual(embedder.calls, [["Hello world How are you"]])

    def test_index_transcript_without_embeddings(self):
        queue = FakeQueue()
        store = FakeBlobStore()
        audio_key = f"derivatives/{ASSET_ID_1}/audio.m4a"
        store.add(audio_key, b"fake-audio")

        transcriber = FakeTranscriber(DeepgramTranscriber._parse(DEEPGRAM_RESPONSE))

        with patch.dict("os.environ", {"MEDIA_EMBEDDING_API_KEY": ""}):
            transcribe(
                queue,
                store,
                make_job("transcribe"),
                queue.assets.get(ASSET_ID_1, {}),
                self.scratch,
                transcriber=transcriber,
            )

            index_transcript(queue, store, make_job("index_transcript"), {}, self.scratch)

        moments = queue.moments[(ASSET_ID_1, "transcript")]
        self.assertEqual(len(moments), 1)
        self.assertIsNone(moments[0]["embedding"])

    def test_transcribe_returns_cleanly_without_audio(self):
        queue = FakeQueue()
        store = FakeBlobStore()
        transcribe(
            queue,
            store,
            make_job("transcribe"),
            queue.assets.get(ASSET_ID_1, {}),
            self.scratch,
            transcriber=FakeTranscriber([]),
        )
        self.assertNotIn(ASSET_ID_1, queue.utterances)
        self.assertNotIn((ASSET_ID_1, "transcript"), queue.moments)


class RenderEditTest(TestCase):
    def setUp(self):
        self.scratch = Path(self.enterContext(TemporaryDirectory()))

    def test_render_edit_stitches_two_clips(self):
        with TemporaryDirectory() as directory:
            path1 = Path(directory) / "one.mp4"
            make_video(path1, 2.0, with_audio=True)
            content1 = path1.read_bytes()
            path2 = Path(directory) / "two.mp4"
            make_video(path2, 2.0, with_audio=False)
            content2 = path2.read_bytes()

        queue = FakeQueue()
        store = FakeBlobStore()
        register_asset(queue, store, ASSET_ID_1, content1, "video", "one.mp4")
        register_asset(queue, store, ASSET_ID_2, content2, "video", "two.mp4")

        for asset_id in (ASSET_ID_1, ASSET_ID_2):
            # The worker gives each job its own scratch directory.
            with TemporaryDirectory(dir=self.scratch) as workdir:
                generate_proxy(
                    queue, store, make_job("generate_proxy", asset_id),
                    queue.assets[asset_id], Path(workdir),
                )

        edit = {
            "id": str(EDIT_ID),
            "owner_id": OWNER,
            "asset_id": str(ASSET_ID_1),
            "instructions": {
                "clips": [
                    {"asset_id": str(ASSET_ID_1), "start_ms": 0, "end_ms": 1000},
                    {"asset_id": str(ASSET_ID_2), "start_ms": 0, "end_ms": 1500},
                ],
                "quality": "proxy",
            },
        }
        queue.edits[EDIT_ID] = edit

        render_edit(
            queue,
            store,
            make_job("render_edit", edit_id=EDIT_ID),
            edit,
            self.scratch,
        )

        self.assertEqual(queue.edits[EDIT_ID]["status"], "ready")
        self.assertIsNone(queue.edits[EDIT_ID]["error"])
        output_key = f"edits/{EDIT_ID}/render_720p.mp4"
        self.assertEqual(queue.edits[EDIT_ID]["output_storage_key"], output_key)
        self.assertIn(output_key, store.objects)

        output = self.scratch / "render.mp4"
        output.write_bytes(store.objects[output_key][0])
        info = json.loads(
            subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(output)]
            )
        )
        streams = info["streams"]
        self.assertEqual(len(streams), 2)
        self.assertEqual(streams[0]["codec_name"], "h264")
        self.assertEqual(streams[1]["codec_name"], "aac")
        duration = float(info["format"]["duration"])
        self.assertAlmostEqual(duration, 2.5, delta=0.034)
        self.assertAlmostEqual(queue.edits[EDIT_ID]["duration_ms"], duration * 1000, delta=1)

    def test_timed_layers_cross_cuts_and_keep_alpha_and_sound(self):
        queue, store = FakeQueue(), FakeBlobStore()
        for asset_id, color in [(ASSET_ID_1, "red"), (ASSET_ID_2, "blue")]:
            source = self.scratch / f"{color}.mp4"
            command = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color={color}:s=320x180:r=30:d=1"]
            if asset_id == ASSET_ID_1:
                command.extend(["-f", "lavfi", "-i", "sine=frequency=600:duration=1", "-c:a", "aac"])
            subprocess.run([*command, "-c:v", "libx264", str(source)], check=True)
            register_asset(queue, store, asset_id, source.read_bytes(), "video", source.name)

        logo = self.scratch / "logo.png"
        with Image.new("RGBA", (90, 160), (0, 255, 0, 255)) as image:
            image.paste((0, 0, 0, 0), (0, 0, 90, 80))
            exif = Image.Exif()
            exif[274] = 6
            image.save(logo, exif=exif)
        register_asset(queue, store, UUID(int=4), logo.read_bytes(), "image", logo.name)
        clips = [
            {"asset_id": str(asset_id), "start_ms": 0, "end_ms": 1000}
            for asset_id in (ASSET_ID_1, ASSET_ID_2)
        ]
        layers = [
            {"kind": "image", "asset_id": str(UUID(int=4)), "x": 0, "y": 0, "width": 0.5,
             "start_ms": 500, "end_ms": 1500},
            {"kind": "text", "text": "Meals: 100% '[];\n香港", "x": 0, "y": 0, "width": 0.75,
             "font_size": 0.16, "color": "white", "background": "black", "start_ms": 900, "end_ms": 1100},
        ]
        edit = {"instructions": {"clips": clips, "quality": "original", "overlays": layers}}
        queue.edits[EDIT_ID] = edit
        render_edit(queue, store, make_job("render_edit", edit_id=EDIT_ID), edit, self.scratch)
        output = self.scratch / "render.mp4"
        video, audio = probe(output)["streams"]
        for stream in (video, audio):
            self.assertAlmostEqual(float(stream["duration"]), 2, delta=0.017)

        rgb = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(output), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
        pixels = np.frombuffer(rgb, dtype=np.uint8).reshape((-1, 180, 320, 3))
        self.assertEqual(len(pixels), 60)
        for frame in [14, 15, 26, 27, 29, 30, 32, 33, 44, 45]:
            image = pixels[frame]
            base_color = 0 if frame < 30 else 2
            self.assertGreater(image[84, 130, base_color], 240)
            self.assertGreater(image[84, 30, 1 if 15 <= frame < 45 else base_color], 240)
            self.assertEqual(bool((image.min(axis=2) > 220).any()), 27 <= frame < 33)
            if 27 <= frame < 33:
                self.assertLess(image[2, 2].max(), 20)

        pcm = subprocess.check_output([
            "ffmpeg", "-v", "error", "-i", str(output), "-ac", "1", "-ar", "48000", "-f", "s16le", "-"
        ])
        samples = memoryview(pcm).cast("h")
        self.assertGreater(max(map(abs, samples[24000:36000])), 1000)
        self.assertLess(max(map(abs, samples[60000:84000])), 10)

    def test_image_overlay_requires_owners_verified_bounded_image(self):
        queue, store = FakeQueue(), FakeBlobStore()
        job = make_job("render_edit", edit_id=EDIT_ID)
        item = {"kind": "image", "asset_id": str(ASSET_ID_2), "x": 0, "y": 0, "width": 1,
                "start_ms": 0, "end_ms": 1000}
        queue.asset_by_id = MagicMock(wraps=queue.asset_by_id)

        def prepare():
            prepare_overlays(queue, store, job, self.scratch, [item], 320, 180, 30)

        with self.assertRaisesRegex(MediaError, "overlay image missing"):
            prepare()
        queue.asset_by_id.assert_called_once_with(OWNER, ASSET_ID_2)
        register_asset(queue, store, ASSET_ID_2, b"video", "video", "clip.mp4")
        with self.assertRaisesRegex(MediaError, "overlay image missing"):
            prepare()
        register_asset(queue, store, ASSET_ID_2, b"png", "image", "logo.png")
        queue.assets[ASSET_ID_2]["etag"] = "stale"
        with self.assertRaisesRegex(MediaError, "missing or changed"):
            prepare()
        queue.assets[ASSET_ID_2]["size_bytes"] = 65 * 1024**2
        with self.assertRaisesRegex(MediaError, "exceeds size limit"):
            prepare()

    def test_overlay_budget_is_scoped_to_each_encoded_segment(self):
        layers = [
            Overlay(self.scratch / f"{index}.png", 0, 0, index * 30, (index + 1) * 30, 3840 * 2160)
            for index in range(2)
        ]
        first = video_args(0, "null", layers, 0, 30, 1)
        self.assertIn(str(layers[0].path), first)
        self.assertNotIn(str(layers[1].path), first)
        with self.assertRaisesRegex(MediaError, "exceed segment pixel limit"):
            video_args(0, "null", layers, 0, 60, 1)
        self.assertEqual(video_args(0, "null", layers, 60, 30, 1), ["-map", "0:0", "-vf", "null"])

    def test_large_segments_limit_encoder_buffering_without_resizing(self):
        for width, height in [(3840, 2160), (2160, 3840), (1280, 720)]:
            command = _segment_command(
                self.scratch / "source.mp4", {"streams": [{"codec_type": "video", "index": 0}]},
                {"start_ms": 0, "end_ms": 1000}, 30, width, height, self.scratch / "clip.mov", [], 0,
            )
            self.assertIn(f"scale={width}:{height}:", command[command.index("-vf") + 1])
            self.assertEqual("zerolatency" in command, max(width, height) == 3840)

    def test_original_resolution_uses_display_rotation(self):
        info = {"streams": [{
            "codec_type": "video", "width": 640, "height": 360, "side_data_list": [{"rotation": -90}],
        }]}
        self.assertEqual(_max_resolution([info]), (360, 640))

    def test_repeated_non_frame_aligned_cuts_keep_audio_and_video_on_timeline(self):
        source = self.scratch / "colors.mp4"
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                "color=red:s=160x90:r=30:d=2,drawbox=color=blue:t=fill:enable='gte(t,1)'",
                "-f", "lavfi", "-i", "sine=frequency=600:duration=2",
                "-c:v", "libx264", "-c:a", "aac", str(source),
            ],
            check=True,
        )
        queue = FakeQueue()
        store = FakeBlobStore()
        register_asset(queue, store, ASSET_ID_1, source.read_bytes(), "video", "colors.mp4")
        clips = [
            {"asset_id": str(ASSET_ID_1), "start_ms": start, "end_ms": start + 377}
            for start in [1131, 131] * 3
        ]
        edit = {"instructions": {"clips": clips, "quality": "original"}}
        queue.edits[EDIT_ID] = edit
        render_edit(queue, store, make_job("render_edit", edit_id=EDIT_ID), edit, self.scratch)

        output = self.scratch / "render.mp4"
        video, audio = probe(output)["streams"]
        self.assertEqual((video["width"], video["height"]), (160, 90))
        for stream in (video, audio):
            self.assertAlmostEqual(float(stream["duration"]), 0.377 * len(clips), delta=0.017)
        pixels = subprocess.check_output([
            "ffmpeg", "-v", "error", "-i", str(output), "-vf", "scale=1:1,format=rgb24", "-f", "rawvideo", "-"
        ])
        pcm = subprocess.check_output([
            "ffmpeg", "-v", "error", "-i", str(output), "-ac", "1", "-ar", "48000", "-f", "s16le", "-"
        ])
        samples = memoryview(pcm).cast("h")
        for index in range(len(clips)):
            start = round(index * 0.377 * 30) * 1600
            peak = max(map(abs, samples[start + 2400:start + 4800]))
            self.assertGreater(peak, 1000)
            self.assertLess(max(map(abs, samples[start:start + 96])), peak / 2)
            offset = round((index + 0.5) * 0.377 * 30) * 3
            red, _, blue = pixels[offset:offset + 3]
            self.assertGreater(red if index % 2 else blue, 240)


def test_replace_utterances_replays_manual_decisions_by_time_and_scope():
    db = MagicMock(spec=Connection)
    db.connection = None
    cluster_person, line_person = UUID(int=9), UUID(int=10)
    db.execute.return_value.fetchone.return_value = {"id": ASSET_ID_1}
    db.execute.return_value.fetchall.side_effect = [[
        {"start_ms": 100, "end_ms": 1000, "scope": "cluster", "action": "assign", "speaker_id": cluster_person},
        {"start_ms": 550, "end_ms": 750, "scope": "line", "action": "assign", "speaker_id": line_person},
        {"start_ms": 900, "end_ms": 1000, "scope": "line", "action": "clear", "speaker_id": None},
        {"start_ms": 100, "end_ms": 1000, "scope": "cluster", "action": "assign", "speaker_id": cluster_person},
    ], []]
    baseline = {
        "diarization_label": "SPEAKER_CHANGED", "confidence": None,
        "is_background": False, "language": "en", "text": "Speech", "words": [],
    }
    rows = [
        dict(baseline, start_ms=start, end_ms=end)
        for start, end in [(0, 200), (450, 640), (640, 760), (925, 1050), (999, 1100)]
    ]
    MediaQueue(db).replace_utterances(make_job("transcribe"), rows, refresh_index=True)
    calls = [call.args for call in db.execute.call_args_list]
    assert "FOR NO KEY UPDATE" in calls[0][0]
    assert "ORDER BY created_at, id" in calls[1][0]
    assert calls[1][1] == (OWNER, str(ASSET_ID_1))
    inserted = [params for sql, params in calls if "INSERT INTO media_utterances" in sql]
    assert [params[-4:-2] for params in inserted] == [
        (cluster_person, "manual"), (cluster_person, "manual"), (line_person, "manual"),
        (None, "manual"), (None, "diarization"),
    ]
    assert any("DELETE FROM media_caption_tracks" in sql for sql, _ in calls)
    assert any("INSERT INTO media_jobs" in sql for sql, _ in calls)


def test_cast_hints_are_owner_scoped_ordered_and_deduplicated():
    db = MagicMock(spec=Connection)
    db.connection = None
    db.execute.return_value = iter([
        {"name": "Jason", "aliases": ["J", "", "JASON"]},
        {"name": "Mom", "aliases": [" j ", " 媽咪 "]},
    ])
    owner = UUID(int=9)
    assert MediaQueue(db).owner_speaker_hints(owner, limit=4) == ["Jason", "J", "Mom", "媽咪"]
    query, params = db.execute.call_args.args
    assert "is_recurring" in query
    assert params == (str(owner),)
