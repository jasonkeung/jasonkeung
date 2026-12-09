"""A minimal httpx client for the Media API.

Only the Python standard library and ``httpx`` are required. The client wraps
the scoped ``dm_`` bearer-token endpoints an external agent needs to search
videos, read transcripts/captions, and create multi-clip cuts.
"""

from __future__ import annotations

from typing import Any

import httpx

DEFAULT_BASE_URL = "https://api.jasonkeung.com/api/media"


class MediaClient:
    """Small wrapper over the Media API's agent-facing endpoints."""

    def __init__(
        self, base_url: str, token: str, client: httpx.Client | None = None
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self._client = client if client is not None else httpx.Client()
        self._client.headers["Authorization"] = f"Bearer {token}"
        self._client.headers.setdefault("Accept", "application/json")

    def close(self) -> None:
        self._client.close()

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        response = self._client.request(method, f"{self.base_url}{path}", **kwargs)
        response.raise_for_status()
        return response.json()

    def mcp_request(
        self, method: str, params: dict[str, Any] | None = None, *, request_id: Any = 1
    ) -> dict[str, Any]:
        return self._request(
            "POST", "/mcp",
            json={"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}},
        )

    @staticmethod
    def _params(**kwargs: Any) -> dict[str, Any]:
        return {key: value for key, value in kwargs.items() if value is not None}

    def search_media(
        self,
        query: str,
        *,
        source_kind: str | None = None,
        asset_id: str | None = None,
        limit: int = 20,
    ) -> Any:
        return self._request(
            "GET",
            "/search",
            params=self._params(
                q=query, source_kind=source_kind, asset_id=asset_id, limit=limit
            ),
        )

    def list_assets(
        self,
        *,
        media_type: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> Any:
        return self._request(
            "GET",
            "/assets",
            params=self._params(media_type=media_type, limit=limit, offset=offset),
        )

    def get_transcript(
        self, asset_id: str, *, include_background: bool = False
    ) -> Any:
        return self._request(
            "GET",
            f"/assets/{asset_id}/transcript",
            params={"include_background": include_background},
        )

    def get_captions(
        self,
        asset_id: str,
        *,
        language: str | None = None,
        format: str = "vtt",
        include_background: bool = False,
    ) -> Any:
        return self._request(
            "GET",
            f"/assets/{asset_id}/captions",
            params=self._params(
                language=language,
                format=format,
                include_background=include_background,
            ),
        )

    def create_edit(
        self,
        clips: list[dict],
        *,
        title: str = "",
        captions: dict | None = None,
        quality: str = "proxy",
    ) -> Any:
        body: dict[str, Any] = {"title": title, "clips": clips, "quality": quality}
        if captions is not None:
            body["captions"] = captions
        return self._request("POST", "/edits", json=body)

    def get_edit(self, edit_id: str) -> Any:
        return self._request("GET", f"/edits/{edit_id}")

    def list_edits(self, *, limit: int = 50, offset: int = 0) -> Any:
        return self._request(
            "GET", "/edits", params={"limit": limit, "offset": offset}
        )

    def get_edit_captions(
        self,
        edit_id: str,
        *,
        language: str | None = None,
        format: str = "vtt",
        include_background: bool = False,
    ) -> Any:
        return self._request(
            "GET",
            f"/edits/{edit_id}/captions",
            params=self._params(
                language=language,
                format=format,
                include_background=include_background,
            ),
        )
