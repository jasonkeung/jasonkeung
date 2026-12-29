from __future__ import annotations

import json
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any


@dataclass(frozen=True)
class PublicMarketSummary:
    exchange: str
    symbol: str
    question: str
    best_bid: float | None
    best_ask: float | None
    tick_size: float | None
    fetched_at_iso: str


def _parse_optional_price(value: Any) -> float | None:
    if isinstance(value, (int, float)) and 0.0 <= float(value) <= 1.0:
        return float(value)
    if isinstance(value, str):
        try:
            parsed = float(value)
        except ValueError:
            return None
        if 0.0 <= parsed <= 1.0:
            return parsed
    return None


def _fetch_json(url: str, timeout_s: float = 10.0) -> Any:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "jasonkeung-trading-research/0.1",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        return json.loads(resp.read().decode("utf-8"))


def parse_polymarket_us_markets(payload: Any, fetched_at_iso: str) -> list[PublicMarketSummary]:
    if not isinstance(payload, dict) or not isinstance(payload.get("markets"), list):
        return []
    out: list[PublicMarketSummary] = []
    for item in payload["markets"]:
        if not isinstance(item, dict):
            continue
        symbol = str(item.get("slug") or item.get("id") or "")
        question = str(item.get("question") or symbol)
        tick = item.get("orderPriceMinTickSize")
        out.append(
            PublicMarketSummary(
                exchange="polymarket_us",
                symbol=symbol,
                question=question,
                best_bid=_parse_optional_price(item.get("bestBid")),
                best_ask=_parse_optional_price(item.get("bestAsk")),
                tick_size=float(tick) if isinstance(tick, (int, float)) else None,
                fetched_at_iso=fetched_at_iso,
            )
        )
    return out


def parse_kalshi_markets(payload: Any, fetched_at_iso: str) -> list[PublicMarketSummary]:
    if not isinstance(payload, dict) or not isinstance(payload.get("markets"), list):
        return []
    out: list[PublicMarketSummary] = []
    for item in payload["markets"]:
        if not isinstance(item, dict):
            continue
        symbol = str(item.get("ticker") or "")
        question = str(item.get("title") or symbol)
        out.append(
            PublicMarketSummary(
                exchange="kalshi",
                symbol=symbol,
                question=question,
                best_bid=_parse_optional_price(item.get("yes_bid_dollars")),
                best_ask=_parse_optional_price(item.get("yes_ask_dollars")),
                tick_size=0.01,
                fetched_at_iso=fetched_at_iso,
            )
        )
    return out


def parse_polymarket_intl_markets(payload: Any, fetched_at_iso: str) -> list[PublicMarketSummary]:
    if not isinstance(payload, list):
        return []
    out: list[PublicMarketSummary] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        symbol = str(item.get("slug") or item.get("id") or "")
        question = str(item.get("question") or symbol)
        tick = item.get("orderPriceMinTickSize")
        out.append(
            PublicMarketSummary(
                exchange="polymarket_intl",
                symbol=symbol,
                question=question,
                best_bid=_parse_optional_price(item.get("bestBid")),
                best_ask=_parse_optional_price(item.get("bestAsk")),
                tick_size=float(tick) if isinstance(tick, (int, float)) else 0.01,
                fetched_at_iso=fetched_at_iso,
            )
        )
    return out


def fetch_polymarket_us_public_markets(limit: int = 5) -> list[PublicMarketSummary]:
    url = f"https://gateway.polymarket.us/v1/markets?active=true&closed=false&limit={limit}"
    return parse_polymarket_us_markets(_fetch_json(url), datetime.now(UTC).isoformat())


def fetch_kalshi_public_markets(limit: int = 5) -> list[PublicMarketSummary]:
    url = (
        "https://api.elections.kalshi.com/trade-api/v2/markets"
        f"?status=open&mve_filter=exclude&limit={limit}"
    )
    return parse_kalshi_markets(_fetch_json(url), datetime.now(UTC).isoformat())


def fetch_polymarket_intl_public_markets(limit: int = 5) -> list[PublicMarketSummary]:
    url = f"https://gamma-api.polymarket.com/markets?active=true&closed=false&limit={limit}"
    return parse_polymarket_intl_markets(_fetch_json(url), datetime.now(UTC).isoformat())
