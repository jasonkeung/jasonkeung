"""Beli (restaurant ranking app) tools for the personal MCP server.

Exposes ``register_beli_tools(mcp)`` which attaches a curated subset of Beli
tools to an existing ``mcp.server.fastmcp.FastMCP`` instance. Credentials are
read lazily (per request) rather than at import time, so this module can be
imported in CI/tests without ``BELI_EMAIL``/``BELI_PASSWORD`` being set.

Beli does not publish a public API -- this talks to the same undocumented
endpoints the mobile app uses, per the reverse-engineered OpenAPI spec at
https://github.com/ProjectBarks/beli-api. It authenticates with a normal Beli
account (email/password), same as the app.

Only a small subset of the ~140 reverse-engineered endpoints is exposed here
(the rest is mostly internal ML feature stores, telemetry, payments, and
device/session plumbing that isn't useful to an agent). This subset covers:
browsing a friend's want-to-go/ranked list filtered by cuisine/price, general
search, following graph, business lookup, and your own bookmarks.

Env vars required (at call time):
  BELI_EMAIL      Beli account email
  BELI_PASSWORD   Beli account password

Notes on ``list_field`` in ``beli_filter_list``: only ``"TRENDING"`` has been
confirmed from observed app traffic. The value(s) for "want to go" vs. "been"
are not pinned down in the reverse-engineered spec -- pass candidate values
(e.g. ``"WANTTOGO"``, ``"BOOKMARKED"``) and inspect the response, or omit
``list_field`` and rely on ``user``/``user2`` plus ``filters`` alone.
"""

import os
import time

import httpx

ONBOARD_URL = "https://backoffice-service-onboarding-t57o3dxfca-nn.a.run.app"
API_URL = "https://backoffice-service-t57o3dxfca-nn.a.run.app"

# Beli's backend 403s requests without the Capacitor mobile app Origin and User-Agent headers.
_DEFAULT_HEADERS = {
    "content-type": "application/json",
    "origin": "capacitor://localhost",
    "user-agent": (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
    ),
}

# In-memory session cache so we don't re-authenticate on every tool call
# within the same process. Not persisted across restarts.
_session: dict = {"access": None, "refresh": None, "expires_at": 0.0, "user_id": None}


async def _login(client: httpx.AsyncClient) -> None:
    email = os.environ.get("BELI_EMAIL")
    password = os.environ.get("BELI_PASSWORD")
    if not email or not password:
        raise RuntimeError("BELI_EMAIL / BELI_PASSWORD env vars are not set")

    resp = await client.post(
        f"{ONBOARD_URL}/api/token/",
        headers=_DEFAULT_HEADERS,
        json={"email": email, "password": password},
    )
    resp.raise_for_status()
    data = resp.json()
    _session["access"] = data["access"]
    _session["refresh"] = data["refresh"]
    # Access tokens are 1200s (20 min); refresh 60s early to be safe.
    _session["expires_at"] = time.time() + 1140
    _session["user_id"] = None


async def _refresh(client: httpx.AsyncClient) -> None:
    resp = await client.post(
        f"{API_URL}/api/token/refresh/",
        headers=_DEFAULT_HEADERS,
        json={"refresh": _session["refresh"]},
    )
    resp.raise_for_status()
    _session["access"] = resp.json()["access"]
    _session["expires_at"] = time.time() + 1140


async def _ensure_token(client: httpx.AsyncClient) -> None:
    if not _session["access"]:
        await _login(client)
        return
    if time.time() >= _session["expires_at"]:
        try:
            await _refresh(client)
        except httpx.HTTPStatusError:
            await _login(client)


async def _request(method: str, path: str, base: str = API_URL, **kwargs) -> dict:
    async with httpx.AsyncClient(timeout=30) as client:
        await _ensure_token(client)
        headers = {**_DEFAULT_HEADERS, "authorization": f"Bearer {_session['access']}"}
        resp = await client.request(method, f"{base}{path}", headers=headers, **kwargs)
        if resp.status_code == 401:
            # Token invalidated server-side (e.g. password change elsewhere) -- log in fresh once.
            await _login(client)
            headers["authorization"] = f"Bearer {_session['access']}"
            resp = await client.request(method, f"{base}{path}", headers=headers, **kwargs)
        resp.raise_for_status()
        return resp.json() if resp.content else {}


async def _get_my_uuid() -> str:
    if _session["user_id"]:
        return _session["user_id"]
    data = await _request("get", "/api/user/logged-in/", base=ONBOARD_URL)
    _session["user_id"] = data["results"][0]["id"]
    return _session["user_id"]


