import importlib
import json
import os
import sys
import threading
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest


BRIDGE_DIRECTORY = Path(__file__).resolve().parents[1] / "aside-bridge"
TOKEN = uuid.uuid4().hex
FAKE_ASIDE = r"""
import json
import os
import sys
import time
from pathlib import Path

def wait_for_release():
    gate = os.environ.get("FAKE_ASIDE_RELEASE_FILE")
    if not gate:
        return
    deadline = time.monotonic() + 5.0
    while not Path(gate).exists() and time.monotonic() < deadline:
        time.sleep(0.01)

args = sys.argv[1:]
if args == ["mcp"]:
    assert "ASIDE_BRIDGE_TOKEN" not in os.environ
    for line in sys.stdin:
        request = json.loads(line)
        if "id" not in request:
            continue
        result = {}
        if request["method"] == "tools/call":
            print(json.dumps({"method": "notifications/progress"}), flush=True)
            params = request["params"]
            payload = params["arguments"]
            text = json.dumps(dict(pid=os.getpid(), **params))
            if params["name"] == "exec":
                prompt = payload["prompt"]
                if prompt == "slow":
                    wait_for_release()
                if prompt == "crash":
                    sys.exit(2)
                if prompt == "error":
                    result["isError"] = True
                sid = payload.get("session_id", "ses_fixture")
                text = "session_id: " + sid + "\n\n" + (text if prompt == "args" else prompt)
            result["content"] = [{"type": "text", "text": text}]
        print(json.dumps(dict(jsonrpc="2.0", id=request["id"], result=result)), flush=True)
elif args[:2] in (["session", "queue"], ["session", "steer"], ["session", "list"]):
    print(json.dumps({"args": args}))
elif args == ["--version"]:
    print("fake-aside 1.0")
elif args[:2] == ["session", "inspect"]:
    assert args[2] == "--json"
    print(json.dumps({"session": {"id": args[-1]}}))
elif args[:2] == ["session", "stop"]:
    print("stopped")
else:
    assert "--json" in args
    separator = args.index("--")
    session_args = args[separator + 1:]
    if args[0] == "exec":
        assert args[args.index("--permission") + 1] in {"guard", "full-access"}
        session_id, (prompt,) = "ses_fixture", session_args
    else:
        assert args[:2] == ["session", "resume"]
        session_id, prompt = session_args
    if prompt == "slow":
        wait_for_release()
    if prompt == "non-JSON":
        print("plain answer")
        print("plain error", file=sys.stderr)
        sys.exit(7)
    print(json.dumps({
        "session": {"id": session_id},
        "outcome": "completed",
        "answer": prompt,
        "error": None,
    }))
"""


@pytest.fixture
def slow_gate(tmp_path, monkeypatch):
    gate = tmp_path / "release_slow"
    monkeypatch.setenv("FAKE_ASIDE_RELEASE_FILE", str(gate))
    return gate


@pytest.fixture
def bridge(tmp_path, monkeypatch, request, slow_gate):
    monkeypatch.syspath_prepend(str(BRIDGE_DIRECTORY))
    module = importlib.import_module("aside_bridge")
    fake = tmp_path / "fake_aside.py"
    fake.write_text(f"#!{sys.executable}\n{FAKE_ASIDE}", encoding="utf-8")
    fake.chmod(0o700)
    aside_bin = str(fake)
    if os.name == "nt":
        aside_bin = sys.executable
        run = module.subprocess.Popen

        def run_fake(args, **kwargs):
            return run([args[0], str(fake), *args[1:]], **kwargs)

        monkeypatch.setattr(module.subprocess, "Popen", run_fake)
    with module.Bridge(("127.0.0.1", 0), token=TOKEN, aside_bin=aside_bin,
                       max_concurrent=getattr(request, "param", 1)) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def call(bridge, path, *, method="GET", body=None, token=TOKEN):
    headers = {"Authorization": f"Bearer {token}"} if token is not None else {}
    if body is not None:
        headers["Content-Type"] = "application/json"
    request = Request(
        bridge + path,
        headers=headers,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
    )
    try:
        response = urlopen(request, timeout=5)
    except HTTPError as error:
        response = error
    with response:
        return response.status, json.load(response)


