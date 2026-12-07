import json
from datetime import UTC, date, datetime
from unittest.mock import Mock, create_autospec
from uuid import uuid4

import httpx
import pytest

from worker.jobs import understand
from worker.jobs.keyframes import OpenAIVisionDescriber
from worker.jobs.source import MediaError
from worker.queue import Job, MediaQueue

VTT = """WEBVTT

00:00:02.000 --> 00:00:03.000 align:start
Maya: That is shrimp dumpling.

00:00:20.000 --> 00:00:22.000
Maya: What a long line!
"""


@pytest.mark.parametrize("complete", [True, False])
def test_keyframes_retry_only_missing_ids(tmp_path, complete):
    image = tmp_path / "frame.jpg"
    image.write_bytes(b"jpeg")
    requests = []

    def respond(request):
        body = json.loads(request.content)
        parts = body["messages"][0]["content"]
        requests.append([part["text"] for part in parts[1:] if part["type"] == "text"])
        frames = (
            [{"frame": 2, "description": "Steamer"}, {"frame": 0, "description": "Menu"},
             {"frame": "1", "description": "Invalid ID"}, {"frame": 42, "description": "Extra ID"}]
            if len(requests) == 1 else [{"frame": 1, "description": "Chopsticks"}] if complete else []
        )
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({"frames": frames})}}]})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        describe = OpenAIVisionDescriber("key", client=http).describe
        requested = [(100, image), (200, image), (300, image)]
        if complete:
            assert describe(requested) == [
                {"timestamp_ms": 100, "description": "Menu"},
                {"timestamp_ms": 200, "description": "Chopsticks"},
                {"timestamp_ms": 300, "description": "Steamer"},
            ]
        else:
            with pytest.raises(MediaError, match="omitted"):
                describe(requested)
    assert requests == [["Frame 0", "Frame 1", "Frame 2"], ["Frame 1"]]


def speech(start, end, text, *, language="en", **extra):
    return {"start_ms": start, "end_ms": end, "text": text, "language": language, **extra}


def test_visual_window_and_cached_english_pairing():
    moment = {"start_ms": 12_000, "end_ms": 16_000, "description": "A bamboo steamer"}
    utterances = [
        speech(300, 1999, "Outside before"),
        speech(2000, 3000, "呢個係蝦餃", language="yue", speaker="Maya", speaker_id="person"),
        speech(12_000, 13_000, "Crowd noise", is_background=True),
        speech(20_000, 22_000, "Đông quá!", language="vi", speaker="Maya", speaker_id="person"),
        speech(21_001, 22_000, "Outside after"),
    ]
    english = understand._parse_vtt_cues(VTT)
    assert english[0] == {"start_ms": 2000, "end_ms": 3000, "text": "Maya: That is shrimp dumpling."}
    result = understand.build_visual_search_document(
        moment, utterances, english, context="Maya lifts the lid", location_label="Harbor Cafe",
    )
    assert result["description"] == "Maya lifts the lid"
    assert result["metadata"] == {
        "visible": "A bamboo steamer", "context": "Maya lifts the lid",
        "heard_context": {"start_ms": 20_000, "text": "Đông quá!", "english_text": "What a long line!"},
    }
    assert set(result["search_document"].splitlines()) == {
        "A bamboo steamer", "Maya lifts the lid", "呢個係蝦餃", "That is shrimp dumpling.",
        "Đông quá!", "What a long line!", "Maya", "Harbor Cafe",
    }
    utterances.append(speech(12_000, 13_000, "Here it is."))
    updated = understand.build_visual_search_document(result, utterances, english)
    assert updated["description"] == "A bamboo steamer"
    assert updated["metadata"]["heard_context"]["text"] == "Here it is."
    assert "shrimp dumpling" not in updated["search_document"]


@pytest.fixture
def job():
    return Job(str(uuid4()), str(uuid4()), uuid4(), "synthesize_clip", 1, 3, "worker", "now")


@pytest.fixture
def providers(monkeypatch):
    chat = create_autospec(understand.UnderstandingClient, instance=True)
    embedder = Mock()
    monkeypatch.setattr(understand.UnderstandingClient, "from_env", lambda: chat)
    monkeypatch.setattr(understand, "configured_embedder", lambda: embedder)
    return chat, embedder


