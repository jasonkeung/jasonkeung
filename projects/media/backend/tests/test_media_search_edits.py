import json
from threading import Event, get_ident
from unittest.mock import create_autospec
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from media import auth as media_auth
from media.captions import (
    cached_track_stale,
    extract_caption_cue_texts,
    format_srt,
    format_vtt,
    has_oversized_cue,
    join_tokens,
    needs_translation,
    rebase_utterances_for_clips,
    split_long_cues,
    split_utterance_into_cues,
    weighted_length,
)
from media.providers import (
    DecisionReranker,
    EmbeddingProvider,
    GOOGLE_DECISIONS_URL,
    OPENROUTER_DECISIONS_URL,
    ProviderNotConfiguredError,
    TranslationProvider,
)
from media.router import router
from media.storage import Blob, BlobStore, SignedPut, derivative_key, edit_output_key, keyframe_key
from supabase_auth import AuthVerificationError
from tests.fake_pg import FakePostgres

OWNER = str(uuid4())
OTHER = str(uuid4())
CREATED = "2026-05-01T12:00:00+00:00"
ASSET_A = str(uuid4())
ASSET_B = str(uuid4())
FOREIGN = str(uuid4())

VECTOR = [0.1, 0.2, 0.3]


def bearer(token="owner-jwt"):
    return {"Authorization": f"Bearer {token}"}


def _fake_verify(token: str) -> UUID:
    if token == "owner-jwt":
        return UUID(OWNER)
    if token == "other-jwt":
        return UUID(OTHER)
    raise AuthVerificationError("Invalid JWT")


def asset_row(asset_id, owner=OWNER, filename="clip.mp4"):
    return {
        "id": asset_id,
        "owner_id": owner,
        "filename": filename,
        "media_type": "video",
        "status": "verified",
        "storage_key": f"originals/testing/{asset_id}.mp4",
        "content_type": "video/mp4",
        "size_bytes": 100,
        "etag": "etag",
        "created_at": CREATED,
    }


def utterance(asset_id, start_ms, end_ms, text, *, speaker=None, background=False, language="en", words=None):
    return {
        "id": str(uuid4()),
        "owner_id": OWNER,
        "asset_id": asset_id,
        "start_ms": start_ms,
        "end_ms": end_ms,
        "text": text,
        "speaker": speaker,
        "language": language,
        "background": background,
        "words": words,
    }


class FakeEmbeddingProvider:
    def __init__(self, vector=VECTOR):
        self.vector = vector
        self.calls = 0

    def embed(self, text):
        self.calls += 1
        return self.vector if text else None


class FakeTranslationProvider:
    def __init__(self):
        self.calls = 0

    def translate_cues(self, cues, target_language):
        self.calls += 1
        return [{**cue, "text": f"{target_language}:{cue['text']}"} for cue in cues]


@pytest.fixture
def setup(monkeypatch):
    monkeypatch.setenv("MEDIA_OWNER_ID", OWNER)
    monkeypatch.delenv("MEDIA_EMBEDDING_API_KEY", raising=False)
    monkeypatch.setenv("MEDIA_RERANK_ENABLED", "0")
    monkeypatch.delenv("MEDIA_TRANSLATE_API_KEY", raising=False)
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.setattr(media_auth, "verify_supabase_token", _fake_verify)
    db = FakePostgres(created=CREATED)
    db.tables["media_assets"].extend(
        [
            asset_row(ASSET_A, filename="a.mp4"),
            asset_row(ASSET_B, filename="b.mp4"),
            asset_row(FOREIGN, owner=OTHER, filename="foreign.mp4"),
        ]
    )
    db.tables["media_utterances"].extend(
        [
            utterance(ASSET_A, 0, 2000, "first words", speaker="Alice"),
            utterance(ASSET_A, 2500, 4000, "second sentence", speaker="Bob"),
            utterance(ASSET_A, 5000, 6000, "background noise", background=True),
            utterance(ASSET_B, 0, 1500, "clip b start", speaker="Carol"),
            utterance(ASSET_B, 2000, 3500, "clip b end", speaker="Carol"),
        ]
    )
    db.tables["media_moments"].extend(
        [
            {
                "id": str(uuid4()),
                "owner_id": OWNER,
                "asset_id": ASSET_A,
                "start_ms": 0,
                "end_ms": 2000,
                "description": "hello first words",
                "source_kind": "transcript",
                "embedding": VECTOR,
            },
            {
                "id": str(uuid4()),
                "owner_id": OWNER,
                "asset_id": ASSET_A,
                "start_ms": 2500,
                "end_ms": 4000,
                "description": "second sentence",
                "source_kind": "transcript",
            },
            {
                "id": str(uuid4()),
                "owner_id": OWNER,
                "asset_id": ASSET_B,
                "start_ms": 0,
                "end_ms": 1500,
                "description": "clip b start",
                "source_kind": "visual",
                "embedding": VECTOR,
            },
        ]
    )
    store = create_autospec(BlobStore, instance=True)
    app = FastAPI()
    app.state.db_pool = db
    app.state.media_blob_store = store
    app.include_router(router, prefix="/api/media")
    with TestClient(app, base_url="http://testserver/api/media/") as client:
        yield client, db, db.tables, store, app


def new_token(client, *scopes):
    response = client.post(
        "tokens", headers=bearer(), json={"name": "Mac", "scopes": list(scopes)}
    )
    assert response.status_code == 201, response.text
    return response.json()


def create_edit(client, token, *, clips=None, title="My Edit", captions=None, quality="proxy"):
    body = {
        "title": title,
        "clips": clips or [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 2000}],
        "quality": quality,
    }
    if captions is not None:
        body["captions"] = captions
    return client.post("edits", headers=bearer(token), json=body)


# --- captions.py unit tests -------------------------------------------------


def test_format_vtt_srt_timestamps_speakers_and_empty():
    cues = [
        {"start_ms": 1000, "end_ms": 2000, "text": "hello", "speaker": "Alice"},
        {"start_ms": 2500, "end_ms": 3000, "text": "world"},
    ]
    assert format_vtt(cues) == (
        "WEBVTT\n"
        "\n"
        "00:00:01.000 --> 00:00:02.000\n"
        "Alice: hello\n"
        "\n"
        "00:00:02.500 --> 00:00:03.000\n"
        "world"
    )
    assert format_srt(cues) == (
        "1\n"
        "00:00:01,000 --> 00:00:02,000\n"
        "Alice: hello\n"
        "\n"
        "2\n"
        "00:00:02,500 --> 00:00:03,000\n"
        "world"
    )
    assert format_vtt([]) == "WEBVTT"
    assert format_srt([]) == ""


def test_join_tokens_and_weighted_length():
    assert join_tokens(["hello", ",", "world", "!"]) == "hello, world!"
    assert join_tokens(["(", "Hôm", "nay", ")", "今", "日", "好", "熱"]) == "(Hôm nay) 今日好熱"
    assert join_tokens(["today", "「", "很", "熱", "」"]) == "today 「很熱」"
    assert weighted_length("Aé 中あカ한，Ｚ") == 15


def test_split_timed_english_cues_at_pauses_and_duration():
    tokens = "Several people watched the waves break. Others crossed the long trail above the shoreline.".split()
    words = [
        {
            "text": token,
            "start_ms": index * 900 + (600 if index >= 6 else 0),
            "end_ms": index * 900 + (600 if index >= 6 else 0) + 800,
        }
        for index, token in enumerate(tokens)
    ]
    row = utterance(ASSET_A, 0, words[-1]["end_ms"], " ".join(tokens), speaker="Alice", words=words[::-1])

    cues = split_utterance_into_cues(row)

    assert " ".join(cue["text"] for cue in cues) == row["text"]
    assert all(weighted_length(cue["text"]) <= 42 for cue in cues)
    assert all(0 < cue["end_ms"] - cue["start_ms"] <= 4500 for cue in cues)
    assert any(cue["end_ms"] == words[5]["end_ms"] for cue in cues)
    assert any(cue["start_ms"] == words[6]["start_ms"] for cue in cues)
    assert all((cue["speaker"], cue["language"]) == ("Alice", "en") for cue in cues)


def test_split_timed_pause_at_exact_threshold_and_preserve_very_short_text():
    row = {
        "start_ms": 100,
        "end_ms": 2000,
        "text": "The tide is out for now.",
        "words": [
            {"w": "The tide is out", "start_ms": 0, "end_ms": 500},
            {"w": "for now", "start_ms": 1200, "end_ms": 2300},
        ],
    }
    assert split_utterance_into_cues(row) == [
        {"start_ms": 100, "end_ms": 2000, "text": row["text"]},
    ]
    assert split_utterance_into_cues({**row, "text": "The tide is out, for now."}) == [
        {"start_ms": 100, "end_ms": 500, "text": "The tide is out"},
        {"start_ms": 1200, "end_ms": 2000, "text": "for now"},
    ]


