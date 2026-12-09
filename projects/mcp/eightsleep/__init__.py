"""Eight Sleep (Pod) tools for the personal MCP server.

Exposes ``register_eightsleep_tools(mcp)`` which attaches all Eight Sleep tools
to an existing ``mcp.server.fastmcp.FastMCP`` instance. Credentials are read
lazily (per request) rather than at import time, so this module can be
imported in CI/tests without ``EIGHTSLEEP_EMAIL``/``EIGHTSLEEP_PASSWORD``
being set.

Eight Sleep does not publish a stable public API -- this talks to the same
undocumented cloud endpoints as the mobile app.

Env vars required (at call time):
  EIGHTSLEEP_EMAIL              Eight Sleep account email
  EIGHTSLEEP_PASSWORD           Eight Sleep account password
  EIGHTSLEEP_CLIENT_ID          Eight Sleep app client id
  EIGHTSLEEP_CLIENT_SECRET      Eight Sleep app client secret
"""

import os
import time

import httpx

AUTH_URL = "https://auth-api.8slp.net/v1/tokens"
CLIENT_API_URL = "https://client-api.8slp.net/v1"
APP_API_URL = "https://app-api.8slp.net/v1"

_DEFAULT_HEADERS = {
    "content-type": "application/json",
    "user-agent": "jasonkeung-mcp/1.0",
    "accept-encoding": "gzip",
    "accept": "application/json",
}

# In-memory session cache so we don't re-authenticate on every tool call
# within the same process. Not persisted across restarts.
_session: dict = {"token": None, "expires_at": 0.0, "user_id": None}


async def _authenticate(client: httpx.AsyncClient) -> str:
    """Return a cached bearer token, re-authenticating if missing/expired."""
    if _session["token"] and time.time() < _session["expires_at"] - 60:
        return _session["token"]

    email = os.environ.get("EIGHTSLEEP_EMAIL")
    password = os.environ.get("EIGHTSLEEP_PASSWORD")
    if not email or not password:
        raise RuntimeError("EIGHTSLEEP_EMAIL / EIGHTSLEEP_PASSWORD env vars are not set")
    client_id = os.environ.get("EIGHTSLEEP_CLIENT_ID")
    client_secret = os.environ.get("EIGHTSLEEP_CLIENT_SECRET")
    if not client_id or not client_secret:
        raise RuntimeError("EIGHTSLEEP_CLIENT_ID / EIGHTSLEEP_CLIENT_SECRET env vars are not set")

    resp = await client.post(
        AUTH_URL,
        headers=_DEFAULT_HEADERS,
        json={
            "client_id": client_id,
            "client_secret": client_secret,
            "grant_type": "password",
            "username": email,
            "password": password,
        },
    )
    resp.raise_for_status()
    data = resp.json()
    _session["token"] = data["access_token"]
    _session["expires_at"] = time.time() + float(data.get("expires_in", 86400))
    _session["user_id"] = data.get("userId")
    return _session["token"]


async def _request(method: str, url: str, **kwargs) -> dict:
    async with httpx.AsyncClient(timeout=30) as client:
        token = await _authenticate(client)
        headers = {**_DEFAULT_HEADERS, "authorization": f"Bearer {token}"}
        resp = await client.request(method, url, headers=headers, **kwargs)
        resp.raise_for_status()
        return resp.json() if resp.content else {}


async def _get_user_id() -> str:
    if _session["user_id"]:
        return _session["user_id"]
    data = await _request("get", f"{CLIENT_API_URL}/users/me")
    _session["user_id"] = data["user"]["userId"]
    return _session["user_id"]


def register_eightsleep_tools(mcp) -> None:
    """Call this once with your existing FastMCP instance to register all Eight Sleep tools."""

    @mcp.tool()
    async def eightsleep_me() -> dict:
        """Get the Eight Sleep account profile, including user id and pod device id(s)."""
        return await _request("get", f"{CLIENT_API_URL}/users/me")

    @mcp.tool()
    async def eightsleep_device_status(device_id: str) -> dict:
        """Get raw pod status (bed temperature, presence, water level, priming state) for a device id. Get the device id from eightsleep_me()."""
        return await _request("get", f"{CLIENT_API_URL}/devices/{device_id}")

    @mcp.tool()
    async def eightsleep_trends(start_date: str, end_date: str, timezone: str = "America/New_York") -> dict:
        """Get sleep trend/session data (sleep stages, HRV, heart rate, respiratory rate, sleep fitness score) for a date range (YYYY-MM-DD)."""
        user_id = await _get_user_id()
        params = {
            "tz": timezone,
            "from": start_date,
            "to": end_date,
            "include-main": "true",
            "include-all-sessions": "false",
            "model-version": "v2",
        }
        return await _request("get", f"{CLIENT_API_URL}/users/{user_id}/trends", params=params)

    @mcp.tool()
    async def eightsleep_set_temperature(level: int) -> dict:
        """Set the target bed temperature level (-100 to 100, 0 is neutral) for the authenticated user's side."""
        user_id = await _get_user_id()
        return await _request(
            "put", f"{APP_API_URL}/users/{user_id}/temperature", json={"currentLevel": level}
        )

    @mcp.tool()
    async def eightsleep_set_power(on: bool) -> dict:
        """Turn the authenticated user's side of the pod on (smart mode) or off."""
        user_id = await _get_user_id()
        state = {"type": "smart"} if on else {"type": "off"}
        return await _request(
            "put", f"{APP_API_URL}/users/{user_id}/temperature", json={"currentState": state}
        )

    @mcp.tool()
    async def eightsleep_set_away_mode(enabled: bool) -> dict:
        """Enable or disable away mode (pauses scheduling/priming) for the authenticated user."""
        user_id = await _get_user_id()
        action = "start" if enabled else "end"
        return await _request(
            "put", f"{APP_API_URL}/users/{user_id}/away-mode", json={"awayPeriod": {"action": action}}
        )

    @mcp.tool()
    async def eightsleep_snooze_alarm(alarm_id: str) -> dict:
        """Snooze an active/upcoming alarm by id."""
        user_id = await _get_user_id()
        return await _request("put", f"{APP_API_URL}/users/{user_id}/alarms/{alarm_id}/snooze")

    @mcp.tool()
    async def eightsleep_dismiss_alarm(alarm_id: str) -> dict:
        """Dismiss/stop an active alarm by id."""
        user_id = await _get_user_id()
        return await _request("put", f"{APP_API_URL}/users/{user_id}/alarms/{alarm_id}/dismiss")
