"""Private, single-host storage. The lock covers rotating-token network exchanges."""

import fcntl
import hashlib
import json
import os
import secrets
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

import httpx

OWNER_EMAIL = "jason.keungg@gmail.com"
DEFAULT_OPERATOR_EMAILS = ("jason.keungg+test@gmail.com",)


def allowed_admin_emails() -> set[str]:
    configured = os.environ.get("INFERENCE_OPERATOR_EMAILS")
    extras = DEFAULT_OPERATOR_EMAILS if configured is None else configured.split(",")
    return {OWNER_EMAIL.lower(), *(e.strip().lower() for e in extras if e.strip())}
ISSUER = "https://auth.openai.com"
RESOURCE = "https://api.openai.com/v1"
TOKEN_URL = ISSUER + "/api/accounts/oauth/token"
REQUIRED_SCOPES = {"resource.invoke", "chatgpt.tokens.use.direct"}
TERMINAL_REFRESH_ERRORS = {
    "invalid_grant", "invalid_refresh_token", "token_expired",
    "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused",
}
# Reference API pricing (USD per 1M input / output tokens) for estimated value tracking.
MODEL_RATES_PER_M = (
    ("gpt-6.3", (2.50, 15.00)),
    ("gpt-6.2", (1.75, 10.00)),
    ("gpt-6.1", (1.75, 10.00)),
    ("gemini-4", (1.25, 10.00)),
    ("gemini-helium", (1.25, 10.00)),
)
DEFAULT_RATE_PER_M = (2.00, 10.00)


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    normalized = model.strip().lower()
    in_rate, out_rate = DEFAULT_RATE_PER_M
    for prefix, rates in MODEL_RATES_PER_M:
        if normalized.startswith(prefix):
            in_rate, out_rate = rates
            break
    return (max(0, input_tokens) * in_rate + max(0, output_tokens) * out_rate) / 1_000_000.0


class ConnectionProblem(Exception):
    def __init__(self, code, status=503):
        self.code = code
        self.status = status
        super().__init__(code)


