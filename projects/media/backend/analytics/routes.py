"""Lightweight site analytics beacon and owner-only admin query endpoints."""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID

import jwt
from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field

from db import DB
from media.auth import Owner

logger = logging.getLogger(__name__)

DEFAULT_DAYS = 30
MAX_DAYS = 90
TOP_SEARCHES_LIMIT = 20
DEFAULT_EVENTS_LIMIT = 50
MAX_EVENTS_LIMIT = 200
DEFAULT_USERS_LIMIT = 100
MAX_USERS_LIMIT = 500
MAX_FIELD_LEN = 80
MAX_PATH_LEN = 200

track_router = APIRouter()
admin_router = APIRouter()


def _extract_unverified_claims(request: Request) -> tuple[UUID | None, str | None]:
    auth_header = request.headers.get("authorization")
    if not auth_header or not auth_header.lower().startswith("bearer "):
        return None, None
    token = auth_header.split(" ", 1)[1].strip()
    if not token:
        return None, None
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except Exception:
        return None, None
    raw_sub = claims.get("sub")
    user_id: UUID | None = None
    if raw_sub:
        try:
            user_id = UUID(str(raw_sub))
        except ValueError:
            user_id = None
    raw_email = claims.get("email")
    email = raw_email.strip().lower() if isinstance(raw_email, str) and raw_email.strip() else None
    return user_id, email


def _resolve_client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip() or None
    return request.client.host if request.client else None


def _range_start(days: int) -> tuple[datetime, datetime]:
    end_date = datetime.now(timezone.utc).date()
    start_date = end_date - timedelta(days=days - 1)
    since = datetime.combine(start_date, datetime.min.time(), tzinfo=timezone.utc)
    return since, datetime.combine(end_date, datetime.min.time(), tzinfo=timezone.utc)


def _iso_str(value: object) -> str:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat()
    return str(value)


class PageviewRequest(BaseModel):
    app: str = Field(..., min_length=1, max_length=MAX_FIELD_LEN)
    label: str = Field(..., min_length=1, max_length=MAX_FIELD_LEN)
    path: str | None = Field(None, max_length=MAX_PATH_LEN)
    event_type: Literal["pageview", "search"] = "pageview"