@pytest.mark.parametrize("configured", [True, False])
def test_clip_evidence_and_fused_documents(job, providers, monkeypatch, configured):
    chat, embedder = providers
    chat.synthesize_clip.return_value = {
        "title": "Dim sum", "summary": "Maya ordered dumplings.",
        "frame_contexts": [{"timestamp_ms": 6000, "context": "Shrimp dumplings in a bamboo basket"}],
    }
    if not configured:
        monkeypatch.setattr(understand.UnderstandingClient, "from_env", lambda: None)
    embedder.embed_batch.return_value = [[1], [2]]
    queue = create_autospec(MediaQueue, instance=True)
    queue.speech_utterances.return_value = [
        speech(2000, 3000, "呢個係蝦餃", language="yue", speaker="Maya", speaker_id="person"),
    ]
    queue.cached_caption_tracks.return_value = {"en": VTT}
    current = {"source_hash": "day-v1", "user_note": "Lunch stop"}
    adjacent = [{"day_date": date(2026, 8, 24), "auto_summary": "Arrived in town"}]
    past = [{"day_date": date(2026, 7, 10), "auto_summary": "Earlier visit"}]
    neighbors = [{"title": "Before lunch"}, {"transcript": "Going to the ferry"}]
    people = [{"name": "Maya", "aliases": ["Ma"], "relationship": "friend", "notes": "Lives near the ferry"}]
    queue.clip_note_inputs.return_value = {
        "note": {"user_note": "First basket of the day"},
        "moments": [
            {"id": 1, "source_kind": "transcript", "start_ms": 0, "end_ms": 3200,
             "description": "呢個係蝦餃", "metadata": {}},
            {"id": 2, "source_kind": "visual", "start_ms": 6000, "end_ms": 9000,
             "description": "Old synthesized display", "metadata": {"visible": "A bamboo basket"}},
        ],
        "current_day": current, "adjacent_days": adjacent, "past_days": past, "neighbors": neighbors,
        "people": people,
    }

    understand.synthesize_clip(queue, None, job, {
        "captured_at": "2026-08-25T18:00:00-07:00", "metadata": {"location_label": "Harbor Cafe"},
    }, None)

    _, day, note, moments = queue.save_clip_understanding.call_args.args
    assert day == date(2026, 8, 26)
    assert note["day_note_hash"] == "day-v1"
    assert "user_note" not in note
    assert moments[0]["description"] == "呢個係蝦餃"
    assert "That is shrimp dumpling." in moments[0]["search_document"]
    assert moments[1]["metadata"]["visible"] == "A bamboo basket"
    assert moments[1]["metadata"]["heard_context"]["english_text"] == "That is shrimp dumpling."
    embedder.embed_batch.assert_called_once_with([moment["search_document"] for moment in moments])
    if configured:
        evidence, = chat.synthesize_clip.call_args.args
        assert evidence["captured_at"] == datetime(2026, 8, 26, 1, tzinfo=UTC)
        assert [evidence[k] for k in ("current_day", "adjacent_days", "past_days", "neighbors", "people")] == [
            current, adjacent, past, neighbors, people,
        ]
        assert evidence["user_note"] == "First basket of the day"
        assert note["title"] == "Dim sum"
        assert "Maya ordered dumplings." in moments[0]["search_document"]
        assert moments[1]["description"] == "Shrimp dumplings in a bamboo basket"
    else:
        chat.synthesize_clip.assert_not_called()
        assert moments[1]["description"] == "A bamboo basket"


def test_day_rollup_refreshes_once_per_clip_and_manual_edit(job, providers):
    chat, embedder = providers
    chat.synthesize_day.return_value = {"auto_summary": "Maya visited the cafe, then took the ferry."}
    embedder.embed.return_value = [1]
    queue = create_autospec(MediaQueue, instance=True)
    day = date(2026, 7, 10)
    job.payload["day_date"] = day.isoformat()
    clips = [
        {"id": "early", "captured_at": "08:00", "title": "Cafe", "location_label": "Harbor Cafe",
         "people_ids": ["maya"], "day_note_hash": "", "day_user_note_hash": None},
        {"id": "late", "captured_at": "12:00", "title": "Ferry", "location_label": "Harbor",
         "people_ids": ["maya"], "day_note_hash": "previous", "day_user_note_hash": understand._hash("")},
    ]
    note = {"user_note": ""}
    adjacent = [{"day_date": date(2026, 7, 9), "source_hash": "yesterday"}]
    queue.day_note_inputs.return_value = {"clips": clips, "note": note, "adjacent_days": adjacent, "people": []}

    def persist(_job, _day, updated, _refresh):
        assert "user_note" not in updated
        note.update(updated)

    queue.save_day_understanding.side_effect = persist
    understand.refresh_day_note(queue, None, job, {}, None)
    assert queue.save_day_understanding.call_args.args[-1] == ["early"]
    evidence, = chat.synthesize_day.call_args.args
    assert [clip["id"] for clip in evidence["clips"]] == ["early", "late"]
    assert evidence["adjacent_days"] == adjacent
    assert note["locations"] == ["Harbor Cafe", "Harbor"]
    assert note["people_ids"] == ["maya"]

    clips[0].update(day_note_hash=note["source_hash"], day_user_note_hash=understand._hash(""), title="Dim sum at the cafe")
    understand.refresh_day_note(queue, None, job, {}, None)
    assert queue.save_day_understanding.call_args.args[-1] == []
    understand.refresh_day_note(queue, None, job, {}, None)
    assert queue.save_day_understanding.call_count == 2

    note["user_note"] = "First day of the trip"
    job.payload["user_note_updated"] = True
    understand.refresh_day_note(queue, None, job, {}, None)
    assert queue.save_day_understanding.call_args.args[-1] == ["early", "late"]
    assert note["user_note"] == "First day of the trip"
    assert "First day of the trip" in embedder.embed.call_args.args[0]
    for clip in clips:
        clip.update(day_note_hash=note["source_hash"], day_user_note_hash=understand._hash(note["user_note"]))
    clips[-1]["title"] = "Afternoon ferry"
    understand.refresh_day_note(queue, None, job, {}, None)
    assert queue.save_day_understanding.call_args.args[-1] == []


def test_understanding_provider_strips_fences_and_requests_json():
    def respond(request):
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer key"
        body = json.loads(request.content)
        assert body["response_format"] == {"type": "json_object"}
        assert json.loads(body["messages"][1]["content"]) == {"user_note": "Lunch"}
        return httpx.Response(200, json={
            "choices": [{"message": {"content": '```json\n{"auto_summary": "Maya stopped for lunch."}\n```'}}],
        })

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        chat = understand.UnderstandingClient("key", "https://api.example.test/v1", "model", client=http)
        assert chat.synthesize_day({"user_note": "Lunch"}) == {"auto_summary": "Maya stopped for lunch."}
