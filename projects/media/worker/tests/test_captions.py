import json
from unittest.mock import Mock, call, create_autospec
from uuid import uuid4

import httpx
import pytest

from backend.media.providers import TranslationProvider
from backend.media.storage import BlobStore
from worker.backfill_audio import run_startup_backfill
from worker.jobs import captions
from worker.jobs.handlers import HANDLERS
from worker.jobs.transcribe import transcribe
from worker.queue import Job, MediaQueue


@pytest.fixture
def job():
    return Job(str(uuid4()), str(uuid4()), uuid4(), "generate_captions", 1, 3, "worker", "now")


@pytest.fixture
def queue():
    queue = create_autospec(MediaQueue, instance=True)
    queue.asset_utterances_with_speakers.return_value = [
        {"start_ms": 0, "end_ms": 1000, "text": "Good morning", "language": "en", "speaker": "Alice"},
        {"start_ms": 1000, "end_ms": 2000, "text": "Good night", "language": "en", "speaker": "Bob"},
    ]
    queue.cached_caption_tracks.return_value = {}
    queue.upsert_caption_track.return_value = True
    return queue


def install_translation_provider(monkeypatch, translations, requests):
    def handler(request):
        body = json.loads(request.content)
        payload = json.loads(body["messages"][1]["content"])
        requests.append(payload)
        result = [
            {"index": cue["index"], "text": text}
            for cue, text in zip(payload["cues"], translations[payload["target_language"]], strict=True)
        ]
        return httpx.Response(200, json={
            "choices": [{"message": {"content": json.dumps({"translations": result})}}],
        })

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(TranslationProvider, "from_env", lambda: TranslationProvider(api_key="test", client=client))
    return client


def test_generate_captions_caches_source_and_translations(queue, job, tmp_path, monkeypatch):
    monkeypatch.delenv("MEDIA_PRETRANSLATE_LANGUAGES", raising=False)
    requests = []
    client = install_translation_provider(
        monkeypatch, {"zh-Hant": ["早晨", "晚安"], "vi": ["Chào buổi sáng", "Chúc ngủ ngon"]}, requests
    )
    HANDLERS["generate_captions"](queue, None, job, {}, tmp_path)

    assert [payload["target_language"] for payload in requests] == ["zh-Hant", "vi"]
    assert all([cue["text"] for cue in payload["cues"]] == ["Good morning", "Good night"] for payload in requests)
    assert client.is_closed
    queue.request_clip_understanding.assert_called_once_with(job)
    expected = [
        ("en", "Good morning", "Good night"),
        ("zh-Hant", "早晨", "晚安"),
        ("vi", "Chào buổi sáng", "Chúc ngủ ngon"),
    ]
    assert queue.upsert_caption_track.call_args_list == [
        call(
            job.owner_id, job.asset_id, language,
            f"WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nAlice: {first}"
            f"\n\n00:00:01.000 --> 00:00:02.000\nBob: {second}",
            expected_utterances=queue.asset_utterances_with_speakers.return_value,
        )
        for language, first, second in expected
    ]


def test_generate_captions_skips_fresh_track_and_repairs_oversized_track(queue, job, tmp_path, monkeypatch):
    monkeypatch.setenv("MEDIA_PRETRANSLATE_LANGUAGES", "en-US, en, yue, zh-Hant,,")
    queue.cached_caption_tracks.return_value = {
        "en": "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nGood morning",
        "zh-Hant": "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n" + "早晨" * 25,
    }
    queue.asset_utterances_with_speakers.return_value[0].update(language="yue", text="早晨")
    queue.asset_utterances_with_speakers.return_value[1].update(language="zh-Hant")
    requests = []
    install_translation_provider(monkeypatch, {"zh-Hant": ["晚安"]}, requests)

    captions.generate_captions(queue, None, job, {}, tmp_path)

    assert requests == [{"target_language": "zh-Hant", "cues": [{"index": 0, "text": "Good night"}]}]
    queue.upsert_caption_track.assert_called_once_with(
        job.owner_id, job.asset_id, "zh-Hant",
        "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nAlice: 早晨"
        "\n\n00:00:01.000 --> 00:00:02.000\nBob: 晚安",
        expected_utterances=queue.asset_utterances_with_speakers.return_value,
    )


