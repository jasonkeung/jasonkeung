from contextlib import contextmanager, nullcontext
from datetime import UTC, datetime
from io import BytesIO
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from PIL import Image

from backend.media.faceprints import cosine_similarity, match_face_to_people, normalize_embedding
from backend.media.storage import Blob
from worker.jobs import understand, visual_people
from worker.queue import Job, MediaQueue


def job_for(job_type="match_visual_people"):
    return Job(str(uuid4()), str(uuid4()), uuid4(), job_type, 1, 3, "worker", datetime.now(UTC))


def sample_image():
    image = BytesIO()
    Image.new("RGB", (20, 10)).save(image, "JPEG")
    return image.getvalue()


def store_with(data):
    store = Mock()
    store.head.return_value = None if data is None else Blob("test", len(data), "test")
    store.get_range.return_value = data
    return store


def test_face_match_requires_confidence_and_distinct_person_margin():
    face = [1, 0, 0]
    assert normalize_embedding([3, 0, 4]) == [0.6, 0, 0.8]
    assert cosine_similarity([1, 0, 0], [-4, 0, 0]) == -1
    assert match_face_to_people(face, {}) is None
    assert match_face_to_people(face, {"a": [[.41, .913, 0]]}) is None
    assert match_face_to_people(face, {"a": [[1, 0, 0]], "b": [[.96, .28, 0]]}) is None
    assert match_face_to_people(face, {"a": [[1, 0, 0]], "b": [[1, 0, 0]]}) is None
    assert match_face_to_people(face, {"a": [[1, 0, 0], [.99, .01, 0]], "b": [[.6, .8, 0]]}) == {
        "speaker_id": "a", "score": 1.0,
    }


@pytest.mark.parametrize(("data", "faces", "error"), [
    (sample_image(), [[1., 0.]], None),
    (sample_image(), [], "No face detected in portrait."),
    (sample_image(), [[1., 0.], [0., 1.]], "Multiple faces detected. Crop to one person and retry."),
    (None, [], "Portrait image is missing or unreadable."),
    (b"bad image", [], "Portrait image is missing or unreadable."),
])
def test_pending_portrait_is_processed_once_and_only_ready_enqueues(data, faces, error):
    portrait = {"id": uuid4(), "owner_id": uuid4(), "storage_key": "test"}
    queue = MediaQueue(Mock())
    connection = Mock()
    connection.execute.return_value.fetchone.return_value = {"id": portrait["id"]}

    @contextmanager
    def pending(skip_ids=()):
        yield connection, next(portraits)

    portraits = iter([portrait, None])
    queue.pending_portrait = pending
    queue._enqueue_visual_assets = Mock()
    recognizer = Mock()
    recognizer.detect_and_embed.return_value = faces
    assert visual_people.process_pending_portraits(queue, store_with(data), recognizer=recognizer) == 1
    _, parameters = connection.execute.call_args.args
    assert parameters[3] == error
    if error is None:
        assert parameters[:3] == ("ready", "[1.0,0.0]", "sface_yunet_v1")
        queue._enqueue_visual_assets.assert_called_once_with(connection, portrait["owner_id"])
    else:
        assert parameters[:3] == ("unusable", None, None)
        queue._enqueue_visual_assets.assert_not_called()


def test_match_chooses_best_score_for_same_frame_and_person():
    queue = Mock()
    job = job_for()
    queue.visual_portraits.return_value = ("revision", [
        {"speaker_id": "a", "embedding": [1, 0]}, {"speaker_id": "b", "embedding": [0, 1]},
    ])
    queue.visual_frames.return_value = [
        {"frame_ms": 1250, "frame_key": "first"},
        {"frame_ms": 1250, "frame_key": "duplicate"},
    ]
    recognizer = Mock()
    recognizer.detect_and_embed.side_effect = [[[.9, .1], [.2, .8]], [[1, 0]]]
    visual_people.match_visual_people(
        queue, store_with(sample_image()), job, {"media_type": "video"}, None, recognizer=recognizer,
    )
    queue.save_visual_people_suggestions.assert_called_once_with(job, "revision", [
        {"frame_ms": 1250, "speaker_id": "a", "score": 1.0},
        {"frame_ms": 1250, "speaker_id": "b", "score": pytest.approx(.9701425)},
    ])
    queue.reset_mock()
    queue.visual_portraits.return_value = ("empty", [])
    visual_people.match_visual_people(queue, Mock(), job, {"media_type": "image"}, None)
    queue.save_visual_people_suggestions.assert_called_once_with(job, "empty", [])
    queue.visual_frames.assert_not_called()


