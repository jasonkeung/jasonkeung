"""OAuth helper and SSH-only credential management; never reads Codex credentials."""

import argparse
import base64
import hashlib
import http.server
import json
import os
import secrets
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid
import webbrowser
from pathlib import Path

import httpx
import jwt

from .store import ISSUER, OWNER_EMAIL, REQUIRED_SCOPES, RESOURCE, TOKEN_URL, Store

SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
JWKS_URL = ISSUER + "/.well-known/jwks.json"
APP_NAME = "Jason Keung Inference"


def validate_identity(id_token, client_id, nonce, previous=None):
    key = jwt.PyJWKClient(JWKS_URL, timeout=15).get_signing_key_from_jwt(id_token)
    claims = jwt.decode(id_token, key.key, algorithms=["RS256"], issuer=ISSUER,
                        audience=client_id, options={"require": ["exp", "iss", "aud", "sub", "nonce"]})
    if not secrets.compare_digest(str(claims["nonce"]), nonce):
        raise ValueError("ID token nonce mismatch")
    if claims.get("email") != OWNER_EMAIL or claims.get("email_verified") is not True:
        raise ValueError("Use Jason's verified ChatGPT account")
    if previous and previous.get("subject") and claims["sub"] != previous["subject"]:
        raise ValueError("The returning account identity changed")
    return claims


def validate_registration(record, previous=None):
    client_id = record["client_id"]
    if not client_id or client_id == "dynamic_agent_client":
        raise ValueError("An issued client ID is required")
    if previous and previous.get("client_id") and client_id != previous["client_id"]:
        raise ValueError("The returning client ID changed")
    claims = validate_identity(record["id_token"], client_id, record["nonce"], previous)
    if record.get("subject") != claims["sub"] or record.get("email") != claims["email"]:
        raise ValueError("Credential identity mismatch")
    if not all(isinstance(record.get(key), str) and record[key] for key in ("access_token", "refresh_token")):
        raise ValueError("Missing renewable credentials")
    if not isinstance(record.get("scopes"), list) or not all(isinstance(s, str) for s in record["scopes"]):
        raise ValueError("Invalid granted scopes")
    if record.get("token_type", "").lower() != "bearer":
        raise ValueError("Unsupported token type")
    if not isinstance(record.get("expires_at"), (int, float)):
        raise ValueError("Invalid token expiry")


def callback_values(query, state, previous_client):
    values = urllib.parse.parse_qs(query)
    if any(len(items) != 1 for items in values.values()):
        raise ValueError("Ambiguous callback")
    values = {key: items[0] for key, items in values.items()}
    if not secrets.compare_digest(values.get("state", ""), state):
        raise ValueError("OAuth state mismatch")
    if values.get("error"):
        raise ValueError("Authorization was declined or could not complete")
    client_id = values.get("client_id", previous_client)
    if not client_id or client_id == "dynamic_agent_client":
        raise ValueError("Registration did not return an issued client ID")
    if previous_client and client_id != previous_client:
        raise ValueError("The returning client ID changed")
    if not values.get("code"):
        raise ValueError("Authorization code is missing")
    return values["code"], client_id


def oauth(prepared, save_registration=lambda _registration: None):
    previous = prepared.get("registration") or {}
    state, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(3))
    result = {}

    class Callback(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path != "/auth/callback":
                self.send_error(404)
                return
            try:
                result["code"], result["client_id"] = callback_values(parsed.query, state, previous.get("client_id"))
                message = "Authorization received. Return to the terminal to finish connecting."
                self.send_response(200)
            except ValueError:
                result["error"] = True
                message = "Authorization could not be verified. Return to the terminal and try again."
                self.send_response(400)
            script = "history.replaceState(null, '', '/auth/callback');"
            script_hash = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
            message = ("<!doctype html><meta charset=utf-8><title>ChatGPT connection</title>"
                       f"<script>{script}</script><p>{message}</p>").encode()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'sha256-{script_hash}'; base-uri 'none'")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(message)))
            self.end_headers()
            self.wfile.write(message)

    with http.server.HTTPServer(("127.0.0.1", 0), Callback) as server:
        server.timeout = 1
        redirect = f"http://127.0.0.1:{server.server_port}/auth/callback"
        parameters = {
            "client_id": previous.get("client_id", "dynamic_agent_client"),
            "ext_agent_host_id": prepared["host_id"], "response_type": "code",
            "redirect_uri": redirect, "scope": SCOPES, "resource": RESOURCE,
            "state": state, "nonce": nonce, "code_challenge_method": "S256",
            "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("="),
        }
        if not previous.get("client_id"):
            parameters["agent_name_hint"] = APP_NAME
        if previous.get("id_token"):
            parameters["id_token_hint"] = previous["id_token"]
        if previous.get("email"):
            parameters["login_hint"] = previous["email"]
        print("Continue with ChatGPT in the browser. Waiting up to five minutes…", flush=True)
        if not webbrowser.open(ISSUER + "/api/accounts/authorize?" + urllib.parse.urlencode(parameters)):
            raise ValueError("Could not open the system browser; configure a default browser and try again")
        deadline = time.monotonic() + 300
        while not result and time.monotonic() < deadline:
            server.handle_request()
        if not result or result.get("error"):
            raise ValueError("Sign-in did not complete; run the helper again")
    save_registration({**{k: v for k, v in previous.items() if k != "id_token"}, "client_id": result["client_id"]})
    response = httpx.post(TOKEN_URL, data={
        "grant_type": "authorization_code", "client_id": result["client_id"], "code": result["code"],
        "code_verifier": verifier, "redirect_uri": redirect, "resource": RESOURCE,
    }, timeout=30)
    if response.is_error:
        raise ValueError("Code exchange failed; start a fresh sign-in")
    tokens = response.json()
    claims = validate_identity(tokens["id_token"], result["client_id"], nonce, previous)
    record = {
        "email": claims["email"], "subject": claims["sub"], "issuer": ISSUER,
        "client_id": result["client_id"], "id_token": tokens["id_token"], "nonce": nonce,
        "access_token": tokens["access_token"], "refresh_token": tokens["refresh_token"],
        "token_type": tokens["token_type"], "scopes": tokens.get("scope", "").split(),
        "expires_at": time.time() + int(tokens["expires_in"]),
    }
    validate_registration(record, previous)
    return record


def remote(args, operation, payload=None):
    command = shlex.join(["sudo", "-n", "docker", "exec", "-i", args.container,
                          "python", "-m", "inference.cli", operation])
    response = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", args.ssh, command],
                              input=json.dumps(payload) if payload else None, capture_output=True, text=True)
    if response.returncode:
        raise ValueError("VPS helper failed; check SSH access and the deployed inference service")
    return json.loads(response.stdout)


