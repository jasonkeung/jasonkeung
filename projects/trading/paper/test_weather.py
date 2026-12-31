import os
import sqlite3
import unittest
from pathlib import Path
from unittest.mock import patch

import weather
import weather_feed as feed

ENGINE = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/debug/trading-engine"))
SERIES = "KXHIGHNY"
CITIES = {SERIES: feed.CITIES[SERIES]}
START = 1798732800
DAY = "2026-12-31"
SYMBOL = SERIES + "-26DEC31-B42.5"


class WeatherPaper(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        weather.initialize(self.db)

    def poll(self, seconds, temp=45, high=47, result=None, age=0, **changes):
        now = START + seconds
        obs = dict(station="KNYC", observed=now - age, at=now, temp_f=temp, source="nws")
        fc = dict(issued=now, at=now, highs={DAY: high})
        b = dict(
            ticker=SYMBOL,
            series=SERIES,
            day=DAY,
            upper_f=43,
            at=now,
            close=START + 3600,
            bid=48,
            ask=50,
            bid_qty=1,
            ask_qty=1,
        )
        b.update(changes)
        report = weather.step(
            self.db,
            ENGINE,
            weather.read(self.db),
            {SERIES: (obs, fc, [b])},
            {SYMBOL: result} if result else {},
            CITIES,
            now,
        )
        return {r["strategy_id"][8:]: r for r in report["strategies"]}

    def test_confirm_then_settle_once_across_reloads(self):
        first = self.poll(0)["elimination"]
        self.assertEqual((first["fill_count"], first["activity"][0]["action"]), (0, "submit_buy"))
        bought = self.poll(60)["elimination"]
        self.assertEqual((bought["inventory"], bought["fees_paid_usd"], bought["net_pnl_usd"]), (1, 0.02, -0.06))
        self.assertEqual(self.poll(120, result="no", bid_qty=0)["elimination"]["net_pnl_usd"], -0.52)
        self.poll(3600, result="no")
        settled = self.poll(3700, result="no")["elimination"]
        self.assertEqual((settled["realized_usd"], settled["fill_count"], settled["expired"]), (0.48, 1, 1))
        self.assertEqual([a["action"] for a in settled["activity"]], ["settle", "buy", "submit_buy"])
        self.assertEqual(settled["history"][-1][1], 0.48)

    def test_lag_exit_requires_later_bid_and_both_fees(self):
        self.poll(0, temp=43)
        self.poll(600)
        self.poll(660)
        self.assertEqual(self.poll(720, bid=57, ask=58)["lag"]["sold"], 0)
        sold = self.poll(780, bid=57, ask=58)["lag"]
        self.assertEqual((sold["sold"], sold["fees_paid_usd"], sold["realized_usd"]), (1, 0.04, 0.03))
        self.assertEqual(sold["diagnostics"]["pending"], 0)

    def test_no_fill_with_stale_missing_worse_or_late_quote(self):
        self.poll(0)
        for t, change in [(60, dict(at=START)), (180, dict(ask_qty=0)), (300, dict(ask=51)), (500, {})]:
            r = self.poll(t, **change)["elimination"]
            self.assertEqual(r["fill_count"], 0)
            self.assertIn("cancel_buy", [a["action"] for a in r["activity"] if a["at"] == (START + t) * 1000])
            if not r["diagnostics"]["pending"]:
                self.poll(t + 10)

    def test_signal_timing(self):
        self.poll(0, temp=41, high=45)
        data = self.poll(600, temp=43, high=47)
        for name in ("revision", "nowcast"):
            self.assertEqual(data[name]["diagnostics"]["pending"], 1)
        for name in ("elimination", "lag"):
            self.assertEqual(data[name]["diagnostics"]["pending"], 0)
        for t, change in [(700, dict(age=4600)), (800, dict(day="2027-01-01")), (900, dict(at=START + 899))]:
            self.assertEqual(self.poll(t, **change)["elimination"]["diagnostics"]["signals"], 0)

    def test_unknown_fee_disables_quotes(self):
        with patch.object(
            feed, "_get", return_value=({"series": dict(ticker=SERIES, fee_type="quadratic", fee_multiplier=2)}, START)
        ):
            with self.assertRaises(ValueError):
                feed.checked_markets(SERIES)
