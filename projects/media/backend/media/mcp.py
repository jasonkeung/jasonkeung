"""Internal Streamable HTTP endpoint that dispatches tools to Media handlers."""

from __future__ import annotations

import json
from datetime import date
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Body, HTTPException, Request, Response
from pydantic import Field, ValidationError

from .auth import CatalogDB, InternalMcpAuthenticated, Principal, Scope
from .edit_tools import EditPlan, ReviewMedia, Revision, plan_edit, with_drive_link
from .review import review_media
from .router import (
    TITLE,
    CollectionCreate,
    CollectionKind,
    CollectionUpdate,
    EditCreate,
    EditUploadBegin,
    EditUploadComplete,
    InboxResolution,
    Input,
    PortraitFrame,
    PortraitFromAsset,
    NoteEdit,
    PrivateRoute,
    SpeakerClusterUpdate,
    SpeakerCreate,
    SpeakerUpdate,
    TripSave,
    UtteranceUpdate,
    VisualPersonUpdate,
    add_collection_item,
    begin_edit_upload,
    complete_edit_upload,
    create_collection,
    enqueue_edit,
    create_portrait_from_asset,
    create_speaker,
    delete_collection,
    delete_person_portrait,
    delete_speaker,
    delete_visible_person,
    get_asset,
    get_asset_captions,
    get_asset_note,
    get_asset_people,
    get_asset_transcript,
    get_asset_url,
    get_collection,
    get_edit,
    get_edit_captions,
    get_visual_inbox,
    list_assets,
    list_collections,
    list_day_notes,
    list_edits,
    list_person_portraits,
    list_speaker_clusters,
    list_speakers,
    list_trip_suggestions,
    patch_asset_note,
    patch_day_note,
    people_inbox,
    remove_collection_item,
    resolve_people_inbox,
    save_trip,
    search_media,
    set_visible_person,
    undo_people_inbox,
    update_collection,
    update_speaker,
    update_speaker_cluster,
    update_utterance,
)

MCP_PROTOCOL_VERSION = "2024-11-05"
SUPPORTED_PROTOCOL_VERSIONS = (MCP_PROTOCOL_VERSION, "2025-03-26", "2025-06-18")
SERVER_INFO = {"name": "jasonkeung-media", "version": "0.2.0"}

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


