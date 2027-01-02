import os
import sqlite3
import unittest
from pathlib import Path

import btc

ENGINE = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/debug/trading-engine"))
TICKER = "KXBTC5M-27JAN012350-50"


class LiveBtc(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        btc.init(self.db)

    def poll(self, at, result=None, **changes):
        quote = dict(ticker=TICKER, start=0, end=300, at=at, bid=39, ask=41, bid_qty=10, ask_qty=10)
        quote.update(changes)
        r = btc.advance(
            self.db,
            ENGINE,
            btc.read(self.db),
            quote if at < 300 else None,
            {} if result is None else {TICKER: result},
            at,
        )
        return {s["strategy_id"]: s for s in r["strategies"]}

    def test_confirm_then_settle_with_checkpoint_reload(self):
        self.assertEqual(self.poll(60)["btc-paired"]["fill_count"], 0)
        self.assertEqual(self.poll(62)["btc-paired"]["fill_count"], 0)
        bought = self.poll(64, result=True)["btc-paired"]
        self.assertEqual((bought["fill_count"], bought["fees_paid_usd"], bought["net_pnl_usd"]), (1, 0.02, -0.06))
        self.poll(300)
        self.poll(310, result=False)
        row = self.poll(320)["btc-paired"]
        self.assertEqual((row["expired"], row["inventory"], row["realized_usd"]), (1, 0, -0.43))
        self.assertEqual([a["action"] for a in row["activity"]], ["settle", "buy"])

    def test_pair_marks_and_pays_one_dollar(self):
        self.poll(40)
        self.poll(44)
        self.poll(48, bid=65, ask=67)
        pair = self.poll(52, bid=65, ask=67)["btc-inventory"]
        self.assertEqual((pair["net_pnl_usd"], pair["inventory"]), (0.20, 2))
        row = self.poll(301, result=True)["btc-inventory"]
        self.assertEqual((row["realized_usd"], row["inventory"]), (0.20, 0))

    def test_no_fill_with_expired_or_empty_quote(self):
        self.poll(60)
        self.assertEqual(self.poll(72)["btc-inventory"]["bought"], 0)
        self.assertEqual(self.poll(76, ask_qty=0)["btc-inventory"]["bought"], 0)
