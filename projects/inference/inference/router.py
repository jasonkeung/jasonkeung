import json
import os
import re

import anyio
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .store import ConnectionProblem, OWNER_EMAIL, RESOURCE, Store

router = APIRouter()
bearer = HTTPBearer(auto_error=False)
MAX_BODY_BYTES = 4 * 1024 * 1024
MAX_CONCURRENT = 4
MIN_GPT_VERSION = (6, 1)
MIN_GEMINI_VERSION = (4, 0)
GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
_GPT_VERSION_RE = re.compile(r"^gpt-(\d+)(?:\.(\d+))?(?:$|[-_])")
_GEMINI_VERSION_RE = re.compile(r"^gemini-(\d+)(?:\.(\d+))?(?:$|[-_])")
UNSUPPORTED_FIELDS = {
    "background", "conversation", "max_output_tokens", "max_tool_calls", "metadata", "moderation",
    "multi_agent", "prompt", "prompt_cache_retention", "temperature",
    "top_logprobs", "top_p", "truncation", "user", "previous_response_id",
}


def gemini_api_key() -> str:
    return os.getenv("GEMINI_API_KEY", "").strip()


def normalize_gemini_model(model: str) -> str:
    cleaned = model.strip()
    return cleaned[7:] if cleaned.lower().startswith("models/") else cleaned


def is_allowed_gemini_model(model: str) -> bool:
    normalized = normalize_gemini_model(model).lower()
    if normalized == "gemini-helium" or normalized.startswith(("gemini-helium-", "gemini-helium_")):
        return True
    match = _GEMINI_VERSION_RE.match(normalized)
    if not match:
        return False
    return (int(match.group(1)), int(match.group(2) or 0)) >= MIN_GEMINI_VERSION


def get_store():
    return Store()


def verify_owner_token(token: str) -> tuple[str | None, bool]:
    supabase_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    apikey = (
        os.getenv("SUPABASE_ANON_KEY")
        or os.getenv("SUPABASE_PUBLISHABLE_KEY")
        or os.getenv("SUPABASE_SERVICE_KEY")
        or ""
    ).strip()
    if not supabase_url or not apikey:
        raise HTTPException(503, "Owner authentication is not configured")
    try:
        response = httpx.get(
            f"{supabase_url}/auth/v1/user",
            headers={"apikey": apikey, "Authorization": f"Bearer {token}"},
            timeout=5.0,
        )
    except httpx.HTTPError:
        raise HTTPException(503, "Owner authentication unavailable") from None
    if response.status_code != 200:
        raise HTTPException(401, "Invalid authentication token")
    try:
        user = response.json()
    except ValueError:
        raise HTTPException(401, "Invalid authentication token") from None
    email = user.get("email")
    confirmed = bool(user.get("email_confirmed_at")) and not bool(user.get("is_anonymous"))
    return email, confirmed


def get_owner_verifier():
    return verify_owner_token


def require_owner(
    credentials: HTTPAuthorizationCredentials = Depends(bearer),
    verifier=Depends(get_owner_verifier),
):
    if not credentials:
        raise HTTPException(401, "Sign in required")
    try:
        email, confirmed = verifier(credentials.credentials)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(401, "Invalid authentication token") from None
    if email != OWNER_EMAIL or not confirmed:
        raise HTTPException(403, "Only the owner can manage inference")


def require_key(credentials: HTTPAuthorizationCredentials = Depends(bearer), store: Store = Depends(get_store)):
    if not credentials or len(credentials.credentials) != 50 or not credentials.credentials.startswith("jk_inf_"):
        raise HTTPException(401, "Invalid inference key")
    if not store.authenticate(credentials.credentials):
        raise HTTPException(401, "Invalid inference key")


def private_json(payload, status=200):
    return JSONResponse(payload, status_code=status, headers={"Cache-Control": "no-store"})


class KeyRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)


@router.get("/admin", dependencies=[Depends(require_owner)])
def status(store: Store = Depends(get_store)):
    return private_json({**store.status(), "gemini_configured": bool(gemini_api_key())})


@router.post("/admin/keys", dependencies=[Depends(require_owner)])
def create_key(body: KeyRequest, store: Store = Depends(get_store)):
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Name is required")
    try:
        return private_json(store.create_key(name), 201)
    except ConnectionProblem as error:
        raise HTTPException(error.status, error.code) from None


