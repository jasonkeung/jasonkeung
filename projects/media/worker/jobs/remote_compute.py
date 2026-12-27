"""Client for offloading heavy media jobs to Cozy Commons Compute."""

from ipaddress import ip_address, ip_network
import json
import os
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from .source import MediaError

TAILSCALE_CGNAT = ip_network("100.64.0.0/10")
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
DEFAULT_POLL_SECONDS = 5.0
REQUEST_TIMEOUT_SECONDS = 20.0


def _is_allowed_http_host(hostname: str | None) -> bool:
    if not hostname:
        return False
    if hostname in LOOPBACK_HOSTS:
        return True
    try:
        return ip_address(hostname) in TAILSCALE_CGNAT
    except ValueError:
        return False


def validate_compute_url(url: str) -> str:
    cleaned = url.strip().rstrip("/")
    parts = urlsplit(cleaned)
    if parts.scheme not in ("https", "http"):
        raise ValueError("MEDIA_COMPUTE_URL must use https (or http on loopback/Tailscale)")
    if parts.scheme == "http" and not _is_allowed_http_host(parts.hostname):
        raise ValueError("MEDIA_COMPUTE_URL requires HTTPS outside loopback/Tailscale")
    if not parts.netloc or parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("Invalid MEDIA_COMPUTE_URL")
    return cleaned


class RemoteComputeClient:
    """Thin HTTP client for the Cozy Commons `/compute/jobs` control plane."""

    def __init__(
        self,
        url: str,
        token: str,
        *,
        poll_seconds: float = DEFAULT_POLL_SECONDS,
        opener=urlopen,
        sleep_fn=sleep,
    ) -> None:
        self.url = validate_compute_url(url)
        token = token.strip()
        if not token:
            raise ValueError("MEDIA_COMPUTE_TOKEN must not be empty")
        self.token = token
        self.poll_seconds = poll_seconds
        self._opener = opener
        self._sleep = sleep_fn

    def _call(self, path: str, body: dict | None = None) -> dict:
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"Authorization": f"Bearer {self.token}"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = Request(
            f"{self.url}/compute/{path.lstrip('/')}",
            data=data,
            headers=headers,
            method="GET" if data is None else "POST",
        )
        try:
            with self._opener(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
                raw = response.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except HTTPError as exc:
            raise MediaError(f"remote compute HTTP {exc.code}") from None
        except (URLError, TimeoutError, OSError, ValueError):
            raise MediaError("remote compute request failed") from None

    def submit(
        self, job_type: str, payload: dict, *, idempotency_key: str | None = None
    ) -> dict:
        body: dict = {"type": job_type, "payload": payload}
        if idempotency_key is not None:
            body["idempotency_key"] = idempotency_key
        return self._call("jobs", body)

    def status(self, job_id: str) -> dict:
        return self._call(f"jobs/{job_id}")

    def run_job(
        self,
        job_type: str,
        payload: dict,
        *,
        idempotency_key: str,
        timeout_seconds: int = 3600,
    ) -> dict:
        created = self.submit(job_type, payload, idempotency_key=idempotency_key)
        job_id = created.get("id")
        if not isinstance(job_id, str) or not job_id:
            raise MediaError("remote compute did not return job id")
        deadline = monotonic() + timeout_seconds
        state = created
        while True:
            status = state.get("state") or state.get("status")
            if status == "succeeded":
                result = state.get("result")
                return result if isinstance(result, dict) else {}
            if status == "failed":
                error = state.get("error") or "remote compute job failed"
                raise MediaError(f"remote compute failed: {error}")
            if monotonic() >= deadline:
                raise MediaError("remote compute job timed out")
            self._sleep(self.poll_seconds)
            state = self.status(job_id)


def configured_remote_compute() -> RemoteComputeClient | None:
    url = os.getenv("MEDIA_COMPUTE_URL", "").strip()
    token = os.getenv("MEDIA_COMPUTE_TOKEN", "").strip()
    if not url and not token:
        return None
    if not url or not token:
        raise ValueError("MEDIA_COMPUTE_URL and MEDIA_COMPUTE_TOKEN must both be set")
    return RemoteComputeClient(url, token)
