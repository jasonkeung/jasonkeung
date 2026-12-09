from psycopg.types.json import Jsonb

RESET_JOB = """
    status = 'queued', attempts = 0, error = NULL, available_at = now(),
    claimed_at = NULL, worker_id = NULL, finished_at = NULL
"""


def enqueue_asset_job(
    db,
    owner_id,
    asset_id,
    job_type,
    payload=None,
    *,
    requeue=False,
    requeue_failed=True,
):
    if requeue:
        statuses = "('succeeded', 'failed')" if requeue_failed else "('succeeded')"
        conflict = f"DO UPDATE SET {RESET_JOB} WHERE media_jobs.status IN {statuses}"
    else:
        conflict = "DO NOTHING"
    db.execute(
        f"""
        INSERT INTO media_jobs (owner_id, asset_id, job_type, payload)
        VALUES (%s, %s, %s, %s)
        ON CONFLICT (owner_id, asset_id, job_type) WHERE asset_id IS NOT NULL
        {conflict}
        """,
        (str(owner_id), str(asset_id), job_type, Jsonb(payload or {})),
    )


def day_asset_anchor(db, owner_id, day):
    return db.execute(
        """
        SELECT id FROM media_assets
        WHERE owner_id = %s
          AND coalesce(captured_at, created_at) >= (%s::date::timestamp AT TIME ZONE 'UTC')
          AND coalesce(captured_at, created_at) < ((%s::date + 1)::timestamp AT TIME ZONE 'UTC')
        ORDER BY coalesce(captured_at, created_at), id
        LIMIT 1
        """,
        (str(owner_id), day, day),
    ).fetchone()


def request_note_job(db, owner_id, asset_id, job_type, payload=None):
    db.execute(
        f"""
        INSERT INTO media_jobs (owner_id, asset_id, job_type, payload)
        VALUES (%s, %s, %s, %s)
        ON CONFLICT (owner_id, asset_id, job_type) WHERE asset_id IS NOT NULL
        DO UPDATE SET {RESET_JOB}, payload = EXCLUDED.payload
        WHERE media_jobs.status IN ('succeeded', 'failed')
        """,
        (str(owner_id), str(asset_id), job_type, Jsonb(payload or {})),
    )
    db.execute(
        """
        UPDATE media_jobs
        SET payload = payload || %s || CASE WHEN status = 'running'
            THEN '{"refresh_requested": true}'::jsonb ELSE '{}'::jsonb END
        WHERE owner_id = %s AND asset_id = %s AND job_type = %s AND status IN ('queued', 'running')
        """,
        (Jsonb(payload or {}), str(owner_id), str(asset_id), job_type),
    )


def refresh_transcript_index(db, owner_id, asset_id):
    enqueue_asset_job(db, owner_id, asset_id, "index_transcript", requeue=True)
    # The upsert locks the job even when it is running. Finish will queue another pass.
    db.execute(
        """
        UPDATE media_jobs SET payload = payload || '{"refresh_requested": true}'::jsonb
        WHERE owner_id = %s AND asset_id = %s AND job_type = 'index_transcript' AND status = 'running'
        """,
        (str(owner_id), str(asset_id)),
    )


def invalidate_captions(db, owner_id, asset_ids):
    if not asset_ids:
        return
    db.execute(
        """
        DELETE FROM media_caption_tracks c
        WHERE c.owner_id = %s
          AND (c.asset_id = ANY(%s::uuid[]) OR EXISTS (
              SELECT 1 FROM media_edits e
              WHERE e.owner_id = c.owner_id AND e.id = c.edit_id
                AND (e.asset_id = ANY(%s::uuid[]) OR EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(e.instructions->'clips') = 'array'
                             THEN e.instructions->'clips' ELSE '[]'::jsonb END
                    ) AS clip
                    WHERE clip->>'asset_id' = ANY(%s::text[])
                ))
          ))
        """,
        (str(owner_id), asset_ids, asset_ids, asset_ids),
    )


def lock_asset_for_transcript(db, owner_id, asset_id):
    return db.execute(
        "SELECT id FROM media_assets WHERE owner_id = %s AND id = %s FOR NO KEY UPDATE",
        (str(owner_id), str(asset_id)),
    ).fetchone()


def speaker_decisions(db, owner_id, asset_id):
    return db.execute(
        """
        SELECT * FROM media_speaker_decisions
        WHERE owner_id = %s AND asset_id = %s
        ORDER BY created_at, id
        """,
        (str(owner_id), str(asset_id)),
    ).fetchall()


def speaker_decision_matches(utterance, decision):
    start, end = utterance["start_ms"], utterance["end_ms"]
    decision_start, decision_end = decision["start_ms"], decision["end_ms"]
    overlap = max(0, min(end, decision_end) - max(start, decision_start))
    return overlap * 2 >= min(end - start, decision_end - decision_start)


def lock_portrait_catalog(db, owner_id):
    db.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended('media_portraits:' || %s, 0))",
        (str(owner_id),),
    )