@router.delete("/admin/keys/{key_id}", dependencies=[Depends(require_owner)])
def revoke_key(key_id: str, store: Store = Depends(get_store)):
    if not store.revoke_key(key_id):
        raise HTTPException(404, "Key not found")
    return private_json({"revoked": True})


@router.post("/admin/disconnect", dependencies=[Depends(require_owner)])
def disconnect(store: Store = Depends(get_store)):
    return private_json(store.disconnect())


def api_error(code, status=400):
    return private_json({"error": {"message": code.replace("_", " "), "type": "proxy_error", "code": code}}, status)


def upstream_headers(response):
    return {**{name: response.headers[name] for name in ("x-request-id", "openai-request-id", "retry-after", "content-type")
               if name in response.headers}, "Cache-Control": "no-store", "X-Accel-Buffering": "no"}


async def token_or_error(store):
    try:
        return await run_in_threadpool(store.access_token)
    except ConnectionProblem as error:
        return api_error(error.code, error.status)


def is_allowed_model(model: str) -> bool:
    match = _GPT_VERSION_RE.match(model.strip().lower())
    if not match:
        return False
    return (int(match.group(1)), int(match.group(2) or 0)) >= MIN_GPT_VERSION


async def fetch_openai_models(store: Store):
    token = await token_or_error(store)
    if isinstance(token, Response):
        return None, token
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.get(RESOURCE + "/models", headers={"Authorization": "Bearer " + token})
        if response.is_error:
            return None, Response(response.content, status_code=response.status_code, headers=upstream_headers(response))
        catalog = response.json()["models"]
        return [
            {"id": item["slug"], "object": "model", "created": 0, "owned_by": "openai",
             "display_name": item.get("display_name", item["slug"])}
            for item in catalog if item.get("visibility") == "list" and is_allowed_model(item["slug"])
        ], None
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return None, api_error("upstream_models_unavailable", 502)


async def fetch_gemini_models(api_key: str):
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.get(
                GEMINI_OPENAI_BASE_URL + "/models",
                headers={"Authorization": "Bearer " + api_key},
            )
        if response.is_error:
            return None, Response(response.content, status_code=response.status_code, headers=upstream_headers(response))
        catalog = response.json()["data"]
        items, seen = [], set()
        for item in catalog:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            model_id = normalize_gemini_model(item["id"])
            if model_id in seen or not is_allowed_gemini_model(model_id):
                continue
            seen.add(model_id)
            items.append({
                "id": model_id,
                "object": "model",
                "created": 0,
                "owned_by": "google",
                "display_name": item.get("display_name", model_id),
            })
        return items, None
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return None, api_error("upstream_models_unavailable", 502)


@router.get("/v1/models", dependencies=[Depends(require_key)])
async def models(store: Store = Depends(get_store)):
    gemini_key = gemini_api_key()
    openai_models, openai_error = await fetch_openai_models(store)
    if not gemini_key:
        if openai_error is not None:
            return openai_error
        return private_json({"object": "list", "data": openai_models})
    gemini_models, gemini_error = await fetch_gemini_models(gemini_key)
    if openai_models is None and gemini_models is None:
        return gemini_error or openai_error
    return private_json({"object": "list", "data": [*(openai_models or []), *(gemini_models or [])]})


def validate_tools(tools, allow_flat=False):
    if not isinstance(tools, list):
        return "tools_must_be_an_array"
    allowed = {"namespace", "web_search", "web_search_preview"}
    if allow_flat:
        allowed |= {"function", "custom"}
    for tool in tools:
        if not isinstance(tool, dict) or tool.get("type") not in allowed:
            return "unsupported_tool_type"
        if tool["type"] == "namespace":
            nested = tool.get("tools", [])
            if not isinstance(nested, list) or any(
                not isinstance(t, dict) or t.get("type") not in {"function", "custom"} for t in nested
            ):
                return "namespace_supports_function_and_custom_tools_only"
    return None


