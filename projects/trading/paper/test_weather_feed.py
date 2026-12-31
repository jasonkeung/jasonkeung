"""Offline unittest coverage. Run python paper/test_weather_feed.py --live for public GETs."""

import json
import sys
import unittest
from datetime import datetime
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

import weather_feed as feed

SERIES = "KXHIGHNY"
AT = int(datetime.fromisoformat("2026-12-31T02:00:00Z").timestamp())
BAND = dict(
    ticker="KXHIGHNY-26DEC31-B42.5",
    event_ticker="KXHIGHNY-26DEC31",
    open_time="2026-12-30T15:00:00Z",
    close_time="2027-01-01T04:59:00Z",
    market_type="binary",
    status="active",
    result="",
    price_level_structure="linear_cent",
    notional_value_dollars="1.0000",
    strike_type="between",
    floor_strike=42,
    cap_strike=43,
    rules_primary=(
        "If the maximum temperature recorded at New York City (CLINYC) for Dec 31, 2026, "
        "is between 42-43° fahrenheit according to The Weather Company, then the market resolves to Yes."
    ),
    yes_bid_dollars="0.2900",
    yes_bid_size_fp="9.99",
    yes_ask_dollars="0.3100",
    yes_ask_size_fp="17.40",
    no_bid_dollars="0.0500",
    no_ask_dollars="0.9800",
)
LESS = dict(
    BAND,
    ticker="KXHIGHNY-26DEC31-T42",
    strike_type="less",
    floor_strike=None,
    cap_strike=42,
    rules_primary=BAND["rules_primary"].replace("between 42-43", "less than 42"),
)


def quotes(*rows):
    with patch.object(feed, "_get", return_value=({"markets": rows}, AT)):
        return feed.markets(SERIES)


