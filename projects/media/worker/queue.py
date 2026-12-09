import hashlib
import json
import os
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from psycopg import Connection
from psycopg.sql import SQL, Identifier
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from worker.jobs.geocode import reverse_geocode

from backend.media.captions import cached_track_stale
from backend.media.faceprints import FACE_MODEL_VERSION
from backend.media.indexing import (
    RESET_JOB,
    day_asset_anchor,
    enqueue_asset_job,
    invalidate_captions,
    lock_asset_for_transcript,
    lock_portrait_catalog,
    refresh_transcript_index,
    request_note_job,
    speaker_decision_matches,
    speaker_decisions,
)

from backend.media.voiceprint_catalog import (
    apply_voice_assignment,
    confirmed_profiles,
    lock_voice_catalog,
    refresh_voice_assets,
    sample_clusters,
    unknown_samples,
    voice_label,
)
from backend.media.voiceprints import MODEL_VERSION, score_cluster

ASSET_UTTERANCES_WITH_SPEAKERS = """
    SELECT u.id, u.start_ms, u.end_ms, u.language, u.text, u.words, u.speaker_id, u.diarization_label,
           COALESCE(s.name, u.diarization_label) AS speaker
    FROM media_utterances u
    LEFT JOIN media_speakers s ON s.owner_id = u.owner_id AND s.id = u.speaker_id
    WHERE u.owner_id = %s AND u.asset_id = %s AND NOT u.is_background
    ORDER BY u.start_ms, u.end_ms, u.id
"""


NOTE_TIME = "coalesce(a.captured_at, a.created_at)"
CLIP_NOTE_FIELDS = f"""
    a.id, a.filename, {NOTE_TIME} AS captured_at, a.metadata->>'location_label' AS location_label,
    n.title, n.auto_summary, n.user_note, speech.transcript,
    coalesce(speech.people_ids, '{{}}') AS people_ids, coalesce(speech.speakers, '{{}}') AS speakers,
    coalesce(vision.visible_people, '[]'::jsonb) AS visible_people
"""
CLIP_NOTE_JOINS = """
    LEFT JOIN media_asset_notes n ON n.owner_id = a.owner_id AND n.asset_id = a.id
    LEFT JOIN LATERAL (
        SELECT
            (SELECT left(string_agg(first.text, ' ' ORDER BY first.start_ms, first.id), 400)
             FROM (
                 SELECT u.id, u.start_ms, u.text FROM media_utterances u
                 WHERE u.owner_id = a.owner_id AND u.asset_id = a.id AND NOT u.is_background
                 ORDER BY u.start_ms, u.id LIMIT 4
             ) first) AS transcript,
            array_agg(DISTINCT s.id ORDER BY s.id) AS people_ids,
            array_agg(DISTINCT s.name ORDER BY s.name) AS speakers
        FROM media_utterances u
        JOIN media_speakers s ON s.owner_id = u.owner_id AND s.id = u.speaker_id
        WHERE u.owner_id = a.owner_id AND u.asset_id = a.id AND NOT u.is_background
    ) speech ON true
    LEFT JOIN LATERAL (
        SELECT jsonb_agg(
            jsonb_build_object('speaker_id', s.id, 'name', s.name, 'frame_ms', vp.frame_ms)
            ORDER BY vp.frame_ms, s.name, s.id
        ) AS visible_people
        FROM media_visual_people vp
        JOIN media_speakers s ON s.owner_id = vp.owner_id AND s.id = vp.speaker_id
        WHERE vp.owner_id = a.owner_id AND vp.asset_id = a.id AND vp.state = 'confirmed'
    ) vision ON true
"""


def _as_uuid(value: Any) -> UUID | None:
    if value is None:
        return None
    return value if isinstance(value, UUID) else UUID(str(value))


def _vector_literal(vector: list[float] | None) -> str | None:
    if vector is None:
        return None
    return "[" + ",".join(str(float(v)) for v in vector) + "]"


