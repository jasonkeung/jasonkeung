import asyncio
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient

import serve
from media import resources
from media.internal_mcp import create_internal_mcp_app


@pytest.mark.parametrize("owner", [None, "invalid"])
def test_serve_validates_owner_before_starting(monkeypatch, owner):
    monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", "test-secret")
    monkeypatch.delenv("MEDIA_OWNER_ID", raising=False)
    if owner is not None:
        monkeypatch.setenv("MEDIA_OWNER_ID", owner)
    start = AsyncMock()
    monkeypatch.setattr(serve, "_serve", start)
    with pytest.raises(RuntimeError, match="MEDIA_OWNER_ID"):
        asyncio.run(serve.run())
    start.assert_not_called()


def test_serve_skips_internal_listener_without_secret(monkeypatch):
    monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", " ")
    monkeypatch.delenv("PORT", raising=False)
    monkeypatch.setenv("MEDIA_MCP_PORT", "invalid")
    start = AsyncMock()
    monkeypatch.setattr(serve, "_serve", start)
    asyncio.run(serve.run())
    start.assert_awaited_once_with([(serve.public_app, 8000)])


def test_serve_shares_resources_and_runs_schema_once(monkeypatch):
    monkeypatch.setenv("MEDIA_MCP_SERVICE_SECRET", "test-secret")
    monkeypatch.setenv("MEDIA_OWNER_ID", "bc40f0de-a1db-44c1-a6c1-3bd09e0837bb")
    monkeypatch.setenv("PORT", "9000")
    monkeypatch.setenv("MEDIA_MCP_PORT", "9001")
    pool = Mock()
    create_pool = Mock(return_value=pool)
    ensure_schema = Mock()
    monkeypatch.setattr(resources, "create_pool", create_pool)
    monkeypatch.setattr(resources, "ensure_media_schema", ensure_schema)

    shared_client = None

    async def start(applications):
        nonlocal shared_client
        assert applications == [(serve.public_app, 9000), (serve.internal_app, 9001)]
        public, internal = (app for app, _ in applications)
        async with public.router.lifespan_context(public), internal.router.lifespan_context(internal):
            assert public.state.db_pool is internal.state.db_pool is pool
            assert public.state.http_client is internal.state.http_client
            shared_client = public.state.http_client

    start_servers = AsyncMock(side_effect=start)
    monkeypatch.setattr(serve, "_serve", start_servers)
    asyncio.run(serve.run())
    create_pool.assert_called_once_with()
    ensure_schema.assert_called_once_with(pool)
    pool.close.assert_called_once_with()
    assert shared_client is not None and shared_client.is_closed
    for app in (serve.public_app, serve.internal_app):
        assert not hasattr(app.state, "db_pool")
        assert not hasattr(app.state, "http_client")


@pytest.mark.parametrize("app", [serve.public_app, create_internal_mcp_app()])
def test_standalone_lifespan_owns_only_resources_it_creates(monkeypatch, app):
    pool = Mock()
    ensure_schema = Mock()
    monkeypatch.setattr(resources, "create_pool", lambda: pool)
    monkeypatch.setattr(resources, "ensure_media_schema", ensure_schema)
    with TestClient(app) as client:
        health = client.get("/health").json()
        assert health["status"] == "ok"
        assert isinstance(health["git_sha"], str) and health["git_sha"]
        assert app.state.db_pool is pool
        http_client = app.state.http_client
        assert not http_client.is_closed
    assert http_client.is_closed
    pool.close.assert_called_once_with()
    ensure_schema.assert_called_once_with(pool)

    injected_pool, injected_client = Mock(), Mock()
    monkeypatch.setattr(app.state, "db_pool", injected_pool, raising=False)
    monkeypatch.setattr(app.state, "http_client", injected_client, raising=False)
    with TestClient(app):
        assert app.state.db_pool is injected_pool
        assert app.state.http_client is injected_client
    injected_pool.close.assert_not_called()
    injected_client.close.assert_not_called()
    ensure_schema.assert_called_once_with(pool)