def validate_body(body):
    if not isinstance(body, dict):
        return "body_must_be_an_object"
    if set(body) & UNSUPPORTED_FIELDS:
        return "unsupported_fields_" + "_".join(sorted(set(body) & UNSUPPORTED_FIELDS))
    safety_identifier = body.get("safety_identifier")
    if safety_identifier is not None:
        if not isinstance(safety_identifier, str):
            return "safety_identifier_must_be_string_or_null"
        if len(safety_identifier) > 128:
            return "safety_identifier_too_long"
    if body.get("stream") is not True or body.get("store") is not False:
        return "requires_stream_true_and_store_false"
    if not isinstance(body.get("model"), str) or not body["model"].strip():
        return "model_required"
    if not is_allowed_model(body["model"]):
        return "model_not_allowed"
    if not isinstance(body.get("input"), list) or not body["input"]:
        return "input_must_be_a_nonempty_array"
    tool_error = validate_tools(body.get("tools", []), allow_flat=True)
    if tool_error:
        return tool_error
    for item in body["input"]:
        if not isinstance(item, dict):
            return "input_items_must_be_objects"
        if item.get("role") == "system":
            return "use_instructions_or_developer_messages"
        if item.get("type") == "additional_tools":
            tool_error = validate_tools(item.get("tools", []), allow_flat=True)
            if tool_error:
                return tool_error
        content = item.get("content")
        if isinstance(content, list) and any(
            isinstance(part, dict) and part.get("type") in {"input_audio", "input_video", "audio", "video"}
            for part in content
        ):
            return "audio_and_video_are_not_supported"
    return None


async def read_json_body(request: Request):
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            return None, api_error("request_too_large", 413)
        chunks.append(chunk)
    try:
        return json.loads(b"".join(chunks)), None
    except (ValueError, UnicodeDecodeError):
        return None, api_error("invalid_json")


def validate_chat_completions_body(body):
    if not isinstance(body, dict):
        return "body_must_be_an_object"
    if not isinstance(body.get("model"), str) or not body["model"].strip():
        return "model_required"
    if not is_allowed_gemini_model(body["model"]):
        return "model_not_allowed"
    if "stream" in body and not isinstance(body["stream"], bool):
        return "stream_must_be_a_boolean"
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages:
        return "messages_must_be_a_nonempty_array"
    if any(not isinstance(item, dict) for item in messages):
        return "messages_items_must_be_objects"
    return None


@router.post("/v1/responses", dependencies=[Depends(require_key)])
async def responses(request: Request, store: Store = Depends(get_store)):
    body, body_error = await read_json_body(request)
    if body_error is not None:
        return body_error
    error = validate_body(body)
    if error:
        return api_error(error)
    # This service runs one Uvicorn worker; the limit includes open upstream streams.
    active = getattr(request.app.state, "inference_active", 0)
    if active >= MAX_CONCURRENT:
        return api_error("proxy_concurrency_limit", 429)
    request.app.state.inference_active = active + 1
    client = httpx.AsyncClient(timeout=httpx.Timeout(120, connect=15), follow_redirects=False)
    response = None
    handed_off = False
    try:
        token = await token_or_error(store)
        if isinstance(token, Response):
            return token
        # Subscription requests identify this owner through OAuth; this API-only attribution field is unsupported upstream.
        upstream_body = {key: value for key, value in body.items() if key != "safety_identifier"}
        flat_tools = [tool for tool in body.get("tools", []) if tool["type"] in {"function", "custom"}]
        if flat_tools:
            # Developer declarations preserve unqualified tool names and apply before replayed call history.
            upstream_body["tools"] = [tool for tool in body["tools"] if tool["type"] not in {"function", "custom"}]
            upstream_body["input"] = [{"type": "additional_tools", "role": "developer", "tools": flat_tools}, *body["input"]]
        upstream_request = client.build_request("POST", RESOURCE + "/responses", json=upstream_body, headers={
            "Authorization": "Bearer " + token, "Accept": "text/event-stream",
        })
        response = await client.send(upstream_request, stream=True)
        if response.is_error:
            content = await response.aread()
            return Response(content, status_code=response.status_code, headers=upstream_headers(response))
        content_type = response.headers.get("content-type", "").lower()
        if content_type and "text/event-stream" not in content_type:
            return api_error("upstream_stream_expected", 502)
        iterator = response.aiter_bytes()
        prefix = b""
        if not content_type:
            # The direct subscription route can omit Content-Type on valid SSE.
            while b"\n" not in prefix:
                try:
                    prefix += await anext(iterator)
                except StopAsyncIteration:
                    return api_error("upstream_stream_expected", 502)
                if len(prefix) > 64 * 1024:
                    return api_error("upstream_stream_expected", 502)
            first_line = prefix.lstrip().split(b"\n", 1)[0]
            if not first_line.startswith((b"event:", b"data:", b":", b"id:", b"retry:")):
                return api_error("upstream_stream_expected", 502)

        async def stream():
            try:
                if prefix:
                    yield prefix
                async for chunk in iterator:
                    yield chunk
            except httpx.HTTPError:
                yield b'event: error\ndata: {"type":"error","code":"proxy_upstream_interrupted","message":"Upstream stream interrupted; completion was not confirmed."}\n\n'
            finally:
                try:
                    with anyio.CancelScope(shield=True):
                        await response.aclose()
                        await client.aclose()
                finally:
                    request.app.state.inference_active -= 1

        handed_off = True
        headers = upstream_headers(response)
        headers["content-type"] = "text/event-stream; charset=utf-8"
        return StreamingResponse(stream(), status_code=response.status_code, headers=headers)
    except httpx.HTTPError:
        return api_error("upstream_unavailable", 502)
    finally:
        if not handed_off:
            try:
                with anyio.CancelScope(shield=True):
                    if response is not None:
                        await response.aclose()
                    await client.aclose()
            finally:
                request.app.state.inference_active -= 1


