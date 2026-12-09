"""Authenticated HTTP interface to the Aside CLI."""

import hmac
import json
import math
import os
import re
import shutil
import subprocess
import threading
import uuid
from collections import deque
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BODY_LIMIT = 64 * 1024
HISTORY_LIMIT = 200
QUEUE_LIMIT = 200
FLAGS = {
    "effort": re.compile(r"[a-z][a-z0-9-]{0,31}"),
    "account": re.compile(r"[A-Za-z0-9_][A-Za-z0-9_:-]{0,127}"),
    "profile": re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}"),
    "timeout": re.compile(r"[0-9]{1,9}[smh]"),
    "session_id": re.compile(r"[A-Za-z0-9_][A-Za-z0-9_-]{0,127}"),
}


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def validate_flag(name, value):
    if not isinstance(value, str) or not FLAGS[name].fullmatch(value):
        raise RequestError(400, f"Invalid {name}")
    return value


def parse_json(raw):
    def reject_constant(value):
        raise ValueError(f"Invalid JSON constant: {value}")

    def finite_float(value):
        parsed = float(value)
        if not math.isfinite(parsed):
            reject_constant(value)
        return parsed

    return json.loads(raw, parse_constant=reject_constant, parse_float=finite_float)


@dataclass
class Job:
    command: list[str]
    session_id: str | None
    job_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    status: str = "queued"
    result: dict = field(default_factory=dict)
    done: threading.Event = field(default_factory=threading.Event)


