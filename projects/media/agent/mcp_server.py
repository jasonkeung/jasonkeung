"""A stdio JSON-RPC 2.0 MCP server exposing the Media tools to agents.

Configuration comes from the environment:

- ``MEDIA_API_BASE``   — base URL (default ``https://api.jasonkeung.com/api/media``)
- ``MEDIA_API_TOKEN``  — scoped ``dm_`` bearer token

Run with::

    MEDIA_API_TOKEN=dm_... python -m agent.mcp_server
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any

import httpx

from .client import DEFAULT_BASE_URL, MediaClient

SERVER_NAME = "media"
SERVER_VERSION = "0.2.0"
PROTOCOL_VERSION = "2024-11-05"

# JSON-RPC 2.0 error codes.
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _initialize() -> dict[str, Any]:
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "capabilities": {"tools": {}},
        "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
    }


def handle_message(client: MediaClient, message: dict[str, Any]) -> dict[str, Any] | None:
    """Dispatch one JSON-RPC message; ``None`` means no response is sent."""
    if not isinstance(message, dict):
        return None
    request_id = message.get("id")
    method = message.get("method")
    if message.get("jsonrpc") != "2.0" or not isinstance(method, str):
        if request_id is None:
            return None
        return _error(request_id, INVALID_REQUEST, "Invalid Request")
    if request_id is None:
        # Notifications (e.g. notifications/initialized) get no response.
        return None
    params = message.get("params") or {}
    try:
        if method in {"tools/list", "tools/call"}:
            return client.mcp_request(method, params, request_id=request_id)
        if method == "initialize":
            result = _initialize()
        elif method == "ping":
            result = {}
        else:
            return _error(request_id, METHOD_NOT_FOUND, f"Method not found: {method}")
    except httpx.HTTPError as exc:
        detail = (
            f"Media API returned HTTP {exc.response.status_code}"
            if isinstance(exc, httpx.HTTPStatusError)
            else "Could not reach the Media API"
        )
        if method == "tools/call":
            result = {"content": [{"type": "text", "text": detail}], "isError": True}
        else:
            return _error(request_id, INTERNAL_ERROR, detail)
    except (TypeError, ValueError, KeyError) as exc:
        return _error(request_id, INVALID_PARAMS, str(exc))
    except Exception as exc:
        return _error(request_id, INTERNAL_ERROR, type(exc).__name__)
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def build_client() -> MediaClient:
    base_url = os.getenv("MEDIA_API_BASE", DEFAULT_BASE_URL)
    token = os.getenv("MEDIA_API_TOKEN", "")
    return MediaClient(base_url, token)


def run(
    client: MediaClient | None = None,
    *,
    stdin: Any = None,
    stdout: Any = None,
) -> None:
    if stdin is None:
        stdin = sys.stdin
    if stdout is None:
        stdout = sys.stdout
    if client is None:
        client = build_client()
    for line in stdin:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            stdout.write(
                json.dumps(_error(None, PARSE_ERROR, "Parse error")) + "\n"
            )
            stdout.flush()
            continue
        response = handle_message(client, message)
        if response is not None:
            stdout.write(json.dumps(response) + "\n")
            stdout.flush()


def main() -> int:
    run(build_client())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
