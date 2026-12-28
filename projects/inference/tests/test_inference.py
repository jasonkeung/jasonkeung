import fcntl
import json
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace

import httpx
import anyio
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.testclient import TestClient

from inference import cli
from inference import router as routes
from inference.store import ConnectionProblem, OWNER_EMAIL, REQUIRED_SCOPES, Store


def registration(**updates):
    return {"client_id": "oaiapp_test", "subject": "subject", "email": OWNER_EMAIL,
            "access_token": "upstream-secret", "refresh_token": "refresh-secret",
            "id_token": "id-secret", "scopes": list(REQUIRED_SCOPES),
            "expires_at": time.time() + 3600, **updates}


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "private")


@pytest.fixture
def client(store, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    app = FastAPI()
    app.include_router(routes.router, prefix="/inference")
    app.dependency_overrides[routes.get_store] = lambda: store

    def verify_owner(token):
        if token == "owner":
            return OWNER_EMAIL, True
        if token == "operator":
            return "jason.keungg+test@gmail.com", True
        if token == "other":
            return "other@example.com", True
        raise ValueError("Invalid")

    app.dependency_overrides[routes.get_owner_verifier] = lambda: verify_owner
    with TestClient(app) as test_client:
        yield test_client


def test_oauth_callback_requires_state_and_issued_client():
    assert cli.callback_values("code=abc&state=state&client_id=oaiapp_one", "state", None) == ("abc", "oaiapp_one")
    assert cli.callback_values("code=abc&state=state", "state", "oaiapp_one") == ("abc", "oaiapp_one")
    for query, old in [("code=abc&state=wrong&client_id=oaiapp_one", None),
                       ("code=abc&state=state", None),
                       ("code=abc&state=state&client_id=dynamic_agent_client", None),
                       ("code=abc&state=state&client_id=oaiapp_other", "oaiapp_one"),
                       ("error=access_denied&state=state", None),
                       ("code=abc&state=state&state=state&client_id=oaiapp_one", None)]:
        with pytest.raises(ValueError):
            cli.callback_values(query, "state", old)


def test_identity_signature_issuer_audience_expiry_nonce_and_account(monkeypatch):
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(cli.jwt, "PyJWKClient", lambda *_a, **_k: SimpleNamespace(
        get_signing_key_from_jwt=lambda _token: SimpleNamespace(key=private.public_key())))
    claims = {"iss": cli.ISSUER, "aud": "oaiapp_test", "exp": time.time() + 600,
              "sub": "subject", "nonce": "nonce", "email": OWNER_EMAIL, "email_verified": True}
    def token(**changes):
        return jwt.encode({**claims, **changes}, private, algorithm="RS256")
    assert cli.validate_identity(token(), "oaiapp_test", "nonce")["sub"] == "subject"
    for changes in [{"iss": "wrong"}, {"aud": "wrong"}, {"exp": 1}, {"nonce": "wrong"},
                    {"email": "other@example.com"}, {"email_verified": False}]:
        with pytest.raises((ValueError, jwt.PyJWTError)):
            cli.validate_identity(token(**changes), "oaiapp_test", "nonce")
    with pytest.raises(ValueError):
        cli.validate_identity(token(), "oaiapp_test", "nonce", {"subject": "other"})


def test_protected_write_and_transfer_preserves_vm_id(store, tmp_path):
    staged = tmp_path / "local" / "credentials.json"
    cli.protected_write(staged, {"secret": "value"})
    assert staged.stat().st_mode & 0o777 == 0o600
    assert staged.parent.stat().st_mode & 0o777 == 0o700
    original = store.prepare()["host_id"]
    store.install(registration(), original)
    assert store.prepare()["host_id"] == original
    with pytest.raises(ValueError):
        store.install(registration(), "wrong-host")
    assert "access_token" not in store.status()


def test_management_and_keys_are_separate_authorities(client, store):
    assert client.get("/inference/admin").status_code == 401
    assert client.get("/inference/admin", headers={"Authorization": "Bearer other"}).status_code == 403
    result = client.post("/inference/admin/keys", json={"name": "App"}, headers={"Authorization": "Bearer owner"})
    assert result.status_code == 201
    assert result.headers["cache-control"] == "no-store"
    data = result.json()
    assert len(data["key"]) == 50
    assert data["key"] not in (store.directory / "state.json").read_text()
    key_header = {"Authorization": "Bearer " + data["key"]}
    assert client.get("/inference/admin", headers=key_header).status_code == 401
    assert client.get("/inference/v1/models", headers={"Authorization": "Bearer owner"}).status_code == 401
    assert client.get("/inference/v1/models", headers=key_header).status_code == 503
    assert client.delete("/inference/admin/keys/" + data["id"], headers={"Authorization": "Bearer owner"}).status_code == 200
    assert client.get("/inference/v1/models", headers=key_header).status_code == 401
    listing = client.get("/inference/admin", headers={"Authorization": "Bearer owner"}).json()
    assert "digest" not in listing["keys"][0]
    assert data["key"] not in json.dumps(listing)


def test_refresh_is_serialized_and_survives_restart(store, monkeypatch):
    store.install(registration(expires_at=0), store.prepare()["host_id"])
    calls = []
    refreshing = Event()
    release_refresh = Event()

    def refresh(_url, **kwargs):
        calls.append(kwargs["data"])
        refreshing.set()
        assert release_refresh.wait(timeout=5), "Test did not release the refresh request"
        return httpx.Response(200, json={"access_token": "new-access", "refresh_token": "new-refresh", "expires_in": 3600})

    monkeypatch.setattr("inference.store.httpx.post", refresh)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(store.access_token)
        try:
            assert refreshing.wait(timeout=5), "Store did not start the refresh request"
            with (store.directory / "state.lock").open("a") as contender:
                with pytest.raises(BlockingIOError):
                    fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
            second = pool.submit(Store(store.directory).access_token)
        finally:
            release_refresh.set()
        assert first.result(timeout=5) == second.result(timeout=5) == "new-access"
    assert len(calls) == 1
    assert calls[0]["refresh_token"] == "refresh-secret"
    assert Store(store.directory).access_token() == "new-access"
    assert (store.directory / "state.json").stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize("code,cleared", [("invalid_grant", True), ("refresh_token_reused", True),
                                         ("temporarily_unavailable", False), ("invalid_client", False)])
def test_refresh_errors_preserve_only_recoverable_credentials(store, monkeypatch, code, cleared):
    store.install(registration(expires_at=0), store.prepare()["host_id"])
    monkeypatch.setattr("inference.store.httpx.post", lambda *_a, **_k: httpx.Response(400, json={"error": code}))
    with pytest.raises(ConnectionProblem):
        store.access_token()
    assert store.status()["connected"] is not cleared
    assert store.prepare()["registration"]["client_id"] == "oaiapp_test"


def test_disconnect_clears_tokens_even_when_remote_unavailable(store, monkeypatch):
    store.install(registration(), store.prepare()["host_id"])
    monkeypatch.setattr("inference.store.httpx.get", lambda *_a, **_k: (_ for _ in ()).throw(httpx.ConnectError("offline")))
    assert store.disconnect() == {"remote_revocation_confirmed": False}
    assert not store.status()["connected"]
    assert "id_token" not in store.prepare()["registration"]


def test_supported_responses_and_explicit_rejections():
    base = {"model": "gpt-6.1-sol", "stream": True, "store": False,
            "input": [{"role": "user", "content": [{"type": "input_image", "image_url": "data:image/png;base64,x"}]}]}
    assert routes.validate_body(base) is None
    assert routes.validate_body({**base, "model": "gpt-6.3-astra"}) is None
    assert routes.validate_body({**base, "model": "gpt-7-sol"}) is None
    assert routes.validate_body({**base, "tools": [{"type": "namespace", "name": "app", "tools": [{"type": "function", "name": "read"}]}]}) is None
    for extra in [{"stream": False}, {"store": True}, {"temperature": 0.7}, {"previous_response_id": "resp_1"},
                  {"model": "gpt-6-astra"}, {"model": "gpt-6-sol"}, {"model": "gpt-5.6-luna"}, {"model": "gpt-4o"},
                  {"tools": [{"type": "code_interpreter"}]}, {"input": [{"role": "system", "content": "x"}]}]:
        assert routes.validate_body({**base, **extra})


def test_body_size_counts_actual_bytes(client, store, monkeypatch):
    key = store.create_key("size")["key"]
    monkeypatch.setattr(routes, "MAX_BODY_BYTES", 30)
    result = client.post("/inference/v1/responses", content=b"x" * 31,
                         headers={"Authorization": "Bearer " + key, "Content-Length": "1"})
    assert result.status_code == 413


_REAL_ASYNC_CLIENT = httpx.AsyncClient


def mock_upstream(monkeypatch, handler):
    monkeypatch.setattr(routes.httpx, "AsyncClient", lambda **kwargs: _REAL_ASYNC_CLIENT(
        transport=httpx.MockTransport(handler), **kwargs))


def test_stream_and_upstream_errors_pass_through(client, store, monkeypatch):
    store.install(registration(), store.prepare()["host_id"])
    header = {"Authorization": "Bearer " + store.create_key("stream")["key"]}
    body = {"model": "gpt-6.2-sol", "input": [{"role": "user", "content": "hello"}], "stream": True, "store": False}
    events = b'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n'
    captured = []
    def handler(request):
        captured.append(request)
        return httpx.Response(200, content=events, headers={"Content-Type": "text/event-stream", "openai-request-id": "req_example"})
    mock_upstream(monkeypatch, handler)
    response = client.post("/inference/v1/responses", json=body, headers=header)
    assert response.status_code == 200 and response.content == events
    assert response.headers["openai-request-id"] == "req_example"
    assert captured[0].headers["authorization"] == "Bearer upstream-secret"
    assert json.loads(captured[0].content) == body
    assert client.app.state.inference_active == 0


@pytest.mark.parametrize("identifier", ["client-user-123", "", "a" * 128, None])
def test_safety_identifier_is_accepted_but_only_it_is_omitted_upstream(client, store, monkeypatch, identifier):
    store.install(registration(), store.prepare()["host_id"])
    body = {
        "model": "gpt-6.2-sol", "stream": True, "store": False,
        "input": [{"role": "user", "content": [{"type": "input_text", "text": "Hello"}]}],
        "instructions": "Be concise", "reasoning": {"effort": "low"},
        "text": {"format": {"type": "text"}}, "safety_identifier": identifier,
        "tools": [{"type": "namespace", "name": "app", "description": "Local tools",
                   "tools": [{"type": "function", "name": "read", "parameters": {"type": "object"}}]}],
    }
    captured = []
    events = b'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n'
    def handler(request):
        captured.append(json.loads(request.content))
        return httpx.Response(200, content=events, headers={"Content-Type": "text/event-stream"})
    mock_upstream(monkeypatch, handler)
    response = client.post("/inference/v1/responses", json=body,
                           headers={"Authorization": "Bearer " + store.create_key("compatibility")["key"]})
    assert response.status_code == 200 and response.content == events
    assert len(captured) == 1
    assert "safety_identifier" not in captured[0]
    assert {**captured[0], "safety_identifier": identifier} == body
    assert body["safety_identifier"] == identifier


@pytest.mark.parametrize("identifier", [123, False, [], {}, "a" * 129])
def test_malformed_safety_identifier_is_rejected(client, store, identifier):
    response = client.post("/inference/v1/responses", json={
        "model": "gpt-6.2-sol", "input": [{"role": "user", "content": "Hello"}],
        "stream": True, "store": False, "safety_identifier": identifier,
    }, headers={"Authorization": "Bearer " + store.create_key("invalid")["key"]})
    assert response.status_code == 400
    expected = "safety_identifier_too_long" if isinstance(identifier, str) else "safety_identifier_must_be_string_or_null"
    assert response.json()["error"]["code"] == expected


def test_safety_identifier_does_not_bypass_other_unsupported_fields(client, store):
    response = client.post("/inference/v1/responses", json={
        "model": "gpt-6.2-sol", "input": [{"role": "user", "content": "Hello"}],
        "stream": True, "store": False, "safety_identifier": "client-user-123", "temperature": 0.7,
    }, headers={"Authorization": "Bearer " + store.create_key("unsupported")["key"]})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_fields_temperature"


@pytest.mark.parametrize("tool_type", ["function", "custom"])
def test_flat_tools_preserve_full_warp_style_call_and_output_cycle(client, store, monkeypatch, tool_type):
    store.install(registration(), store.prepare()["host_id"])
    tool = {"type": tool_type, "name": "echo_test", "description": "Return supplied text"}
    if tool_type == "function":
        tool.update(parameters={"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}, strict=False)
        call = {"type": "function_call", "id": "fc_item", "call_id": "call_keep_exact",
                "name": "echo_test", "arguments": '{"text":"tool-ready"}', "status": "completed"}
        output = {"type": "function_call_output", "call_id": call["call_id"], "output": "tool-ready"}
    else:
        tool["format"] = {"type": "grammar", "syntax": "regex", "definition": "[a-z-]+"}
        call = {"type": "custom_tool_call", "id": "ct_item", "call_id": "call_keep_exact",
                "name": "echo_test", "input": "tool-ready"}
        output = {"type": "custom_tool_call_output", "call_id": call["call_id"], "output": "tool-ready"}
    namespace = {"type": "namespace", "name": "other_tools", "description": "Other tools", "tools": [
        {"type": "function", "name": "other", "parameters": {"type": "object"}, "strict": True},
    ]}
    request_body = {
        "model": "gpt-6.2-sol", "stream": True, "store": False, "safety_identifier": "warp-user",
        "input": [{"role": "user", "content": "Use echo_test, then return its output"}],
        "instructions": "Use the local tool", "parallel_tool_calls": False,
        "tools": [{"type": "web_search"}, tool, namespace],
        "tool_choice": {"type": tool_type, "name": "echo_test"},
    }
    def sse(events):
        return b"".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode() for event in events)
    argument_field = "arguments" if tool_type == "function" else "input"
    delta_type = "response.function_call_arguments.delta" if tool_type == "function" else "response.custom_tool_call_input.delta"
    first_events = sse([
        {"type": "response.output_item.added", "output_index": 0, "item": {**call, argument_field: ""}},
        {"type": delta_type, "output_index": 0, "item_id": call["id"], "delta": call[argument_field]},
        {"type": "response.output_item.done", "output_index": 0, "item": call},
        {"type": "response.completed", "response": {"status": "completed", "output": []}},
    ])
    final_events = sse([
        {"type": "response.output_text.delta", "delta": "tool-ready"},
        {"type": "response.completed", "response": {"status": "completed", "output": []}},
    ])
    captured = []
    def handler(request):
        captured.append(json.loads(request.content))
        return httpx.Response(200, content=first_events if len(captured) == 1 else final_events,
                              headers={"Content-Type": "text/event-stream"})
    mock_upstream(monkeypatch, handler)
    headers = {"Authorization": "Bearer " + store.create_key("tool cycle")["key"]}
    response = client.post("/inference/v1/responses", json=request_body, headers=headers)
    assert response.status_code == 200 and response.content == first_events
    emitted = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    returned_call = next(event["item"] for event in emitted if event["type"] == "response.output_item.done")
    assert returned_call == call
    assert "".join(event["delta"] for event in emitted if event["type"] == delta_type) == call[argument_field]
    replay_call = {key: value for key, value in returned_call.items() if key not in {"id", "status"}}
    second_body = {**request_body, "input": [*request_body["input"], replay_call, output], "tool_choice": "none"}
    response = client.post("/inference/v1/responses", json=second_body, headers=headers)
    assert response.status_code == 200 and response.content == final_events
    for original, forwarded in zip((request_body, second_body), captured, strict=True):
        assert forwarded["input"][0] == {"type": "additional_tools", "role": "developer", "tools": [tool]}
        assert forwarded["input"][1:] == original["input"]
        assert forwarded["tools"] == [{"type": "web_search"}, namespace]
        assert forwarded["tool_choice"] == original["tool_choice"]
        assert {key: value for key, value in forwarded.items() if key not in {"input", "tools"}} == {
            key: value for key, value in original.items() if key not in {"input", "tools", "safety_identifier"}
        }
    assert captured[1]["input"][-2]["call_id"] == captured[1]["input"][-1]["call_id"] == "call_keep_exact"
    assert request_body["tools"] == [{"type": "web_search"}, tool, namespace]


@pytest.mark.parametrize("choice", ["auto", "required", "none", {"type": "function", "name": "echo_test"},
                                    {"type": "allowed_tools", "mode": "required", "tools": [{"type": "function", "name": "echo_test"}]}])
def test_flat_tool_adapter_preserves_choices_and_later_declaration_overrides(client, store, monkeypatch, choice):
    store.install(registration(), store.prepare()["host_id"])
    initial_tool = {"type": "function", "name": "echo_test", "parameters": {"type": "object"}, "strict": False}
    later_tool = {**initial_tool, "description": "A later version", "strict": True}
    history = [
        {"type": "function_call", "name": "echo_test", "call_id": "old-call", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "old-call", "output": "old-result"},
        {"type": "additional_tools", "role": "developer", "tools": [later_tool]},
        {"role": "user", "content": "Continue"},
    ]
    captured = []
    def handler(request):
        captured.append(json.loads(request.content))
        return httpx.Response(200, content=b'event: response.completed\ndata: {"type":"response.completed"}\n\n')
    mock_upstream(monkeypatch, handler)
    response = client.post("/inference/v1/responses", json={
        "model": "gpt-6.2-sol", "stream": True, "store": False, "tools": [initial_tool],
        "input": history, "tool_choice": choice,
    }, headers={"Authorization": "Bearer " + store.create_key("tool choice")["key"]})
    assert response.status_code == 200
    assert captured[0]["input"] == [{"type": "additional_tools", "role": "developer", "tools": [initial_tool]}, *history]
    assert captured[0]["tool_choice"] == choice
    assert captured[0]["tools"] == []


@pytest.mark.parametrize("unsupported", ["code_interpreter", "file_search", "mcp", "tool_search", "image_generation"])
def test_flat_tools_do_not_hide_unsupported_hosted_tools(client, store, unsupported):
    response = client.post("/inference/v1/responses", json={
        "model": "gpt-6.2-sol", "stream": True, "store": False,
        "input": [{"role": "user", "content": "Hello"}],
        "tools": [{"type": "function", "name": "echo_test", "parameters": {"type": "object"}}, {"type": unsupported}],
    }, headers={"Authorization": "Bearer " + store.create_key("unsupported hosted tool")["key"]})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unsupported_tool_type"


def test_admission_error_preserves_shape_status_and_request_id(client, store, monkeypatch):
    store.install(registration(), store.prepare()["host_id"])
    header = {"Authorization": "Bearer " + store.create_key("error")["key"]}
    mock_upstream(monkeypatch, lambda _request: httpx.Response(429, json={"detail": "Quota exhausted"},
                  headers={"x-request-id": "req_limit", "retry-after": "60"}))
    response = client.post("/inference/v1/responses", json={"model": "gpt-6.2-sol", "input": [{}], "stream": True, "store": False}, headers=header)
    assert response.status_code == 429 and response.json() == {"detail": "Quota exhausted"}
    assert response.headers["retry-after"] == "60"
    assert response.headers["x-request-id"] == "req_limit"
    assert client.app.state.inference_active == 0


@pytest.mark.parametrize("content,accepted", [
    (b'event: response.completed\ndata: {"type":"response.completed"}\n\n', True),
    (b'{"unexpected":"non-stream"}\n', False),
    (b'', False),
])
def test_missing_upstream_content_type_requires_actual_sse(client, store, monkeypatch, content, accepted):
    store.install(registration(), store.prepare()["host_id"])
    mock_upstream(monkeypatch, lambda _request: httpx.Response(200, content=content))
    response = client.post("/inference/v1/responses", json={"model": "gpt-6.2-sol", "input": [{}], "stream": True, "store": False},
                           headers={"Authorization": "Bearer " + store.create_key("headers")["key"]})
    assert response.status_code == (200 if accepted else 502)
    if accepted:
        assert response.content == content
        assert response.headers["content-type"].startswith("text/event-stream")
    assert client.app.state.inference_active == 0


@pytest.mark.asyncio
async def test_stream_cancellation_closes_upstream_and_releases_slot(store, monkeypatch):
    from starlette.requests import Request
    store.install(registration(), store.prepare()["host_id"])
    closed = []
    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: first\n\n"
            await anyio.sleep_forever()
        async def aclose(self):
            await anyio.sleep(0)
            closed.append(True)
    mock_upstream(monkeypatch, lambda _request: httpx.Response(200, stream=Stream(), headers={"content-type": "text/event-stream"}))
    body = json.dumps({"model": "gpt-6.2-sol", "input": [{}], "store": False, "stream": True}).encode()
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}
    app = FastAPI()
    request = Request({"type": "http", "method": "POST", "headers": [], "app": app}, receive)
    response = await routes.responses(request, store)
    assert await anext(response.body_iterator) == b"data: first\n\n"
    with anyio.CancelScope() as scope:
        scope.cancel()
        await response.body_iterator.aclose()
    assert closed == [True]
    assert app.state.inference_active == 0


def test_model_catalog_adapts_visible_slugs(client, store, monkeypatch):
    store.install(registration(), store.prepare()["host_id"])
    mock_upstream(monkeypatch, lambda _request: httpx.Response(200, json={"models": [
        {"slug": "gpt-6.3-astra", "display_name": "GPT 6.3 Astra", "visibility": "list"},
        {"slug": "gpt-6.1-sol", "display_name": "GPT 6.1 Sol", "visibility": "list"},
        {"slug": "gpt-6-astra", "display_name": "GPT 6 Astra", "visibility": "list"},
        {"slug": "gpt-5.6-luna", "display_name": "GPT 5.6 Luna", "visibility": "list"},
        {"slug": "gpt-6.2-hidden", "visibility": "hidden"},
    ]}))
    response = client.get("/inference/v1/models", headers={"Authorization": "Bearer " + store.create_key("models")["key"]})
    assert [item["id"] for item in response.json()["data"]] == ["gpt-6.3-astra", "gpt-6.1-sol"]


def test_upload_staged_session_preserves_vm_host_and_deletes_local_copy(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cli.Path, "home", lambda: tmp_path)
    staged = tmp_path / ".config/jason-inference/pending-credentials.json"
    cli.protected_write(staged, {"host_id": "laptop", "registration": registration()})
    calls = []
    def remote(_args, operation, payload=None):
        calls.append((operation, payload))
        return {"host_id": "vm", "registration": {}} if operation == "prepare" else {"installed": True}
    monkeypatch.setattr(cli, "remote", remote)
    monkeypatch.setattr(cli, "validate_registration", lambda *_args: None)
    monkeypatch.setattr("sys.argv", ["inference-login.py", "upload"])
    cli.main()
    assert calls[1][1]["host_id"] == "vm"
    assert not staged.exists()
    assert "upstream-secret" not in capsys.readouterr().out


def test_gemini_model_catalog_merges_and_works_without_chatgpt(client, store, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-secret-key")
    admin = client.get("/inference/admin", headers={"Authorization": "Bearer owner"}).json()
    assert admin["gemini_configured"] is True
    assert "gemini-secret-key" not in json.dumps(admin)

    def gemini_only(request):
        assert str(request.url) == routes.GEMINI_OPENAI_BASE_URL + "/models"
        assert request.headers["authorization"] == "Bearer gemini-secret-key"
        return httpx.Response(200, json={"object": "list", "data": [
            {"id": "models/gemini-4-neon", "object": "model"},
            {"id": "gemini-4-neon", "object": "model"},
            {"id": "models/gemini-helium", "object": "model"},
            {"id": "models/gemini-4-carbon", "object": "model"},
            {"id": "models/gemini-3.5-flash-lite", "object": "model"},
            {"id": "models/gemini-2.5-pro", "object": "model"},
        ]})

    mock_upstream(monkeypatch, gemini_only)
    headers = {"Authorization": "Bearer " + store.create_key("gemini-models")["key"]}
    response = client.get("/inference/v1/models", headers=headers)
    assert response.status_code == 200
    assert [item["id"] for item in response.json()["data"]] == ["gemini-4-neon", "gemini-helium", "gemini-4-carbon"]

    store.install(registration(), store.prepare()["host_id"])

    def both_upstreams(request):
        if str(request.url).startswith(routes.RESOURCE):
            return httpx.Response(200, json={"models": [
                {"slug": "gpt-6.2-sol", "display_name": "GPT 6.2 Sol", "visibility": "list"},
            ]})
        return gemini_only(request)

    mock_upstream(monkeypatch, both_upstreams)
    merged = client.get("/inference/v1/models", headers=headers)
    assert merged.status_code == 200
    assert [item["id"] for item in merged.json()["data"]] == [
        "gpt-6.2-sol", "gemini-4-neon", "gemini-helium", "gemini-4-carbon",
    ]


def test_chat_completions_validation_and_missing_key(client, store):
    headers = {"Authorization": "Bearer " + store.create_key("chat-val")["key"]}
    base = {"model": "gemini-4-neon", "messages": [{"role": "user", "content": "hi"}]}
    assert client.post("/inference/v1/chat/completions", json=base, headers=headers).status_code == 503
    assert client.post("/inference/v1/chat/completions", json={**base, "model": "gemini-helium"}, headers=headers).status_code == 503
    for invalid in [
        {**base, "model": "gpt-5.4"},
        {**base, "model": "gemini-3.5-flash-lite"},
        {**base, "model": "gemini-2.5-pro"},
        {**base, "messages": []},
        {**base, "stream": "yes"},
    ]:
        assert client.post("/inference/v1/chat/completions", json=invalid, headers=headers).status_code == 400
    assert client.post("/inference/v1/chat/completions", json={**base, "model": "gpt-6.2-sol"}, headers=headers).status_code == 503


def test_chat_completions_non_streaming_and_streaming_passthrough(client, store, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-secret-key")
    headers = {"Authorization": "Bearer " + store.create_key("chat-proxy")["key"]}
    captured = []
    completion = {"id": "chatcmpl_1", "object": "chat.completion", "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "neon-ready"}, "finish_reason": "stop"},
    ]}

    def non_stream_handler(request):
        captured.append((str(request.url), request.headers["authorization"], json.loads(request.content)))
        return httpx.Response(200, json=completion, headers={"x-request-id": "gem_req_1"})

    mock_upstream(monkeypatch, non_stream_handler)
    response = client.post("/inference/v1/chat/completions", json={
        "model": "models/gemini-4-neon",
        "messages": [{"role": "user", "content": "ping"}],
        "reasoning_effort": "medium",
        "safety_identifier": "warp-user",
    }, headers=headers)
    assert response.status_code == 200
    assert response.json() == completion
    assert response.headers["x-request-id"] == "gem_req_1"
    assert captured[0][0] == routes.GEMINI_OPENAI_BASE_URL + "/chat/completions"
    assert captured[0][1] == "Bearer gemini-secret-key"
    assert captured[0][2]["model"] == "gemini-4-neon"
    assert captured[0][2]["reasoning_effort"] == "medium"
    assert "safety_identifier" not in captured[0][2]
    assert client.app.state.inference_active == 0

    events = b'data: {"id":"chatcmpl_2","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
    mock_upstream(monkeypatch, lambda _req: httpx.Response(
        200, content=events, headers={"Content-Type": "text/event-stream"},
    ))
    stream_resp = client.post("/inference/v1/chat/completions", json={
        "model": "gemini-4-neon",
        "messages": [{"role": "user", "content": "ping"}],
        "stream": True,
    }, headers=headers)
    assert stream_resp.status_code == 200
    assert stream_resp.content == events
    assert stream_resp.headers["content-type"].startswith("text/event-stream")
    assert client.app.state.inference_active == 0


@pytest.mark.asyncio
async def test_chat_completions_stream_cancellation_releases_slot(monkeypatch):
    from starlette.requests import Request
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-secret-key")
    closed = []

    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'
            await anyio.sleep_forever()

        async def aclose(self):
            await anyio.sleep(0)
            closed.append(True)

    mock_upstream(monkeypatch, lambda _req: httpx.Response(
        200, stream=Stream(), headers={"content-type": "text/event-stream"},
    ))
    body = json.dumps({
        "model": "gemini-4-neon",
        "messages": [{"role": "user", "content": "hi"}],
        "stream": True,
    }).encode()

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    app = FastAPI()
    request = Request({"type": "http", "method": "POST", "headers": [], "app": app}, receive)
    response = await routes.chat_completions(request)
    assert await anext(response.body_iterator) == b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'
    with anyio.CancelScope() as scope:
        scope.cancel()
        await response.body_iterator.aclose()
    assert closed == [True]
    assert app.state.inference_active == 0


def test_chat_completions_gpt_bridges_streaming_and_non_streaming_to_responses(client, store, monkeypatch):
    store.install(registration(), store.prepare()["host_id"])
    headers = {"Authorization": "Bearer " + store.create_key("gpt-chat")["key"]}
    captured = []
    sse_text = (
        'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1"}}\n\n'
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello "}\n\n'
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"there!"}\n\n'
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":10,"output_tokens":4,"total_tokens":14}}}\n\n'
    ).encode("utf-8")

    def handler(request):
        captured.append((str(request.url), json.loads(request.content)))
        return httpx.Response(200, content=sse_text, headers={"content-type": "text/event-stream"})

    mock_upstream(monkeypatch, handler)
    stream_resp = client.post("/inference/v1/chat/completions", json={
        "model": "gpt-6.3-astra",
        "messages": [
            {"role": "system", "content": "Be concise."},
            {"role": "user", "content": "hello there"},
        ],
        "temperature": 0.7,
        "max_tokens": 256,
        "safety_identifier": "warp",
        "reasoning_effort": "medium",
        "stream": True,
        "stream_options": {"include_usage": True},
    }, headers=headers)
    assert stream_resp.status_code == 200
    assert stream_resp.headers["content-type"].startswith("text/event-stream")
    assert captured[0][0] == routes.RESOURCE + "/responses"
    sent = captured[0][1]
    assert sent["model"] == "gpt-6.3-astra"
    assert sent["stream"] is True and sent["store"] is False
    assert sent["instructions"] == "Be concise."
    assert sent["reasoning"] == {"effort": "medium"}
    assert "temperature" not in sent and "max_tokens" not in sent and "safety_identifier" not in sent
    chunks = [
        json.loads(line[6:])
        for line in stream_resp.text.splitlines()
        if line.startswith("data: ") and line != "data: [DONE]"
    ]
    assert "".join(c["choices"][0]["delta"].get("content", "") for c in chunks if c["choices"]) == "Hello there!"
    assert chunks[0]["choices"][0]["delta"]["role"] == "assistant"
    assert any(c.get("usage") == {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14} for c in chunks)
    assert stream_resp.text.rstrip().endswith("data: [DONE]")

    non_stream = client.post("/inference/v1/chat/completions", json={
        "model": "gpt-6.2-sol",
        "messages": [{"role": "user", "content": "ping"}],
        "stream": False,
    }, headers=headers)
    assert non_stream.status_code == 200
    body = non_stream.json()
    assert body["id"] == "chatcmpl-resp_1"
    assert body["choices"][0]["message"] == {"role": "assistant", "content": "Hello there!"}
    assert body["choices"][0]["finish_reason"] == "stop"
    assert body["usage"] == {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14}
    assert client.app.state.inference_active == 0


def test_chat_completions_gpt_bridges_tool_calls_and_results(client, store, monkeypatch):
    store.install(registration(), store.prepare()["host_id"])
    headers = {"Authorization": "Bearer " + store.create_key("gpt-tools")["key"]}
    captured = []
    sse_tools = (
        'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_t1"}}\n\n'
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","call_id":"call_abc","name":"read_file","arguments":""}}\n\n'
        'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"path\\":"}\n\n'
        'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"\\"a.txt\\"}"}\n\n'
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_t1"}}\n\n'
    ).encode("utf-8")

    def handler(request):
        captured.append(json.loads(request.content))
        return httpx.Response(200, content=sse_tools, headers={"content-type": "text/event-stream"})

    mock_upstream(monkeypatch, handler)
    resp = client.post("/inference/v1/chat/completions", json={
        "model": "gpt-6.2-sol",
        "messages": [
            {"role": "user", "content": "check a.txt"},
            {"role": "assistant", "content": None, "tool_calls": [
                {"id": "call_prev", "type": "function", "function": {"name": "list_dir", "arguments": "{}"}},
            ]},
            {"role": "tool", "tool_call_id": "call_prev", "content": "a.txt"},
        ],
        "tools": [
            {"type": "function", "function": {"name": "read_file", "description": "Read", "parameters": {"type": "object"}}},
        ],
        "tool_choice": {"type": "function", "function": {"name": "read_file"}},
        "stream": True,
    }, headers=headers)
    assert resp.status_code == 200
    sent = captured[0]
    assert sent["input"][0] == {
        "type": "additional_tools",
        "role": "developer",
        "tools": [{"type": "function", "name": "read_file", "description": "Read", "parameters": {"type": "object"}}],
    }
    assert any(item.get("type") == "function_call" and item.get("call_id") == "call_prev" for item in sent["input"])
    assert any(item.get("type") == "function_call_output" and item.get("call_id") == "call_prev" for item in sent["input"])
    assert sent["tool_choice"] == {"type": "function", "name": "read_file"}
    chunks = [
        json.loads(line[6:])
        for line in resp.text.splitlines()
        if line.startswith("data: ") and line != "data: [DONE]"
    ]
    tool_deltas = [c["choices"][0]["delta"]["tool_calls"][0] for c in chunks if "tool_calls" in c["choices"][0]["delta"]]
    assert tool_deltas[0]["id"] == "call_abc" and tool_deltas[0]["function"]["name"] == "read_file"
    assert "".join(d["function"].get("arguments", "") for d in tool_deltas) == '{"path":"a.txt"}'
    assert chunks[-1]["choices"][0]["finish_reason"] == "tool_calls"
    assert client.app.state.inference_active == 0


def test_usage_tracks_per_model_tps_and_estimated_cost(client, store):
    store.record_usage("gpt-6.3-astra", input_tokens=100_000, output_tokens=20_000, duration_s=200.0)
    store.record_usage("gpt-6.2-sol", input_tokens=50_000, output_tokens=10_000, duration_s=100.0)
    res = client.get("/inference/admin", headers={"Authorization": "Bearer owner"})
    assert res.status_code == 200
    data = res.json()
    by_model = {row["model"]: row for row in data["usage_by_model"]}
    assert by_model["gpt-6.3-astra"]["requests"] == 1
    assert by_model["gpt-6.3-astra"]["avg_tps"] == 100.0
    assert by_model["gpt-6.3-astra"]["last_tps"] == 100.0
    assert by_model["gpt-6.3-astra"]["estimated_cost_usd"] == pytest.approx(0.55, rel=1e-4)
    assert by_model["gpt-6.2-sol"]["avg_tps"] == 100.0
    assert data["usage_totals"]["requests"] == 2
    assert data["usage_totals"]["output_tokens"] == 30_000
    assert data["usage_totals"]["avg_tps"] == 100.0
    assert data["usage_totals"]["estimated_cost_usd"] == pytest.approx(0.7375, rel=1e-4)


def test_operator_account_can_access_admin_and_can_be_revoked_by_env(client, monkeypatch):
    monkeypatch.delenv("INFERENCE_OPERATOR_EMAILS", raising=False)
    assert client.get("/inference/admin", headers={"Authorization": "Bearer operator"}).status_code == 200
    assert client.get("/inference/admin", headers={"Authorization": "Bearer other"}).status_code == 403
    monkeypatch.setenv("INFERENCE_OPERATOR_EMAILS", "")
    assert client.get("/inference/admin", headers={"Authorization": "Bearer operator"}).status_code == 403
    assert client.get("/inference/admin", headers={"Authorization": "Bearer owner"}).status_code == 200


def test_inference_router_health_exposes_git_sha(client, monkeypatch):
    monkeypatch.setenv("GIT_SHA", "abc1234")
    res = client.get("/inference/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "git_sha": "abc1234"}
