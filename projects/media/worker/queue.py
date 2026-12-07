from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from psycopg import Connection
from psycopg.sql import SQL, Identifier
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from backend.media.captions import cached_track_stale
from backend.media.indexing import (
    RESET_JOB,
    enqueue_asset_job,
    invalidate_captions,
    lock_asset_for_transcript,
    refresh_transcript_index,
    speaker_decision_matches,
    speaker_decisions,
)

ASSET_UTTERANCES_WITH_SPEAKERS = """
    SELECT u.id, u.start_ms, u.end_ms, u.language, u.text, u.words, u.speaker_id, u.diarization_label,
           COALESCE(s.name, u.diarization_label) AS speaker
    FROM media_utterances u
    LEFT JOIN media_speakers s ON s.owner_id = u.owner_id AND s.id = u.speaker_id
    WHERE u.owner_id = %s AND u.asset_id = %s AND NOT u.is_background
    ORDER BY u.start_ms, u.end_ms, u.id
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
            enqueue_asset_job(
                conn,
                job.owner_id,
                job.asset_id,
                job_type,
                payload,
                requeue=requeue,
                requeue_failed=requeue_failed,
            )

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

    def replace_utterances(self, job: Job, utterances: list[dict], *, refresh_index: bool = False) -> None:
        with self._conn() as conn, conn.transaction():
            if lock_asset_for_transcript(conn, job.owner_id, job.asset_id) is None:
                return
            decisions = speaker_decisions(conn, job.owner_id, job.asset_id)
            decisions.sort(key=lambda decision: decision["scope"] == "line")
            conn.execute(
                "DELETE FROM media_utterances WHERE owner_id = %s AND asset_id = %s",
                (job.owner_id, str(job.asset_id)),
            )
            for u in utterances:
                decision = next((d for d in reversed(decisions) if speaker_decision_matches(u, d)), None)
                speaker_id = decision["speaker_id"] if decision and decision["action"] == "assign" else None
                conn.execute(
                    """
                    INSERT INTO media_utterances (
                        owner_id, asset_id, start_ms, end_ms, diarization_label,
                        confidence, is_background, language, text, words, speaker_id, speaker_source
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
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
                        "manual" if decision else "diarization",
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
            SQL("{} = %s").format(Identifier(column)) for column in values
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
            refreshed = "job_type = 'index_transcript' AND payload ? 'refresh_requested'"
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
                    payload = CASE WHEN {refreshed} THEN payload - 'refresh_requested' ELSE payload END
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
