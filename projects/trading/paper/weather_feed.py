"""Public Kalshi daily highs. Observation stations are proxies for settlement.

Checked 2026-12-31 UTC for each series below:
https://external-api.kalshi.com/trade-api/v2/series/{series}
https://external-api.kalshi.com/trade-api/v2/markets?event_ticker={series}-26DEC31
The Weather Company (https://weather.com/kalshi) is the named source.
https://assets.kalshi.com/contract_terms/GLOBALTEMPERATURE.pdf governs fallback.
Matched the Dec 30 CLI reports to ICAOs and used NWS station coordinates/zones:
https://api.weather.gov/products/types/CLI/locations/{three_letter_code}
https://mesonet.agron.iastate.edu/geojson/network.php?network=NWSCLI
https://api.weather.gov/stations/{icao}
"""

import json
import re
import threading
import time
from datetime import date, datetime
from decimal import Decimal
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, build_opener
from zoneinfo import ZoneInfo

_API = "https://external-api.kalshi.com/trade-api/v2"
_SITES = {
    # Kalshi location, ICAO, local zone, latitude, longitude
    "KXHIGHNY": ("New York City (CLINYC)", "KNYC", "America/New_York", 40.78333, -73.96667),
    "KXHIGHCHI": ("Chicago (CLIMDW)", "KMDW", "America/Chicago", 41.78417, -87.75528),
    "KXHIGHMIA": ("Miami (CLIMIA)", "KMIA", "America/New_York", 25.79056, -80.31639),
    "KXHIGHDEN": ("Denver (CLIDEN)", "KDEN", "America/Denver", 39.84658, -104.65622),
    "KXHIGHPHIL": ("Philadelphia (CLIPHL)", "KPHL", "America/New_York", 39.87327, -75.22678),
    "KXHIGHAUS": ("Austin (CLIAUS)", "KAUS", "America/Chicago", 30.18304, -97.67987),
}
CITIES = {
    series: dict(station=station, zone=zone, lat=lat, lon=lon, source=f"The Weather Company, {site}")
    for series, (site, station, zone, lat, lon) in _SITES.items()
}
_MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split()


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


_HTTP = build_opener(_NoRedirect)


_pace_lock = threading.Lock()
_next_start = 0.0


def _pace():
    global _next_start
    with _pace_lock:
        delay = _next_start - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        _next_start = time.monotonic() + 0.25


def _get(path, **params):
    _pace()
    try:
        return _request(path, **params)
    except HTTPError as exc:
        exc.close()
        if exc.code not in (429, 502, 503, 504):
            raise
        delay = (exc.headers or {}).get("Retry-After", "2")
        if not delay.isdecimal() or len(delay) > 2 or int(delay) > 5:
            raise
        time.sleep(max(1, int(delay)))
    _pace()
    return _request(path, **params)


def _request(path, **params):
    url = _API + path + ("?" + urlencode(params) if params else "")
    with _HTTP.open(url, timeout=8) as response:
        if response.status != 200:
            raise ValueError(f"Kalshi HTTP {response.status}")
        body = response.read(4_000_001)
        at = time.time()
        age = response.headers.get("Age", "0")
        if not age.isdecimal() or int(age) > 30 or len(body) > 4_000_000:
            raise ValueError("stale or invalid Kalshi response")
    return json.loads(body), at


def _ticker(ticker):
    match = isinstance(ticker, str) and re.fullmatch(
        r"(KXHIGH[A-Z]{2,4})-([0-9]{2})([A-Z]{3})([0-9]{2})-(T-?[0-9]{1,3}|B-?[0-9]{1,3}\.5)", ticker
    )
    if not match or match[1] not in _SITES:
        raise ValueError("unsupported weather ticker")
    day = date(2000 + int(match[2]), _MONTHS.index(match[3]) + 1, int(match[4]))
    return match[1], day, match[5]