def test_split_timed_cantonese_cues_join_and_convert_word_tokens():
    text = "今日我哋講廣東話，好多人喺度聽。"
    tokens = "今日我哋讲广东话，好多人喺度听。"
    row = utterance(
        ASSET_A, 100, 8000, text, language="zh-Hant",
        words=[
            {"w": token, "start_ms": index * 500, "end_ms": (index + 1) * 500}
            for index, token in enumerate(tokens)
        ],
    )

    cues = split_utterance_into_cues(row)

    assert len(cues) > 1
    assert "".join(cue["text"] for cue in cues) == text
    assert cues[0]["start_ms"] == 100
    assert all(0 < cue["end_ms"] - cue["start_ms"] <= 4500 for cue in cues)


@pytest.mark.parametrize(
    ("text", "separator"),
    [
        ("The afternoon light covered the quiet harbour. Several boats were already returning from the sea.", " "),
        ("今日天氣好好，我哋一齊去海邊散步。行到碼頭嗰陣見到幾艘漁船準備返嚟。", ""),
    ],
)
def test_split_long_cues_preserves_text_and_distributes_time_proportionally(text, separator):
    source = {"start_ms": 100, "end_ms": 6100, "text": text, "speaker": "Alice"}
    cues = split_long_cues([source])

    assert len(cues) > 1
    assert separator.join(cue["text"] for cue in cues) == text
    assert cues[0]["start_ms"] == 100
    assert cues[-1]["end_ms"] == 6100
    assert all(left["end_ms"] == right["start_ms"] for left, right in zip(cues, cues[1:]))
    weights = [weighted_length(cue["text"]) for cue in cues]
    for cue, weight in zip(cues, weights, strict=True):
        assert 0 < weight <= 48
        assert cue["end_ms"] - cue["start_ms"] == pytest.approx(6000 * weight / sum(weights), abs=1)
        assert cue["speaker"] == "Alice"

    tiny = split_long_cues([{**source, "end_ms": 102}])
    assert len(tiny) == 2
    assert [cue["end_ms"] - cue["start_ms"] for cue in tiny] == [1, 1]


def test_unbreakable_caption_does_not_trigger_cache_repair():
    url = "https://example.test/" + "x" * 100
    cue = {"start_ms": 0, "end_ms": 2000, "text": url}
    assert split_long_cues([cue]) == [cue]
    assert not has_oversized_cue([url])
    assert has_oversized_cue(["好熱" * 25])


def test_rebase_utterances_slices_clamps_and_rebases_two_clips():
    clips = [
        {"asset_id": "a", "start_ms": 1000, "end_ms": 4000},
        {"asset_id": "b", "start_ms": 0, "end_ms": 2000},
    ]
    utterances_by_asset = {
        "a": [
            {"start_ms": 500, "end_ms": 2000, "text": "A1", "speaker": "x"},
            {"start_ms": 2500, "end_ms": 3000, "text": "A2"},
        ],
        "b": [
            {"start_ms": 0, "end_ms": 1000, "text": "B1"},
        ],
    }
    assert rebase_utterances_for_clips(clips, utterances_by_asset) == [
        {"start_ms": 0, "end_ms": 1000, "text": "A1", "speaker": "x"},
        {"start_ms": 1500, "end_ms": 2000, "text": "A2"},
        {"start_ms": 3000, "end_ms": 4000, "text": "B1"},
    ]


def test_rebase_word_level_trims_to_clip_boundaries():
    clips = [{"asset_id": "a", "start_ms": 1000, "end_ms": 4200}]
    utterances_by_asset = {
        "a": [
            {
                "start_ms": 0,
                "end_ms": 10000,
                "text": "one two three four",
                "speaker": "A",
                "words": [
                    {"text": "one", "start_ms": 0, "end_ms": 1000},
                    {"text": "two", "start_ms": 1500, "end_ms": 2500},
                    {"text": "three", "start_ms": 3000, "end_ms": 4000},
                    {"text": "four", "start_ms": 4500, "end_ms": 5500},
                ],
            }
        ]
    }
    assert rebase_utterances_for_clips(clips, utterances_by_asset) == [
        {"start_ms": 500, "end_ms": 3000, "text": "two three", "speaker": "A"}
    ]


def test_rebase_joins_cjk_and_splits_on_the_stitched_timeline():
    clips = [
        {"asset_id": ASSET_B, "start_ms": 200, "end_ms": 1200},
        {"asset_id": ASSET_A, "start_ms": 100, "end_ms": 5200},
    ]
    text = "今日好熱我哋去食飯"
    words = [
        {"w": token, "start_ms": index * 600, "end_ms": (index + 1) * 600}
        for index, token in enumerate(text)
    ]
    by_asset = {ASSET_A: [utterance(ASSET_A, 0, 5400, text, language="zh-Hant", words=words)]}

    assert rebase_utterances_for_clips(clips, by_asset) == [
        {"start_ms": 1000, "end_ms": 6100, "text": text, "language": "zh-Hant"},
    ]
    assert rebase_utterances_for_clips(clips, by_asset, split=True) == [
        {"start_ms": 1000, "end_ms": 5100, "text": "今日好熱我哋去", "language": "zh-Hant"},
        {"start_ms": 5100, "end_ms": 6100, "text": "食飯", "language": "zh-Hant"},
    ]


def test_rebase_exclude_background():
    clips = [{"asset_id": "a", "start_ms": 0, "end_ms": 2000}]
    utterances_by_asset = {
        "a": [
            {"start_ms": 0, "end_ms": 1000, "text": "bg", "background": True},
            {"start_ms": 1000, "end_ms": 2000, "text": "speech", "background": False},
        ]
    }
    excluded = rebase_utterances_for_clips(
        clips, utterances_by_asset, exclude_background=True
    )
    assert excluded == [{"start_ms": 1000, "end_ms": 2000, "text": "speech"}]
    included = rebase_utterances_for_clips(
        clips, utterances_by_asset, exclude_background=False
    )
    assert included == [
        {"start_ms": 0, "end_ms": 1000, "text": "bg"},
        {"start_ms": 1000, "end_ms": 2000, "text": "speech"},
    ]


def test_edit_output_key():
    edit_id = UUID("00000000-0000-0000-0000-000000000001")
    assert edit_output_key(edit_id) == f"edits/{edit_id}/render_720p.mp4"
    assert edit_output_key(edit_id, "proxy") == f"edits/{edit_id}/render_720p.mp4"
    assert edit_output_key(edit_id, "original") == f"edits/{edit_id}/render_original.mp4"
    with pytest.raises(ValueError):
        edit_output_key(edit_id, "bogus")


# --- providers.py unit tests ------------------------------------------------


def test_embedding_provider_unconfigured_returns_none(monkeypatch):
    monkeypatch.delenv("MEDIA_EMBEDDING_API_KEY", raising=False)
    assert EmbeddingProvider.from_env().embed("hello") is None