def test_generate_captions_keeps_source_track_without_translation_provider(queue, job, tmp_path, monkeypatch):
    monkeypatch.setenv("MEDIA_PRETRANSLATE_LANGUAGES", "vi,en,zh-Hant")
    for key in ("MEDIA_TRANSLATE_API_KEY", "MEDIA_EMBEDDING_API_KEY", "OPENROUTER_API_KEY"):
        monkeypatch.delenv(key, raising=False)

    captions.generate_captions(queue, None, job, {}, tmp_path)

    assert queue.upsert_caption_track.call_count == 1
    assert queue.upsert_caption_track.call_args.args[2] == "en"


def test_generate_captions_stops_if_snapshot_cannot_be_cached(queue, job, tmp_path, monkeypatch):
    monkeypatch.setenv("MEDIA_PRETRANSLATE_LANGUAGES", "en,vi")
    queue.upsert_caption_track.return_value = False

    captions.generate_captions(queue, None, job, {}, tmp_path)

    assert queue.upsert_caption_track.call_count == 1
    assert queue.upsert_caption_track.call_args.args[2] == "en"


@pytest.mark.parametrize(("enabled", "has_speech", "should_enqueue"), [
    (None, True, True),
    ("0", True, False),
    ("1", False, False),
])
def test_transcribe_enqueues_captions_after_saving(queue, job, tmp_path, monkeypatch, enabled, has_speech, should_enqueue):
    if enabled is None:
        monkeypatch.delenv("MEDIA_PRETRANSLATE_CAPTIONS", raising=False)
    else:
        monkeypatch.setenv("MEDIA_PRETRANSLATE_CAPTIONS", enabled)
    store = create_autospec(BlobStore, instance=True)
    rows = queue.asset_utterances_with_speakers.return_value if has_speech else []
    transcriber = Mock()
    transcriber.transcribe.return_value = rows

    transcribe(queue, store, job, {}, tmp_path, transcriber=transcriber)

    queue.replace_utterances.assert_called_once_with(job, rows, refresh_index=True)
    expected_enqueues = []
    if has_speech:
        expected_enqueues.append(call(job, "extract_voiceprints", requeue=True))
    if should_enqueue:
        expected_enqueues.append(call(job, "generate_captions", requeue=True))
    assert queue.enqueue_asset_job.call_args_list == expected_enqueues
    queue.request_clip_understanding.assert_called_once_with(job)


@pytest.mark.parametrize("enabled", [None, "0", "1"])
def test_startup_caption_backfill_toggle(queue, job, tmp_path, monkeypatch, enabled):
    if enabled is None:
        monkeypatch.delenv("MEDIA_PRETRANSLATE_CAPTIONS_ON_START", raising=False)
    else:
        monkeypatch.setenv("MEDIA_PRETRANSLATE_CAPTIONS_ON_START", enabled)
    monkeypatch.setenv("MEDIA_PRETRANSLATE_LANGUAGES", "en-GB,en,zh-TW,vi")
    queue.library_stats.return_value = {}
    queue.enqueue_missing_captions.return_value = 4
    log = Mock()

    run_startup_backfill(queue, None, job.owner_id, tmp_path, log, include_audio=False)

    if enabled == "1":
        queue.enqueue_missing_captions.assert_called_once_with(job.owner_id, ("en", "zh-Hant", "vi"))
        log.assert_called_with("caption_backfill_enqueued", owner=job.owner_id, enqueued=4)
    else:
        queue.enqueue_missing_captions.assert_not_called()


@pytest.mark.parametrize(("backfill", "understand", "expected"), [
    ("0", "1", False), ("1", "0", False), ("1", "1", True),
])
def test_startup_notes_backfill_runs_independently_of_audio(queue, job, tmp_path, monkeypatch, backfill, understand, expected):
    monkeypatch.setenv("MEDIA_SYNTHESIZE_NOTES_ON_START", backfill)
    monkeypatch.setenv("MEDIA_ENABLE_UNDERSTAND", understand)
    monkeypatch.setenv("MEDIA_PRETRANSLATE_CAPTIONS_ON_START", "0")
    queue.library_stats.return_value = {}
    queue.enqueue_missing_notes.return_value = 3
    log = Mock()

    assert run_startup_backfill(queue, None, job.owner_id, tmp_path, log, include_audio=False) == {}
    if expected:
        queue.enqueue_missing_notes.assert_called_once_with(job.owner_id)
        log.assert_called_with("notes_backfill_enqueued", owner=job.owner_id, enqueued=3)
    else:
        queue.enqueue_missing_notes.assert_not_called()