class Bridge(ThreadingHTTPServer):
    def __init__(self, address, *, token, aside_bin="aside", max_concurrent=1,
                 allow_full_access=False):
        if len(token) < 16:
            raise ValueError("ASIDE_BRIDGE_TOKEN must contain at least 16 characters")
        if not 1 <= max_concurrent <= 4:
            raise ValueError("ASIDE_BRIDGE_MAX_CONCURRENT must be between 1 and 4")
        self.authorization = f"Bearer {token}".encode()
        self.aside_bin = aside_bin
        self.max_concurrent = max_concurrent
        self.allow_full_access = allow_full_access
        self.child_env = dict(os.environ)
        self.child_env.pop("ASIDE_BRIDGE_TOKEN", None)
        self.condition = threading.Condition()
        self.queue = deque()
        self.completed = deque()
        self.jobs = {}
        self.running = 0
        self.closing = False
        super().__init__(address, Handler)
        for _ in range(max_concurrent):
            threading.Thread(target=self.worker, daemon=True).start()

    def server_close(self):
        with self.condition:
            self.closing = True
            self.condition.notify_all()
        super().server_close()

    def run_aside(self, command, *, timeout=None):
        executable = self.aside_bin
        if os.name == "nt":
            executable = shutil.which(executable)
            if executable is None or not executable.lower().endswith(".exe"):
                raise OSError("ASIDE_BRIDGE_BIN must resolve to a native Windows executable")
        return subprocess.run(
            [executable, *command],
            shell=False,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env=self.child_env,
        )

    def worker(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda: self.queue or self.closing)
                if self.closing:
                    return
                job = self.queue.popleft()
                job.status = "running"
                self.running += 1
            result = self.run_job(job)
            with self.condition:
                job.session_id = result.pop("session_id")
                job.result = result
                job.status = "completed"
                self.running -= 1
                self.completed.append(job.job_id)
                if len(self.completed) > HISTORY_LIMIT:
                    del self.jobs[self.completed.popleft()]
                job.done.set()

    def run_job(self, job):
        result = dict(session_id=job.session_id, outcome=None, answer=None, error=None,
                      exit_code=None)
        try:
            process = self.run_aside(job.command)
        except (OSError, ValueError):
            return {**result, "outcome": "failed", "error": "Could not start Aside CLI"}

        stdout = process.stdout.strip()
        stderr = process.stderr.strip()
        result.update(
            outcome="failed" if process.returncode else "completed",
            answer=stdout or None,
            error=stderr or None,
            exit_code=process.returncode,
        )
        try:
            data = parse_json(stdout)
        except (ValueError, RecursionError):
            return result
        if isinstance(data, dict):
            session = data.get("session")
            if isinstance(session, dict) and isinstance(session.get("id"), str):
                result["session_id"] = session["id"]
            for key in ("outcome", "answer", "error"):
                if key in data:
                    result[key] = data[key]
        return result

    def snapshot(self, job):
        response = dict(job_id=job.job_id, status=job.status, session_id=job.session_id)
        if job.status == "queued":
            response["queue_position"] = self.queue.index(job) + 1
        elif job.status == "running":
            response["queue_position"] = 0
        return {**response, **job.result}

    def enqueue(self, body, session_id=None):
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or "\0" in prompt:
            raise RequestError(400, "A nonempty prompt without NUL characters is required")
        try:
            prompt.encode("utf-8")
        except UnicodeEncodeError:
            raise RequestError(400, "Prompt must contain valid Unicode") from None
        wait = body.get("wait_seconds", 45)
        if type(wait) not in (int, float) or (isinstance(wait, float) and not math.isfinite(wait)):
            raise RequestError(400, "wait_seconds must be a finite number")

        flags = []
        allowed = {"prompt", "wait_seconds", "timeout"}
        if session_id is None:
            allowed.update(("permission", "effort", "account", "profile", "incognito"))
            permission = body.get("permission", "guard")
            if permission not in ("guard", "read-only", "full-access"):
                raise RequestError(400, "Invalid permission")
            if permission == "full-access" and not self.allow_full_access:
                raise RequestError(403, "Full access is disabled")
            if permission == "read-only":
                raise RequestError(400, "The Aside CLI does not support read-only permission")
            flags.extend(("--permission", permission))
            incognito = body.get("incognito", False)
            if not isinstance(incognito, bool):
                raise RequestError(400, "incognito must be a boolean")
            if incognito:
                flags.append("--incognito")
        if body.keys() - allowed:
            raise RequestError(400, "Unknown request fields")
        for name in ("effort", "account", "profile", "timeout"):
            if name in body:
                flags.extend((f"--{name}", validate_flag(name, body[name])))

        command = ["exec", "--json", *flags, "--", prompt]
        if session_id is not None:
            command = ["session", "resume", "--json", *flags, "--", session_id, prompt]
        job = Job(command, session_id)
        with self.condition:
            if len(self.queue) >= QUEUE_LIMIT:
                raise RequestError(503, "Job queue is full")
            self.jobs[job.job_id] = job
            self.queue.append(job)
            self.condition.notify()
        job.done.wait(max(0, min(120, wait)))
        with self.condition:
            return (200 if job.status == "completed" else 202), self.snapshot(job)


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        auth = self.headers.get("Authorization", "").encode("latin-1")
        if not hmac.compare_digest(auth, self.server.authorization):
            self.respond(401, {"error": "Unauthorized"})
            return
        try:
            status, body = self.dispatch()
        except RequestError as error:
            status, body = error.status, {"error": str(error)}
        self.respond(status, body)

    def respond(self, status, body):
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        if status == 401:
            self.send_header("WWW-Authenticate", "Bearer")
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def read_body(self, *, optional=False):
        if self.headers.get("Transfer-Encoding"):
            raise RequestError(400, "Transfer-Encoding is unsupported")
        length = self.headers.get("Content-Length", "0")
        if not re.fullmatch(r"[0-9]{1,10}", length):
            raise RequestError(400, "Invalid Content-Length")
        size = int(length)
        if size > BODY_LIMIT:
            raise RequestError(413, "Request body is too large")
        if size == 0 and optional:
            return {}
        try:
            raw = self.rfile.read(size)
        except TimeoutError:
            raise RequestError(408, "Request body timed out") from None
        if len(raw) != size:
            raise RequestError(400, "Incomplete request body")
        try:
            body = parse_json(raw.decode("utf-8"))
        except (ValueError, RecursionError):
            raise RequestError(400, "Invalid JSON request body") from None
        if not isinstance(body, dict):
            raise RequestError(400, "Request body must be an object")
        return body

    def dispatch(self):
        server = self.server
        path = self.path.partition("?")[0]
        if self.command == "GET" and path == "/health":
            process = self.immediate(["--version"], failure_status=503)
            with server.condition:
                return 200, dict(status="ok", aside_version=process.stdout.strip(),
                                 queue_depth=len(server.queue), running_jobs=server.running,
                                 max_concurrent=server.max_concurrent)
        if self.command == "POST" and path == "/jobs":
            return server.enqueue(self.read_body())
        match = re.fullmatch(r"/jobs/([0-9a-f]{32})", path)
        if self.command == "GET" and match:
            with server.condition:
                job = server.jobs.get(match[1])
                if job is not None:
                    return 200, server.snapshot(job)
        match = re.fullmatch(r"/sessions/([^/]+)(?:/(resume|stop))?", path)
        if match:
            session_id = validate_flag("session_id", match[1])
            action = match[2]
            if self.command == "POST" and action == "resume":
                return server.enqueue(self.read_body(), session_id)
            if self.command == "POST" and action == "stop":
                if self.read_body(optional=True):
                    raise RequestError(400, "Stop does not accept request fields")
                process = self.immediate(["session", "stop", session_id])
                return 200, dict(stopped=True, session_id=session_id,
                                 output=process.stdout.strip())
            if self.command == "GET" and action is None:
                process = self.immediate(["session", "inspect", "--json", session_id])
                output = process.stdout.strip()
                try:
                    output = parse_json(output)
                except (ValueError, RecursionError):
                    pass
                return 200, dict(session_id=session_id, output=output)
        raise RequestError(404, "Endpoint or job not found")

    def immediate(self, command, *, failure_status=502):
        try:
            process = self.server.run_aside(command, timeout=10)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            raise RequestError(failure_status, "Aside CLI is unavailable") from None
        if process.returncode:
            raise RequestError(failure_status, "Aside CLI command failed")
        return process


def main():
    try:
        with Bridge(
            (os.getenv("ASIDE_BRIDGE_HOST", "0.0.0.0"),
             int(os.getenv("ASIDE_BRIDGE_PORT", "8787"))),
            token=os.getenv("ASIDE_BRIDGE_TOKEN", ""),
            aside_bin=os.getenv("ASIDE_BRIDGE_BIN", "aside"),
            max_concurrent=int(os.getenv("ASIDE_BRIDGE_MAX_CONCURRENT", "1")),
            allow_full_access=os.getenv("ASIDE_BRIDGE_ALLOW_FULL_ACCESS", "").lower()
            in {"true", "1"},
        ) as server:
            print(f"Aside bridge listening on {server.server_address}", flush=True)
            server.serve_forever()
    except (ValueError, OSError) as error:
        raise SystemExit(f"Could not start Aside bridge: {error}") from None
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