def _contract(m, series):
    name, day, strike = _ticker(m["ticker"])
    if (
        name != series
        or m["event_ticker"] != m["ticker"].removesuffix("-" + strike)
        or m["market_type"] != "binary"
        or m.get("is_provisional", False) is not False
        or m["notional_value_dollars"] != "1.0000"
    ):
        raise ValueError("unexpected market")
    low, high = m.get("floor_strike"), m.get("cap_strike")
    if m["strike_type"] == "greater" and type(low) is int and high is None and strike == f"T{low}":
        condition, upper = f"greater than {low}", None
    elif type(high) is not int or not -999 <= high <= 999:
        raise ValueError("expected integer strike")
    elif m["strike_type"] == "less" and low is None and strike == f"T{high}":
        condition, upper = f"less than {high}", high - 1
    elif m["strike_type"] == "between" and type(low) is int and high == low + 1 and strike == f"B{low + 0.5}":
        condition, upper = f"between {low}-{high}", high
    else:
        raise ValueError("unsupported strike")
    when = f"{_MONTHS[day.month - 1].title()} {day.day}, {day.year}"
    rule = (
        f"If the maximum temperature recorded at {_SITES[series][0]} for {when}, "
        f"is {condition}° fahrenheit according to The Weather Company, then the market resolves to Yes."
    )
    if m["rules_primary"] != rule:
        raise ValueError("unverified settlement rule")
    return day.isoformat(), upper


def _number(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,15}(?:\.[0-9]{1,4})?", value):
        raise ValueError("invalid fixed point")
    return Decimal(value)


def _no_side(m, yes_side, missing):
    price = m.get(f"yes_{yes_side}_dollars")
    size = m.get(f"yes_{yes_side}_size_fp")
    if price is None or size is None:
        return missing, 0
    cents, qty = _number(price) * 100, int(_number(size))
    if not 0 <= cents <= 100 or cents != int(cents):
        raise ValueError("expected whole cents")
    if not qty or cents in (0, 100):
        return missing, 0
    return 100 - int(cents), qty


def _epoch(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("missing timezone")
    return int(dt.timestamp())


def _quote(m, series, at):
    if (
        m["status"] != "active"
        or m["result"] != ""
        or m["price_level_structure"] != "linear_cent"
        or m.get("settlement_ts") is not None
    ):
        return None
    day, upper = _contract(m, series)
    close = _epoch(m["close_time"])
    if upper is None or not _epoch(m["open_time"]) <= at < close:
        return None
    if datetime.fromtimestamp(close, ZoneInfo(CITIES[series]["zone"])).date().isoformat() != day:
        return None
    bid, bid_qty = _no_side(m, "ask", 0)
    ask, ask_qty = _no_side(m, "bid", 100)
    if bid >= ask:
        return None
    return dict(
        ticker=m["ticker"],
        series=series,
        day=day,
        upper_f=upper,
        bid=bid,
        ask=ask,
        bid_qty=bid_qty,
        ask_qty=ask_qty,
        at=at,
        close=close,
    )


def markets(series: str) -> list[dict]:
    """Get bounded YES markets with NO prices and whole sizes at HTTP receipt."""
    if not isinstance(series, str) or series not in _SITES:
        raise ValueError("unsupported weather series")
    params = dict(series_ticker=series, status="open", limit=1000)
    quotes = {}
    for _ in range(5):
        page, at = _get("/markets", **params)
        for m in page["markets"]:
            try:
                quote = _quote(m, series, at)
            except (KeyError, TypeError, ValueError, OverflowError):
                continue
            if quote:
                quotes[quote["ticker"]] = quote
        cursor = page.get("cursor")
        if not cursor:
            return list(quotes.values())
        if not isinstance(cursor, str) or cursor == params.get("cursor"):
            raise ValueError("invalid market cursor")
        params["cursor"] = cursor
    raise ValueError("unexpected daily market page count")


def result(ticker: str) -> str | None:
    """Final payout for a discovered contract. Exclude scalar payouts as void."""
    series, _, _ = _ticker(ticker)
    data, at = _get("/markets/" + ticker)
    try:
        m = data["market"]
        if m["ticker"] != ticker or m["status"] != "finalized":
            return None
        if not _epoch(m["close_time"]) <= _epoch(m["settlement_ts"]) <= at:
            return None
        _contract(m, series)
        value = _number(m["settlement_value_dollars"])
        if m["result"] == "scalar" and 0 <= value <= 1:
            return "void"
        if (m["result"], value) in (("yes", 1), ("no", 0)):
            return m["result"]
    except (KeyError, TypeError, ValueError, OverflowError):
        return None
    return None


def checked_markets(series):
    if series not in CITIES:
        raise ValueError("unsupported weather series")
    metadata = _get("/series/" + series)[0]["series"]
    if (metadata["ticker"], metadata["fee_type"], metadata["fee_multiplier"]) != (series, "quadratic", 1):
        raise ValueError("unsupported series fee")
    return markets(series)