def test_embedding_provider_embeds():
    vector = VECTOR * 512

    def handler(request):
        assert "/embeddings" in request.url.path
        return httpx.Response(200, json={"data": [{"embedding": vector}]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = EmbeddingProvider(api_key="k", client=http)
        assert provider.embed("hello") == vector


def test_translation_provider_unconfigured_raises(monkeypatch):
    monkeypatch.delenv("MEDIA_TRANSLATE_API_KEY", raising=False)
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.delenv("MEDIA_EMBEDDING_API_KEY", raising=False)
    with pytest.raises(ProviderNotConfiguredError):
        TranslationProvider.from_env().translate_cues([{"text": "hi"}], "es")


def test_translation_provider_empty_cues_skip_request():
    def handler(request):
        pytest.fail("Empty cues should skip the translation request")

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        assert TranslationProvider(api_key=None, client=http).translate_cues([], "es") == []


@pytest.mark.parametrize("option", ["batch_size", "max_workers"])
def test_translation_provider_requires_positive_batch_options(option):
    with pytest.raises(ValueError, match=option):
        TranslationProvider(api_key="k", **{option: 0})


def test_translation_provider_default_batch_options():
    provider = TranslationProvider(api_key="k")
    assert (provider.batch_size, provider.max_workers) == (16, 8)


@pytest.mark.parametrize("fence_language", ["json", "JSON", ""])
def test_translation_provider_accepts_fenced_json(fence_language):
    def handler(request):
        body = json.dumps({"translations": [{"index": 0, "text": "Hello"}]})
        return httpx.Response(200, json={
            "choices": [{"message": {"content": f"  ```{fence_language}\n{body}\n```\n"}}],
        })

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = TranslationProvider(api_key="k", client=http)
        assert provider.translate_cues([{"text": "你好"}], "en") == [{"text": "Hello"}]


def translation_response(translations):
    return httpx.Response(
        200,
        json={"choices": [{"message": {"content": json.dumps({"translations": translations})}}]},
    )


def test_translation_provider_preserves_index_and_timings():
    calling_thread = get_ident()

    def handler(request):
        assert get_ident() == calling_thread
        assert "/chat/completions" in request.url.path
        body = json.loads(request.content)
        cues = json.loads(body["messages"][1]["content"])["cues"]
        translations = [
            {"index": cue["index"], "text": f"es:{cue['text']}"} for cue in cues
        ]
        return translation_response(translations)

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = TranslationProvider(api_key="k", client=http)
        result = provider.translate_cues(
            [{"start_ms": 0, "end_ms": 1000, "text": "hi", "speaker": "A"}], "es"
        )
    assert result == [{"start_ms": 0, "end_ms": 1000, "text": "es:hi", "speaker": "A"}]


@pytest.mark.parametrize(
    ("language", "instruction", "translation", "expected"),
    [
        ("en", "natural English only", "Hello", "Hello"),
        ("zh-Hant", "natural Traditional Chinese", "广东话", "廣東話"),
        ("vi", "natural Vietnamese", "Xin chào", "Xin chào"),
    ],
)
def test_translation_provider_uses_target_instructions_and_timeout(language, instruction, translation, expected):
    def handler(request):
        body = json.loads(request.content)
        assert instruction in body["messages"][0]["content"]
        assert request.extensions["timeout"]["read"] == 45.0
        return translation_response([{"index": 0, "text": translation}])

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = TranslationProvider(api_key="k", client=http)
        assert provider.translate_cues([{"text": "hi"}], language) == [{"text": expected}]


def test_translation_provider_batches_compact_payloads_and_preserves_order():
    cues = [
        {"text": str(index), "start_ms": index * 100, "end_ms": (index + 1) * 100, "speaker": f"S{index % 2}"}
        for index in range(95)
    ]
    batches = []
    last_batch_started = Event()

    def handler(request):
        messages = json.loads(request.content)["messages"]
        batch = json.loads(messages[1]["content"])["cues"]
        start = int(batch[0]["text"])
        batches.append((start, len(batch)))
        assert batch == [{"index": index, "text": str(start + index)} for index in range(len(batch))]
        if start == 80:
            last_batch_started.set()
        if start == 0:
            assert last_batch_started.wait(timeout=5), "Batches must run concurrently"
        return translation_response([
            {"index": cue["index"], "text": f"es:{cue['text']}"} for cue in reversed(batch)
        ])

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        result = TranslationProvider(api_key="k", client=http, batch_size=40).translate_cues(cues, "es")

    assert sorted(batches) == [(0, 40), (40, 40), (80, 15)]
    assert result == [{**cue, "text": f"es:{cue['text']}"} for cue in cues]


@pytest.mark.parametrize("retry_succeeds", [True, False])
def test_translation_provider_retries_only_missing_cues(retry_succeeds):
    cues = [{"text": str(index)} for index in range(8)]
    retries = []

    def handler(request):
        messages = json.loads(request.content)["messages"]
        batch = json.loads(messages[1]["content"])["cues"]
        if "STRICT REQUIREMENT" in messages[0]["content"]:
            retries.append(batch)
            if not retry_succeeds:
                return translation_response([])
        else:
            batch = [cue for cue in batch if cue["text"] != "7"]
        return translation_response([
            {"index": cue["index"], "text": f"es:{cue['text']}"} for cue in batch
        ])

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = TranslationProvider(api_key="k", client=http, batch_size=4)
        if retry_succeeds:
            assert provider.translate_cues(cues, "es") == [{"text": f"es:{cue['text']}"} for cue in cues]
        else:
            with pytest.raises(RuntimeError, match=r"Translation provider dropped a cue \(missing index 7\)"):
                provider.translate_cues(cues, "es")

    assert retries == [[{"index": 3, "text": "7"}]]


@pytest.mark.parametrize("retry_succeeds", [True, False])
def test_translation_provider_retries_only_leaking_cues(retry_succeeds):
    cues = [{"text": "你好"}, {"text": "再見"}]
    retries = []

    def handler(request):
        messages = json.loads(request.content)["messages"]
        batch = json.loads(messages[1]["content"])["cues"]
        if "STRICT REQUIREMENT" in messages[0]["content"]:
            retries.append(batch)
            return translation_response([{"index": 1, "text": "Goodbye" if retry_succeeds else "再見"}])
        assert batch == [{"index": 0, "text": "你好"}, {"index": 1, "text": "再見"}]
        return translation_response([{"index": 0, "text": "Hello"}, {"index": 1, "text": "再見"}])

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = TranslationProvider(api_key="k", client=http)
        if retry_succeeds:
            assert provider.translate_cues(cues, "en") == [{"text": "Hello"}, {"text": "Goodbye"}]
        else:
            with pytest.raises(RuntimeError, match="Translation output still contained untranslated characters for en"):
                provider.translate_cues(cues, "en")

    assert retries == [[{"index": 1, "text": "再見"}]]


def test_translation_provider_accepts_string_indices_and_skips_malformed_entries():
    def handler(request):
        assert "STRICT REQUIREMENT" not in json.loads(request.content)["messages"][0]["content"]
        return translation_response([
            {"index": "0", "text": "Hello"}, None, "ignored", {"index": "invalid", "text": "ignored"},
        ])

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        provider = TranslationProvider(api_key="k", client=http)
        assert provider.translate_cues([{"text": "你好"}], "en") == [{"text": "Hello"}]


def test_translation_provider_key_precedence_and_openrouter_defaults(monkeypatch):
    monkeypatch.delenv("MEDIA_TRANSLATE_BASE_URL", raising=False)
    monkeypatch.delenv("MEDIA_TRANSLATE_MODEL", raising=False)
    monkeypatch.setenv("MEDIA_TRANSLATE_API_KEY", "translate")
    monkeypatch.setenv("MEDIA_EMBEDDING_API_KEY", "embedding")
    monkeypatch.setenv("OPENROUTER_API_KEY", "openrouter")
    assert TranslationProvider.from_env().api_key == "translate"
    monkeypatch.delenv("MEDIA_TRANSLATE_API_KEY")
    assert TranslationProvider.from_env().api_key == "embedding"
    monkeypatch.delenv("MEDIA_EMBEDDING_API_KEY")
    provider = TranslationProvider.from_env()
    assert provider.api_key == "openrouter"
    assert provider.base_url == "https://openrouter.ai/api/v1"
    assert provider.model == "openai/gpt-4o-mini"


# --- search API -------------------------------------------------------------


def test_search_hybrid_attaches_signed_proxy_thumbnail_and_keyframe(setup):
    client, _, tables, store, app = setup
    fake = FakeEmbeddingProvider()
    app.state.media_embedding_provider = fake
    asset_a = UUID(ASSET_A)
    proxy = derivative_key(asset_a, "proxy")
    thumb = derivative_key(asset_a, "thumbnail")
    frame = keyframe_key(asset_a, 0)
    for asset_id, kind, status, storage_key in (
        (ASSET_A, "proxy", "ready", proxy),
        (ASSET_A, "thumbnail", "ready", thumb),
        (ASSET_B, "thumbnail", "processing", "unready-thumb"),
    ):
        tables["media_derivatives"].append(
            {
                "owner_id": OWNER, "asset_id": asset_id, "kind": kind,
                "status": status, "storage_key": storage_key,
            }
        )
    tables["media_moments"][0].update(source_kind="visual", metadata={"frame_key": frame})
    tables["media_moments"][2]["metadata"] = {"frame_key": frame}
    tables["media_assets"][0]["captured_at"] = CREATED
    store.presign_get.side_effect = lambda key, **kwargs: f"https://blob.test/{key}"
    token = new_token(client, "catalog:read", "media:presign")["token"]
    response = client.get("search", params={"q": "hello"}, headers=bearer(token))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["mode"] == "hybrid"
    assert body["query"] == "hello"
    assert fake.calls == 1
    by_asset = {row["asset_id"]: row for row in body["results"]}
    for kind, key in {"proxy": proxy, "thumbnail": thumb, "frame": frame}.items():
        assert by_asset[ASSET_A][f"{kind}_url"] == f"https://blob.test/{key}"
        assert by_asset[ASSET_B][f"{kind}_url"] is None
    assert by_asset[ASSET_A]["filename"] == "a.mp4"
    assert by_asset[ASSET_A]["captured_at"] == CREATED
    assert store.presign_get.call_count == 3

    store.presign_get.reset_mock()
    read = new_token(client, "catalog:read")["token"]
    unsigned = client.get("search", params={"q": "hello"}, headers=bearer(read)).json()["results"]
    assert unsigned
    assert all(row[field] is None for row in unsigned for field in ("proxy_url", "thumbnail_url", "frame_url"))
    store.presign_get.assert_not_called()


def test_search_keyword_fallback_without_provider(setup):
    client, _, _, _, _ = setup
    token = new_token(client, "catalog:read")["token"]
    response = client.get("search", params={"q": "hello"}, headers=bearer(token))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["mode"] == "keyword"
    assert body["results"][0]["proxy_url"] is None


def test_search_scope_enforced_and_query_validated(setup):
    client, _, _, _, _ = setup
    edit_token = new_token(client, "edits:write")["token"]
    assert client.get("search", params={"q": "x"}, headers=bearer(edit_token)).status_code == 403
    read = new_token(client, "catalog:read")["token"]
    assert client.get("search", headers=bearer(read)).status_code == 422
    assert client.get("search", params={"q": "x" * 501}, headers=bearer(read)).status_code == 422


@pytest.mark.parametrize(
    ("url", "auth_header", "auth_value", "state_key", "model"),
    [
        (OPENROUTER_DECISIONS_URL, "authorization", "Bearer key", "state", "google/gemini-decision-1"),
        (GOOGLE_DECISIONS_URL, "x-goog-api-key", "key", "input", "gemini-decision-1"),
    ],
)
def test_decision_reranker_uses_noul_and_one_request(url, auth_header, auth_value, state_key, model):
    calls = []

    def handle(request):
        calls.append(request)
        assert str(request.url) == url
        assert request.headers[auth_header] == auth_value
        data = json.loads(request.content)
        assert set(data) == {"model", state_key, "questions"}
        assert data["model"] == model
        encoded = json.loads(data[state_key])
        assert encoded["query"] == "hello"
        assert encoded["candidates"][0]["id"] == "m0"
        assert encoded["candidates"][0]["source_kind"] == "transcript"
        assert encoded["candidates"][0]["filename"] == "clip.mp4"
        assert encoded["candidates"][0]["start"] == "01:05"
        assert encoded["candidates"][0]["end"] == "01:10"
        assert len(encoded["candidates"][0]["text"]) == 600
        assert all(
            question["type"] == "noul" and f"'{key}'" in question["instructions"]
            for key, question in data["questions"].items()
        )
        return httpx.Response(
            200,
            json={
                "answers": {
                    f"m{i}": {"noul": score, "confidence": max(score, 1 - score)}
                    for i, score in enumerate([0.01, 0.25, 0.7, 0.7, 0.25, 0.19])
                }
            },
        )

    candidates = [
        {
            "id": i,
            "filename": "clip.mp4",
            "source_kind": "transcript",
            "start_ms": 65000,
            "end_ms": 70000,
            "description": "x" * 800,
            "score": i / 100,
            "exact_lexical": i in (0, 4, 5),
        }
        for i in range(6)
    ]
    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        rows = DecisionReranker(api_key="key", base_url=url, client=client).rerank("hello", candidates)
    assert [(row["id"], row["score"]) for row in rows] == [(3, 0.7), (2, 0.7), (4, 0.25)]
    assert len(calls) == 1


def test_decision_reranker_key_discovery(monkeypatch):
    for name in (
        "MEDIA_RERANK_ENABLED",
        "MEDIA_RERANK_API_KEY",
        "MEDIA_RERANK_MODEL",
        "MEDIA_RERANK_BASE_URL",
        "MEDIA_RERANK_MIN_SCORE",
        "MEDIA_EMBEDDING_API_KEY",
        "MEDIA_EMBEDDING_BASE_URL",
        "OPENROUTER_API_KEY",
        "GEMINI_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    assert DecisionReranker.from_env() is None
    monkeypatch.setenv("GEMINI_API_KEY", "google")
    assert DecisionReranker.from_env().url == GOOGLE_DECISIONS_URL
    monkeypatch.setenv("OPENROUTER_API_KEY", "router")
    assert DecisionReranker.from_env().api_key == "router"
    monkeypatch.setenv("MEDIA_EMBEDDING_API_KEY", "embedding")
    monkeypatch.setenv("MEDIA_EMBEDDING_BASE_URL", "https://openrouter.ai/api/v1")
    assert DecisionReranker.from_env().api_key == "embedding"
    monkeypatch.setenv("MEDIA_RERANK_API_KEY", "explicit")
    monkeypatch.setenv("MEDIA_RERANK_BASE_URL", GOOGLE_DECISIONS_URL)
    monkeypatch.setenv("MEDIA_RERANK_MODEL", "custom")
    provider = DecisionReranker.from_env()
    assert (provider.api_key, provider.url, provider.model) == ("explicit", GOOGLE_DECISIONS_URL, "custom")
    monkeypatch.setenv("MEDIA_RERANK_ENABLED", "0")
    assert DecisionReranker.from_env() is None


def test_search_rrf_filters_and_enriches_results(setup):
    client, _, tables, _, app = setup
    app.state.media_embedding_provider = FakeEmbeddingProvider([1, 0, 0])
    rows = tables["media_moments"]
    rows[0]["embedding"] = [1, 0, 0]
    rows[1]["embedding"] = [0, 1, 0]
    rows[2]["embedding"] = [0, 1, 0]
    token = new_token(client, "catalog:read")["token"]
    result = client.get("search", params={"q": "hello", "rerank": False}, headers=bearer(token)).json()
    assert [row["id"] for row in result["results"]] == [rows[0]["id"]]
    assert result["results"][0]["score"] == pytest.approx(2 / 61)
    assert result["results"][0]["filename"] == "a.mp4"
    for params in ({"asset_id": ASSET_B}, {"source_kind": "visual"}):
        result = client.get("search", params={"q": "hello", **params}, headers=bearer(token)).json()
        assert result["results"] == []


@pytest.mark.parametrize("embedding_fails", [False, True])
def test_search_reranks_and_falls_back(setup, embedding_fails):
    client, _, _, _, app = setup

    class Embedding:
        def embed(self, query):
            if embedding_fails:
                raise httpx.ConnectError("unavailable")
            return VECTOR

    app.state.media_embedding_provider = Embedding()
    token = new_token(client, "catalog:read")["token"]
    params = {"q": "hello", "limit": 1}
    calls = []

    def handle(request):
        calls.append(request)
        assert len(json.loads(request.content)["questions"]) == (1 if embedding_fails else 2)
        return httpx.Response(
            200,
            json={
                "answers": {key: {"noul": 0.05, "confidence": 0.95} for key in json.loads(request.content)["questions"]}
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handle)) as http:
        app.state.media_decision_reranker = DecisionReranker(api_key="key", client=http)
        body = client.get("search", params=params, headers=bearer(token)).json()
        mode = "keyword" if embedding_fails else "hybrid"
        assert body == {"query": "hello", "mode": f"{mode}+rerank", "results": []}
        assert client.get("search", params={**params, "rerank": False}, headers=bearer(token)).json()["mode"] == mode
    assert len(calls) == 1

    def timeout(request):
        raise httpx.ReadTimeout("decisions unavailable")

    for handler in (timeout, lambda request: httpx.Response(200, json={"answers": {}})):
        with httpx.Client(transport=httpx.MockTransport(handler)) as http:
            app.state.media_decision_reranker = DecisionReranker(api_key="key", client=http)
            body = client.get("search", params=params, headers=bearer(token)).json()
            assert body["mode"] == mode
            assert len(body["results"]) == 1


# --- transcript + asset captions --------------------------------------------


def test_transcript_ownership_ordering_and_background_flags(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    assert client.get(f"assets/{FOREIGN}/transcript", headers=bearer(read)).status_code == 404
    assert client.get(f"assets/{uuid4()}/transcript", headers=bearer(read)).status_code == 404

    response = client.get(f"assets/{ASSET_A}/transcript", headers=bearer(read))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["asset_id"] == ASSET_A
    assert [u["text"] for u in body["utterances"]] == ["first words", "second sentence"]
    assert [u["start_ms"] for u in body["utterances"]] == [0, 2500]

    with_background = client.get(
        f"assets/{ASSET_A}/transcript", params={"include_background": True}, headers=bearer(read)
    ).json()
    assert len(with_background["utterances"]) == 3


def test_empty_asset_and_edit_captions_skip_cache_and_translation(setup):
    client, _, tables, _, _ = setup
    tables["media_utterances"].clear()
    edit = create_edit(client, new_token(client, "edits:write")["token"]).json()
    read = new_token(client, "catalog:read")["token"]
    for path in (f"assets/{ASSET_A}/captions", f"edits/{edit['id']}/captions"):
        for format, expected in (("vtt", format_vtt([])), ("srt", format_srt([]))):
            response = client.get(path, params={"format": format, "language": "es"}, headers=bearer(read))
            assert response.status_code == 200
            assert response.json()["content"] == expected
    assert tables["media_caption_tracks"] == []


def test_utterance_updates_invalidate_edit_captions_and_requeue_index(setup):
    client, _, tables, _, _ = setup
    edit = create_edit(client, new_token(client, "edits:write")["token"]).json()
    read = new_token(client, "catalog:read")["token"]
    write = new_token(client, "annotations:write")["token"]
    for path in (f"assets/{ASSET_A}/captions", f"edits/{edit['id']}/captions"):
        assert client.get(path, headers=bearer(read)).status_code == 200
    assert len(tables["media_caption_tracks"]) == 2
    utterance_id = tables["media_utterances"][0]["id"]
    existing = {
        "owner_id": OWNER,
        "asset_id": ASSET_A,
        "job_type": "index_transcript",
        "status": "succeeded",
        "attempts": 2,
    }
    tables["media_jobs"].append(existing)
    assert (
        client.patch(f"utterances/{utterance_id}", json={"is_background": True}, headers=bearer(write)).status_code
        == 200
    )
    assert tables["media_caption_tracks"] == []
    assert (existing["status"], existing["attempts"]) == ("queued", 0)


def test_asset_captions_original_formats_and_cache(setup):
    client, _, tables, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    vtt = client.get(f"assets/{ASSET_A}/captions", headers=bearer(read))
    assert vtt.status_code == 200, vtt.text
    assert vtt.json()["content"] == (
        "WEBVTT\n"
        "\n"
        "00:00:00.000 --> 00:00:02.000\n"
        "Alice: first words\n"
        "\n"
        "00:00:02.500 --> 00:00:04.000\n"
        "Bob: second sentence"
    )
    assert vtt.json()["language"] == "en"

    srt = client.get(
        f"assets/{ASSET_A}/captions", params={"format": "srt"}, headers=bearer(read)
    ).json()
    assert srt["content"].startswith("1\n00:00:00,000 --> 00:00:02,000\nAlice: first words")

    # A second identical request is served from the cache, not re-inserted.
    height = len(tables["media_caption_tracks"])
    client.get(f"assets/{ASSET_A}/captions", headers=bearer(read))
    assert len(tables["media_caption_tracks"]) == height


@pytest.mark.parametrize(
    ("speakers", "expected"),
    [
        (("SPEAKER_00", "SPEAKER_00"), ["first words", "second sentence"]),
        (("SPEAKER_00", "SPEAKER_01"), ["SPEAKER_00: first words", "SPEAKER_01: second sentence"]),
        (("Alice", "Bob"), ["Alice: first words", "Bob: second sentence"]),
        (("Alice", "Alice"), ["Alice: first words", "Alice: second sentence"]),
    ],
)
def test_asset_and_edit_caption_speaker_labels(setup, speakers, expected):
    client, _, tables, _, _ = setup
    for row, speaker in zip(tables["media_utterances"][:2], speakers, strict=True):
        row.update(speaker=None, diarization_label=speaker)
    edit = create_edit(
        client, new_token(client, "edits:write")["token"],
        clips=[{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 4000}],
    ).json()
    read = new_token(client, "catalog:read")["token"]
    for path in (f"assets/{ASSET_A}/captions", f"edits/{edit['id']}/captions"):
        response = client.get(path, headers=bearer(read))
        assert response.status_code == 200, response.text
        assert [block.splitlines()[-1] for block in response.json()["content"].split("\n\n")[1:]] == expected


@pytest.mark.parametrize("translate", [False, True])
def test_oversized_cached_track_repairs_and_only_translates_when_needed(setup, translate):
    client, _, tables, _, app = setup
    long_text = "Along the rocky coastline, the afternoon wind blew across the harbour as the fishing boats returned."
    source = "今日我哋返到碼頭。" if translate else long_text
    tables["media_utterances"][:] = [
        utterance(ASSET_A, 0, 4000, source, language="zh-Hant" if translate else "en"),
    ]
    oversized = format_vtt([{"start_ms": 0, "end_ms": 4000, "text": long_text}])
    assert cached_track_stale(oversized, "en")
    tables["media_caption_tracks"].append({
        "id": "stale-track", "owner_id": OWNER, "asset_id": ASSET_A,
        "language": "en", "format": "vtt", "include_background": False, "content": oversized,
    })
    provider = create_autospec(TranslationProvider, instance=True)
    provider.translate_cues.side_effect = lambda cues, language: [{**cues[0], "text": long_text}]
    app.state.media_translation_provider = provider
    read = new_token(client, "catalog:read")["token"]
    path = f"assets/{ASSET_A}/captions"
    response = client.get(path, params={"language": "en"}, headers=bearer(read))

    assert response.status_code == 200, response.text
    content = response.json()["content"]
    texts = extract_caption_cue_texts(content)
    assert len(texts) > 1
    assert " ".join(texts) == long_text
    assert all(weighted_length(text) <= 48 for text in texts)
    assert not cached_track_stale(content, "en")
    assert tables["media_caption_tracks"][0]["id"] == "stale-track"
    assert tables["media_caption_tracks"][0]["content"] == content
    assert client.get(path, params={"language": "en"}, headers=bearer(read)).json() == response.json()
    assert provider.translate_cues.call_count == int(translate)


def test_asset_captions_translated_and_cached(setup):
    client, _, tables, _, app = setup
    fake = FakeTranslationProvider()
    app.state.media_translation_provider = fake
    read = new_token(client, "catalog:read")["token"]
    response = client.get(
        f"assets/{ASSET_A}/captions", params={"language": "es"}, headers=bearer(read)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["language"] == "es"
    assert "es:first words" in body["content"]
    assert fake.calls == 1

    client.get(f"assets/{ASSET_A}/captions", params={"language": "es"}, headers=bearer(read))
    assert fake.calls == 1  # second call hit the cache


def test_asset_captions_translate_only_stray_cues_for_matching_source(setup, monkeypatch):
    client, _, tables, _, app = setup
    tables["media_utterances"][:] = [
        utterance(ASSET_A, 0, 1000, "你好", language="yue", speaker="Alice"),
        utterance(ASSET_A, 1000, 2000, "Good morning", language="zh-HK", speaker="Bob"),
        utterance(ASSET_A, 2000, 3000, "多謝", language="zh-Hant", speaker="Alice"),
        utterance(ASSET_A, 3000, 4000, "Good night", language="yue", speaker="Bob"),
    ]
    provider = create_autospec(TranslationProvider, instance=True)
    provider.translate_cues.side_effect = lambda cues, language: [
        {**cue, "text": text} for cue, text in zip(cues, ["早晨", "晚安"], strict=True)
    ]
    app.state.media_translation_provider = provider
    read = new_token(client, "catalog:read")["token"]
    path = f"assets/{ASSET_A}/captions"
    response = client.get(path, params={"language": "zh-Hant"}, headers=bearer(read))

    assert response.status_code == 200, response.text
    cues, language = provider.translate_cues.call_args.args
    assert language == "zh-Hant"
    assert [cue["text"] for cue in cues] == ["Good morning", "Good night"]
    assert response.json()["content"] == (
        "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nAlice: 你好"
        "\n\n00:00:01.000 --> 00:00:02.000\nBob: 早晨"
        "\n\n00:00:02.000 --> 00:00:03.000\nAlice: 多謝"
        "\n\n00:00:03.000 --> 00:00:04.000\nBob: 晚安"
    )

    def unexpected_transcript_query(*args):
        pytest.fail("A fresh explicit-language track should skip the transcript query")

    monkeypatch.setattr("media.router._utterances", unexpected_transcript_query)
    assert client.get(path, params={"language": "zh-Hant"}, headers=bearer(read)).json() == response.json()
    assert provider.translate_cues.call_count == 1


@pytest.mark.parametrize("target_id_field", ["asset_id", "edit_id"])
@pytest.mark.parametrize(
    ("requested", "normalized", "translations", "poisoned"),
    [
        ("en-US", "en", ["Hello there", "It is hot today"], False),
        ("en", "en", ["Hello there", "It is hot today"], True),
        ("zh-TW", "zh-Hant", ["你好", "今日好熱"], False),
        ("vi-VN", "vi", ["Xin chào", "Hôm nay trời nóng"], False),
    ],
)
def test_mixed_language_captions_translate_every_cue_and_repair_english_cache(
    setup, target_id_field, requested, normalized, translations, poisoned
):
    client, _, tables, _, app = setup
    tables["media_utterances"][1].update(text="今日好熱, right?", language="yue")
    if target_id_field == "asset_id":
        target_id = ASSET_A
        path = f"assets/{target_id}/captions"
    else:
        write = new_token(client, "edits:write")["token"]
        target_id = create_edit(
            client, write, clips=[{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 4000}]
        ).json()["id"]
        path = f"edits/{target_id}/captions"
    if poisoned:
        tables["media_caption_tracks"].append({
            "id": "stale-track", "owner_id": OWNER, target_id_field: target_id,
            "language": "en", "format": "vtt", "include_background": False,
            "content": "WEBVTT\n\n00:00:02.500 --> 00:00:04.000\n今日好熱, right?",
        })

    provider = create_autospec(TranslationProvider, instance=True)
    provider.translate_cues.side_effect = lambda cues, language: [
        {**cue, "text": text} for cue, text in zip(cues, translations, strict=True)
    ]
    app.state.media_translation_provider = provider
    read = new_token(client, "catalog:read")["token"]
    response = client.get(path, params={"language": requested}, headers=bearer(read))
    assert response.status_code == 200, response.text
    assert response.json()["language"] == normalized
    for speaker, text in zip(("Alice", "Bob"), translations, strict=True):
        assert f"{speaker}: {text}" in response.json()["content"]
    assert "今日好熱, right?" not in response.json()["content"]

    cues, language = provider.translate_cues.call_args.args
    assert language == normalized
    assert [cue["text"] for cue in cues] == ["first words", "今日好熱, right?"]
    assert len(tables["media_caption_tracks"]) == 1
    assert tables["media_caption_tracks"][0]["content"] == response.json()["content"]
    if poisoned:
        assert tables["media_caption_tracks"][0]["id"] == "stale-track"
    cached = client.get(path, params={"language": normalized}, headers=bearer(read))
    assert cached.json() == response.json()
    assert provider.translate_cues.call_count == 1


@pytest.mark.parametrize(
    ("source", "text", "target", "expected"),
    [
        ("en-GB", "Hello", "en", False),
        ("en", "Hello 你好", "en", True),
        ("en", "Hello, xin chào", "en", True),
        ("en", "Đẹp quá", "en", True),
        ("zh_hant", "你好", "zh-Hant", False),
        ("zh-Hant", "广东话", "zh-Hant", True),
        ("zh-Hans", "简体中文", "zh-Hant", True),
        ("zh-HK", "聽日見, okay?", "zh-Hant", True),
        ("yue", "123", "zh-Hant", True),
        ("vi-VN", "Hôm nay", "vi", False),
        ("vi", "Hôm nay let's go", "vi", True),
        ("vi", "Hôm nay 你好", "vi", True),
    ],
)
def test_caption_content_checks_even_when_language_tag_matches(source, text, target, expected):
    assert needs_translation([{"language": source}], [{"text": text}], target) is expected


def test_cached_track_stale_ignores_speaker_names_and_catches_all_languages():
    assert not cached_track_stale("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n陳先生: Hello there", "en")
    assert cached_track_stale("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n陳先生: 你好", "en")
    assert cached_track_stale("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nAlice: 广东话", "zh-Hant")
    assert not cached_track_stale("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nAlice: 廣東話", "zh-Hant")
    assert cached_track_stale("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nAlice: Hôm nay let's go", "vi")


def test_asset_captions_unconfigured_translation_503(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    response = client.get(
        f"assets/{ASSET_A}/captions", params={"language": "es"}, headers=bearer(read)
    )
    assert response.status_code == 503


# --- edits ------------------------------------------------------------------


def test_create_edit_validates_and_enqueues_render_job(setup):
    client, _, tables, _, _ = setup
    write = new_token(client, "edits:write")["token"]

    assert client.post("edits", headers=bearer(write), json={"title": "", "clips": []}).status_code == 422
    assert (
        client.post(
            "edits",
            headers=bearer(write),
            json={"title": "Bad", "clips": [{"asset_id": ASSET_A, "start_ms": 10, "end_ms": 10}]},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "edits",
            headers=bearer(write),
            json={"title": "Foreign", "clips": [{"asset_id": FOREIGN, "start_ms": 0, "end_ms": 100}]},
        ).status_code
        == 404
    )

    response = create_edit(
        client,
        write,
        title="Highlights",
        clips=[
            {"asset_id": ASSET_A, "start_ms": 0, "end_ms": 2000},
            {"asset_id": ASSET_B, "start_ms": 500, "end_ms": 2500},
        ],
        captions={"enabled": True, "language": "en", "burn_in": True, "exclude_background": True},
    )
    assert response.status_code == 201, response.text
    edit = response.json()
    assert edit["title"] == "Highlights"
    assert edit["status"] == "queued"
    assert edit["instructions"]["quality"] == "proxy"
    assert edit["instructions"]["captions"]["burn_in"] is True
    assert len(edit["instructions"]["clips"]) == 2

    [job] = tables["media_jobs"]
    assert job["owner_id"] == OWNER
    assert job["edit_id"] == edit["id"]
    assert job["job_type"] == "render_edit"
    assert job["payload"] == {"quality": "proxy"}


def test_create_edit_requires_scope(setup):
    client, _, _, _, _ = setup
    read = new_token(client, "catalog:read")["token"]
    assert client.post(
        "edits",
        headers=bearer(read),
        json={
            "title": "Nope",
            "clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 100}],
        },
    ).status_code == 403


def test_list_and_get_edit_pagination_and_output_url(setup):
    client, _, tables, store, _ = setup
    write = new_token(client, "edits:write")["token"]
    read = new_token(client, "catalog:read")["token"]
    first = create_edit(client, write, title="One").json()
    second = create_edit(client, write, title="Two").json()

    listing = client.get("edits", headers=bearer(read)).json()
    ids = [edit["id"] for edit in listing["edits"]]
    assert set(ids) == {first["id"], second["id"]}

    page = client.get("edits", params={"limit": 1}, headers=bearer(read)).json()
    assert page["next_offset"] == 1 and [edit["id"] for edit in page["edits"]] == ids[:1]
    rest = client.get(
        "edits", params={"limit": 1, "offset": 1}, headers=bearer(read)
    ).json()
    assert rest["next_offset"] is None and [edit["id"] for edit in rest["edits"]] == ids[1:]

    detail = client.get(f"edits/{first['id']}", headers=bearer(read)).json()
    assert detail["status"] == "queued" and detail["output_url"] is None

    tables["media_edits"][0].update(
        status="ready", output_storage_key=f"edits/{first['id']}/render_720p.mp4"
    )
    signing = new_token(client, "catalog:read", "media:presign")["token"]
    store.presign_get.return_value = "https://blob.test/edit"
    ready = client.get(f"edits/{first['id']}", headers=bearer(signing)).json()
    assert ready["output_url"] == "https://blob.test/edit"


def test_edit_url_requires_ready_and_presign_scope(setup):
    client, _, tables, store, _ = setup
    write = new_token(client, "edits:write")["token"]
    edit = create_edit(client, write).json()

    presign = new_token(client, "media:presign")["token"]
    assert client.get(f"edits/{edit['id']}/url", headers=bearer(presign)).status_code == 404

    tables["media_edits"][0].update(
        status="ready", output_storage_key=f"edits/{edit['id']}/render_720p.mp4"
    )
    read_only = new_token(client, "catalog:read")["token"]
    assert client.get(f"edits/{edit['id']}/url", headers=bearer(read_only)).status_code == 403

    store.presign_get.return_value = "https://blob.test/url"
    response = client.get(
        f"edits/{edit['id']}/url", params={"download": 1}, headers=bearer(presign)
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"url": "https://blob.test/url", "expires_in": 300}
    store.presign_get.assert_called_once_with(
        f"edits/{edit['id']}/render_720p.mp4",
        expires_in=300,
        filename="render_720p.mp4",
    )


def test_edit_captions_rebases_two_clips_and_caches_translation(setup):
    client, _, tables, _, app = setup
    write = new_token(client, "edits:write")["token"]
    read = new_token(client, "catalog:read")["token"]
    edit = create_edit(
        client,
        write,
        clips=[
            {"asset_id": ASSET_A, "start_ms": 0, "end_ms": 2000},
            {"asset_id": ASSET_B, "start_ms": 0, "end_ms": 1500},
        ],
    ).json()

    response = client.get(f"edits/{edit['id']}/captions", headers=bearer(read))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["edit_id"] == edit["id"]
    assert body["content"] == (
        "WEBVTT\n"
        "\n"
        "00:00:00.000 --> 00:00:02.000\n"
        "Alice: first words\n"
        "\n"
        "00:00:02.000 --> 00:00:03.500\n"
        "Carol: clip b start"
    )
    height = len(tables["media_caption_tracks"])
    client.get(f"edits/{edit['id']}/captions", headers=bearer(read))
    assert len(tables["media_caption_tracks"]) == height

    fake = FakeTranslationProvider()
    app.state.media_translation_provider = fake
    translated = client.get(
        f"edits/{edit['id']}/captions", params={"language": "es"}, headers=bearer(read)
    )
    assert translated.status_code == 200, translated.text
    assert "es:first words" in translated.json()["content"]
    assert fake.calls == 1


def test_dedupe_adjacent_moments_collapses_overlapping_same_source_only():
    from media.router import _dedupe_adjacent_moments

    rows = [
        {"id": "1", "asset_id": ASSET_A, "source_kind": "transcript", "start_ms": 10_000, "end_ms": 35_000, "score": 0.95},
        {"id": "2", "asset_id": ASSET_A, "source_kind": "transcript", "start_ms": 30_000, "end_ms": 55_000, "score": 0.90},
        {"id": "3", "asset_id": ASSET_A, "source_kind": "visual", "start_ms": 15_000, "end_ms": 20_000, "score": 0.88},
        {"id": "4", "asset_id": ASSET_A, "source_kind": "transcript", "start_ms": 60_000, "end_ms": 85_000, "score": 0.85},
        {"id": "5", "asset_id": ASSET_B, "source_kind": "transcript", "start_ms": 10_000, "end_ms": 35_000, "score": 0.80},
    ]
    deduped = _dedupe_adjacent_moments(rows)
    assert [row["id"] for row in deduped] == ["1", "3", "4", "5"]


def test_people_profiles_crud_and_usage_counts(setup):
    client, _, tables, *_ = setup
    profile = {
        "name": "  Ada  ", "aliases": [" A ", "", "a", " 媽咪 "],
        "relationship": " Family ", "notes": " Introduced the video ",
        "preferred_languages": ["en", "zh-Hant"],
    }
    response = client.post("speakers", headers=bearer(), json=profile)
    assert response.status_code == 201
    person = response.json()
    speaker_id = person["id"]
    assert person["name"] == "Ada"
    assert person["aliases"] == ["A", "媽咪"]
    assert (person["relationship"], person["notes"]) == ("Family", "Introduced the video")
    assert person["preferred_languages"] == ["en", "zh-Hant"]
    assert person["updated_at"]

    for row in (tables["media_utterances"][i] for i in (0, 1, 3)):
        row["speaker_id"] = speaker_id
    people = client.get("speakers", headers=bearer()).json()["speakers"]
    assert len(people) == 1
    assert (people[0]["asset_count"], people[0]["utterance_count"]) == (2, 3)

    path = f"speakers/{speaker_id}"
    updated = client.patch(path, headers=bearer(), json={"aliases": [], "notes": " New notes "}).json()
    assert updated["aliases"] == []
    assert updated["notes"] == "New notes"
    assert updated["relationship"] == "Family"
    for field in (
        {"aliases": ["x" * 81]}, {"aliases": [str(i) for i in range(21)]}, {"notes": "x" * 1001},
        {"relationship": "x" * 121}, {"preferred_languages": ["en"] * 11},
    ):
        assert client.patch(path, headers=bearer(), json=field).status_code == 422

    assert client.delete(path, headers=bearer()).status_code == 204
    assert client.get("speakers", headers=bearer()).json() == {"speakers": []}
    assert all(row.get("speaker_id") is None for row in tables["media_utterances"])


def test_clip_clusters_protect_line_assignments_and_invalidate_captions(setup):
    client, _, tables, *_ = setup
    first, second, background = tables["media_utterances"][:3]
    second["diarization_label"] = "SPEAKER_00"
    preview = {**utterance(ASSET_A, 7000, 11000, "Representative preview"), "diarization_label": "SPEAKER_00"}
    other_voice = {**utterance(ASSET_A, 12000, 12700, "Another voice"), "diarization_label": "SPEAKER_02"}
    tables["media_utterances"].extend([preview, other_voice])
    path = f"assets/{ASSET_A}/speaker-clusters"

    clusters = client.get(path, headers=bearer()).json()["clusters"]
    assert [cluster["display_label"] for cluster in clusters] == ["Voice 1", "Voice 2"]
    assert [
        (cluster["diarization_label"], cluster["utterance_count"], cluster["total_duration_ms"])
        for cluster in clusters
    ] == [("SPEAKER_00", 3, 7500), ("SPEAKER_02", 1, 700)]
    assert clusters[0]["speaker_source"] == "diarization"
    assert [p["utterance_id"] for p in clusters[0]["previews"]] == [first["id"], preview["id"]]

    mom, dad = [
        client.post("speakers", headers=bearer(), json={"name": name}).json()["id"]
        for name in ("Mom", "Dad")
    ]
    foreign_id = str(uuid4())
    tables["media_speakers"].append({"id": foreign_id, "owner_id": OTHER, "name": "Foreign"})
    body = {"diarization_label": "SPEAKER_00", "speaker_id": dad}
    assert client.patch(path, headers=bearer(), json={**body, "speaker_id": foreign_id}).status_code == 404
    assert client.patch(path, headers=bearer(), json={**body, "diarization_label": "missing"}).status_code == 404
    assert client.get(f"assets/{FOREIGN}/speaker-clusters", headers=bearer()).status_code == 404

    line_path = f"utterances/{first['id']}"
    assert client.patch(line_path, headers=bearer(), json={"speaker_id": mom}).json()["speaker_source"] == "manual"
    edit_id = str(uuid4())
    tables["media_edits"].append({"id": edit_id, "owner_id": OWNER, "instructions": {"clips": [{"asset_id": ASSET_A}]}})
    tables["media_caption_tracks"].extend([
        {"owner_id": OWNER, "asset_id": ASSET_A},
        {"owner_id": OWNER, "edit_id": edit_id},
        {"owner_id": OWNER, "asset_id": ASSET_B},
    ])
    result = client.patch(path, headers=bearer(), json=body)
    assert result.json() == {"updated_count": 2, "protected_count": 1, **body}
    assert tables["media_caption_tracks"] == [{"owner_id": OWNER, "asset_id": ASSET_B}]
    assert any(job["job_type"] == "index_transcript" for job in tables["media_jobs"])
    assert [u.get("speaker_id") for u in (first, second, preview, background)] == [mom, dad, dad, None]
    cluster = client.get(path, headers=bearer()).json()["clusters"][0]
    assert cluster["mixed"] is True
    assert cluster["speaker_id"] is cluster["speaker_name"] is None
    assert cluster["speaker_source"] == "manual"

    cleared = client.patch(line_path, headers=bearer(), json={"speaker_id": None}).json()
    assert cleared["speaker_id"] is None
    assert cleared["speaker_source"] == "diarization"
    assert client.patch(path, headers=bearer(), json=body).json()["protected_count"] == 1
    assert first["speaker_id"] is None
    replaced = client.patch(path, headers=bearer(), json={**body, "override_manual": True}).json()
    assert replaced["updated_count"] == 3
    assert replaced["protected_count"] == 0
    cluster = client.get(path, headers=bearer()).json()["clusters"][0]
    assert (cluster["speaker_name"], cluster["mixed"]) == ("Dad", False)
    first_line_decisions = [
        (d["action"], d["speaker_id"]) for d in tables["media_speaker_decisions"]
        if d["scope"] == "line" and d["start_ms"] == first["start_ms"]
    ]
    assert first_line_decisions == [("assign", mom), ("clear", None), ("assign", dad)]


def test_clip_note_get_patch_preserves_summary_and_refreshes_in_flight_job(setup):
    client, _, tables, _, _ = setup
    request_headers = bearer("owner-jwt")
    path = f"assets/{ASSET_A}/note"
    empty = client.get(path, headers=request_headers)
    assert empty.json() == {"asset_id": ASSET_A, "title": "", "auto_summary": "", "user_note": "", "updated_at": None}
    assert client.get(f"assets/{FOREIGN}/note", headers=request_headers).status_code == 404
    assert client.patch(path, json={"user_note": "x" * 2001}, headers=request_headers).status_code == 422
    assert client.patch(
        path, json={"user_note": "Too little access"},
        headers=bearer(new_token(client, "catalog:read")["token"]),
    ).status_code == 403
    response = client.patch(path, json={"user_note": "Lunch with Maya"}, headers=request_headers)
    assert response.status_code == 200
    assert response.json()["user_note"] == "Lunch with Maya"
    note, = tables["media_asset_notes"]
    note.update(title="Lunch", auto_summary="Maya orders dumplings.")
    job, = [job for job in tables["media_jobs"] if job["job_type"] == "synthesize_clip"]
    assert job["asset_id"] == ASSET_A
    job["status"] = "running"
    edited = client.patch(path, json={"user_note": "Afternoon lunch"}, headers=request_headers).json()
    assert edited["title"] == "Lunch"
    assert edited["auto_summary"] == "Maya orders dumplings."
    assert edited["user_note"] == "Afternoon lunch"
    assert job["payload"] == {"refresh_requested": True}
    assert client.get(path, headers=request_headers).json() == edited


def test_day_notes_list_and_patch_anchor_uses_utc_and_capture_fallback(setup):
    client, _, tables, _, _ = setup
    request_headers = bearer("owner-jwt")
    assert client.get("days/notes", headers=request_headers).json() == {"notes": []}
    tables["media_assets"][0]["captured_at"] = "2026-04-30T18:00:00-07:00"
    tables["media_assets"][1]["captured_at"] = None
    path = "days/2026-05-01/note"
    first = client.patch(path, json={"user_note": "First morning"}, headers=request_headers)
    assert first.status_code == 200
    note, = tables["media_day_notes"]
    note.update(auto_summary="Visited the harbor.", locations=["Harbor"])
    edited = client.patch(path, json={"user_note": "First afternoon"}, headers=request_headers).json()
    assert edited["auto_summary"] == "Visited the harbor."
    assert edited["locations"] == ["Harbor"]
    job, = [job for job in tables["media_jobs"] if job["job_type"] == "refresh_day_note"]
    assert job["asset_id"] == ASSET_A
    assert job["payload"] == {"day_date": "2026-05-01", "user_note_updated": True}
    later = client.patch("days/2026-05-02/note", json={"user_note": "Next day"}, headers=request_headers).json()
    assert len([job for job in tables["media_jobs"] if job["job_type"] == "refresh_day_note"]) == 1
    assert client.get("days/notes", headers=request_headers).json()["notes"] == [later, edited]


def test_visual_search_reranks_adjacent_candidates_with_fused_context(setup):
    client, _, tables, _, app = setup
    asset = tables["media_assets"][0]
    asset.update(captured_at=CREATED, metadata={"location_label": "Harbor Cafe"})
    tables["media_asset_notes"].append({
        "owner_id": OWNER, "asset_id": ASSET_A, "auto_summary": "Maya orders dim sum.",
    })
    heard = {"start_ms": 2000, "text": "呢個係蝦餃", "english_text": "Shrimp dumplings"}
    tables["media_moments"].extend([
        {"id": str(uuid4()), "owner_id": OWNER, "asset_id": ASSET_A, "source_kind": "visual",
         "start_ms": start, "end_ms": start + 4500, "description": text,
         "search_document": f"{text}\nShrimp dumplings\nHarbor Cafe",
         "metadata": {"visible": text, "context": "", "heard_context": heard}}
        for start, text in [(1000, "Menu at counter"), (6000, "Basket on table")]
    ])

    def respond(request):
        candidates = json.loads(json.loads(request.content)["state"])["candidates"]
        assert [row["start"] for row in candidates] == ["00:01", "00:06"]
        assert candidates[1]["location_label"] == "Harbor Cafe"
        assert candidates[1]["heard_context"] == heard
        assert candidates[1]["clip_summary"] == "Maya orders dim sum."
        assert candidates[1]["captured_at"] == CREATED
        assert candidates[1]["visible"] == "Basket on table"
        return httpx.Response(200, json={"answers": {"m0": {"noul": 0.4}, "m1": {"noul": 0.95}}})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        app.state.media_decision_reranker = DecisionReranker(api_key="key", client=http)
        result = client.get("search", params={"q": "shrimp dumplings", "source_kind": "visual"},
                            headers=bearer("owner-jwt")).json()["results"]
    best, = result
    assert best["start_ms"] == 6000
    assert best["clip_summary"] == "Maya orders dim sum."
    assert best["metadata"]["heard_context"] == heard


def test_openrouter_reasoning_options_disable_thinking_only_on_openrouter(monkeypatch):
    from media.providers import openrouter_reasoning_options

    monkeypatch.delenv("MEDIA_OPENROUTER_REASONING_EFFORT", raising=False)
    assert openrouter_reasoning_options("https://openrouter.ai/api/v1") == {"reasoning": {"effort": "none"}}
    assert openrouter_reasoning_options("https://api.openai.com/v1") == {}
    monkeypatch.setenv("MEDIA_OPENROUTER_REASONING_EFFORT", "low")
    assert openrouter_reasoning_options("https://openrouter.ai/api/v1") == {"reasoning": {"effort": "low"}}


def test_keyframe_url_requires_owned_visual_moment_and_exact_key(setup):
    client, _, tables, store, _ = setup
    path = f"assets/{ASSET_A}/url"
    key = keyframe_key(ASSET_A, 4000)
    frame = dict(owner_id=OTHER, asset_id=ASSET_A, start_ms=4000, source_kind="visual", metadata={"frame_key": key})
    tables["media_moments"].append(frame)
    assert client.get(path, headers=bearer(), params={"kind": "keyframe"}).status_code == 422
    assert client.get(path, headers=bearer(), params={"frame_ms": 4000}).status_code == 422
    params = {"kind": "keyframe", "frame_ms": 4000, "download": 1}
    assert client.get(path, headers=bearer(), params=params).status_code == 404
    frame.update(owner_id=OWNER, metadata={"frame_key": "wrong.jpg"})
    assert client.get(path, headers=bearer(), params=params).status_code == 404
    store.presign_get.assert_not_called()
    frame["metadata"]["frame_key"] = key
    store.presign_get.return_value = "https://blob.test/frame.jpg"
    assert client.get(path, headers=bearer(), params=params).json()["url"] == store.presign_get.return_value
    store.presign_get.assert_called_once_with(key, expires_in=300, filename="kf_4000.jpg")


def test_external_edit_upload_retry_conflicts_and_completion(setup):
    client, _, tables, store, _ = setup
    headers = bearer(new_token(client, "edits:write")["token"])
    edit_id = str(uuid4())
    body = dict(edit_id=edit_id, title="External", size_bytes=100, content_md5="A" * 22 + "==",
                sha256="a" * 64, duration_ms=1200)
    etag = "0" * 32
    key = f"edits/{edit_id}/external.mp4"
    store.head.return_value = None
    store.presign_put.return_value = SignedPut("https://blob.test/upload", {"If-None-Match": "*"})
    store.presign_get.return_value = "https://blob.test/render"
    begin, complete = "edits/uploads", "edits/uploads/complete"
    finish = {"edit_id": edit_id, "etag": etag}

    first = client.post(begin, headers=headers, json=body)
    assert first.status_code == 200, first.text
    assert first.json() == dict(edit_id=edit_id, status="draft", already_exists=False,
                                url="https://blob.test/upload", headers={"If-None-Match": "*"}, expires_in=3600)
    store.presign_put.assert_called_once_with(key, expires_in=3600, size_bytes=100, content_type="video/mp4",
                                              content_md5=body["content_md5"], sha256=body["sha256"])
    edit = tables["media_edits"][0]
    edit["owner_id"] = OTHER
    assert client.post(begin, headers=headers, json=body).status_code == 409
    assert client.post(complete, headers=headers, json=finish).status_code == 404
    edit["owner_id"] = OWNER
    for changes in ({"title": "Changed"}, {"duration_ms": 3}, {"sha256": "b" * 64},
                    {"clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 200}]}):
        assert client.post(begin, headers=headers, json=body | changes).status_code == 409
    assert client.post(begin, headers=headers, json=body | {
        "edit_id": str(uuid4()), "clips": [{"asset_id": FOREIGN, "start_ms": 0, "end_ms": 200}],
    }).status_code == 404
    assert client.post(complete, headers=headers, json=finish).status_code == 409
    store.head.return_value = Blob(key, 99, etag, "video/mp4")
    assert client.post(begin, headers=headers, json=body).status_code == 409
    assert client.post(complete, headers=headers, json=finish).status_code == 409
    store.head.return_value = Blob(key, 100, etag, "text/plain", "a" * 64)
    assert client.post(begin, headers=headers, json=body).status_code == 409
    assert client.post(complete, headers=headers, json=finish).status_code == 409
    store.head.return_value = Blob(key, 100, etag, "video/mp4")
    assert client.post(complete, headers=headers, json=finish).status_code == 409

    quoted_etag = f'"{etag}"'
    store.head.return_value = Blob(key, 100, quoted_etag, "video/mp4", "a" * 64)
    retry = client.post(begin, headers=headers, json=body).json()
    assert retry == dict(edit_id=edit_id, status="draft", already_exists=True, etag=quoted_etag)
    assert client.post(complete, headers=headers, json=finish | {"etag": "1" * 32}).status_code == 409
    ready = client.post(complete, headers=headers, json=finish | {"etag": quoted_etag})
    assert ready.status_code == 200, ready.text
    assert ready.json()["status"] == "ready"
    assert ready.json()["output_storage_key"] == key
    assert ready.json()["duration_ms"] == 1200
    assert "output_url" not in ready.json()
    store.presign_get.assert_not_called()
    assert client.post(complete, headers=headers, json=finish).json() == ready.json()
    assert client.post(complete, headers=bearer(), json=finish).json()["output_url"] == store.presign_get.return_value
    assert client.post(begin, headers=headers, json=body).json() == retry | {"status": "ready"}
    assert client.get(f"edits/{edit_id}/url?download=1", headers=bearer()).status_code == 200
    store.presign_get.assert_called_with(key, expires_in=300, filename="render_external.mp4")
    assert len(tables["media_edits"]) == 1
    assert tables["media_jobs"] == []


def test_create_edit_rolls_back_if_job_insert_fails(setup, monkeypatch):
    client, db, tables, _, _ = setup
    execute = db.execute

    def fail_job_insert(query, params=()):
        if "INSERT INTO media_jobs" in str(query):
            raise RuntimeError("job insert failed")
        return execute(query, params)

    monkeypatch.setattr(db, "execute", fail_job_insert)
    with pytest.raises(RuntimeError, match="job insert failed"):
        client.post("edits", headers=bearer(), json={
            "title": "Cut", "clips": [{"asset_id": ASSET_A, "start_ms": 0, "end_ms": 1000}],
        })
    assert tables["media_edits"] == []
