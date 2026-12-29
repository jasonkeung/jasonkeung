import json
import os
import subprocess
import unittest
from pathlib import Path

from daemon import Book


def frame(kind, seq, **fields):
    return dict(type=kind, seq=seq, msg=dict(market_ticker="TEST", **fields))


snapshot = frame("orderbook_snapshot", 1, yes_dollars_fp=[["0.49", "100"]], no_dollars_fp=[["0.51", "120"]])
delta = frame("orderbook_delta", 2, side="no", price_dollars="0.51", delta_fp="-12.50")
trade = frame("trade", 1, yes_price_dollars="0.49", count_fp="105", taker_side="no")


class Feed(unittest.TestCase):
    def test_gap_reconnect(self):
        book = Book("TEST")
        self.assertIsNone(book.parse(trade))
        self.assertEqual(book.parse(snapshot)["asks"][0]["price_micros"], 510000)
        self.assertEqual(book.parse(delta)["size_micros"], 107500000)
        self.assertEqual(book.parse(trade)["aggressor_side"], "sell")
        with self.assertRaises(ValueError):
            book.parse(delta)
        book.reset()
        self.assertIsNone(book.parse(trade))
        self.assertGreater(book.parse(snapshot)["seq"], 2)
        with self.assertRaises(ValueError):
            book.parse(frame("orderbook_delta", 2, side="yes", price_dollars="0.49", delta_fp="-101"))

    def test_engine(self):
        book = Book("TEST")
        lines = [json.dumps(book.parse(f)) for f in (snapshot, delta, trade)]
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        result = subprocess.check_output([binary, "paper-kalshi", "TEST"], input="\n".join(lines) + "\n", text=True)
        data = json.loads(result.splitlines()[0])
        self.assertEqual(data["source"], "paper")
        self.assertEqual(len(data["strategies"]), 2)
        self.assertNotIn("TEST", result)
