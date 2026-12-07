from pathlib import Path

MIGRATION = Path(__file__).resolve().parents[1] / "migrations" / "0083_media_people_and_speaker_decisions.sql"


def ensure_media_schema(pool):
    checkout = getattr(pool, "connection", None)
    if not callable(checkout):
        return

    with checkout() as conn, conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(73241891)")
        conn.execute(MIGRATION.read_text(encoding="utf-8"))
