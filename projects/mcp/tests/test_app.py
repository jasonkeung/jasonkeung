import base64
import os

import pytest
from httpx import ASGITransport, AsyncClient
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client

from app import bootstrap_monarch_session, mcp

EIGHTSLEEP_TOOLS = {
    "eightsleep_me",
    "eightsleep_device_status",
    "eightsleep_trends",
    "eightsleep_set_temperature",
    "eightsleep_set_power",
    "eightsleep_set_away_mode",
    "eightsleep_snooze_alarm",
    "eightsleep_dismiss_alarm",
}

OURA_TOOLS = {
    "oura_personal_info",
    "oura_daily_sleep",
    "oura_sleep_sessions",
    "oura_daily_readiness",
    "oura_daily_activity",
    "oura_workouts",
    "oura_heart_rate",
    "oura_tags",
    "oura_daily_spo2",
}

MONARCH_TOOLS = {
    "analyze_spending_patterns",
    "create_manual_account",
    "create_transaction",
    "get_account_history",
    "get_account_holdings",
    "get_accounts",
    "get_budgets",
    "get_cashflow",
    "get_complete_financial_overview",
    "get_institutions",
    "get_recurring_transactions",
    "get_spending_summary",
    "get_transaction_categories",
    "get_transaction_splits",
    "get_transactions",
    "refresh_accounts",
    "search_transactions",
    "set_budget_amount",
    "update_transaction",
    "update_transaction_splits",
    "update_transactions_bulk",
}


@pytest.fixture(scope="module")
def anyio_backend():
    return "asyncio"


@pytest.fixture(scope="module")
async def client(anyio_backend):
    app = mcp.streamable_http_app()
    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://personal-mcp:8765"
        ) as http_client:
            yield http_client


@pytest.mark.anyio
async def test_streamable_http_lists_all_tools_at_root(client):
    async with streamable_http_client("http://personal-mcp:8765/", http_client=client) as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()

    assert {tool.name for tool in tools.tools} == MONARCH_TOOLS.union(EIGHTSLEEP_TOOLS, OURA_TOOLS)


@pytest.mark.anyio
async def test_health(client):
    response = await client.get("/health")
    assert response.status_code == 200
    health = response.json()
    assert health["status"] == "ok"
    assert isinstance(health["git_sha"], str) and health["git_sha"]


def test_bootstrap_monarch_session_writes_once_and_clears_env(tmp_path, monkeypatch):
    monkeypatch.setenv("MONARCH_SESSION_DIR", str(tmp_path))
    monkeypatch.setenv("MONARCH_SESSION_B64", base64.b64encode(b"initial-session").decode())

    bootstrap_monarch_session()

    session_file = tmp_path / "session.pickle"
    assert session_file.read_bytes() == b"initial-session"
    assert (session_file.stat().st_mode & 0o777) == 0o600
    assert "MONARCH_SESSION_B64" not in os.environ

    monkeypatch.setenv("MONARCH_SESSION_B64", base64.b64encode(b"overwrite-attempt").decode())
    bootstrap_monarch_session()
    assert session_file.read_bytes() == b"initial-session"
