from pathlib import Path

MIGRATION_DIR = Path(__file__).resolve().parents[1] / "migrations"
MIGRATIONS = (
    "0083_media_people_and_speaker_decisions.sql",
    "0084_media_living_notes_and_multimodal_search.sql",
    "0085_media_voiceprints_and_inbox.sql",
    "0086_media_collections_and_priority.sql",
    "0087_media_visual_people.sql",
    "0088_media_edit_sharing.sql",
    "0089_analytics_events.sql",
)


def ensure_media_schema(pool):
    checkout = getattr(pool, "connection", None)
    if not callable(checkout):
        return

    with checkout() as conn, conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(73241891)")
        for migration in MIGRATIONS:
            conn.execute((MIGRATION_DIR / migration).read_text(encoding="utf-8"))