class WeatherFeed(unittest.TestCase):
    def test_strikes_local_day_and_no_depth(self):
        greater = dict(
            BAND,
            ticker="KXHIGHNY-26DEC31-T42",
            strike_type="greater",
            cap_strike=None,
            rules_primary=BAND["rules_primary"].replace("between 42-43", "greater than 42"),
        )
        band, less = quotes(BAND, LESS, greater)
        self.assertEqual(
            band,
            dict(
                series=SERIES,
                ticker=BAND["ticker"],
                upper_f=43,
                day="2026-12-31",
                at=AT,
                close=1798779540,
                bid=69,
                ask=71,
                bid_qty=17,
                ask_qty=9,
            ),
        )
        self.assertEqual(less["upper_f"], 41)
        negative = dict(
            BAND,
            ticker="KXHIGHNY-26DEC31-B-0.5",
            floor_strike=-1,
            cap_strike=0,
            rules_primary=BAND["rules_primary"].replace("42-43", "-1-0"),
        )
        self.assertEqual(quotes(negative)[0]["upper_f"], 0)

    def test_unavailable_sides_never_fill(self):
        for changes in (
            dict(yes_bid_size_fp=None, yes_ask_size_fp="0.99"),
            dict(yes_bid_dollars="0.0000", yes_ask_dollars="1.0000"),
        ):
            (row,) = quotes(dict(BAND, **changes))
            self.assertEqual((row["bid"], row["ask"], row["bid_qty"], row["ask_qty"]), (0, 100, 0, 0))
        (row,) = quotes(dict(BAND, yes_bid_size_fp="0.00"))
        self.assertEqual((row["bid"], row["ask"], row["bid_qty"], row["ask_qty"]), (69, 100, 17, 0))

    def test_unsafe_rows_skipped_individually(self):
        invalid = [
            dict(status="closed"),
            dict(result="no"),
            dict(is_provisional=True),
            dict(open_time="2026-12-31T03:00:00Z"),
            dict(close_time="2026-12-31T02:00:00Z"),
            dict(close_time="2027-01-02T04:59:00Z"),
            dict(close_time="2027-01-01T04:59:00"),
            dict(event_ticker="KXHIGHNY-26DEC30"),
            dict(ticker="KXHIGHCHI-26DEC31-B42.5"),
            dict(ticker="KXHIGHNY-26DEC31-B43.5"),
            dict(yes_bid_dollars="0.3110"),
            dict(yes_bid_dollars="0.3100"),
            dict(yes_bid_dollars="1.01"),
            dict(yes_ask_size_fp="-2.0"),
            dict(yes_bid_size_fp="NaN"),
            dict(cap_strike=43.5),
            dict(floor_strike=True),
            dict(price_level_structure="tapered_deci_cent"),
        ]
        for old, new in (
            ("The Weather Company", "NWS"),
            ("CLINYC", "CLILGA"),
            ("maximum", "minimum"),
            ("Dec 31", "Dec 30"),
            ("42-43", "42-44"),
            ("fahrenheit", "celsius"),
        ):
            invalid.append(dict(rules_primary=BAND["rules_primary"].replace(old, new)))
        for changes in invalid:
            with self.subTest(changes=changes):
                self.assertEqual([m["ticker"] for m in quotes(dict(BAND, **changes), LESS)], [LESS["ticker"]])

    def test_public_input_cannot_choose_url(self):
        with patch.object(feed._HTTP, "open") as request:
            for value in (
                "https://example.com",
                SERIES + "?x",
                "../KXHIGHNY",
                None,
                "KXHIGHNY-26FEB30-T42",
                BAND["ticker"] + "/path",
                BAND["ticker"] + "\n",
                "UNKNOWN-26DEC31-T42",
            ):
                for fn in (feed.result, feed.markets):
                    with self.assertRaises(ValueError):
                        fn(value)
            request.assert_not_called()

    def test_public_request_budget(self):
        with (
            patch.object(feed, "_next_start", 0),
            patch.object(feed.time, "monotonic", return_value=10),
            patch.object(feed.time, "sleep") as pause,
        ):
            feed._pace()
            feed._pace()
            pause.assert_called_once_with(0.25)

    @patch.object(feed, "_pace")
    def test_transient_error_retries_once_with_fresh_receipt(self, pace):
        def error(code, delay):
            return feed.HTTPError("url", code, "", {"Retry-After": delay}, None)

        with (
            patch.object(feed.time, "sleep") as pause,
            patch.object(feed, "_request", side_effect=[error(429, "3"), ({"markets": [BAND]}, AT)]),
        ):
            self.assertEqual(feed.markets(SERIES)[0]["at"], AT)
            pause.assert_called_once_with(3)
            self.assertEqual(pace.call_count, 2)
        for errors in ([error(403, "1")], [error(429, "60")], [error(503, "1"), error(503, "1")]):
            with patch.object(feed.time, "sleep"), patch.object(feed, "_request", side_effect=errors):
                with self.assertRaises(feed.HTTPError):
                    feed.markets(SERIES)

    @patch.object(feed, "_pace")
    def test_public_get_and_cache_age(self, _pace):
        with patch.object(feed._HTTP, "open") as request, patch.object(feed.time, "time", return_value=AT):
            response = request.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = json.dumps({"markets": [BAND]}).encode()
            response.headers = {"Age": "30"}
            self.assertEqual(feed.markets(SERIES)[0]["at"], AT)
            url = urlsplit(request.call_args.args[0])
            self.assertEqual(
                (url.scheme, url.netloc, url.path), ("https", "external-api.kalshi.com", "/trade-api/v2/markets")
            )
            self.assertEqual(parse_qs(url.query)["status"], ["open"])
            self.assertEqual(parse_qs(url.query)["series_ticker"], [SERIES])
            for age in ("31", "-2", "unknown"):
                response.headers = {"Age": age}
                with self.assertRaises(ValueError):
                    feed.markets(SERIES)

    def test_paginated_quotes_keep_receipt_times(self):
        pages = [({"markets": [LESS], "cursor": "next"}, AT), ({"markets": [BAND]}, AT + 1)]
        with patch.object(feed, "_get", side_effect=pages):
            rows = feed.markets(SERIES)
        self.assertEqual([(row["ticker"], row["at"]) for row in rows], [(LESS["ticker"], AT), (BAND["ticker"], AT + 1)])

    def test_only_confirmed_payouts(self):
        final = dict(
            BAND,
            status="finalized",
            result="yes",
            settlement_value_dollars="1.0000",
            settlement_ts="2027-01-01T13:08:36Z",
        )
        for changes, expected in (
            ({}, "yes"),
            (dict(result="no", settlement_value_dollars="0.0000"), "no"),
            (dict(result="scalar", settlement_value_dollars="0.6230"), "void"),
            (dict(result=""), None),
            (dict(result="no"), None),
            (dict(status="determined"), None),
            (dict(status="disputed"), None),
            (dict(ticker=LESS["ticker"]), None),
            (dict(settlement_ts="2026-12-30T00:00:00Z"), None),
            (dict(settlement_ts=None), None),
            (dict(settlement_value_dollars="0.50"), None),
            (dict(settlement_ts="2027-01-05T05:00:00Z"), None),
        ):
            with self.subTest(changes=changes):
                with patch.object(feed, "_get", return_value=({"market": dict(final, **changes)}, AT + 172800)):
                    self.assertEqual(feed.result(BAND["ticker"]), expected)


def live():
    for series, city in feed.CITIES.items():
        data, _ = feed._get("/series/" + series)
        metadata = data["series"]
        assert metadata["ticker"] == series and metadata["frequency"] == "daily"
        assert metadata["fee_type"] == "quadratic" and metadata["fee_multiplier"] == 1
        assert metadata["settlement_sources"] == [{"name": "The Weather Company", "url": "https://weather.com/kalshi"}]
        rows = feed.markets(series)
        assert rows and any(row["bid_qty"] or row["ask_qty"] for row in rows), series
        for row in rows:
            assert 0 <= row["bid"] < row["ask"] <= 100
            assert row["day"] == datetime.fromtimestamp(row["close"], ZoneInfo(city["zone"])).date().isoformat()
        print(series, city["station"], len(rows), "bounded markets, quadratic x1")
    data, _ = feed._get("/markets", series_ticker=SERIES, status="settled", limit=6)
    settled = data["markets"]
    for side in ("yes", "no"):
        ticker = next(m["ticker"] for m in settled if m["result"] == side)
        assert feed.result(ticker) == side, ticker
        print(ticker, side)


if __name__ == "__main__":
    if sys.argv[1:] == ["--live"]:
        live()
    else:
        unittest.main()
