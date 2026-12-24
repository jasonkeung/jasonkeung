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
ISSUER = "https://auth.openai.com"
RESOURCE = "https://api.openai.com/v1"
TOKEN_URL = ISSUER + "/api/accounts/oauth/token"
REQUIRED_SCOPES = {"resource.invoke", "chatgpt.tokens.use.direct"}
TERMINAL_REFRESH_ERRORS = {
    "invalid_grant", "invalid_refresh_token", "token_expired",
    "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused",
}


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

    def status(self):
        with self.locked() as state:
            registration = state["registration"] or {}
            connected = bool(registration.get("refresh_token"))
            return {
                "connected": connected,
                "plan_enabled": connected and REQUIRED_SCOPES.issubset(registration.get("scopes", [])),
                "email": registration.get("email"),
                "client_id": registration.get("client_id"),
                "expires_at": registration.get("expires_at"),
                "keys": [{k: v for k, v in key.items() if k != "digest"} for key in state["keys"]],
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