def _adapt_value(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return Jsonb(value)
    return value


@dataclass(frozen=True)
class Job:
    id: str
    owner_id: str
    asset_id: UUID | None
    job_type: str
    attempts: int
    max_attempts: int
    worker_id: str
    claimed_at: datetime | str
    edit_id: UUID | None = None
    payload: dict = field(default_factory=dict)

    @classmethod
    def from_row(cls, row: dict) -> "Job":
        return cls(
            str(row["id"]),
            str(row["owner_id"]),
            _as_uuid(row.get("asset_id")),
            row["job_type"],
            row["attempts"],
            row["max_attempts"],
            row["worker_id"],
            row["claimed_at"],
            edit_id=_as_uuid(row.get("edit_id")),
            payload=row.get("payload") or {},
        )


class MediaQueue:
    def __init__(self, db: ConnectionPool | Connection):
        self.db = db

    @contextmanager
    def _conn(self):
        checkout = getattr(self.db, "connection", None)
        if callable(checkout):
            with checkout() as conn:
                yield conn
        else:
            yield self.db

    def claim(self, worker_id: str, job_types: list[str]) -> Job | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM public.claim_next_media_job(%s, %s::text[])",
                (worker_id, job_types),
            ).fetchone()
        return Job.from_row(row) if row else None

    def asset(self, job: Job) -> dict | None:
        if job.asset_id is None:
            return None
        return self.asset_by_id(job.owner_id, job.asset_id)

    def asset_by_id(self, owner_id: str, asset_id: UUID) -> dict | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM media_assets WHERE id = %s AND owner_id = %s LIMIT 1",
                (str(asset_id), owner_id),
            ).fetchone()
        return dict(row) if row else None

    def derivative(self, owner_id: str, asset_id: UUID, kind: str) -> dict | None:
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT *
                FROM media_derivatives
                WHERE owner_id = %s AND asset_id = %s AND kind = %s
                LIMIT 1
                """,
                (owner_id, str(asset_id), kind),
            ).fetchone()
        return dict(row) if row else None

    def ready_derivatives(self, owner_id: UUID, kind: str) -> dict[UUID, str]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT asset_id, storage_key
                FROM media_derivatives
                WHERE owner_id = %s AND kind = %s AND status = 'ready'
                """,
                (str(owner_id), kind),
            ).fetchall()
        result: dict[UUID, str] = {}
        for row in rows:
            asset_id = _as_uuid(row.get("asset_id"))
            storage_key = row.get("storage_key")
            if asset_id and storage_key:
                result[asset_id] = storage_key
        return result

    def ready_derivative_ids(self, owner_id: UUID, kind: str) -> set[UUID]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT asset_id
                FROM media_derivatives
                WHERE owner_id = %s AND kind = %s AND status = 'ready'
                """,
                (str(owner_id), kind),
            ).fetchall()
        return {
            asset_id
            for row in rows
            if (asset_id := _as_uuid(row.get("asset_id"))) is not None
        }

    def video_asset_ids(self, owner_id: UUID) -> set[UUID]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT id
                FROM media_assets
                WHERE owner_id = %s AND media_type = 'video'
                """,
                (str(owner_id),),
            ).fetchall()
        return {
            asset_id
            for row in rows
            if (asset_id := _as_uuid(row.get("id"))) is not None
        }

    def library_stats(self, owner_id: UUID) -> dict:
        with self._conn() as conn:
            assets = conn.execute(
                "SELECT media_type, count(*) AS total FROM media_assets WHERE owner_id = %s GROUP BY media_type",
                (str(owner_id),),
            ).fetchall()
            derivatives = conn.execute(
                """
                SELECT kind, count(*) AS total FROM media_derivatives
                WHERE owner_id = %s AND status = 'ready' AND kind IN ('proxy', 'audio')
                GROUP BY kind
                """,
                (str(owner_id),),
            ).fetchall()
            utterances = conn.execute(
                """
                SELECT count(DISTINCT asset_id) AS assets_with_utterances, count(*) AS utterances_total
                FROM media_utterances WHERE owner_id = %s
                """,
                (str(owner_id),),
            ).fetchone()
            moments = conn.execute(
                """
                SELECT source_kind, count(*) AS total, count(embedding) AS embedded
                FROM media_moments WHERE owner_id = %s GROUP BY source_kind
                """,
                (str(owner_id),),
            ).fetchall()
            jobs = conn.execute(
                """
                SELECT job_type, status, count(*) AS total
                FROM media_jobs WHERE owner_id = %s GROUP BY job_type, status
                """,
                (str(owner_id),),
            ).fetchall()
        ready = {row["kind"]: row["total"] for row in derivatives}
        by_type = {}
        for row in jobs:
            by_type.setdefault(row["job_type"], {})[row["status"]] = row["total"]
        return {
            "assets_by_type": {row["media_type"]: row["total"] for row in assets},
            "ready_proxies": ready.get("proxy", 0),
            "ready_audio": ready.get("audio", 0),
            **utterances,
            "moments_by_source": {
                row["source_kind"]: {"total": row["total"], "embedded": row["embedded"]} for row in moments
            },
            "jobs_by_type_status": by_type,
        }

    def assets_missing_job(self, owner_id: UUID, kind: str, job_type: str) -> list[UUID]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT a.id
                FROM media_assets a JOIN media_derivatives d ON d.owner_id = a.owner_id AND d.asset_id = a.id
                WHERE a.owner_id = %s AND a.media_type = 'video' AND d.kind = %s AND d.status = 'ready'
                  AND NOT EXISTS (
                      SELECT 1 FROM media_jobs j
                      WHERE j.owner_id = a.owner_id AND j.asset_id = a.id AND j.job_type = %s
                  )
                ORDER BY a.id
                """,
                (str(owner_id), kind, job_type),
            ).fetchall()
        return [row["id"] for row in rows]

    def enqueue_missing_voiceprints(self, owner_id: UUID) -> int:
        with self._conn() as conn:
            return len(conn.execute(
                """
                INSERT INTO media_jobs (owner_id, asset_id, job_type)
                SELECT d.owner_id, d.asset_id, 'extract_voiceprints'
                FROM media_derivatives d
                WHERE d.owner_id = %s AND d.kind = 'audio' AND d.status = 'ready'
                  AND EXISTS (
                      SELECT 1 FROM media_utterances u
                      WHERE u.owner_id = d.owner_id AND u.asset_id = d.asset_id AND NOT u.is_background
                  )
                ON CONFLICT (owner_id, asset_id, job_type) WHERE asset_id IS NOT NULL DO NOTHING
                RETURNING id
                """,
                (str(owner_id),),
            ).fetchall())

    def assets_missing_transcript_index(self, owner_id: UUID, *, require_embeddings: bool) -> list[UUID]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT DISTINCT u.asset_id
                FROM media_utterances u WHERE u.owner_id = %s AND NOT u.is_background
                  AND (NOT EXISTS (
                      SELECT 1 FROM media_moments m WHERE m.owner_id = u.owner_id
                        AND m.asset_id = u.asset_id AND m.source_kind = 'transcript'
                  ) OR (%s AND EXISTS (
                      SELECT 1 FROM media_moments m WHERE m.owner_id = u.owner_id
                        AND m.asset_id = u.asset_id AND m.source_kind = 'transcript' AND m.embedding IS NULL
                  )))
                ORDER BY u.asset_id
                """,
                (str(owner_id), require_embeddings),
            ).fetchall()
        return [row["asset_id"] for row in rows]

    def assets_missing_word_timestamps(self, owner_id: UUID) -> list[UUID]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT DISTINCT u.asset_id
                FROM media_utterances u
                JOIN media_derivatives d
                  ON d.owner_id = u.owner_id AND d.asset_id = u.asset_id
                 AND d.kind = 'audio' AND d.status = 'ready'
                WHERE u.owner_id = %s
                  AND NOT EXISTS (
                      SELECT 1 FROM media_utterances w
                      WHERE w.owner_id = u.owner_id
                        AND w.asset_id = u.asset_id
                        AND jsonb_array_length(w.words) > 0
                  )
                ORDER BY u.asset_id
                """,
                (str(owner_id),),
            ).fetchall()
        return [row["asset_id"] for row in rows]

    def retry_failed_indexing_jobs(self, owner_id: UUID) -> int:
        with self._conn() as conn:
            result = conn.execute(
                f"""
                UPDATE media_jobs SET {RESET_JOB}
                WHERE owner_id = %s AND status = 'failed'
                  AND (
                      job_type IN ('describe_keyframes', 'index_transcript')
                      OR (
                          job_type = 'transcribe'
                          AND NOT EXISTS (
                              SELECT 1 FROM media_utterances u
                              WHERE u.owner_id = media_jobs.owner_id AND u.asset_id = media_jobs.asset_id
                          )
                      )
                  )
                """,
                (str(owner_id),),
            )
        return result.rowcount

    def edit(self, job: Job) -> dict | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM media_edits WHERE id = %s AND owner_id = %s LIMIT 1",
                (str(job.edit_id), job.owner_id),
            ).fetchone()
        return dict(row) if row else None

    def update_edit(self, job: Job, values: dict) -> None:
        if not values:
            return
        assignments = SQL(", ").join(
            SQL("{} = %s").format(Identifier(column)) for column in values
        )
        query = SQL(
            "UPDATE media_edits SET {}, updated_at = now() WHERE id = %s AND owner_id = %s"
        ).format(assignments)
        params = [
            *(_adapt_value(v) for v in values.values()),
            str(job.edit_id),
            job.owner_id,
        ]
        with self._conn() as conn:
            conn.execute(query, params)

    def enqueue_asset_job(
        self,
        job: Job,
        job_type: str,
        payload: dict | None = None,
        *,
        requeue: bool = False,
        requeue_failed: bool = True,
    ) -> None:
        with self._conn() as conn:
            if job_type in {"extract_voiceprints", "match_visual_people"} and requeue:
                with conn.transaction():
                    request_note_job(conn, job.owner_id, job.asset_id, job_type, payload)
                return
            enqueue_asset_job(
                conn,
                job.owner_id,
                job.asset_id,
                job_type,
                payload,
                requeue=requeue,
                requeue_failed=requeue_failed,
            )

    @contextmanager
    def pending_portrait(self, skip_ids=()):
        with self._conn() as conn, conn.transaction():
            acquired = conn.execute("SELECT pg_try_advisory_xact_lock(73241894) AS acquired").fetchone()
            if not acquired["acquired"]:
                portrait = None
            elif skip_ids:
                portrait = conn.execute(
                    """
                    SELECT id, owner_id, speaker_id, storage_key FROM media_person_portraits
                    WHERE status = 'pending' AND NOT (id = ANY(%s::uuid[]))
                    ORDER BY updated_at, id LIMIT 1
                    """,
                    ([str(pid) for pid in skip_ids],),
                ).fetchone()
            else:
                portrait = conn.execute(
                    """
                    SELECT id, owner_id, speaker_id, storage_key FROM media_person_portraits
                    WHERE status = 'pending' ORDER BY updated_at, id LIMIT 1
                    """
                ).fetchone()
            yield conn, portrait

    def defer_portrait(self, conn, portrait) -> None:
        conn.execute(
            """
            UPDATE media_person_portraits SET updated_at = clock_timestamp()
            WHERE owner_id = %s AND id = %s AND status = 'pending'
            """,
            (portrait["owner_id"], portrait["id"]),
        )

    def finish_portrait(self, conn, portrait, embedding, error) -> bool:
        owner_id = portrait["owner_id"]
        lock_portrait_catalog(conn, owner_id)
        row = conn.execute(
            """
            UPDATE media_person_portraits
            SET status = %s, embedding = %s::vector, model_version = %s, error = %s, updated_at = now()
            WHERE owner_id = %s AND id = %s AND status = 'pending' RETURNING id
            """,
            ("ready" if embedding is not None else "unusable", _vector_literal(embedding),
             FACE_MODEL_VERSION if embedding is not None else None, error, owner_id, portrait["id"]),
        ).fetchone()
        if row and embedding is not None:
            self._enqueue_visual_assets(conn, owner_id)
        return row is not None

    @staticmethod
    def _enqueue_visual_assets(conn, owner_id):
        rows = conn.execute(
            """
            SELECT a.id FROM media_assets a
            WHERE a.owner_id = %s AND EXISTS (
                SELECT 1 FROM media_person_portraits p
                WHERE p.owner_id = a.owner_id AND p.status = 'ready' AND p.model_version = %s
            ) AND (
                (a.media_type = 'image' AND EXISTS (
                    SELECT 1 FROM media_derivatives d
                    WHERE d.owner_id = a.owner_id AND d.asset_id = a.id
                      AND d.kind = 'thumbnail' AND d.status = 'ready'
                )) OR (a.media_type = 'video' AND EXISTS (
                    SELECT 1 FROM media_moments m
                    WHERE m.owner_id = a.owner_id AND m.asset_id = a.id
                      AND m.source_kind = 'visual' AND m.metadata->>'frame_key' IS NOT NULL
                ))
            ) ORDER BY a.id
            """,
            (owner_id, FACE_MODEL_VERSION),
        ).fetchall()
        for row in rows:
            request_note_job(conn, owner_id, row["id"], "match_visual_people")
        return len(rows)

    def enqueue_visual_assets(self, owner_id):
        with self._conn() as conn, conn.transaction():
            return self._enqueue_visual_assets(conn, owner_id)

    @staticmethod
    def _visual_portraits(conn, owner_id):
        rows = conn.execute(
            """
            SELECT id, speaker_id, embedding::text AS embedding
            FROM media_person_portraits WHERE owner_id = %s AND status = 'ready'
              AND model_version = %s AND embedding IS NOT NULL
            ORDER BY id
            """,
            (owner_id, FACE_MODEL_VERSION),
        ).fetchall()
        revision = hashlib.sha256(json.dumps(rows, default=str).encode()).hexdigest()
        return revision, [{**row, "embedding": json.loads(row["embedding"])} for row in rows]

    def visual_portraits(self, owner_id):
        with self._conn() as conn:
            return self._visual_portraits(conn, owner_id)

    def visual_frames(self, job, media_type):
        if media_type == "image":
            thumbnail = self.derivative(job.owner_id, job.asset_id, "thumbnail")
            return [{"frame_ms": 0, "frame_key": thumbnail["storage_key"]}] if thumbnail and thumbnail["status"] == "ready" else []
        if media_type != "video":
            return []
        with self._conn() as conn:
            return conn.execute(
                """
                SELECT start_ms AS frame_ms, metadata->>'frame_key' AS frame_key
                FROM media_moments WHERE owner_id = %s AND asset_id = %s
                  AND source_kind = 'visual' AND metadata->>'frame_key' IS NOT NULL
                ORDER BY start_ms, id
                """,
                (job.owner_id, job.asset_id),
            ).fetchall()

    def save_visual_people_suggestions(self, job, portrait_revision, suggestions):
        with self._conn() as conn, conn.transaction():
            lock_portrait_catalog(conn, job.owner_id)
            revision, _ = self._visual_portraits(conn, job.owner_id)
            if revision != portrait_revision:
                request_note_job(conn, job.owner_id, job.asset_id, "match_visual_people")
                return
            if not lock_asset_for_transcript(conn, job.owner_id, job.asset_id):
                return
            conn.execute(
                """
                DELETE FROM media_visual_people
                WHERE owner_id = %s AND asset_id = %s AND state = 'suggested'
                """,
                (job.owner_id, job.asset_id),
            )
            for suggestion in suggestions:
                conn.execute(
                    """
                    INSERT INTO media_visual_people (owner_id, asset_id, frame_ms, speaker_id, state, score, model_version)
                    VALUES (%s, %s, %s, %s, 'suggested', %s, %s)
                    ON CONFLICT (owner_id, asset_id, frame_ms, speaker_id) DO NOTHING
                    """,
                    (job.owner_id, job.asset_id, suggestion["frame_ms"], suggestion["speaker_id"],
                     suggestion["score"], FACE_MODEL_VERSION),
                )

    def request_clip_understanding(self, job: Job) -> None:
        if os.getenv("MEDIA_ENABLE_UNDERSTAND", "1") != "0":
            with self._conn() as conn, conn.transaction():
                request_note_job(conn, job.owner_id, job.asset_id, "synthesize_clip")

    def enqueue_missing_notes(self, owner_id: UUID) -> int:
        with self._conn() as conn, conn.transaction():
            rows = conn.execute(
                """
                SELECT a.id FROM media_assets a
                LEFT JOIN media_asset_notes n ON n.owner_id = a.owner_id AND n.asset_id = a.id
                WHERE a.owner_id = %s AND (n.asset_id IS NULL OR EXISTS (
                    SELECT 1 FROM media_moments m
                    WHERE m.owner_id = a.owner_id AND m.asset_id = a.id
                      AND m.source_kind IN ('transcript', 'visual') AND m.search_document IS NULL
                ))
                ORDER BY a.id
                """,
                (str(owner_id),),
            ).fetchall()
            for row in rows:
                request_note_job(conn, owner_id, row["id"], "synthesize_clip")
        return len(rows)

    def clip_note_inputs(self, job: Job, instant: datetime, day) -> dict:
        key = (job.owner_id, job.asset_id)
        midnight = datetime.combine(day, datetime.min.time(), UTC)
        early = max(midnight, instant - timedelta(minutes=45))
        late = min(midnight + timedelta(days=1, microseconds=-1), instant + timedelta(minutes=45))
        with self._conn() as conn:
            notes = conn.execute(
                "SELECT * FROM media_asset_notes WHERE owner_id = %s AND asset_id = %s", key,
            ).fetchone() or {}
            moments = conn.execute(
                """
                SELECT id, start_ms, end_ms, source_kind, description, metadata, search_document,
                       embedding::text AS embedding
                FROM media_moments WHERE owner_id = %s AND asset_id = %s
                  AND source_kind IN ('transcript', 'visual')
                ORDER BY source_kind, start_ms, end_ms, id
                """,
                key,
            ).fetchall()
            visible_people = conn.execute(
                """
                SELECT vp.frame_ms, vp.speaker_id, s.name FROM media_visual_people vp
                JOIN media_speakers s ON s.owner_id = vp.owner_id AND s.id = vp.speaker_id
                WHERE vp.owner_id = %s AND vp.asset_id = %s AND vp.state = 'confirmed'
                ORDER BY vp.frame_ms, s.name, s.id
                """, key,
            ).fetchall()
            neighbors = conn.execute(
                f"""
                WITH nearby AS (
                    (SELECT a.* FROM media_assets a
                     WHERE a.owner_id = %s AND {NOTE_TIME} >= %s AND ({NOTE_TIME}, a.id) < (%s, %s)
                     ORDER BY {NOTE_TIME} DESC, a.id DESC LIMIT 2)
                    UNION ALL
                    (SELECT a.* FROM media_assets a
                     WHERE a.owner_id = %s AND {NOTE_TIME} <= %s AND ({NOTE_TIME}, a.id) > (%s, %s)
                     ORDER BY {NOTE_TIME}, a.id LIMIT 2)
                )
                SELECT {CLIP_NOTE_FIELDS} FROM nearby a {CLIP_NOTE_JOINS}
                ORDER BY {NOTE_TIME}, a.id
                """,
                (job.owner_id, early, instant, job.asset_id, job.owner_id, late, instant, job.asset_id),
            ).fetchall()
            adjacent = self._day_notes_near(conn, job.owner_id, day)
            seed = next((moment["embedding"] for moment in moments if moment["embedding"]), None)
            past = conn.execute(
                """
                SELECT day_date, locations, people_ids, visible_people_ids, auto_summary, user_note, source_hash
                FROM media_day_notes WHERE owner_id = %s AND day_date < %s::date - 3 AND embedding IS NOT NULL
                ORDER BY embedding <=> %s::vector, day_date DESC
                LIMIT 2
                """,
                (job.owner_id, day, seed),
            ).fetchall() if seed else []
            return {
                "note": notes, "moments": moments, "neighbors": neighbors, "visible_people": visible_people,
                "current_day": next((row for row in adjacent if row["day_date"] == day), {}),
                "adjacent_days": [row for row in adjacent if row["day_date"] != day],
                "past_days": past, "people": self._people_directory(conn, job.owner_id),
            }

    def day_note_inputs(self, owner_id: str, day) -> dict:
        with self._conn() as conn:
            notes = self._day_notes_near(conn, owner_id, day)
            clips = conn.execute(
                f"""
                SELECT {CLIP_NOTE_FIELDS}, n.day_note_hash,
                       n.context_json->>'day_user_note_hash' AS day_user_note_hash
                FROM media_assets a {CLIP_NOTE_JOINS}
                WHERE a.owner_id = %s
                  AND {NOTE_TIME} >= (%s::date::timestamp AT TIME ZONE 'UTC')
                  AND {NOTE_TIME} < ((%s::date + 1)::timestamp AT TIME ZONE 'UTC')
                ORDER BY {NOTE_TIME}, a.id
                """,
                (owner_id, day, day),
            ).fetchall()
            return {
                "note": next((row for row in notes if row["day_date"] == day), {}),
                "adjacent_days": [row for row in notes if row["day_date"] != day],
                "clips": clips, "people": self._people_directory(conn, owner_id),
            }

    @staticmethod
    def _day_notes_near(conn, owner_id, day):
        return conn.execute(
            """
            SELECT day_date, locations, people_ids, visible_people_ids, auto_summary, user_note, source_hash
            FROM media_day_notes WHERE owner_id = %s AND day_date BETWEEN %s::date - 3 AND %s::date + 3
            ORDER BY day_date
            """,
            (owner_id, day, day),
        ).fetchall()

    @staticmethod
    def _people_directory(conn, owner_id):
        return conn.execute(
            """
            SELECT id, name, aliases, relationship, notes
            FROM media_speakers WHERE owner_id = %s ORDER BY name, id
            """,
            (owner_id,),
        ).fetchall()

    def save_clip_understanding(self, job: Job, day, note: dict, moments: list[dict]) -> None:
        with self._conn() as conn, conn.transaction():
            conn.execute(
                """
                INSERT INTO media_asset_notes (
                    owner_id, asset_id, title, auto_summary, context_json, context_hash, day_note_hash
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (owner_id, asset_id) DO UPDATE SET
                    title = EXCLUDED.title, auto_summary = EXCLUDED.auto_summary,
                    context_json = EXCLUDED.context_json, context_hash = EXCLUDED.context_hash,
                    day_note_hash = EXCLUDED.day_note_hash, updated_at = now()
                """,
                (job.owner_id, job.asset_id, note["title"], note["auto_summary"],
                 Jsonb(note["context_json"]), note["context_hash"], note["day_note_hash"]),
            )
            for moment in moments:
                vector = _vector_literal(moment.get("new_embedding"))
                if moment.get("id") is None:
                    if lock_asset_for_transcript(conn, job.owner_id, job.asset_id):
                        conn.execute(
                            """
                            INSERT INTO media_moments (
                                owner_id, asset_id, source_kind, start_ms, end_ms, description,
                                search_document, metadata, embedding
                            )
                            SELECT %s, %s, 'visual', 0, 1000, %s, %s, %s, %s::vector
                            WHERE NOT EXISTS (
                                SELECT 1 FROM media_moments WHERE owner_id = %s AND asset_id = %s
                                  AND source_kind = 'visual'
                            )
                            """,
                            (job.owner_id, job.asset_id, moment["description"], moment["search_document"],
                             Jsonb(moment["metadata"]), vector, job.owner_id, job.asset_id),
                        )
                    continue
                conn.execute(
                    """
                    UPDATE media_moments
                    SET description = %s, search_document = %s, metadata = %s,
                        embedding = CASE WHEN search_document IS DISTINCT FROM %s
                            THEN %s::vector ELSE coalesce(%s::vector, embedding) END
                    WHERE owner_id = %s AND asset_id = %s AND id = %s
                    """,
                    (moment["description"], moment["search_document"], Jsonb(moment["metadata"]),
                     moment["search_document"], vector, vector, job.owner_id, job.asset_id, moment["id"]),
                )
            anchor = day_asset_anchor(conn, job.owner_id, day)
            if anchor:
                request_note_job(conn, job.owner_id, anchor["id"], "refresh_day_note", {"day_date": day.isoformat()})

    def save_day_understanding(self, job: Job, day, note: dict, clips_to_refresh: list) -> None:
        with self._conn() as conn, conn.transaction():
            conn.execute(
                """
                INSERT INTO media_day_notes (
                    owner_id, day_date, locations, people_ids, visible_people_ids, auto_summary, embedding, source_hash
                )
                VALUES (%s, %s, %s, %s::uuid[], %s::uuid[], %s, %s::vector, %s)
                ON CONFLICT (owner_id, day_date) DO UPDATE SET
                    locations = EXCLUDED.locations, people_ids = EXCLUDED.people_ids,
                    visible_people_ids = EXCLUDED.visible_people_ids,
                    auto_summary = EXCLUDED.auto_summary, embedding = EXCLUDED.embedding,
                    source_hash = EXCLUDED.source_hash, updated_at = now()
                """,
                (job.owner_id, day, note["locations"], note["people_ids"], note["visible_people_ids"], note["auto_summary"],
                 _vector_literal(note["embedding"]), note["source_hash"]),
            )
            for asset_id in clips_to_refresh:
                request_note_job(conn, job.owner_id, asset_id, "synthesize_clip")

    def speech_utterances(self, job: Job) -> list[dict]:
        return self.asset_utterances_with_speakers(job.owner_id, job.asset_id)

    def asset_utterances_with_speakers(self, owner_id: str, asset_id: UUID) -> list[dict]:
        with self._conn() as conn:
            return conn.execute(ASSET_UTTERANCES_WITH_SPEAKERS, (owner_id, str(asset_id))).fetchall()

    def cached_caption_tracks(self, owner_id: str, asset_id: UUID) -> dict[str, str]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT language, content
                FROM media_caption_tracks
                WHERE owner_id = %s AND asset_id = %s AND format = 'vtt' AND NOT include_background
                """,
                (owner_id, str(asset_id)),
            ).fetchall()
        return {row["language"]: row["content"] for row in rows}

    def upsert_caption_track(
        self, owner_id: str, asset_id: UUID, language: str, content: str,
        format: str = "vtt", include_background: bool = False,
        *, expected_utterances: list[dict] | None = None,
    ) -> bool:
        asset_key = (owner_id, str(asset_id))
        with self._conn() as conn, conn.transaction():
            if expected_utterances is not None:
                # Lock speakers before utterances, matching the order of speaker deletion.
                conn.execute(
                    """
                    SELECT s.id
                    FROM media_speakers s
                    WHERE s.owner_id = %s AND EXISTS (
                        SELECT 1 FROM media_utterances u
                        WHERE u.owner_id = s.owner_id AND u.asset_id = %s AND u.speaker_id = s.id
                    )
                    ORDER BY s.id
                    FOR SHARE OF s
                    """,
                    asset_key,
                )
                conn.execute(
                    """
                    SELECT id FROM media_utterances WHERE owner_id = %s AND asset_id = %s
                    ORDER BY start_ms, end_ms, id
                    FOR SHARE
                    """,
                    asset_key,
                )
                current = conn.execute(ASSET_UTTERANCES_WITH_SPEAKERS, asset_key).fetchall()
                if current != expected_utterances:
                    return False
            conn.execute(
                """
                INSERT INTO media_caption_tracks (owner_id, asset_id, language, format, include_background, content)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (owner_id, asset_id, language, format, include_background)
                WHERE asset_id IS NOT NULL DO UPDATE SET content = EXCLUDED.content
                """,
                (*asset_key, language, format, include_background, content),
            )
        return True

    def enqueue_missing_captions(self, owner_id: UUID, languages: tuple[str, ...]) -> int:
        if not languages:
            return 0
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT assets.asset_id, c.language, c.content
                FROM (
                    SELECT DISTINCT asset_id
                    FROM media_utterances
                    WHERE owner_id = %s AND NOT is_background
                ) assets
                LEFT JOIN media_caption_tracks c
                    ON c.owner_id = %s AND c.asset_id = assets.asset_id
                    AND c.format = 'vtt' AND NOT c.include_background AND c.language = ANY(%s)
                """,
                (str(owner_id), str(owner_id), list(languages)),
            )
            fresh_languages: dict[UUID, set[str]] = {}
            for row in rows:
                fresh = fresh_languages.setdefault(row["asset_id"], set())
                if row["language"] is not None and not cached_track_stale(row["content"], row["language"]):
                    fresh.add(row["language"])
            assets = [asset_id for asset_id, fresh in fresh_languages.items() if not fresh.issuperset(languages)]
            if not assets:
                return 0
            return conn.execute(
                f"""
                INSERT INTO media_jobs (owner_id, asset_id, job_type)
                SELECT %s, asset_id, 'generate_captions' FROM unnest(%s::uuid[]) AS assets(asset_id)
                ON CONFLICT (owner_id, asset_id, job_type) WHERE asset_id IS NOT NULL
                DO UPDATE SET {RESET_JOB} WHERE media_jobs.status IN ('succeeded', 'failed')
                """,
                (str(owner_id), assets),
            ).rowcount

    def owner_speaker_hints(self, owner_id: UUID, limit: int = 40) -> list[str]:
        if limit <= 0:
            return []
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT name, aliases FROM media_speakers
                WHERE owner_id = %s AND is_recurring
                ORDER BY updated_at DESC, id
                """,
                (str(owner_id),),
            )
            unique = {}
            for row in rows:
                for name in (row["name"], *row["aliases"]):
                    if name := " ".join(name.split()):
                        unique.setdefault(name.casefold(), name)
                    if len(unique) == limit:
                        return list(unique.values())
        return list(unique.values())

    @staticmethod
    def _voice_utterances(conn, job):
        return conn.execute(
            """
            SELECT id, diarization_label, start_ms, end_ms, is_background, speaker_id, speaker_source,
                   speaker_confidence, voice_operation_id
            FROM media_utterances WHERE owner_id = %s AND asset_id = %s
            ORDER BY start_ms, end_ms, id
            """,
            (job.owner_id, str(job.asset_id)),
        ).fetchall()

    def voice_utterances(self, job):
        with self._conn() as conn:
            return self._voice_utterances(conn, job)

    def save_voice_samples(self, job, original_utterances, samples):
        owner_id, asset_id = job.owner_id, str(job.asset_id)
        with self._conn() as conn, conn.transaction():
            lock_voice_catalog(conn, owner_id)
            if lock_asset_for_transcript(conn, owner_id, asset_id) is None:
                return
            current = self._voice_utterances(conn, job)
            if [(u["id"], u["is_background"]) for u in current] != [
                (u["id"], u["is_background"]) for u in original_utterances
            ]:
                request_note_job(conn, owner_id, asset_id, "extract_voiceprints")
                return

            speakers_by_label = {}
            for utterance in current:
                if not utterance["is_background"]:
                    manual = utterance["speaker_source"] == "manual" and not utterance["voice_operation_id"]
                    speaker = utterance["speaker_id"] if manual else None
                    speakers_by_label.setdefault(voice_label(utterance), set()).add(speaker)

            confirmed = False
            for sample in samples:
                label = sample["diarization_label"]
                manual = speakers_by_label[label]
                speaker_id = next(iter(manual)) if len(manual) == 1 and sample["quality"] >= 0.5 else None
                row = conn.execute(
                    """
                    INSERT INTO media_voice_samples (
                        owner_id, asset_id, diarization_label, start_ms, end_ms, model_version,
                        embedding, quality, speaker_id, is_confirmed
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s::vector, %s, %s, %s)
                    ON CONFLICT (owner_id, asset_id, diarization_label, start_ms, end_ms, model_version)
                    DO UPDATE SET embedding = EXCLUDED.embedding, quality = EXCLUDED.quality,
                        speaker_id = coalesce(EXCLUDED.speaker_id, media_voice_samples.speaker_id),
                        is_confirmed = EXCLUDED.quality >= 0.5
                            AND (media_voice_samples.is_confirmed OR EXCLUDED.is_confirmed)
                    WHERE media_voice_samples.batch_operation_id IS NULL AND NOT media_voice_samples.ignored
                    RETURNING is_confirmed
                    """,
                    (owner_id, asset_id, label, sample["start_ms"], sample["end_ms"], MODEL_VERSION,
                     _vector_literal(sample["embedding"]), sample["quality"], speaker_id, speaker_id is not None),
                ).fetchone()
                confirmed |= bool(row and row["is_confirmed"])
            self._match_voice_samples(conn, owner_id, asset_id)
            if confirmed:
                request_note_job(conn, owner_id, asset_id, "match_voiceprints")

    def match_voice_samples(self, owner_id):
        with self._conn() as conn, conn.transaction():
            lock_voice_catalog(conn, owner_id)
            self._match_voice_samples(conn, owner_id)

    @staticmethod
    def _match_voice_samples(conn, owner_id, asset_id=None):
        profiles, _ = confirmed_profiles(conn, owner_id)
        if not profiles:
            return
        candidates = sample_clusters(unknown_samples(conn, owner_id, asset_id))
        changed_assets = set()
        for (candidate_asset, label), samples in sorted(candidates.items()):
            match = score_cluster(samples, profiles)
            if match["decision"] != "auto":
                continue
            if lock_asset_for_transcript(conn, owner_id, candidate_asset) is None:
                continue
            speaker_id = match["speaker_id"]
            if conn.execute(
                "SELECT id FROM media_speakers WHERE owner_id = %s AND id = %s FOR KEY SHARE",
                (owner_id, speaker_id),
            ).fetchone() is None:
                continue
            updated = apply_voice_assignment(
                conn, owner_id, candidate_asset, label, speaker_id, "voice", match["score"],
            )
            if updated:
                conn.execute(
                    """
                    UPDATE media_voice_samples SET speaker_id = %s, is_confirmed = false
                    WHERE owner_id = %s AND id = ANY(%s::uuid[]) AND speaker_id IS NULL AND NOT ignored
                    """,
                    (speaker_id, owner_id, [str(sample["id"]) for sample in samples]),
                )
                changed_assets.add(candidate_asset)
        refresh_voice_assets(conn, owner_id, changed_assets)

    def replace_utterances(self, job: Job, utterances: list[dict], *, refresh_index: bool = False) -> None:
        with self._conn() as conn, conn.transaction():
            if lock_asset_for_transcript(conn, job.owner_id, job.asset_id) is None:
                return
            decisions = speaker_decisions(conn, job.owner_id, job.asset_id)
            decisions.sort(key=lambda decision: decision["scope"] == "line")
            prior_voice = [u for u in self._voice_utterances(conn, job) if u["speaker_id"] and (
                u["speaker_source"] == "voice" or u["voice_operation_id"]
            )]
            conn.execute(
                "DELETE FROM media_utterances WHERE owner_id = %s AND asset_id = %s",
                (job.owner_id, str(job.asset_id)),
            )
            for u in utterances:
                decision = next((d for d in reversed(decisions) if speaker_decision_matches(u, d)), None)
                speaker_id = decision["speaker_id"] if decision and decision["action"] == "assign" else None
                speaker_source = "manual" if decision else "diarization"
                confidence = operation_id = None
                if decision is None and not u["is_background"]:
                    matches = [line for line in prior_voice if voice_label(u) == voice_label(line)
                               and speaker_decision_matches(u, line)]
                    assignments = {
                        (line["speaker_id"], line["speaker_source"], line["voice_operation_id"]) for line in matches
                    }
                    if len(assignments) == 1:
                        speaker_id, speaker_source, operation_id = next(iter(assignments))
                        confidence = matches[0]["speaker_confidence"]
                conn.execute(
                    """
                    INSERT INTO media_utterances (
                        owner_id, asset_id, start_ms, end_ms, diarization_label,
                        confidence, is_background, language, text, words, speaker_id, speaker_source,
                        speaker_confidence, voice_operation_id
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        job.owner_id,
                        str(job.asset_id),
                        u["start_ms"],
                        u["end_ms"],
                        u["diarization_label"],
                        u["confidence"],
                        u["is_background"],
                        u["language"],
                        u["text"],
                        Jsonb(u["words"]),
                        speaker_id,
                        speaker_source,
                        confidence,
                        operation_id,
                    ),
                )
            invalidate_captions(conn, job.owner_id, [str(job.asset_id)])
            if refresh_index:
                refresh_transcript_index(conn, job.owner_id, job.asset_id)

    def replace_moments(self, job: Job, source_kind: str, moments: list[dict]) -> None:
        with self._conn() as conn, conn.transaction():
            conn.execute(
                """
                DELETE FROM media_moments
                WHERE owner_id = %s AND asset_id = %s AND source_kind = %s
                """,
                (job.owner_id, str(job.asset_id), source_kind),
            )
            for m in moments:
                conn.execute(
                    """
                    INSERT INTO media_moments (
                        owner_id, asset_id, source_kind, start_ms, end_ms,
                        description, embedding, metadata
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s::vector, %s)
                    """,
                    (
                        job.owner_id,
                        str(job.asset_id),
                        source_kind,
                        m["start_ms"],
                        m["end_ms"],
                        m["description"],
                        _vector_literal(m.get("embedding")),
                        Jsonb(m.get("metadata", {})),
                    ),
                )

    def update_asset(self, job: Job, values: dict) -> None:
        if not values:
            return
        assignments = SQL(", ").join(
            SQL("metadata = coalesce(metadata, '{}'::jsonb) || %s::jsonb")
            if column == "metadata" else SQL("{} = %s").format(Identifier(column))
            for column in values
        )
        query = SQL(
            "UPDATE media_assets SET {} WHERE id = %s AND owner_id = %s"
        ).format(assignments)
        params = [
            *(_adapt_value(v) for v in values.values()),
            str(job.asset_id),
            job.owner_id,
        ]
        with self._conn() as conn:
            conn.execute(query, params)

    def geocode_existing_assets(self, owner_id: UUID, geocoder=reverse_geocode, batch_size: int = 100) -> dict:
        if batch_size < 1:
            raise ValueError("batch_size must be positive")
        cursor = None
        scanned = updated = 0
        while True:
            with self._conn() as conn, conn.transaction():
                rows = conn.execute(
                    """
                    SELECT id, metadata->>'gps_lat' AS lat, metadata->>'gps_lon' AS lon
                    FROM media_assets
                    WHERE owner_id = %s AND (%s::uuid IS NULL OR id > %s::uuid)
                      AND metadata ? 'gps_lat' AND metadata ? 'gps_lon'
                      AND coalesce(metadata->>'location_label', '') = ''
                    ORDER BY id LIMIT %s
                    """,
                    (owner_id, cursor, cursor, batch_size),
                ).fetchall()
                if not rows:
                    return {"scanned": scanned, "updated": updated}
                scanned += len(rows)
                cursor = rows[-1]["id"]
                days = set()
                for row in rows:
                    try:
                        lat, lon = float(row["lat"]), float(row["lon"])
                    except (TypeError, ValueError):
                        continue
                    location = geocoder(lat, lon)
                    if not location:
                        continue
                    changed = conn.execute(
                        """
                        UPDATE media_assets SET metadata = metadata || %s::jsonb
                        WHERE owner_id = %s AND id = %s
                          AND coalesce(metadata->>'location_label', '') = ''
                          AND metadata->>'gps_lat' = %s AND metadata->>'gps_lon' = %s
                        RETURNING (coalesce(captured_at, created_at) AT TIME ZONE 'UTC')::date AS day
                        """,
                        (Jsonb(location), owner_id, row["id"], row["lat"], row["lon"]),
                    ).fetchone()
                    if changed:
                        updated += 1
                        request_note_job(conn, owner_id, row["id"], "synthesize_clip")
                        if changed["day"] is not None:
                            days.add(changed["day"])
                for day in sorted(days):
                    anchor = day_asset_anchor(conn, owner_id, day)
                    if anchor:
                        request_note_job(conn, owner_id, anchor["id"], "refresh_day_note", {"day_date": day.isoformat()})

    def upsert_derivatives(self, job: Job, keys: dict[str, str]) -> None:
        if not keys:
            return
        with self._conn() as conn:
            for kind, key in keys.items():
                conn.execute(
                    """
                    INSERT INTO media_derivatives (
                        owner_id, asset_id, kind, storage_key, status
                    )
                    VALUES (%s, %s, %s, %s, 'ready')
                    ON CONFLICT (owner_id, asset_id, kind) DO UPDATE SET
                        storage_key = EXCLUDED.storage_key,
                        status = 'ready'
                    """,
                    (job.owner_id, str(job.asset_id), kind, key),
                )

    def finish(self, job: Job, error: str | None = None) -> bool:
        now = datetime.now(UTC)
        if error is None:
            status = "succeeded"
            available_at = None
            worker_id = job.worker_id
            claimed_at = job.claimed_at
            finished_at = now
        elif job.attempts >= job.max_attempts:
            status = "failed"
            available_at = None
            worker_id = job.worker_id
            claimed_at = job.claimed_at
            finished_at = now
        else:
            delay = min(3600, 30 * 2 ** min(max(0, job.attempts - 1), 7))
            status = "queued"
            available_at = now + timedelta(seconds=delay)
            worker_id = None
            claimed_at = None
            finished_at = None

        with self._conn() as conn:
            refreshed = (
                "job_type IN ('index_transcript', 'synthesize_clip', 'refresh_day_note', "
                "'extract_voiceprints', 'match_voiceprints', 'match_visual_people') "
                "AND payload ? 'refresh_requested'"
            )
            row = conn.execute(
                f"""
                UPDATE media_jobs
                SET status = CASE WHEN {refreshed} THEN 'queued' ELSE %s::text END,
                    error = CASE WHEN {refreshed} THEN NULL ELSE %s::text END,
                    available_at = CASE WHEN {refreshed} THEN now() ELSE COALESCE(%s::timestamptz, available_at) END,
                    worker_id = CASE WHEN {refreshed} THEN NULL ELSE %s::text END,
                    claimed_at = CASE WHEN {refreshed} THEN NULL ELSE %s::timestamptz END,
                    finished_at = CASE WHEN {refreshed} THEN NULL ELSE %s::timestamptz END,
                    attempts = CASE WHEN {refreshed} THEN 0 ELSE attempts END,
                    payload = CASE WHEN {refreshed} THEN payload - 'refresh_requested'
                                   WHEN job_type = 'refresh_day_note' AND %s::text = 'succeeded'
                                       THEN payload - 'user_note_updated'
                                   ELSE payload END
                WHERE id = %s
                  AND owner_id = %s
                  AND status = 'running'
                  AND worker_id = %s
                  AND claimed_at = %s
                RETURNING id
                """,
                (
                    status,
                    error,
                    available_at,
                    worker_id,
                    claimed_at,
                    finished_at,
                    status,
                    job.id,
                    job.owner_id,
                    job.worker_id,
                    job.claimed_at,
                ),
            ).fetchone()
        return row is not None

    def recover_expired(self, job_types: list[str]) -> None:
        cutoff = datetime.now(UTC) - timedelta(hours=6)
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT *
                FROM media_jobs
                WHERE status = 'running'
                  AND claimed_at < %s
                  AND job_type = ANY(%s::text[])
                ORDER BY claimed_at ASC, id ASC
                LIMIT 25
                """,
                (cutoff, job_types),
            ).fetchall()
        for row in rows:
            self.finish(Job.from_row(row), "claim expired")
