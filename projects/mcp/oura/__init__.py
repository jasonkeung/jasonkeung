"""Oura Ring tools for the personal MCP server.

Exposes ``register_oura_tools(mcp)`` which attaches all Oura tools to an existing
``mcp.server.fastmcp.FastMCP`` instance. The access token is read lazily (per
request) rather than at import time, so this module can be imported in CI/tests
without ``OURA_ACCESS_TOKEN`` being set.

Env vars required (at call time):
  OURA_ACCESS_TOKEN   Personal Access Token from
                      https://cloud.ouraring.com/personal-access-tokens

Oura API v2 base: https://api.ouraring.com/v2/usercollection/
Docs: https://cloud.ouraring.com/v2/docs
"""

import os
from datetime import date, timedelta
from typing import Optional

import httpx

OURA_BASE_URL = "https://api.ouraring.com/v2/usercollection"


def _headers() -> dict:
    token = os.environ.get("OURA_ACCESS_TOKEN")
    if not token:
        raise RuntimeError("OURA_ACCESS_TOKEN env var is not set")
    return {"Authorization": f"Bearer {token}"}


async def _oura_get(path: str, params: Optional[dict] = None) -> dict:
    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(f"{OURA_BASE_URL}/{path}", headers=_headers(), params=params or {})
        resp.raise_for_status()
        return resp.json()


def _default_range(days_back: int = 7) -> tuple[str, str]:
    end = date.today()
    start = end - timedelta(days=days_back)
    return start.isoformat(), end.isoformat()


def register_oura_tools(mcp) -> None:
    """Call this once with your existing FastMCP instance to register all Oura tools."""

    @mcp.tool()
    async def oura_personal_info() -> dict:
        """Get Oura account/ring metadata (age, weight, height, biological sex)."""
        return await _oura_get("personal_info")

    @mcp.tool()
    async def oura_daily_sleep(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get daily sleep scores and contributor breakdowns for a date range (YYYY-MM-DD). Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("daily_sleep", {"start_date": start_date, "end_date": end_date})

    @mcp.tool()
    async def oura_sleep_sessions(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get detailed sleep session data (stages, HRV, heart rate, efficiency) for a date range. Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("sleep", {"start_date": start_date, "end_date": end_date})

    @mcp.tool()
    async def oura_daily_readiness(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get daily readiness scores and contributor breakdowns for a date range. Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("daily_readiness", {"start_date": start_date, "end_date": end_date})

    @mcp.tool()
    async def oura_daily_activity(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get daily activity data (steps, calories, distance, intensity) for a date range. Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("daily_activity", {"start_date": start_date, "end_date": end_date})

    @mcp.tool()
    async def oura_workouts(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get auto-detected and manually logged workouts for a date range. Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("workout", {"start_date": start_date, "end_date": end_date})

    @mcp.tool()
    async def oura_heart_rate(start_datetime: str, end_datetime: str) -> dict:
        """Get continuous heart rate samples (5-min intervals) between two ISO 8601 datetimes."""
        return await _oura_get("heartrate", {"start_datetime": start_datetime, "end_datetime": end_datetime})

    @mcp.tool()
    async def oura_tags(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get user-created tags/notes for a date range. Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("enhanced_tag", {"start_date": start_date, "end_date": end_date})

    @mcp.tool()
    async def oura_daily_spo2(start_date: Optional[str] = None, end_date: Optional[str] = None) -> dict:
        """Get daily blood oxygen (SpO2) averages for a date range. Defaults to last 7 days."""
        if not start_date or not end_date:
            start_date, end_date = _default_range()
        return await _oura_get("daily_spo2", {"start_date": start_date, "end_date": end_date})