class _NewEdit(EditCreate):
    title: TITLE = "MCP edit"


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
                "collection_id": _uuid("Restrict results to assets inside one collection."),
                "person_id": _uuid("Restrict results to appearances or speech by a person."),
                "presence": {"type": "string", "enum": ["visible", "heard", "either"], "default": "either"},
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
                "collection_id": _uuid("Restrict results to assets inside one collection."),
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
        "name": "review_media",
        "description": (
            "See and hear a short window of one video proxy or ready edit. Returns a timestamped JPEG sheet "
            "and matching WAV when available. Start 1500 ms before a join to check continuity. "
            "For a minute, review four consecutive 15000 ms windows."
        ),
        "inputSchema": ReviewMedia.model_json_schema(),
    },
    {
        "name": "plan_edit",
        "description": (
            "Dry run a cut or revision without saving. Returns source and output times, cuts inside speech "
            "and signed duration difference from target_ms. Use clips for a new edit, edit_id for a revision."
        ),
        "inputSchema": EditPlan.model_json_schema(),
    },
    {
        "name": "create_edit",
        "description": (
            "Queue a cut from ordered [start_ms, end_ms) video windows. Optional text and Drive image overlays "
            "use assembled timeline milliseconds and normalized coordinates. Review the proxy before mastering."
        ),
        "inputSchema": _NewEdit.model_json_schema(),
    },
    {
        "name": "revise_edit",
        "description": (
            "Render a new version, preserving the original. Replace clips or splice at a zero-based index. "
            "Unspecified fields are inherited. Overlay times stay absolute. Set quality=original for a final export."
        ),
        "inputSchema": Revision.model_json_schema(),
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

class _AssetArgs(Input):
    asset_id: UUID


class _DayNoteArgs(NoteEdit, Input):
    day_date: date


class _ClipNoteArgs(NoteEdit, _AssetArgs):
    pass


class _ClusterArgs(SpeakerClusterUpdate, _AssetArgs):
    pass


class _SpeakerArgs(Input):
    speaker_id: UUID


class _SpeakerUpdateArgs(SpeakerUpdate, _SpeakerArgs):
    pass


class _OperationArgs(Input):
    operation_id: UUID


class _PageArgs(Input):
    limit: int = Field(default=50, ge=1, le=100)
    offset: int = Field(default=0, ge=0)


class _CollectionsArgs(_PageArgs):
    kind: CollectionKind | None = None
    asset_id: UUID | None = None


class _CollectionArgs(Input):
    collection_id: UUID


class _CollectionPageArgs(_CollectionArgs, _PageArgs):
    pass


class _CollectionUpdateArgs(CollectionUpdate, _CollectionArgs):
    pass


class _CollectionItemArgs(_CollectionArgs, _AssetArgs):
    pass


class _AssetUrlArgs(_AssetArgs):
    kind: Literal["original", "proxy", "thumbnail", "keyframe"] = "original"
    frame_ms: int | None = Field(default=None, ge=0)
    download: bool = False


class _PortraitArgs(_SpeakerArgs):
    portrait_id: UUID


class _PortraitFromAssetArgs(PortraitFromAsset, _SpeakerArgs):
    pass


class _VisiblePersonKeyArgs(_AssetArgs, _SpeakerArgs):
    frame_ms: PortraitFrame


class _VisiblePersonArgs(VisualPersonUpdate, _VisiblePersonKeyArgs):
    pass


CATALOG_TOOLS = {
    "get_asset": (_AssetArgs, "Get one asset by ID, including metadata, duration_sec when available, and derivative status."),
    "list_person_portraits": (_SpeakerArgs, "List a person's reference portraits."),
    "get_visual_inbox": (_PageArgs, "List suggested appearances for review."),
    "get_asset_people": (_AssetArgs, "List visible appearances, suggestions, and heard speakers for a clip."),
    "list_day_notes": (Input, "List day notes."),
    "get_clip_note": (_AssetArgs, "Read a clip note."),
    "list_speaker_clusters": (_AssetArgs, "List speaker clusters for a clip."),
    "get_people_inbox": (Input, "List groups of unidentified voices."),
    "list_collections": (_CollectionsArgs, "List collections and saved trips."),
    "get_collection": (_CollectionPageArgs, "Get a collection and its clips."),
    "list_trip_suggestions": (Input, "List suggested trips."),
}
ANNOTATION_TOOLS = {
    "create_portrait_from_asset": (_PortraitFromAssetArgs, "Create a reference portrait from a private media frame."),
    "delete_person_portrait": (_PortraitArgs, "Delete a reference portrait."),
    "set_visible_person": (_VisiblePersonArgs, "Confirm or reject a person's appearance in a frame."),
    "delete_visible_person": (_VisiblePersonKeyArgs, "Remove a person's appearance decision from a frame."),
    "update_day_note": (_DayNoteArgs, "Update a day note."),
    "update_clip_note": (_ClipNoteArgs, "Update a clip note."),
    "update_speaker_cluster": (_ClusterArgs, "Assign or clear a speaker for a clip cluster."),
    "create_person": (SpeakerCreate, "Create a person."),
    "update_person": (_SpeakerUpdateArgs, "Update a person's profile."),
    "delete_person": (_SpeakerArgs, "Delete a person."),
    "resolve_people_inbox": (InboxResolution, "Assign, ignore, or split an inbox group."),
    "undo_people_inbox": (_OperationArgs, "Undo an inbox operation."),
    "create_collection": (CollectionCreate, "Create a collection or trip."),
    "update_collection": (_CollectionUpdateArgs, "Update a collection's metadata."),
    "delete_collection": (_CollectionArgs, "Delete a collection."),
    "add_collection_item": (_CollectionItemArgs, "Add a clip to a collection."),
    "remove_collection_item": (_CollectionItemArgs, "Remove a clip from a collection."),
    "save_trip_suggestion": (TripSave, "Save a suggested trip."),
}
PRESIGN_TOOLS = {"get_asset_url": (_AssetUrlArgs, "Sign a URL for a media asset or keyframe.")}
EDIT_TOOLS = {
    "begin_edit_upload": (EditUploadBegin, "Reserve an edit and sign a conditional upload for an external render."),
    "complete_edit_upload": (EditUploadComplete, "Verify an uploaded render and mark the edit ready."),
}
PARITY_TOOLS = {**CATALOG_TOOLS, **ANNOTATION_TOOLS, **PRESIGN_TOOLS, **EDIT_TOOLS}
TOOLS.extend(
    {"name": name, "description": description, "inputSchema": model.model_json_schema()}
    for name, (model, description) in PARITY_TOOLS.items()
)


# Per-tool scope requirements, identical to the router dependencies.
TOOL_SCOPES: dict[str, Scope] = {
    "search_media": "catalog:read",
    "list_assets": "catalog:read",
    "get_transcript": "catalog:read",
    "get_captions": "catalog:read",
    "create_edit": "edits:write",
    "revise_edit": "edits:write",
    "plan_edit": "catalog:read",
    "review_media": "media:presign",
    "get_edit": "catalog:read",
    "list_edits": "catalog:read",
    "get_edit_captions": "catalog:read",
    "list_speakers": "catalog:read",
    "update_utterance": "annotations:write",
    **dict.fromkeys(CATALOG_TOOLS, "catalog:read"),
    **dict.fromkeys(ANNOTATION_TOOLS, "annotations:write"),
    **dict.fromkeys(PRESIGN_TOOLS, "media:presign"),
    **dict.fromkeys(EDIT_TOOLS, "edits:write"),
}

router = APIRouter(route_class=PrivateRoute)


def _error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": code, "message": message},
    }