def test_save_suggestions_checks_revision_and_preserves_reviewed_rows():
    job = job_for()
    connection = Mock()
    queue = MediaQueue(connection)
    queue._conn = lambda: nullcontext(connection)
    connection.transaction.return_value = nullcontext()
    reviewed = [
        {"frame_ms": 0, "speaker_id": "a", "state": "confirmed", "score": .9},
        {"frame_ms": 1000, "speaker_id": "a", "state": "rejected", "score": .8},
    ]
    rows = [*reviewed, {"frame_ms": 2000, "speaker_id": "a", "state": "suggested", "score": .7}]
    suggestions = [{"frame_ms": frame, "speaker_id": "a", "score": .95} for frame in (0, 1000, 3000)]

    def execute(sql, params):
        if sql.lstrip().startswith("DELETE"):
            assert "state = 'suggested'" in sql
            rows[:] = [row for row in rows if row["state"] != "suggested"]
        if sql.lstrip().startswith("INSERT"):
            assert "DO NOTHING" in sql
            _, _, frame, speaker, score, _ = params
            if (frame, speaker) not in {(row["frame_ms"], row["speaker_id"]) for row in rows}:
                rows.append(dict(frame_ms=frame, speaker_id=speaker, state="suggested", score=score))
        return Mock()

    connection.execute.side_effect = execute
    with (
        patch.object(queue, "_visual_portraits", return_value=("new", [])),
        patch("worker.queue.request_note_job") as requeue,
    ):
        queue.save_visual_people_suggestions(job, "stale", suggestions)
        requeue.assert_called_once_with(connection, job.owner_id, job.asset_id, "match_visual_people")
        assert len(rows) == 3 and rows[-1]["frame_ms"] == 2000
        queue.save_visual_people_suggestions(job, "new", suggestions)
    assert rows == [*reviewed, {**suggestions[-1], "state": "suggested"}]


def test_note_evidence_and_photo_moment_distinguish_appearances_from_speech(monkeypatch):
    client = Mock()
    client.synthesize_clip.return_value = {"title": "At dinner", "summary": "Dinner at home", "frame_contexts": []}
    client.synthesize_day.return_value = {"auto_summary": "Dinner at home"}
    monkeypatch.setattr(understand.UnderstandingClient, "from_env", lambda: client)
    monkeypatch.setattr(understand, "configured_embedder", lambda: None)
    job = job_for("synthesize_clip")
    visible = {"speaker_id": "kai", "name": "Kai", "frame_ms": 0}
    speech = {"start_ms": 0, "end_ms": 900, "text": "Hi", "language": "en", "speaker": "Jo", "speaker_id": "jo"}
    queue = Mock()
    queue.clip_note_inputs.return_value = {
        "note": {"user_note": "By the window"}, "moments": [], "visible_people": [visible],
        "neighbors": [], "current_day": {}, "adjacent_days": [], "past_days": [], "people": [],
    }
    queue.cached_caption_tracks.return_value = {}
    queue.speech_utterances.return_value = [speech]
    asset = {"media_type": "image", "captured_at": job.claimed_at}
    understand.synthesize_clip(queue, None, job, asset, None)
    evidence, = client.synthesize_clip.call_args.args
    assert evidence["visible_people"] == [{"speaker_id": "kai", "name": "Kai"}]
    assert evidence["utterances"][0]["speaker_id"] == "jo"
    _, _, _, (moment,) = queue.save_clip_understanding.call_args.args
    assert (moment["start_ms"], moment["end_ms"], moment["source_kind"]) == (0, 1000, "visual")
    assert {"Visible: Kai", "Heard: Jo", "By the window"} <= set(moment["search_document"].splitlines())

    transcript = understand.build_transcript_search_document(
        {"start_ms": 0, "end_ms": 1000, "description": "Hello"}, [speech], [], note={}, visible_people=[visible],
    )
    assert transcript["search_document"].splitlines() == ["Hello", "Visible: Kai", "Heard: Jo"]

    queue.day_note_inputs.return_value = {
        "note": {}, "adjacent_days": [], "people": [],
        "clips": [{"id": job.asset_id, "visible_people": [visible], "speakers": ["Jo"], "people_ids": ["jo"]}],
    }
    understand.refresh_day_note(queue, None, job, asset, None)
    day_evidence, = client.synthesize_day.call_args.args
    assert day_evidence["clips"][0]["visible_people"] == [visible]
    assert day_evidence["clips"][0]["heard_people"] == ["Jo"]
    note = queue.save_day_understanding.call_args.args[2]
    assert note["visible_people_ids"] == ["kai"]
    assert note["people_ids"] == ["jo"]


def test_clip_save_clears_stale_embedding_when_new_document_has_no_vector():
    job = job_for("synthesize_clip")
    queue = MediaQueue(Mock())
    connection = Mock()
    queue._conn = lambda: nullcontext(connection)
    connection.transaction.return_value = nullcontext()
    note = dict(title="", auto_summary="", context_json={}, context_hash="", day_note_hash="")
    moment = dict(id=uuid4(), description="Frame", search_document="Frame\nVisible: Jo", metadata={}, embedding="[1]")
    with patch("worker.queue.day_asset_anchor", return_value=None):
        queue.save_clip_understanding(job, job.claimed_at.date(), note, [moment])
    sql, params = connection.execute.call_args.args
    assert "WHEN search_document IS DISTINCT FROM %s THEN %s::vector" in " ".join(sql.split())
    assert params[3:6] == (moment["search_document"], None, None)
