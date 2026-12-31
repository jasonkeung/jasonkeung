import io
import json
import unittest
from datetime import UTC, datetime
from unittest.mock import patch

import weather_station as weather


CITY = dict(station="KNYC", lat=40.779, lon=-73.9692, zone="America/New_York", source="market")
GRID = "https://api.weather.gov/gridpoints/OKX/34,45/forecast/hourly"
NOW = int(datetime(2026, 3, 8, 4, 59, tzinfo=UTC).timestamp())


def iso(epoch):
    return datetime.fromtimestamp(epoch, UTC).isoformat()


def response(data, status=200):
    body = io.BytesIO(data if isinstance(data, bytes) else json.dumps(data).encode())
    body.headers = {}
    body.status = status
    return body


def nws(age=300, value=1.7, **fields):
    properties = dict(
        station="https://api.weather.gov/stations/KNYC",
        timestamp=iso(NOW - age),
        temperature=dict(value=value, unitCode="wmoUnit:degC", qualityControl="V"),
    )
    return response(dict(properties=properties | fields))


def metar(age=180, station="KNYC", temp=-2.2):
    return response([dict(
        icaoId=station, obsTime=NOW - age, temp=temp,
        receiptTime=iso(NOW - 30), reportTime=iso(NOW + 60),
    )])


def hourly(**fields):
    start = NOW - 59 * 60
    periods = []
    for value in (45, 37, 39, 38, 42):
        periods.append(dict(startTime=iso(start - 3600), endTime=iso(start),
                            temperature=value, temperatureUnit="F"))
        start += 3600
    return response(dict(properties=dict(
        updateTime=iso(NOW - 7200), generatedAt=iso(NOW - 600), periods=periods,
    ) | fields))