@pytest.mark.parametrize("method,path", [
    ("GET", "/health"),
    ("POST", "/jobs"),
    ("GET", "/jobs/" + "a" * 32),
    ("POST", "/sessions/ses_fixture/resume"),
    ("POST", "/sessions/ses_fixture/stop"),
    ("GET", "/sessions/ses_fixture"),
])
@pytest.mark.parametrize("token", [None, "invalid-fixture-token"])
def test_authentication(bridge, method, path, token):
    assert call(bridge, path, method=method, token=token)[0] == 401


def test_health(bridge):
    assert call(bridge, "/health") == (200, {
        "status": "ok",
        "aside_version": "fake-aside 1.0",
        "queue_depth": 0,
        "running_jobs": 0,
        "max_concurrent": 1,
    })


def submit(bridge, prompt, **fields):
    return call(bridge, "/jobs", method="POST", body={"prompt": prompt, **fields})


def test_exec_json_and_option_delimiter(bridge):
    status, job = submit(bridge, "--literal prompt", account="u0:profile", timeout="5m")
    assert status == 200
    assert job == {
        "job_id": job["job_id"],
        "status": "completed",
        "outcome": "completed",
        "session_id": "ses_fixture",
        "answer": "--literal prompt",
        "error": None,
        "exit_code": 0,
    }
    assert call(bridge, "/jobs/" + job["job_id"]) == (200, job)


def poll(bridge, job):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        status, current = call(bridge, "/jobs/" + job["job_id"])
        assert status == 200
        if current["status"] == "completed":
            return current
        time.sleep(0.02)
    pytest.fail("Aside job did not finish")


def test_fifo_and_polling(bridge, slow_gate):
    status, slow = submit(bridge, "slow", wait_seconds=0.01)
    assert status == 202
    status, second = submit(bridge, "second", wait_seconds=0)
    assert status == 202
    assert second["status"] == "queued"
    assert second["queue_position"] == 1
    status, third = submit(bridge, "third", wait_seconds=-5)
    assert status == 202
    assert third["queue_position"] == 2
    assert call(bridge, "/health")[1]["running_jobs"] == 1
    slow_gate.touch()
    assert poll(bridge, third)["answer"] == "third"
    assert poll(bridge, second)["answer"] == "second"
    assert poll(bridge, slow)["answer"] == "slow"


def test_full_access_disabled(bridge):
    assert submit(bridge, "prompt", permission="full-access")[0] == 403


@pytest.mark.parametrize("fields", [
    {"effort": "--help"},
    {"profile": "two words"},
    {"account": "u0\r\n"},
    {"timeout": "-5m"},
    {"permission": "read-only"},
    {"permission": "--full-access"},
    {"incognito": "false"},
    {"wait_seconds": True},
])
def test_bad_flags(bridge, fields):
    assert submit(bridge, "prompt", **fields)[0] == 400


@pytest.mark.parametrize("path,method", [
    ("/sessions/--help", "GET"),
    ("/sessions/--help/resume", "POST"),
    ("/sessions/--help/stop", "POST"),
])
def test_session_id_injection(bridge, path, method):
    assert call(bridge, path, method=method)[0] == 400


def test_body_limit_and_unknown_job(bridge):
    assert submit(bridge, "x" * (64 * 1024))[0] == 413
    assert call(bridge, "/jobs/" + "a" * 32)[0] == 404


def test_non_json_result(bridge):
    status, job = submit(bridge, "non-JSON", timeout="5m")
    assert status == 200
    assert job["outcome"] == "failed"
    assert job["answer"] == "plain answer"
    assert job["error"] == "plain error"
    assert job["exit_code"] == 7