@track_router.post("/pageview", status_code=204, response_class=Response)
def track_pageview(payload: PageviewRequest, request: Request) -> Response:
    pool = getattr(request.app.state, "db_pool", None)
    if pool is None:
        return Response(status_code=204)
    user_id, email = _extract_unverified_claims(request)
    session_id = (request.headers.get("x-session-id") or "").strip()[:120] or None
    client_ip = _resolve_client_ip(request)
    path = (payload.path or payload.app)[:MAX_PATH_LEN]
    try:
        with pool.connection() as conn:
            conn.execute(
                """
                INSERT INTO public.analytics_events
                  (app, event_type, label, path, user_id, email, session_id, ip_address)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    payload.app,
                    payload.event_type,
                    payload.label,
                    path,
                    user_id,
                    email,
                    session_id,
                    client_ip,
                ),
            )
    except Exception:
        logger.exception("Failed to record analytics event for %s", path)
    return Response(status_code=204)


@admin_router.get("/summary")
def get_stats_summary(
    _owner: Owner,
    db: DB,
    app: str | None = Query(None),
    label: str | None = Query(None),
    days: int = Query(DEFAULT_DAYS, ge=1, le=MAX_DAYS),
):
    since, _ = _range_start(days)
    start_date = since.date()

    clauses = ["created_at >= %s"]
    params: list[object] = [since]
    if app:
        clauses.append("app = %s")
        params.append(app)
    if label:
        clauses.append("label = %s")
        params.append(label)

    rows = db.execute(
        f"""
        SELECT event_type, label, created_at, session_id, user_id
        FROM public.analytics_events
        WHERE {' AND '.join(clauses)}
        """,
        params,
    ).fetchall()

    pageviews_by_day: dict[str, int] = defaultdict(int)
    searches_by_day: dict[str, int] = defaultdict(int)
    search_term_counts: dict[str, int] = defaultdict(int)
    sessions_seen: set[str] = set()
    users_seen: set[str] = set()

    for row in rows:
        day = _iso_str(row["created_at"])[:10]
        event_type = row["event_type"]
        if event_type == "pageview":
            pageviews_by_day[day] += 1
        elif event_type == "search":
            searches_by_day[day] += 1
            term = (row.get("label") or "").strip().lower()
            if term:
                search_term_counts[term] += 1
        if row.get("session_id"):
            sessions_seen.add(str(row["session_id"]))
        if row.get("user_id"):
            users_seen.add(str(row["user_id"]))

    full_range = [(start_date + timedelta(days=i)).isoformat() for i in range(days)]
    top_searches = sorted(search_term_counts.items(), key=lambda kv: kv[1], reverse=True)[
        :TOP_SEARCHES_LIMIT
    ]

    return {
        "app": app,
        "label": label,
        "days": days,
        "pageviews_per_day": [
            {"date": day, "count": pageviews_by_day.get(day, 0)} for day in full_range
        ],
        "searches_per_day": [
            {"date": day, "count": searches_by_day.get(day, 0)} for day in full_range
        ],
        "top_searches": [{"term": term, "count": count} for term, count in top_searches],
        "total_pageviews": sum(pageviews_by_day.values()),
        "total_searches": sum(searches_by_day.values()),
        "unique_sessions": len(sessions_seen),
        "unique_users": len(users_seen),
    }


@admin_router.get("/breakdown")
def get_breakdown(
    _owner: Owner,
    db: DB,
    app: str | None = Query(None),
    days: int = Query(DEFAULT_DAYS, ge=1, le=MAX_DAYS),
):
    since, _ = _range_start(days)
    group_by = "label" if app else "app"

    clauses = ["event_type = 'pageview'", "created_at >= %s"]
    params: list[object] = [since]
    if app:
        clauses.append("app = %s")
        params.append(app)

    rows = db.execute(
        f"""
        SELECT {group_by} AS key, COUNT(*)::int AS count
        FROM public.analytics_events
        WHERE {' AND '.join(clauses)} AND {group_by} IS NOT NULL AND {group_by} <> ''
        GROUP BY {group_by}
        ORDER BY count DESC, key ASC
        """,
        params,
    ).fetchall()

    return {
        "app": app,
        "days": days,
        "group_by": group_by,
        "items": [{"key": row["key"], "count": int(row["count"])} for row in rows],
    }


@admin_router.get("/events")
def get_events(
    owner: Owner,
    db: DB,
    app: str | None = Query(None),
    label: str | None = Query(None),
    days: int = Query(DEFAULT_DAYS, ge=1, le=MAX_DAYS),
    limit: int = Query(DEFAULT_EVENTS_LIMIT, ge=1, le=MAX_EVENTS_LIMIT),
    offset: int = Query(0, ge=0),
    exclude_self: bool = Query(False),
):
    since, _ = _range_start(days)
    clauses = ["created_at >= %s"]
    params: list[object] = [since]
    if app:
        clauses.append("app = %s")
        params.append(app)
    if label:
        clauses.append("label = %s")
        params.append(label)
    if exclude_self:
        clauses.append("(user_id IS NULL OR user_id <> %s)")
        params.append(owner.owner_id)

    where_sql = " AND ".join(clauses)
    total_row = db.execute(
        f"SELECT COUNT(*)::int AS total FROM public.analytics_events WHERE {where_sql}",
        params,
    ).fetchone()
    total = int(total_row["total"]) if total_row else 0

    rows = db.execute(
        f"""
        SELECT id, created_at, app, event_type, label, path, email, session_id
        FROM public.analytics_events
        WHERE {where_sql}
        ORDER BY created_at DESC, id DESC
        LIMIT %s OFFSET %s
        """,
        [*params, limit, offset],
    ).fetchall()

    return {
        "events": [
            {
                "id": int(row["id"]),
                "created_at": _iso_str(row["created_at"]),
                "app": row["app"],
                "event_type": row["event_type"],
                "label": row.get("label"),
                "path": row["path"],
                "email": row.get("email"),
                "session_id": row.get("session_id"),
            }
            for row in rows
        ],
        "total": total,
    }


@admin_router.get("/users")
def get_users(
    _owner: Owner,
    db: DB,
    limit: int = Query(DEFAULT_USERS_LIMIT, ge=1, le=MAX_USERS_LIMIT),
):
    total_row = db.execute(
        "SELECT COUNT(DISTINCT user_id)::int AS total FROM public.analytics_events WHERE user_id IS NOT NULL"
    ).fetchone()
    total = int(total_row["total"]) if total_row else 0

    rows = db.execute(
        """
        SELECT
          user_id::text AS user_id,
          MAX(email) AS email,
          MIN(created_at) AS created_at
        FROM public.analytics_events
        WHERE user_id IS NOT NULL
        GROUP BY user_id
        ORDER BY MAX(created_at) DESC
        LIMIT %s
        """,
        (limit,),
    ).fetchall()

    return {
        "users": [
            {
                "user_id": str(row["user_id"]),
                "email": row.get("email"),
                "display_name": None,
                "avatar_url": None,
                "created_at": _iso_str(row["created_at"]),
            }
            for row in rows
        ],
        "total": total,
    }


@admin_router.get("/jobs")
def get_jobs(_owner: Owner):
    return {"jobs": [], "recent_runs": []}