class WeatherStation(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(weather._CACHE, clear=True))
        self.clock = self.enterContext(patch.object(weather.time, "time", return_value=NOW))
        self.open = self.enterContext(patch.object(weather._HTTP, "open"))

    def test_receipt_is_after_read_and_cache_does_not_restamp(self):
        def read(request, timeout):
            self.assertEqual(request.get_method(), "GET")
            self.assertEqual(request.full_url, "https://api.weather.gov/stations/KNYC/observations/latest")
            self.assertTrue(request.get_header("User-agent"))
            self.assertTrue(0 < timeout <= 10)
            self.clock.return_value += 2
            return nws()

        self.open.side_effect = read
        first = weather.observe(CITY)
        self.assertEqual(first, dict(station="KNYC", observed=NOW - 300, at=NOW + 2,
                                     source="nws", temp_f=35.06))
        self.clock.return_value += 30
        self.assertEqual(weather.observe(CITY), first)
        self.assertEqual(self.open.call_count, 1)

    def test_lagging_nws_uses_newer_metar_measurement(self):
        self.open.side_effect = [nws(age=3600), metar()]
        report = weather.observe(CITY)
        self.assertEqual(report, dict(station="KNYC", at=NOW, observed=NOW - 180,
                                      temp_f=28.04, source="aviationweather"))

    def test_older_fallback_does_not_replace_valid_reading(self):
        self.open.side_effect = [nws(age=1500, value=0), metar(age=3300)]
        self.assertEqual(weather.observe(CITY)["temp_f"], 32.0)

    def test_timeout_and_cached_observation_aging_out(self):
        self.open.side_effect = [TimeoutError(), metar(age=4490)]
        self.assertEqual(weather.observe(CITY)["observed"], NOW - 4490)
        self.clock.return_value += 20
        with self.assertRaises(ValueError):
            weather.observe(CITY)
        self.assertEqual(self.open.call_count, 2)

    def test_future_measurement_cannot_become_valid_on_cache_hit(self):
        self.open.side_effect = [nws(age=-5), metar(age=-5)]
        for offset in (0, 30):
            self.clock.return_value = NOW + offset
            with self.assertRaises(ValueError):
                weather.observe(CITY)

    def test_unavailable_or_untrustworthy_station(self):
        for primary, fallback in [
            (nws(age=7200), metar(age=7200)),
            (nws(stationId="KMDW"), metar(station="KLGA")),
            (nws(value=None), response(b"", 204)),
            (nws(value=float("nan")), metar(temp=True)),
            (nws(timestamp="2026-03-08T04:30:00"), response([])),
            (nws(temperature=dict(value=3, unitCode="K")), metar(temp=None)),
            (nws(temperature=dict(value=3, unitCode="wmoUnit:degC", qualityControl="X")), response([])),
        ]:
            with self.subTest(primary=primary), patch.dict(weather._CACHE, clear=True):
                self.open.side_effect = [primary, fallback]
                with self.assertRaises(ValueError):
                    weather.observe(CITY)

    def test_stale_http_cache_cannot_supply_a_new_observation(self):
        stale = nws()
        stale.headers["Age"] = "3600"
        self.open.side_effect = [stale, response([], 204)]
        with self.assertRaisesRegex(ValueError, "stale HTTP cache"):
            weather.observe(CITY)

    def test_oversize_valid_json_is_rejected(self):
        self.open.side_effect = [response(nws().getvalue() + b" " * weather._LIMIT), response([])]
        with self.assertRaisesRegex(ValueError, "oversized"):
            weather.observe(CITY)

    def prepare_forecast(self, **fields):
        self.open.side_effect = [response(dict(properties=dict(forecastHourly=GRID))), hourly(**fields)]

    def test_local_midnight_and_spring_forward_recomputed_from_cached_hours(self):
        self.prepare_forecast()
        result = weather.forecast(CITY)
        self.assertEqual(result, dict(at=NOW, issued=NOW - 7200, source="nws-hourly",
                                      highs={"2026-03-07": 37.0, "2026-03-08": 42.0}))
        self.clock.return_value += 60
        result = weather.forecast(CITY)
        self.assertEqual(result["at"], NOW)
        self.assertEqual(result["highs"], {"2026-03-08": 42.0})
        self.assertEqual(self.open.call_count, 2)

    def test_forecast_cache_expiry_keeps_point_mapping(self):
        self.open.side_effect = [response(dict(properties=dict(forecastHourly=GRID))),
                                 hourly(), hourly(updateTime=iso(NOW - 700))]
        weather.forecast(CITY)
        self.clock.return_value += 601
        result = weather.forecast(CITY)
        self.assertEqual(result["at"], NOW + 601)
        self.assertEqual(result["issued"], NOW - 700)
        self.assertEqual(self.open.call_args.args[0].full_url, GRID)

    def test_forecast_ages_out_even_while_cached(self):
        self.prepare_forecast(updateTime=iso(NOW - 43199))
        weather.forecast(CITY)
        self.clock.return_value += 2
        with self.assertRaises(ValueError):
            weather.forecast(CITY)

    def test_invalid_forecast_or_missing_today(self):
        periods = json.loads(hourly().getvalue())["properties"]["periods"]
        for fields in [
            dict(updateTime=iso(NOW + 1)), dict(generatedAt=iso(NOW + 1)),
            dict(generatedAt=iso(NOW - 7300), updateTime=iso(NOW - 8000)),
            dict(periods=[]), dict(periods=periods[2:]), dict(periods=periods[:2] + periods[3:]),
            dict(periods=[periods[1] | dict(temperature=None)]),
        ]:
            with self.subTest(fields=fields), patch.dict(weather._CACHE, clear=True):
                self.prepare_forecast(**fields)
                with self.assertRaises(ValueError):
                    weather.forecast(CITY)

    def test_only_noaa_urls(self):
        with self.assertRaises(ValueError):
            weather.observe(CITY | dict(station="KNYC?test"))
        self.open.return_value = response(dict(properties=dict(forecastHourly="https://example.org")))
        with self.assertRaises(ValueError):
            weather.forecast(CITY)
        self.assertEqual(self.open.call_count, 1)
