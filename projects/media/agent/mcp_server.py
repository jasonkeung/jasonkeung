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
SERVER_VERSION = "0.1.0"
PROTOCOL_VERSION = "2024-11-05"

# JSON-RPC 2.0 error codes.
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603


class UnknownMethod(Exception):
    pass


def _number(desc: str) -> dict[str, Any]:
    return {"type": "integer", "description": desc}


def _uuid(desc: str) -> dict[str, Any]:
    return {"type": "string", "format": "uuid", "description": desc}


def tools() -> list[dict[str, Any]]:
    return [
        {
            "name": "search_media",
            "description": (
                "Search an owner's indexed media moments by free text. Returns "
                "semantic/keyword matches from transcript, visual, and annotation "
                "sources with their start/end timestamps and (when permitted) a "
                "signed proxy URL for preview."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search text."},
                    "source_kind": {
                        "type": "string",
                        "enum": ["transcript", "visual", "annotation"],
                        "description": "Restrict to one moment source kind.",
                    },
                    "asset_id": _uuid("Restrict results to a single asset."),
                    "limit": _number("Maximum results (1-50)."),
                },
                "required": ["query"],
            },
        },
        {
            "name": "list_assets",
            "description": (
                "List the owner's cataloged media assets, newest first, with their "
                "thumbnail/proxy derivative status."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "media_type": {
                        "type": "string",
                        "enum": ["video", "image", "audio"],
                        "description": "Filter by media type.",
                    },
                    "limit": _number("Maximum assets (1-100)."),
                    "offset": _number("Pagination offset."),
                },
            },
        },
        {
            "name": "get_transcript",
            "description": (
                "Return the diarized word/utterance transcript for one asset, "
                "excluding background speech unless requested."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": _uuid("The asset whose transcript to read."),
                    "include_background": {
                        "type": "boolean",
                        "description": "Include background/non-speech utterances.",
                    },
                },
                "required": ["asset_id"],
            },
        },
        {
            "name": "get_captions",
            "description": (
                "Return captions for one asset as VTT or SRT text, generating and "
                "caching them (translated when a target language is given)."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": _uuid("The asset whose captions to build."),
                    "language": {
                        "type": "string",
                        "description": "Target language code, e.g. 'en' or 'es'.",
                    },
                    "format": {
                        "type": "string",
                        "enum": ["vtt", "srt"],
                        "description": "Caption container format.",
                    },
                    "include_background": {
                        "type": "boolean",
                        "description": "Include background speech.",
                    },
                },
                "required": ["asset_id"],
            },
        },
        {
            "name": "create_edit",
            "description": (
                "Create a multi-clip cut from one or more assets and enqueue its "
                "render. Each clip is an inclusive [start_ms, end_ms) window."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clips": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 100,
                        "description": "Ordered clip windows to stitch.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "asset_id": _uuid("Source asset."),
                                "start_ms": _number("Clip start in milliseconds."),
                                "end_ms": _number("Clip end in milliseconds."),
                            },
                            "required": ["asset_id", "start_ms", "end_ms"],
                        },
                    },
                    "title": {"type": "string", "description": "Human-readable title."},
                    "captions": {
                        "type": "object",
                        "description": "Optional burn-in caption instructions.",
                        "properties": {
                            "enabled": {"type": "boolean"},
                            "language": {"type": "string"},
                            "burn_in": {"type": "boolean"},
                            "exclude_background": {"type": "boolean"},
                        },
                    },
                    "quality": {
                        "type": "string",
                        "enum": ["proxy", "original"],
                        "description": "Render from 720p proxies or 4K originals.",
                    },
                },
                "required": ["clips"],
            },
        },
        {
            "name": "get_edit",
            "description": "Return one edit's status, instructions, and signed output URL when ready.",
            "inputSchema": {
                "type": "object",
                "properties": {"edit_id": _uuid("The edit to read.")},
                "required": ["edit_id"],
            },
        },
        {
            "name": "list_edits",
            "description": "List the owner's edits, newest first.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": _number("Maximum edits (1-100)."),
                    "offset": _number("Pagination offset."),
                },
            },
        },
        {
            "name": "get_edit_captions",
            "description": (
                "Return captions for a rendered edit's clip sequence as VTT or SRT, "
                "rebased to the stitched timeline."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "edit_id": _uuid("The edit whose captions to build."),
                    "language": {
                        "type": "string",
                        "description": "Target language code, e.g. 'en' or 'es'.",
                    },
                    "format": {
                        "type": "string",
                        "enum": ["vtt", "srt"],
                        "description": "Caption container format.",
                    },
                    "include_background": {
                        "type": "boolean",
                        "description": "Include background speech.",
                    },
                },
                "required": ["edit_id"],
            },
        },
    ]


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _initialize() -> dict[str, Any]:
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "capabilities": {"tools": {}},
        "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
    }


def _call_tool(client: MediaClient, params: dict[str, Any]) -> dict[str, Any]:
    name = params.get("name")
    if not isinstance(name, str) or not name:
        raise ValueError("tools/call requires a non-empty 'name'")
    arguments = params.get("arguments") or {}
    if not isinstance(arguments, dict):
        raise ValueError("tools/call 'arguments' must be an object")
    if name not in {tool["name"] for tool in tools()}:
        raise ValueError(f"Unknown tool: {name}")
    try:
        result = getattr(client, name)(**arguments)
    except httpx.HTTPStatusError as exc:
        return {
            "content": [
                {
                    "type": "text",
                    "text": (
                        f"Media API error {exc.response.status_code}: "
                        f"{exc.response.text}"
                    ),
                }
            ],
            "isError": True,
        }
    except httpx.HTTPError as exc:
        return {
            "content": [
                {"type": "text", "text": f"Media API request failed: {exc}"}
            ],
            "isError": True,
        }
    return {
        "content": [
            {
                "type": "text",
                "text": json.dumps(result, ensure_ascii=False, default=str),
            }
        ],
        "isError": False,
    }


def _call_method(
    client: MediaClient, method: str, params: dict[str, Any]
) -> dict[str, Any]:
    if method == "initialize":
        return _initialize()
    if method == "tools/list":
        return {"tools": tools()}
    if method == "tools/call":
        return _call_tool(client, params)
    raise UnknownMethod(method)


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
        result = _call_method(client, method, params)
    except UnknownMethod:
        return _error(request_id, METHOD_NOT_FOUND, f"Method not found: {method}")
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
