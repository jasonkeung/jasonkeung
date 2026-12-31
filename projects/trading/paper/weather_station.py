"""Public NOAA measurements and remaining hourly forecasts for paper research.

All timestamps are UTC epoch seconds. The configured source may describe a
market's reference data. Here source always names the actual feed, and neither
a sampled temperature nor a grid forecast establishes the settlement high.
"""

import json
import re
import time
import urllib.request
from datetime import datetime
from http.client import HTTPException
from zoneinfo import ZoneInfo

_NWS = "https://api.weather.gov"
_AWC = "https://aviationweather.gov/api/data/metar"
_LIMIT = 512 * 1024
_CACHE = {}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


_HTTP = urllib.request.build_opener(_NoRedirect)


def _get(url, ttl, max_age=None):
    now = time.time()
    at, expires, data = _CACHE.get(url, (0, 0, None))
    if at <= now < expires:
        if data is None:
            raise ValueError("weather feed temporarily unavailable")
        return at, data

    request = urllib.request.Request(url, headers={
        "User-Agent": "paper-weather-research/1.0",
        "Accept": "application/geo+json, application/json",
    })
    if len(_CACHE) >= 128 and url not in _CACHE:
        _CACHE.pop(next(iter(_CACHE)), None)
    max_age = max_age or ttl
    try:
        with _HTTP.open(request, timeout=8) as response:
            if response.status != 200:
                raise ValueError(f"weather HTTP {response.status}")
            age = response.headers.get("Age", "0")
            if not age.isdecimal() or int(age) >= max_age:
                raise ValueError("stale HTTP cache")
            ttl = min(ttl, max_age - int(age))
            body = response.read(_LIMIT + 1)
            at = time.time()
        if len(body) > _LIMIT:
            raise ValueError("oversized weather response")
        data = json.loads(body)
        if not isinstance(data, (dict, list)):
            raise ValueError("invalid weather response")
    except (OSError, HTTPException, ValueError, RecursionError) as exc:
        at = time.time()
        _CACHE[url] = at, at + 60, None
        raise ValueError(f"weather request failed: {exc}") from exc
    _CACHE[url] = at, at + ttl, data
    return at, data


def _epoch(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("missing weather time zone")
    return dt.timestamp()


def _fahrenheit(value, unit):
    if type(value) not in (int, float) or not -150 <= value <= 150:
        raise ValueError("invalid temperature")
    if unit in ("wmoUnit:degC", "C"):
        value = value * 9 / 5 + 32
    elif unit not in ("wmoUnit:degF", "F"):
        raise ValueError("unknown temperature unit")
    if not -150 <= value <= 150:
        raise ValueError("implausible temperature")
    return float(value)


def _nws(station):
    url = f"{_NWS}/stations/{station}"
    at, data = _get(f"{url}/observations/latest", 120, max_age=300)
    p = data["properties"]
    if p["station"] != url or p.get("stationId", station) != station:
        raise ValueError("wrong NWS station")
    temp = p["temperature"]
    if temp.get("qualityControl") in ("X", "Q", "B"):
        raise ValueError("failed NWS quality control")
    return at, _epoch(p["timestamp"]), _fahrenheit(temp["value"], temp["unitCode"])


def _metar(station):
    at, reports = _get(f"{_AWC}?ids={station}&format=json", 60)
    if not isinstance(reports, list) or len(reports) != 1 or reports[0]["icaoId"] != station:
        raise ValueError("no unique matching METAR")
    report = reports[0]
    # reportTime is a nominal reporting hour and receiptTime is AWC ingestion.
    if type(report["obsTime"]) is not int:
        raise ValueError("invalid METAR measurement time")
    return at, report["obsTime"], _fahrenheit(report["temp"], "C")


def observe(city: dict) -> dict:
    """Consult METAR if NWS lags over 20 minutes. Reject reports over 75 minutes old."""
    station = city["station"].upper()
    if not re.fullmatch("[A-Z][A-Z0-9]{3}", station):
        raise ValueError("invalid ICAO station")
    best = None
    errors = []
    for source, fetch in (("nws", _nws), ("aviationweather", _metar)):
        try:
            at, observed, temp_f = fetch(station)
            now = time.time()
            if not now - 75 * 60 <= observed <= at <= now:
                raise ValueError("stale or future observation")
            if best is None or observed > best["observed"]:
                best = dict(station=station, at=at, observed=observed, temp_f=temp_f, source=source)
            if now - observed <= 20 * 60:
                break
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            errors.append(f"{source}: {exc}")
    if best is None or time.time() - best["observed"] > 75 * 60:
        raise ValueError(f"{station} observation unavailable: {', '.join(errors)}")
    return best


def _coordinate(value, limit):
    if type(value) not in (int, float) or not -limit <= value <= limit:
        raise ValueError("invalid station coordinates")
    return f"{value:.4f}".rstrip("0").rstrip(".")


def forecast(city: dict) -> dict:
    """Maxima over unexpired NWS hours, including the current hour, by local day."""
    zone = ZoneInfo(city["zone"])
    lat = _coordinate(city["lat"], 90)
    lon = _coordinate(city["lon"], 180)
    _, point = _get(f"{_NWS}/points/{lat},{lon}", 86400)
    try:
        url = point["properties"]["forecastHourly"]
        if not re.fullmatch(r"https://api\.weather\.gov/gridpoints/[A-Z]{3}/[0-9]+,[0-9]+/forecast/hourly", url):
            raise ValueError("invalid NWS grid URL")
        at, data = _get(url, 600, max_age=3600)
        p = data["properties"]
        # updateTime dates the underlying forecast, generatedAt the API product.
        issued = _epoch(p["updateTime"])
        generated = _epoch(p["generatedAt"])
        now = time.time()
        if not now - 12 * 3600 <= issued <= generated <= at <= now or now - generated > 2 * 3600:
            raise ValueError("stale or future forecast")

        highs = {}
        previous_end = None
        for period in p["periods"]:
            start = _epoch(period["startTime"])
            end = _epoch(period["endTime"])
            if end <= now:
                continue
            if end - start != 3600 or (previous_end is not None and start != previous_end):
                raise ValueError("discontinuous hourly forecast")
            previous_end = end
            day = datetime.fromtimestamp(start, zone).date().isoformat()
            temp = _fahrenheit(period["temperature"], period["temperatureUnit"])
            highs[day] = max(highs.get(day, temp), temp)
        if datetime.fromtimestamp(now, zone).date().isoformat() not in highs:
            raise ValueError("no remaining forecast for today")
    except (KeyError, TypeError) as exc:
        raise ValueError("malformed NWS forecast") from exc
    return dict(at=at, issued=issued, highs=highs, source="nws-hourly")
