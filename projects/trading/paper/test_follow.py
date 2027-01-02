import sqlite3
import unittest
from unittest.mock import patch

import follow

ADDRESS = follow.LEADERS["juice"][1]
KEY = "0x" + "1" * 64
BUY = dict(
    proxy_wallet=ADDRESS,
    condition_id=KEY,
    token_id="100",
    title="Example",
    slug="example",
    outcome="Yes",
    side="BUY",
    price=0.50,
    size=250,
    timestamp=101,
)
BOOK = dict(asks=(510000, 30), bids=(490000, 30), ts=139)
META = dict(rate=0.05, end=3000)


class Copies(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        follow.init(self.db)

    def poll(self, now, rows, book=BOOK, meta=META):
        with (
            patch.object(follow.time, "time", return_value=now),
            patch.object(follow, "trades", return_value=rows),
            patch.object(follow, "market", return_value=meta),
            patch.object(follow, "depth", return_value=book),
        ):
            row, errors = follow.tick(self.db, "juice")
        self.assertEqual(errors, 0)
        return row

    def test_follow_forward_only_deduplicates_and_settles(self):
        self.assertEqual(self.poll(100, [dict(BUY, timestamp=90)])["signals"], 0)
        self.assertEqual(self.poll(120, [BUY])["pending"], 1)
        row = self.poll(140, [BUY])
        self.assertEqual((row["bought"], row["signals"], row["inventory"]), (1, 1, 1))
        self.assertEqual(row["activity"][0]["price_usd"], 0.51)
        self.assertAlmostEqual(row["fees_paid_usd"], 0.12495)
        self.poll(160, [BUY], meta=dict(payout=1000000))
        row = self.poll(180, [BUY])
        self.assertEqual((row["expired"], row["inventory"], row["fill_count"]), (1, 0, 1))
        self.assertAlmostEqual(row["realized_usd"], 4.77505)

    def test_missing_size_worse_price_stale_or_early_book(self):
        s = dict(observed=120, leader_at=101, leader=500000)
        for book in [{}, dict(BOOK, asks=(510000, 9)), dict(BOOK, asks=(521000, 30)), dict(BOOK, ts=124)]:
            self.assertIsNone(follow.enter(follow.fresh(), s, META, book, 140))

    def test_delayed_leader_exit_and_no_instant_resale(self):
        self.poll(100, [])
        self.poll(120, [BUY])
        self.poll(140, [BUY])
        sell = dict(BUY, timestamp=150, side="SELL")
        self.assertEqual(self.poll(160, [sell], dict(BOOK, ts=160))["sold"], 0)
        row = self.poll(180, [sell], dict(BOOK, ts=180))
        self.assertEqual(row["sold"], 1)
        self.assertAlmostEqual(row["realized_usd"], -0.44990)

    def test_opposite_buy_cancels_pending_and_disconnected_feed_cannot_fill(self):
        self.poll(100, [])
        self.poll(120, [BUY])
        row = self.poll(140, [dict(BUY, token_id="200", timestamp=125)])
        self.assertEqual((row["pending"], row["skips"], row["bought"]), (0, 1, 0))
        self.assertEqual(self.poll(400, [])["gaps"], 1)