def _initialize(params: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(params, dict):
        raise TypeError("params must be an object")
    version = params.get("protocolVersion")
    return {
        "protocolVersion": version if version in SUPPORTED_PROTOCOL_VERSIONS else MCP_PROTOCOL_VERSION,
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
    if name in PARITY_TOOLS:
        return _dispatch_parity_tool(request, principal, db, name, arguments)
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
        presence = arguments.get("presence", "either")
        if presence not in ("visible", "heard", "either"):
            raise HTTPException(422, "presence must be visible, heard, or either")
        return search_media(
            request,
            principal,
            db,
            query,
            source_kind=source_kind,
            asset_id=_as_uuid(arguments.get("asset_id")),
            collection_id=_as_uuid(arguments.get("collection_id")),
            limit=limit,
            rerank=rerank,
            person_id=_as_uuid(arguments.get("person_id")),
            presence=presence,
        )
    if name == "list_assets":
        page = _PageArgs.model_validate({k: arguments[k] for k in ("limit", "offset") if k in arguments})
        media_type = arguments.get("media_type")
        if media_type is not None and media_type not in ("video", "image", "audio"):
            raise HTTPException(422, "media_type must be video, image, or audio")
        return list_assets(
            request,
            principal,
            db,
            media_type=media_type,
            collection_id=_as_uuid(arguments.get("collection_id")),
            offset=page.offset,
            limit=page.limit,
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
    if name == "review_media":
        options = ReviewMedia.model_validate(arguments)
        return review_media(request, principal, db, **options.model_dump())
    if name == "plan_edit":
        return plan_edit(EditPlan.model_validate(arguments), principal, db)
    if name == "create_edit":
        data = _NewEdit.model_validate({key: value for key, value in arguments.items() if value is not None})
        return with_drive_link(enqueue_edit(data, principal, db))
    if name == "revise_edit":
        revision = Revision.model_validate(arguments)
        data = revision.resolve(principal, db)
        return with_drive_link(enqueue_edit(data, principal, db, parent_edit_id=revision.edit_id))
    if name == "get_edit":
        return with_drive_link(get_edit(request, UUID(str(arguments["edit_id"])), principal, db))
    if name == "list_edits":
        page = _PageArgs.model_validate({k: arguments[k] for k in ("limit", "offset") if k in arguments})
        return list_edits(
            principal,
            db,
            offset=page.offset,
            limit=page.limit,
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


def _dispatch_parity_tool(request, principal, db, name, arguments):
    model, _ = PARITY_TOOLS[name]
    values = model.model_validate(arguments).model_dump(exclude_unset=True)
    match name:
        case "get_asset":
            return get_asset(request, values["asset_id"], principal, db)
        case "list_person_portraits":
            return list_person_portraits(values["speaker_id"], request, principal, db)
        case "get_visual_inbox":
            return get_visual_inbox(request, principal, db, **values)
        case "get_asset_people":
            return get_asset_people(values["asset_id"], principal, db)
        case "create_portrait_from_asset":
            return create_portrait_from_asset(values.pop("speaker_id"), PortraitFromAsset(**values), request, principal, db)
        case "delete_person_portrait":
            delete_person_portrait(values["speaker_id"], values["portrait_id"], request, principal, db)
            return {"deleted": True}
        case "set_visible_person":
            return set_visible_person(
                values["asset_id"], values["frame_ms"], values["speaker_id"],
                VisualPersonUpdate(state=values["state"]), principal, db,
            )
        case "delete_visible_person":
            delete_visible_person(values["asset_id"], values["frame_ms"], values["speaker_id"], principal, db)
            return {"deleted": True}
        case "list_day_notes":
            return list_day_notes(principal, db)
        case "get_clip_note":
            return get_asset_note(values["asset_id"], principal, db)
        case "list_speaker_clusters":
            return list_speaker_clusters(values["asset_id"], principal, db)
        case "get_people_inbox":
            return people_inbox(request, principal, db)
        case "list_collections":
            return list_collections(request, principal, db, **values)
        case "get_collection":
            return get_collection(values.pop("collection_id"), request, principal, db, **values)
        case "list_trip_suggestions":
            return list_trip_suggestions(request, principal, db)
        case "update_day_note":
            return patch_day_note(values.pop("day_date"), NoteEdit(**values), principal, db)
        case "update_clip_note":
            return patch_asset_note(values.pop("asset_id"), NoteEdit(**values), principal, db)
        case "update_speaker_cluster":
            return update_speaker_cluster(values.pop("asset_id"), SpeakerClusterUpdate(**values), principal, db)
        case "create_person":
            return create_speaker(SpeakerCreate(**values), principal, db)
        case "update_person":
            return update_speaker(values.pop("speaker_id"), SpeakerUpdate(**values), principal, db)
        case "delete_person":
            delete_speaker(values["speaker_id"], request, principal, db)
            return {"deleted": True}
        case "resolve_people_inbox":
            return resolve_people_inbox(InboxResolution(**values), principal, db)
        case "undo_people_inbox":
            return undo_people_inbox(values["operation_id"], principal, db)
        case "create_collection":
            return create_collection(CollectionCreate(**values), request, principal, db)
        case "update_collection":
            return update_collection(values.pop("collection_id"), CollectionUpdate(**values), request, principal, db)
        case "delete_collection":
            delete_collection(values["collection_id"], principal, db)
            return {"deleted": True}
        case "add_collection_item":
            add_collection_item(values["collection_id"], values["asset_id"], principal, db)
            return {"ok": True}
        case "remove_collection_item":
            remove_collection_item(values["collection_id"], values["asset_id"], principal, db)
            return {"ok": True}
        case "save_trip_suggestion":
            return save_trip(TripSave(**values), request, Response(), principal, db)
        case "get_asset_url":
            return get_asset_url(request, principal=principal, db=db, **values)
        case "begin_edit_upload":
            return begin_edit_upload(EditUploadBegin(**values), request, principal, db)
        case "complete_edit_upload":
            return complete_edit_upload(EditUploadComplete(**values), request, principal, db)
    raise ValueError(f"Unknown tool: {name}")


def _without_signed_urls(result: Any) -> Any:
    if isinstance(result, list):
        return [_without_signed_urls(item) for item in result]
    if isinstance(result, dict):
        return {
            key: _without_signed_urls(value)
            for key, value in result.items()
            if key not in {"url", "output_url", "proxy_url", "cover_thumbnail_url"}
        }
    return result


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
    if not principal.permits(scope) or (name in {"review_media", "revise_edit"} and not principal.permits("catalog:read")):
        return _tool_error("Token scope is insufficient")

    try:
        result = _dispatch_tool(request, principal, db, name, arguments)
    except HTTPException as exc:
        return _tool_error(exc.detail)
    except ValidationError as exc:
        return _tool_error(_validation_detail(exc))
    if name in {"get_edit", "get_people_inbox", "list_collections", "get_collection", "list_trip_suggestions"}:
        if not principal.permits("media:presign"):
            result = _without_signed_urls(result)
    if name == "review_media":
        return {**result, "isError": False}
    return _tool_result(result)


def _call_method(
    request: Request,
    principal: Principal,
    db,
    method: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    if method == "initialize":
        return _initialize(params)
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
    principal: InternalMcpAuthenticated,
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