class Store:
    def __init__(self, directory=None):
        self.directory = Path(directory or os.environ.get("INFERENCE_DATA_DIR", "/data/inference"))

    @contextmanager
    def locked(self):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(self.directory, 0o700)
        fd = os.open(self.directory / "state.lock", os.O_CREAT | os.O_RDWR, 0o600)
        with os.fdopen(fd, "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            path = self.directory / "state.json"
            state = json.loads(path.read_text()) if path.exists() else {
                "host_id": "urn:uuid:" + str(uuid.uuid4()), "keys": [], "registration": None,
            }
            try:
                yield state
            finally:
                self.save(state)

    def save(self, state):
        fd, name = tempfile.mkstemp(prefix=".state-", dir=self.directory)
        try:
            with os.fdopen(fd, "w") as file:
                json.dump(state, file)
                file.flush()
                os.fsync(file.fileno())
            os.replace(name, self.directory / "state.json")
            directory_fd = os.open(self.directory, os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        finally:
            if os.path.exists(name):
                os.unlink(name)

    def prepare(self):
        with self.locked() as state:
            registration = state["registration"] or {}
            return {"host_id": state["host_id"], "registration": {
                key: registration[key] for key in ("client_id", "subject", "email", "id_token")
                if key in registration
            }}

    def install(self, registration, expected_host_id):
        with self.locked() as state:
            if state["host_id"] != expected_host_id:
                raise ValueError("VM identity changed; restart sign-in")
            previous = state["registration"]
            if previous and (previous["client_id"], previous["subject"]) != (
                registration["client_id"], registration["subject"]
            ):
                raise ValueError("Registration identity does not match the saved account")
            state["registration"] = registration

    def record_usage(self, model: str, input_tokens: int = 0, output_tokens: int = 0, duration_s: float = 0.0):
        model_id = (model or "").strip()
        if not model_id:
            return
        in_tok = max(0, int(input_tokens or 0))
        out_tok = max(0, int(output_tokens or 0))
        elapsed = max(0.0, float(duration_s or 0.0))
        now = time.time()
        with self.locked() as state:
            usage = state.setdefault("usage", {})
            entry = usage.setdefault(model_id, {
                "requests": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "total_seconds": 0.0,
                "last_tps": None,
                "last_used_at": None,
            })
            entry["requests"] += 1
            entry["input_tokens"] += in_tok
            entry["output_tokens"] += out_tok
            if out_tok > 0 and elapsed > 0:
                entry["total_seconds"] = round(float(entry.get("total_seconds", 0.0)) + elapsed, 4)
                entry["last_tps"] = round(out_tok / elapsed, 2)
            entry["last_used_at"] = now

    def status(self):
        with self.locked() as state:
            registration = state["registration"] or {}
            connected = bool(registration.get("refresh_token"))
            usage_map = state.get("usage") or {}
            usage_by_model = []
            tot_req = tot_in = tot_out = 0
            tot_sec = 0.0
            tot_cost = 0.0
            for model_id, entry in usage_map.items():
                req = int(entry.get("requests", 0))
                in_tok = int(entry.get("input_tokens", 0))
                out_tok = int(entry.get("output_tokens", 0))
                sec = float(entry.get("total_seconds", 0.0))
                avg_tps = round(out_tok / sec, 2) if out_tok > 0 and sec > 0 else None
                cost = round(estimate_cost_usd(model_id, in_tok, out_tok), 4)
                tot_req += req
                tot_in += in_tok
                tot_out += out_tok
                tot_sec += sec
                tot_cost += cost
                usage_by_model.append({
                    "model": model_id,
                    "requests": req,
                    "input_tokens": in_tok,
                    "output_tokens": out_tok,
                    "avg_tps": avg_tps,
                    "last_tps": entry.get("last_tps"),
                    "estimated_cost_usd": cost,
                    "last_used_at": entry.get("last_used_at"),
                })
            usage_by_model.sort(key=lambda item: item.get("last_used_at") or 0, reverse=True)
            return {
                "connected": connected,
                "plan_enabled": connected and REQUIRED_SCOPES.issubset(registration.get("scopes", [])),
                "email": registration.get("email"),
                "client_id": registration.get("client_id"),
                "expires_at": registration.get("expires_at"),
                "keys": [{k: v for k, v in key.items() if k != "digest"} for key in state["keys"]],
                "usage_by_model": usage_by_model,
                "usage_totals": {
                    "requests": tot_req,
                    "input_tokens": tot_in,
                    "output_tokens": tot_out,
                    "avg_tps": round(tot_out / tot_sec, 2) if tot_out > 0 and tot_sec > 0 else None,
                    "estimated_cost_usd": round(tot_cost, 4),
                },
            }

    def create_key(self, name):
        secret = "jk_inf_" + secrets.token_urlsafe(32)
        key = {"id": str(uuid.uuid4()), "name": name, "prefix": secret[:15],
               "digest": hashlib.sha256(secret.encode()).hexdigest(),
               "created_at": time.time(), "last_used_at": None, "revoked_at": None}
        with self.locked() as state:
            if len(state["keys"]) >= 100:
                raise ConnectionProblem("key_limit_reached", 409)
            state["keys"].append(key)
        return {"key": secret, "id": key["id"]}

    def revoke_key(self, key_id):
        with self.locked() as state:
            for key in state["keys"]:
                if key["id"] == key_id:
                    key["revoked_at"] = time.time()
                    return True
        return False

    def authenticate(self, secret):
        digest = hashlib.sha256(secret.encode()).hexdigest()
        with self.locked() as state:
            for key in state["keys"]:
                if secrets.compare_digest(key["digest"], digest) and not key["revoked_at"]:
                    key["last_used_at"] = time.time()
                    return True
        return False

    @staticmethod
    def clear_tokens(registration):
        for key in ("access_token", "refresh_token", "id_token", "expires_at"):
            registration.pop(key, None)

    def access_token(self):
        with self.locked() as state:
            registration = state["registration"]
            if not registration or not registration.get("refresh_token"):
                raise ConnectionProblem("chatgpt_sign_in_required", 503)
            if not REQUIRED_SCOPES.issubset(registration.get("scopes", [])):
                raise ConnectionProblem("chatgpt_plan_permission_required", 403)
            if registration.get("expires_at", 0) > time.time() + 90:
                return registration["access_token"]
            try:
                response = httpx.post(TOKEN_URL, data={
                    "grant_type": "refresh_token", "client_id": registration["client_id"],
                    "refresh_token": registration["refresh_token"], "resource": RESOURCE,
                }, timeout=20)
            except httpx.HTTPError:
                raise ConnectionProblem("chatgpt_refresh_temporarily_unavailable") from None
            try:
                payload = response.json()
            except ValueError:
                raise ConnectionProblem("chatgpt_refresh_invalid_response") from None
            if not isinstance(payload, dict):
                raise ConnectionProblem("chatgpt_refresh_invalid_response")
            if response.is_error:
                error = payload.get("error")
                code = error.get("code") if isinstance(error, dict) else error
                if code in TERMINAL_REFRESH_ERRORS:
                    self.clear_tokens(registration)
                    raise ConnectionProblem("chatgpt_sign_in_required")
                raise ConnectionProblem("chatgpt_client_configuration_error" if code == "invalid_client"
                                        else "chatgpt_refresh_temporarily_unavailable")
            if not payload.get("access_token") or not payload.get("refresh_token"):
                raise ConnectionProblem("chatgpt_refresh_invalid_response")
            registration.update(access_token=payload["access_token"], refresh_token=payload["refresh_token"],
                                expires_at=time.time() + int(payload.get("expires_in", 3600)))
            if "scope" in payload:
                registration["scopes"] = payload["scope"].split()
            if payload.get("id_token"):
                registration["id_token"] = payload["id_token"]
            if not REQUIRED_SCOPES.issubset(registration["scopes"]):
                raise ConnectionProblem("chatgpt_plan_permission_required", 403)
            return registration["access_token"]

    def disconnect(self):
        confirmed = False
        with self.locked() as state:
            registration = state["registration"] or {}
            if registration.get("refresh_token"):
                try:
                    metadata = httpx.get(ISSUER + "/.well-known/openid-configuration", timeout=10).json()
                    endpoint = metadata["revocation_endpoint"]
                    if not endpoint.startswith(ISSUER + "/"):
                        raise ValueError("Unexpected revocation endpoint")
                    response = httpx.post(endpoint, data={
                        "token": registration["refresh_token"], "token_type_hint": "refresh_token",
                        "client_id": registration["client_id"],
                    }, timeout=15)
                    confirmed = response.status_code == 200
                except (httpx.HTTPError, ValueError, KeyError):
                    pass
            self.clear_tokens(registration)
        return {"remote_revocation_confirmed": confirmed}
