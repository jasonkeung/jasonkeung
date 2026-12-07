"""Hosted Streamable HTTP MCP endpoint for the Media API.

Exposes the Media agent tools over ``POST /api/media/mcp`` so any standard MCP
client (Claude, Cursor, T3 Code, ChatGPT, …) can connect straight to
``https://api.jasonkeung.com/api/media/mcp`` with an existing
``Authorization: Bearer dm_...`` (or owner JWT) token.

Each ``tools/call`` is dispatched directly in-process to the existing router
handler functions, so no second container, queue, or stored secret is needed.
"""

from __future__ import annotations

import json
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Body, HTTPException, Request, Response
from pydantic import ValidationError

from .auth import Authenticated, CatalogDB, Principal, Scope
from .router import (
    EditCreate,
    PrivateRoute,
    UtteranceUpdate,
    create_edit,
    get_asset_captions,
    get_asset_transcript,
    get_edit,
    get_edit_captions,
    list_assets,
    list_edits,
    list_speakers,
    search_media,
    update_utterance,
)

MCP_PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "jasonkeung-media", "version": "0.1.0"}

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


TOOLS: list[dict[str, Any]] = [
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
                "rerank": {"type": "boolean", "default": True, "description": "Use AI reranking when configured."},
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
        "description": (
            "Return one edit's status, instructions, and signed output URL when "
            "ready."
        ),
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
    {
        "name": "list_speakers",
        "description": (
            "List the owner's named speakers, ordered by name, with their "
            "recurring flag."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "update_utterance",
        "description": (
            "Annotate one utterance by assigning a speaker or toggling its "
            "background flag. Refreshes search and invalidates affected captions."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "utterance_id": _uuid("The utterance to annotate."),
                "speaker_id": _uuid("Assign this named speaker to the utterance."),
                "is_background": {
                    "type": "boolean",
                    "description": "Mark the utterance as background speech.",
                },
            },
            "required": ["utterance_id"],
        },
    },
]

# Per-tool scope requirements, identical to the router dependencies.
TOOL_SCOPES: dict[str, Scope] = {
    "search_media": "catalog:read",
    "list_assets": "catalog:read",
    "get_transcript": "catalog:read",
    "get_captions": "catalog:read",
    "create_edit": "edits:write",
    "get_edit": "catalog:read",
    "list_edits": "catalog:read",
    "get_edit_captions": "catalog:read",
    "list_speakers": "catalog:read",
    "update_utterance": "annotations:write",
}

router = APIRouter(route_class=PrivateRoute)


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": code, "message": message},
    }


def _initialize() -> dict[str, Any]:
    return {
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "capabilities": {"tools": {}},
        "serverInfo": SERVER_INFO,
    }


def _validation_detail(exc: ValidationError) -> str:
    parts = []
    for error in exc.errors():
        loc = ".".join(str(part) for part in error.get("loc", ()))
        message = error.get("msg", "invalid")
        parts.append(f"{loc}: {message}" if loc else message)
    return "; ".join(parts)


def _as_uuid(value: Any) -> UUID | None:
    return UUID(str(value)) if value is not None else None


def _tool_result(result: Any) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(result, default=str)}],
        "isError": False,
    }


def _tool_error(detail: Any) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": str(detail)}],
        "isError": True,
    }


