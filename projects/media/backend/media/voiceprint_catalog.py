import json
from collections import defaultdict

from .indexing import invalidate_captions, refresh_transcript_index, request_note_job
from .voiceprints import MODEL_VERSION, build_speaker_profiles, score_cluster


def voice_label(utterance):
    return utterance.get("diarization_label") or "SPEAKER_00"


def sample_clusters(samples):
    clusters = defaultdict(list)
    for sample in samples:
        clusters[(str(sample["asset_id"]), sample["diarization_label"])].append(sample)
    return clusters


def _decode_embeddings(rows):
    return [{**row, "embedding": json.loads(row["embedding"])} for row in rows]


def confirmed_profiles(db, owner_id):
    rows = db.execute(
        """
        SELECT v.speaker_id, v.embedding::text AS embedding, v.quality, s.name
        FROM media_voice_samples v
        JOIN media_speakers s ON s.owner_id = v.owner_id AND s.id = v.speaker_id
        WHERE v.owner_id = %s AND v.model_version = %s AND v.is_confirmed
          AND NOT v.ignored AND v.quality >= 0.5
        ORDER BY v.created_at DESC, v.id
        """,
        (owner_id, MODEL_VERSION),
    ).fetchall()
    return build_speaker_profiles(_decode_embeddings(rows)), {str(row["speaker_id"]): row["name"] for row in rows}


def unknown_samples(db, owner_id, asset_id=None):
    rows = db.execute(
        """
        SELECT v.id, v.asset_id, v.diarization_label, v.start_ms, v.end_ms, v.quality,
               v.embedding::text AS embedding
        FROM media_voice_samples v
        WHERE v.owner_id = %s AND v.model_version = %s AND v.speaker_id IS NULL
          AND NOT v.ignored AND v.quality >= 0.5 AND (%s::uuid IS NULL OR v.asset_id = %s::uuid)
          AND EXISTS (
              SELECT 1 FROM media_utterances u
              WHERE u.owner_id = v.owner_id AND u.asset_id = v.asset_id
                AND coalesce(nullif(u.diarization_label, ''), 'SPEAKER_00') = v.diarization_label
                AND u.speaker_id IS NULL AND u.speaker_source <> 'manual' AND NOT u.is_background
                AND u.start_ms < v.end_ms AND u.end_ms > v.start_ms
          )
        ORDER BY v.id
        """,
        (owner_id, MODEL_VERSION, asset_id, asset_id),
    ).fetchall()
    return _decode_embeddings(rows)


def suggested_speaker(samples, profiles, names):
    match = score_cluster(samples, profiles)
    if match is None or match["decision"] == "none":
        return None
    speaker_id = match["speaker_id"]
    return {"id": speaker_id, "name": names[speaker_id], "confidence": match["score"]}


def apply_voice_assignment(db, owner_id, asset_id, label, speaker_id, source, confidence=None, operation_id=None):
    return db.execute(
        """
        UPDATE media_utterances
        SET speaker_id = %s, speaker_source = %s, speaker_confidence = %s, voice_operation_id = %s
        WHERE owner_id = %s AND asset_id = %s
          AND coalesce(nullif(diarization_label, ''), 'SPEAKER_00') = %s
          AND speaker_id IS NULL AND speaker_source <> 'manual' AND NOT is_background
          AND (%s::uuid IS NOT NULL OR NOT EXISTS (
              SELECT 1 FROM media_speaker_decisions d
              WHERE d.owner_id = media_utterances.owner_id AND d.asset_id = media_utterances.asset_id
                AND d.action = 'clear'
                AND 2 * greatest(0, least(d.end_ms, media_utterances.end_ms)
                    - greatest(d.start_ms, media_utterances.start_ms))
                    >= least(d.end_ms - d.start_ms, media_utterances.end_ms - media_utterances.start_ms)
          ))
        RETURNING id
        """,
        (speaker_id, source, confidence, operation_id, owner_id, asset_id, label, operation_id),
    ).fetchall()


def refresh_voice_assets(db, owner_id, asset_ids):
    asset_ids = sorted({str(asset_id) for asset_id in asset_ids})
    invalidate_captions(db, owner_id, asset_ids)
    for asset_id in asset_ids:
        refresh_transcript_index(db, owner_id, asset_id)
        request_note_job(db, owner_id, asset_id, "synthesize_clip")


def lock_voice_catalog(db, owner_id):
    db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 85))", (owner_id,))