def register_beli_tools(mcp) -> None:
    """Call this once with your existing FastMCP instance to register all Beli tools."""

    @mcp.tool()
    async def beli_search(term: str, city: str | None = None, coords: str | None = None) -> dict:
        """Search Beli for businesses, users, or lists by name/term. Use this to resolve a friend's
        name to their user uuid, or to find a restaurant by name. `coords` is "lat,lng" if known."""
        my_uuid = await _get_my_uuid()
        params = {"term": term, "user": my_uuid}
        if city:
            params["city"] = city
        if coords:
            params["coords"] = coords
        return await _request("get", "/api/search-app/", params=params)

    @mcp.tool()
    async def beli_following(uuid: str | None = None) -> dict:
        """List the users a Beli account follows (their friends list), including each friend's uuid.
        Defaults to your own account if `uuid` is omitted."""
        target = uuid or await _get_my_uuid()
        return await _request("get", f"/api/following/{target}/")

    @mcp.tool()
    async def beli_get_business(business_id: int | None = None, place_id: str | None = None) -> dict:
        """Get full details for one restaurant/business (name, cuisines, price, hours, website, phone).
        Provide either the Beli business_id or a Google Maps place_id."""
        if not business_id and not place_id:
            raise ValueError("Provide business_id or place_id")
        params = {}
        if business_id:
            params["id"] = business_id
        if place_id:
            params["place_id"] = place_id
        return await _request("get", "/api/business/", params=params)

    @mcp.tool()
    async def beli_filter_configs() -> dict:
        """Get the available search/filter facets (valid cuisine, price, and other filter key/value
        pairs) for use with beli_filter_list's `filters` argument."""
        return await _request("get", "/api/filter-configs/")

    @mcp.tool()
    async def beli_filter_list(
        user: str | None = None,
        user2: str | None = None,
        category: str = "RES",
        list_field: str | None = None,
        filters: list[dict] | None = None,
        sort_method: str | None = None,
        coords: str | None = None,
    ) -> dict:
        """Browse/filter a user's restaurant list (e.g. a friend's want-to-go or ranked list),
        narrowed by facets like cuisine or price.

        `user`/`user2` are account uuids (see beli_search / beli_following) -- pass the friend
        whose list you want. `category` is a 3-letter code (RES restaurant, BAR bar, DES dessert,
        BAK bakery). `list_field` selects which list/sort to pull; only "TRENDING" is confirmed
        from observed traffic -- for "want to go" vs "been" you may need to try candidate values
        and inspect the response, or omit it and rely on `user`/`filters` alone. `filters` is a
        list of {"key": str, "value": [str, ...]} pairs (e.g. {"key": "CITY", "value": ["New
        York"]}) -- call beli_filter_configs first to see valid keys/values. `coords` is "lat,lng".
        """
        body: dict = {"category": category, "load_businesses": True}
        if user:
            body["user"] = user
        if user2:
            body["user2"] = user2
        if list_field:
            body["list_field"] = list_field
        if filters:
            body["filters"] = filters
        if sort_method:
            body["sort_method"] = sort_method
        if coords:
            body["coords"] = coords
        return await _request("post", "/api/filter-list/", json=body)

    @mcp.tool()
    async def beli_get_ranking(user: str | None = None, category: str = "RES") -> dict:
        """Get a user's full ranked list for a category (their scored/rated places, not their
        want-to-go bookmarks). Defaults to your own account if `user` is omitted."""
        target = user or await _get_my_uuid()
        return await _request("get", "/api/get-ranking/", params={"user": target, "category": category})

    @mcp.tool()
    async def beli_my_bookmarks() -> dict:
        """Get your own want-to-go bookmarks. Beli's bookmarks endpoint is scoped to the
        authenticated account, so this always returns your list (not a friend's)."""
        return await _request("get", "/api/get-bookmark/")

    @mcp.tool()
    async def beli_set_bookmark(business_id: int, bookmarked: bool, category: str = "RES") -> dict:
        """Add or remove a restaurant from your own want-to-go bookmarks."""
        my_uuid = await _get_my_uuid()
        body = {"user_id": my_uuid, "business_id": business_id, "category": category}
        method = "post" if bookmarked else "put"
        path = "/api/add-bookmark/" if bookmarked else "/api/remove-bookmark/"
        return await _request(method, path, json=body)