def test_session_endpoints(bridge):
    session_id = "ses_fixture"
    path = "/sessions/" + session_id
    status, job = call(bridge, path + "/resume", method="POST",
                       body={"prompt": "--follow up", "timeout": "30s"})
    assert status == 200
    assert job["session_id"] == session_id
    assert job["answer"] == "--follow up"
    assert call(bridge, path) == (200, {
        "session_id": session_id, "output": {"session": {"id": session_id}},
    })
    assert call(bridge, path + "/stop", method="POST") == (200, {
        "stopped": True, "session_id": session_id, "output": "stopped",
    })


def post(bridge, path, **fields):
    return call(bridge, path, method="POST", body=fields)


def test_native_exec_and_resume(bridge):
    _, job = submit(bridge, "args", profile_id="work", title="Browser", agent="codex")
    assert json.loads(job["answer"])["arguments"] == {
        "profile_id": "work", "title": "Browser", "agent": "codex", "prompt": "args",
    }
    _, resumed = submit(bridge, "follow up", session_id="original")
    assert resumed["session_id"] == "original"
    assert resumed["answer"] == "follow up"
    assert submit(bridge, "args", session_id="original", profile_id="work")[0] == 400
    assert submit(bridge, "args", profile="work", profile_id="work")[0] == 400


def test_persistent_repl_and_discovery(bridge):
    def run(path, **fields):
        status, result = post(bridge, path, **fields)
        assert status == 200
        return json.loads(result["content"][0]["text"])

    first = run("/repl", code="const x = 1", profile_id="p")
    assert first["pid"] == run("/repl", code="console.log(x)")["pid"]
    assert run("/browser_profiles")["name"] == "browser_profiles"
    assert run("/memory_search", queries=["test"])["arguments"] == {"queries": ["test"]}


def test_mcp_errors_do_not_replay_or_kill_worker(bridge):
    assert submit(bridge, "error")[1]["outcome"] == "failed"
    assert submit(bridge, "crash")[1]["outcome"] == "failed"
    assert submit(bridge, "recovered")[1]["answer"] == "recovered"


@pytest.mark.parametrize("action", ["queue", "steer"])
def test_active_controls(bridge, action):
    assert post(bridge, f"/sessions/s1/{action}", prompt="--help") == (
        200, {"args": ["session", action, "--json", "--", "s1", "--help"]})
    assert post(bridge, "/sessions/list", limit=3, offset=1)[1]["args"] == [
        "session", "list", "--json", "--limit", "3", "--offset", "1"]


@pytest.mark.parametrize("path,body", [
    ("/sessions/list", {"limit": True}), ("/sessions/list", {"offset": -1}),
    ("/sessions/bad!/queue", {"prompt": "x"}), ("/sessions/s1/steer", {"prompt": ""}),
    ("/memory_search", {"queries": []}), ("/memory_search", {"queries": ["x"], "max_results": 11}),
    ("/browser_profiles", {"unknown": 1}), ("/repl", {"code": "x", "profile_id": "--bad"}),
    ("/jobs", {"prompt": "x", "session_id": "--bad"}),
])
def test_new_route_validation_and_auth(bridge, path, body):
    assert call(bridge, path, method="POST", body=body, token=None)[0] == 401
    assert post(bridge, path, **body)[0] == 400


@pytest.mark.parametrize("bridge", [2], indirect=True)
def test_parallel_jobs_serialize_one_session(bridge, slow_gate):
    _, first = submit(bridge, "slow", session_id="one", wait_seconds=0)
    _, next_turn = submit(bridge, "later", session_id="one", wait_seconds=0)
    _, other = submit(bridge, "independent", session_id="two", wait_seconds=0)
    assert poll(bridge, other)["answer"] == "independent"
    assert call(bridge, "/jobs/" + next_turn["job_id"])[1]["status"] == "queued"
    slow_gate.touch()
    assert poll(bridge, first)["answer"] == "slow"
    assert poll(bridge, next_turn)["answer"] == "later"
