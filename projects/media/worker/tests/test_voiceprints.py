from uuid import uuid4

import numpy as np
import pytest

from backend.media.voiceprints import MODEL_VERSION
from backend.tests.fake_pg import FakePostgres
from worker.jobs import voiceprints
from worker.jobs.voiceprints import extract_voiceprints, match_voiceprints, select_windows
from worker.queue import Job, MediaQueue

OWNER, OTHER = (str(uuid4()) for _ in range(2))
REFERENCE, TARGET, MANUAL, MIXED, FOREIGN = (uuid4() for _ in range(5))
MOM, DAD = (str(uuid4()) for _ in range(2))
VOICE = [1.0] + [0.0] * 191
DIFFERENT = [0.0, 1.0] + [0.0] * 190


def line(start, end, label="A", background=False, **fields):
    return {
        "id": str(uuid4()), "start_ms": start, "end_ms": end, "diarization_label": label,
        "is_background": background, "speaker_source": "diarization", "speaker_id": None, **fields,
    }


def job(asset_id, kind="extract_voiceprints"):
    return Job("test", OWNER, asset_id, kind, 1, 3, "test-worker", "")


@pytest.fixture
def catalog(monkeypatch):
    monkeypatch.setenv("MEDIA_ENABLE_VOICEPRINTS", "1")
    db = FakePostgres()
    for asset_id in (REFERENCE, TARGET, MANUAL, MIXED, FOREIGN):
        db.tables["media_assets"].append({"id": str(asset_id), "owner_id": OTHER if asset_id == FOREIGN else OWNER})
    db.tables["media_speakers"].extend([
        {"owner_id": OWNER, "id": MOM, "name": "Mom"},
        {"owner_id": OWNER, "id": DAD, "name": "Dad"},
    ])
    return db, MediaQueue(db)


def add_line(db, asset_id, utterance):
    row = {**utterance, "owner_id": OTHER if asset_id == FOREIGN else OWNER, "asset_id": str(asset_id)}
    db.tables["media_utterances"].append(row)
    return row


def seed_sample(db, asset_id, **fields):
    row = {
        "id": str(uuid4()), "owner_id": OTHER if asset_id == FOREIGN else OWNER, "asset_id": str(asset_id),
        "diarization_label": "A", "start_ms": 0, "end_ms": 3000,
        "model_version": MODEL_VERSION, "embedding": VOICE, "speaker_id": None, "is_confirmed": False,
        "quality": 1.0, **fields,
    }
    db.tables["media_voice_samples"].append(row)
    return row


def test_selects_three_clean_windows_and_truncates_long_speech():
    assert select_windows([
        line(0, 1400), line(2000, 5000, background=True),
        line(6000, 11000), line(6500, 9000, label="B"),
        line(12000, 20000), line(21000, 23000), line(24000, 27000), line(28000, 32000),
    ]) == {"A": [(12000, 18000), (28000, 32000), (24000, 27000)]}


def test_extraction_enrolls_manual_profiles_auto_matches_and_flags_mixed(catalog, monkeypatch, tmp_path):
    db, queue = catalog
    add_line(db, REFERENCE, line(0, 3000, speaker_id=MOM, speaker_source="manual"))
    target = add_line(db, TARGET, line(0, 3000))
    add_line(db, MIXED, line(0, 3000))
    add_line(db, MIXED, line(4000, 7000))
    calls = []

    def decode(_store, key, _scratch, end_ms):
        calls.append((key, end_ms))
        return np.ones(end_ms * 16, dtype=np.float32)

    monkeypatch.setattr(voiceprints, "_decode_audio", decode)
    for asset_id, outputs in [(REFERENCE, [VOICE]), (TARGET, [VOICE]), (MIXED, [VOICE, DIFFERENT])]:
        vectors = iter(outputs)
        extract_voiceprints(queue, None, job(asset_id), {}, tmp_path,
                            extractor=lambda pcm: [2 * value for value in next(vectors)])
    assert len(calls) == 3
    enrolled, matched, *mixed = db.tables["media_voice_samples"]
    assert enrolled["speaker_id"] == MOM and enrolled["is_confirmed"]
    assert enrolled["embedding"] == VOICE
    assert target["speaker_id"] == MOM and target["speaker_source"] == "voice"
    assert target["speaker_confidence"] == pytest.approx(1)
    assert matched["speaker_id"] == MOM and not matched["is_confirmed"]
    assert len(mixed) == 2 and all(r["quality"] == 0.25 and not r["is_confirmed"] for r in mixed)
    assert {row["job_type"] for row in db.tables["media_jobs"] if row["asset_id"] == str(TARGET)} == {
        "index_transcript", "synthesize_clip",
    }


def test_cross_library_match_preserves_manual_lines_and_never_self_enrolls(catalog, tmp_path):
    db, queue = catalog
    seed_sample(db, REFERENCE, speaker_id=MOM, is_confirmed=True)
    target_sample = seed_sample(db, TARGET)
    seed_sample(db, MANUAL)
    foreign_sample = seed_sample(db, FOREIGN)
    target = add_line(db, TARGET, line(0, 3000))
    manual = add_line(db, MANUAL, line(0, 3000, speaker_source="manual", speaker_id=DAD))
    foreign = add_line(db, FOREIGN, line(0, 3000))
    match_voiceprints(queue, None, job(REFERENCE, "match_voiceprints"), {}, tmp_path)
    assert target["speaker_id"] == MOM and target_sample["speaker_id"] == MOM
    assert target["speaker_source"] == "voice" and not target_sample["is_confirmed"]
    assert manual["speaker_id"] == DAD and manual["speaker_source"] == "manual"
    assert foreign["speaker_id"] is None and foreign_sample["speaker_id"] is None


def test_reextraction_does_not_confirm_more_samples_for_inbox_operation(catalog, monkeypatch, tmp_path):
    db, queue = catalog
    add_line(db, MANUAL, line(0, 3000, speaker_source="manual", speaker_id=MOM, voice_operation_id=str(uuid4())))
    monkeypatch.setattr(voiceprints, "_decode_audio", lambda *_args: np.ones(48000, dtype=np.float32))
    extract_voiceprints(queue, None, job(MANUAL), {}, tmp_path, extractor=lambda _pcm: VOICE)
    [sample] = db.tables["media_voice_samples"]
    assert not sample["is_confirmed"]


def test_reextraction_enrolls_explicit_manual_assignment_over_a_previous_match(catalog, monkeypatch, tmp_path):
    db, queue = catalog
    add_line(db, TARGET, line(0, 3000, speaker_source="manual", speaker_id=DAD))
    sample = seed_sample(db, TARGET, speaker_id=MOM)
    monkeypatch.setattr(voiceprints, "_decode_audio", lambda *_args: np.ones(48000, dtype=np.float32))
    extract_voiceprints(queue, None, job(TARGET), {}, tmp_path, extractor=lambda _pcm: VOICE)
    assert db.tables["media_voice_samples"] == [sample]
    assert sample["speaker_id"] == DAD and sample["is_confirmed"]
