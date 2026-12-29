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


class USFeed(unittest.TestCase):
    def setUp(self):
        from datetime import datetime, UTC
        from daemon import PolymarketUS

        self.book = PolymarketUS("TEST", 1000)
        ts = datetime.now(UTC).isoformat()
        self.snapshot = {
            "marketData": {
                "marketSlug": "TEST",
                "transactTime": ts,
                "state": "MARKET_STATE_OPEN",
                "bids": [{"px": {"value": "0.485"}, "qty": "30.5"}],
                "offers": [{"px": {"value": "0.515"}, "qty": "20"}],
            }
        }
        self.trade = {
            "trade": {
                "marketSlug": "TEST",
                "tradeTime": ts,
                "taker": {"side": "ORDER_SIDE_SELL"},
                "price": {"value": "0.485"},
                "quantity": {"value": "0.50"},
            }
        }

    def test_handshake(self):
        import base64
        from unittest.mock import patch
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

        key = Ed25519PrivateKey.generate()
        with patch.dict(os.environ, PM_US_KEY_ID="test"):
            headers = self.book.headers(key)
        key.public_key().verify(
            base64.b64decode(headers["X-PM-Signature"]), (headers["X-PM-Timestamp"] + "GET/v1/ws/markets").encode()
        )
        self.assertEqual(
            [x["subscribe"]["subscriptionType"] for x in self.book.subscriptions()],
            ["SUBSCRIPTION_TYPE_MARKET_DATA", "SUBSCRIPTION_TYPE_TRADE"],
        )

    def test_halt(self):
        self.assertIsNone(self.book.parse({"heartbeat": {}}))
        self.assertIsNone(self.book.parse(self.trade))
        self.book.parse(self.snapshot)
        self.snapshot["marketData"]["state"] = "MARKET_STATE_HALTED"
        self.assertEqual(self.book.parse(self.snapshot)["status"], "halted")
        self.assertIsNone(self.book.parse(self.trade))
        self.trade["trade"]["tradeTime"] = "2020-01-01T00:00:00Z"
        with self.assertRaises(ValueError):
            self.book.parse(self.trade)

    def test_us_engine(self):
        snapshot = self.book.parse(self.snapshot)
        trade = self.book.parse(self.trade)
        self.assertEqual(snapshot["asks"][0]["price_micros"], 515000)
        self.assertEqual(trade["size_micros"], 500000)
        self.assertEqual(trade["aggressor_side"], "sell")
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        result = subprocess.check_output(
            [binary, "paper-polymarket-us", "TEST", "1000", "1000000"],
            input=json.dumps(snapshot) + "\n" + json.dumps(trade) + "\n",
            text=True,
        )
        self.assertEqual(len(json.loads(result)["strategies"]), 2)

    def test_multi_market(self):
        from daemon import PolymarketUS, route

        books = {"TEST": self.book, "OTHER": PolymarketUS("OTHER", 1000)}
        events = route(books, self.snapshot)
        self.snapshot["marketData"]["marketSlug"] = "OTHER"
        events.extend(route(books, self.snapshot))
        self.snapshot["marketData"]["state"] = "MARKET_STATE_HALTED"
        self.assertEqual(route(books, self.snapshot)[0]["status"], "halted")
        self.assertIsNotNone(self.book.remote)
        self.assertIsNone(books["OTHER"].remote)
        for i, event in enumerate(events):
            event["exchange_ts_ms"] = event["recv_ts_ms"] = 1000 + i * 100
        event = dict(events[1], exchange_ts_ms=7000, recv_ts_ms=7000)
        events.append(event)
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        args = json.dumps([[slug, 1000, 1000000] for slug in books])
        proc = subprocess.run(
            [binary, "paper-universe", args],
            input="".join(json.dumps(e) + "\n" for e in events),
            text=True,
            capture_output=True,
            check=True,
        )
        data = json.loads(proc.stdout.splitlines()[0])
        self.assertEqual(data["market_count"], 2)
        self.assertEqual(len(data["strategies"]), 4)
        self.assertEqual(sum(row["final_equity_usd"] for row in data["strategies"]), 4000)

    def test_stale_book_cannot_fill(self):
        from daemon import route
        from datetime import timedelta

        books = {"TEST": self.book}
        route(books, self.snapshot)
        self.book.remote -= timedelta(seconds=12)
        events = route(books, self.trade)
        self.assertEqual([e["kind"] for e in events], ["market_status"])
        self.assertEqual(events[0]["status"], "halted")