@router.post("/v1/chat/completions", dependencies=[Depends(require_key)])
async def chat_completions(request: Request):
    body, body_error = await read_json_body(request)
    if body_error is not None:
        return body_error
    error = validate_chat_completions_body(body)
    if error:
        return api_error(error)
    api_key = gemini_api_key()
    if not api_key:
        return api_error("gemini_api_key_not_configured", 503)
    active = getattr(request.app.state, "inference_active", 0)
    if active >= MAX_CONCURRENT:
        return api_error("proxy_concurrency_limit", 429)
    request.app.state.inference_active = active + 1
    client = httpx.AsyncClient(timeout=httpx.Timeout(120, connect=15), follow_redirects=False)
    response = None
    handed_off = False
    try:
        is_stream = bool(body.get("stream", False))
        upstream_body = {key: value for key, value in body.items() if key != "safety_identifier"}
        upstream_body["model"] = normalize_gemini_model(body["model"])
        req_headers = {"Authorization": "Bearer " + api_key}
        if is_stream:
            req_headers["Accept"] = "text/event-stream"
        upstream_request = client.build_request(
            "POST",
            GEMINI_OPENAI_BASE_URL + "/chat/completions",
            json=upstream_body,
            headers=req_headers,
        )
        response = await client.send(upstream_request, stream=is_stream)
        if response.is_error:
            content = await response.aread() if is_stream else response.content
            return Response(content, status_code=response.status_code, headers=upstream_headers(response))
        if not is_stream:
            return Response(response.content, status_code=response.status_code, headers=upstream_headers(response))
        content_type = response.headers.get("content-type", "").lower()
        if content_type and "text/event-stream" not in content_type:
            return api_error("upstream_stream_expected", 502)
        iterator = response.aiter_bytes()

        async def stream():
            try:
                async for chunk in iterator:
                    yield chunk
            except httpx.HTTPError:
                yield b'data: {"error":{"type":"proxy_error","code":"proxy_upstream_interrupted","message":"Upstream stream interrupted; completion was not confirmed."}}\n\n'
            finally:
                try:
                    with anyio.CancelScope(shield=True):
                        await response.aclose()
                        await client.aclose()
                finally:
                    request.app.state.inference_active -= 1

        handed_off = True
        headers = upstream_headers(response)
        headers["content-type"] = "text/event-stream; charset=utf-8"
        return StreamingResponse(stream(), status_code=response.status_code, headers=headers)
    except httpx.HTTPError:
        return api_error("upstream_unavailable", 502)
    finally:
        if not handed_off:
            try:
                with anyio.CancelScope(shield=True):
                    if response is not None:
                        await response.aclose()
                    await client.aclose()
            finally:
                request.app.state.inference_active -= 1