def _dispatch_tool(
    request: Request,
    principal: Principal,
    db,
    name: str,
    arguments: dict[str, Any],
) -> Any:
    if name == "search_media":
        query = arguments.get("query")
        if not isinstance(query, str) or not query.strip() or len(query) > 500:
            raise HTTPException(422, "query must be a non-empty string of at most 500 characters")
        source_kind = arguments.get("source_kind")
        if source_kind is not None and source_kind not in ("transcript", "visual", "annotation"):
            raise HTTPException(422, "source_kind must be transcript, visual, or annotation")
        limit = arguments.get("limit", 20)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
            raise HTTPException(422, "limit must be an integer between 1 and 50")
        rerank = arguments.get("rerank", True)
        if not isinstance(rerank, bool):
            raise HTTPException(422, "rerank must be a boolean")
        return search_media(
            request,
            principal,
            db,
            query,
            source_kind=source_kind,
            asset_id=_as_uuid(arguments.get("asset_id")),
            limit=limit,
            rerank=rerank,
        )
    if name == "list_assets":
        return list_assets(
            request,
            principal,
            db,
            media_type=arguments.get("media_type"),
            offset=arguments.get("offset", 0),
            limit=arguments.get("limit", 50),
        )
    if name == "get_transcript":
        return get_asset_transcript(
            UUID(str(arguments["asset_id"])),
            principal,
            db,
            include_background=arguments.get("include_background", False),
        )
    if name == "get_captions":
        return get_asset_captions(
            request,
            UUID(str(arguments["asset_id"])),
            principal,
            db,
            language=arguments.get("language"),
            format=arguments.get("format", "vtt"),
            include_background=arguments.get("include_background", False),
        )
    if name == "create_edit":
        data_dict: dict[str, Any] = {
            "title": arguments.get("title") or "MCP edit",
            "clips": arguments["clips"],
        }
        if "quality" in arguments and arguments["quality"] is not None:
            data_dict["quality"] = arguments["quality"]
        if "captions" in arguments and arguments["captions"] is not None:
            data_dict["captions"] = arguments["captions"]
        return create_edit(EditCreate(**data_dict), principal, db)
    if name == "get_edit":
        return get_edit(request, UUID(str(arguments["edit_id"])), principal, db)
    if name == "list_edits":
        return list_edits(
            principal,
            db,
            offset=arguments.get("offset", 0),
            limit=arguments.get("limit", 50),
        )
    if name == "get_edit_captions":
        return get_edit_captions(
            request,
            UUID(str(arguments["edit_id"])),
            principal,
            db,
            language=arguments.get("language"),
            format=arguments.get("format", "vtt"),
            include_background=arguments.get("include_background", False),
        )
    if name == "list_speakers":
        return list_speakers(principal, db)
    if name == "update_utterance":
        data = UtteranceUpdate(
            **{
                key: arguments[key]
                for key in ("speaker_id", "is_background")
                if key in arguments
            }
        )
        return update_utterance(
            UUID(str(arguments["utterance_id"])), data, principal, db
        )
    raise ValueError(f"Unknown tool: {name}")


def _call_tool(
    request: Request,
    principal: Principal,
    db,
    params: dict[str, Any],
) -> dict[str, Any]:
    name = params.get("name") if isinstance(params, dict) else None
    arguments = params.get("arguments") or {} if isinstance(params, dict) else {}
    if not isinstance(name, str) or not name:
        raise ValueError("tools/call requires a non-empty 'name'")
    if not isinstance(arguments, dict):
        raise ValueError("tools/call 'arguments' must be an object")

    scope = TOOL_SCOPES.get(name)
    if scope is None:
        raise ValueError(f"Unknown tool: {name}")
    if not principal.permits(scope):
        return _tool_error("Token scope is insufficient")

    try:
        result = _dispatch_tool(request, principal, db, name, arguments)
    except HTTPException as exc:
        return _tool_error(exc.detail)
    except ValidationError as exc:
        return _tool_error(_validation_detail(exc))
    return _tool_result(result)


def _call_method(
    request: Request,
    principal: Principal,
    db,
    method: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    if method == "initialize":
        return _initialize()
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method == "tools/call":
        return _call_tool(request, principal, db, params)
    raise UnknownMethod(method)


def _handle_message(
    request: Request, principal: Principal, db, message: dict[str, Any]
) -> dict[str, Any] | None:
    """Dispatch one JSON-RPC message; ``None`` means no response is sent."""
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
        result = _call_method(request, principal, db, method, params)
    except UnknownMethod:
        return _error(request_id, METHOD_NOT_FOUND, f"Method not found: {method}")
    except (TypeError, ValueError, KeyError) as exc:
        return _error(request_id, INVALID_PARAMS, str(exc))
    except Exception as exc:
        return _error(request_id, INTERNAL_ERROR, type(exc).__name__)
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


@router.post("/mcp")
def mcp_endpoint(
    request: Request,
    payload: Annotated[dict, Body()],
    principal: Authenticated,
    db: CatalogDB,
):
    # ``payload`` is the caller-provided body; send back a JSON-RPC response or
    # (for notifications) an empty 202.
    if not isinstance(payload, dict):
        return Response(status_code=400, content=b"")
    response = _handle_message(request, principal, db, payload)
    if response is None:
        return Response(status_code=202)
    return response