def protected_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(path.parent, 0o700)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".oauth-")
    try:
        with os.fdopen(fd, "w") as file:
            json.dump(data, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser(description="Connect Jason's private inference service to ChatGPT")
    parser.add_argument("operation", choices=["login", "upload", "prepare", "import"], nargs="?", default="login")
    parser.add_argument("--ssh", default="jason-vps")
    parser.add_argument("--container", default="jasonkeung-inference")
    parser.add_argument("--local-only", action="store_true", help="Validate eligibility without uploading to the VPS")
    args = parser.parse_args()
    if args.operation == "prepare":
        print(json.dumps(Store().prepare()))
        return
    if args.operation == "import":
        payload = json.loads(sys.stdin.read(128 * 1024))
        record = payload["registration"]
        store = Store()
        validate_registration(record, store.prepare()["registration"])
        store.install(record, payload["host_id"])
        print(json.dumps({"installed": True, "plan_enabled": REQUIRED_SCOPES.issubset(record["scopes"])}))
        return
    local = Path.home() / ".config" / "jason-inference"
    staged = local / "pending-credentials.json"
    if args.operation == "upload":
        if not staged.exists():
            raise ValueError("No pending credentials exist; run login first")
        payload = json.loads(staged.read_text())
        prepared = remote(args, "prepare")
        validate_registration(payload["registration"], prepared["registration"])
        payload["host_id"] = prepared["host_id"]
        remote(args, "import", payload)
        staged.unlink()
        print("Transferred the validated session. The VPS owns refresh; its host identity was preserved.")
        return
    if staged.exists():
        raise ValueError("A previous credential transfer is pending. See docs/inference-proxy.md before retrying")
    if args.local_only:
        host_file = local / "local-host.json"
        if not host_file.exists():
            protected_write(host_file, {"host_id": "urn:uuid:" + str(uuid.uuid4()), "registration": {}})
        prepared = json.loads(host_file.read_text())
    else:
        prepared = remote(args, "prepare")
    registration_file = local / ("registration-" + hashlib.sha256(prepared["host_id"].encode()).hexdigest()[:16] + ".json")
    if not prepared.get("registration") and registration_file.exists():
        prepared["registration"] = json.loads(registration_file.read_text())
    record = oauth(prepared, lambda registration: protected_write(registration_file, registration))
    protected_write(registration_file, {key: record[key] for key in ("client_id", "subject", "email")})
    protected_write(staged, {"host_id": prepared["host_id"], "registration": record})
    if args.local_only:
        print("Validated sign-in. Protected credentials saved locally; no VPS changes made.")
    else:
        remote(args, "import", {"host_id": prepared["host_id"], "registration": record})
        staged.unlink()
        print("Connected. The VPS now owns token refresh; no local token copy remains.")
    if not REQUIRED_SCOPES.issubset(record["scopes"]):
        print("ChatGPT plan permission was not granted. Inference remains disabled; reconnect with plan access enabled.")
    else:
        print("ChatGPT plan permission granted. Account routing and model availability still require an inference check.")


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        # Only our fixed messages are shown; decoder exceptions may contain response material.
        if type(error) is ValueError and str(error) in {
            "ID token nonce mismatch", "Use Jason's verified ChatGPT account", "The returning account identity changed",
            "The returning client ID changed", "An issued client ID is required", "Credential identity mismatch",
            "Missing renewable credentials", "Invalid granted scopes", "Unsupported token type", "Invalid token expiry",
            "Could not open the system browser; configure a default browser and try again",
            "Sign-in did not complete; run the helper again", "Code exchange failed; start a fresh sign-in",
            "VPS helper failed; check SSH access and the deployed inference service",
            "No pending credentials exist; run login first",
            "A previous credential transfer is pending. See docs/inference-proxy.md before retrying",
        }:
            print(str(error), file=sys.stderr)
        else:
            print("Connection data could not be validated. Restart sign-in using the helper guide.", file=sys.stderr)
        sys.exit(1)
    except (KeyError, OSError, httpx.HTTPError, jwt.PyJWTError):
        print("Connection could not finish. Credentials were not printed. Check account consent, SSH access, and the helper guide before retrying.", file=sys.stderr)
        sys.exit(1)
