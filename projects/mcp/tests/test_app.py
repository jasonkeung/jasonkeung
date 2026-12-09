import pytest
from httpx import ASGITransport, AsyncClient
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client

from app import mcp
from test_beli import EXPECTED as BELI_TOOLS
from test_eightsleep import EXPECTED as EIGHTSLEEP_TOOLS
from test_oura import EXPECTED as OURA_TOOLS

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

    assert {tool.name for tool in tools.tools} == MONARCH_TOOLS.union(BELI_TOOLS, EIGHTSLEEP_TOOLS, OURA_TOOLS)


@pytest.mark.anyio
async def test_health(client):
    response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
