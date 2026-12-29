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
        import tempfile
        from experiments import sweep, SCENARIOS
        with tempfile.TemporaryDirectory() as root:
            tape = Path(root) / "sample.ndjson"
            tape.write_text("".join(json.dumps(e) + "\n" for e in events))
            replay = sweep(tape, args, binary)
            self.assertEqual(replay, sweep(tape, args, binary))
            self.assertEqual(list(replay["scenarios"]), list(SCENARIOS))
            for report in replay["scenarios"].values():
                self.assertEqual(report["source"], "historical")
                self.assertEqual(report["as_of_ms"], 7000)
                for row in report["strategies"]:
                    self.assertLessEqual(row["extra_cost_pnl_usd"], row["net_pnl_usd"])
        data = json.loads(proc.stdout.splitlines()[0])
        self.assertEqual(data["market_count"], 2)
        count = len(data["strategies"])
        self.assertTrue(1 <= count <= 10)
        self.assertEqual(sum(row["final_equity_usd"] for row in data["strategies"]), 1000 * count)

    def test_archive_stream_captures_actual_simulator_fill(self):
        from daemon import Book

        book = Book("TEST")
        events = [book.parse(snapshot), book.parse(delta), book.parse(trade)]
        events[0]["asks"][0]["size_micros"] = 100_000_000
        events[1]["size_micros"] = 100_000_000
        for event, t in zip(events, [1000, 1300, 1500]):
            event.update(recv_ts_ms=t, exchange_ts_ms=t)
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        result = subprocess.check_output(
            [binary, "paper-kalshi", "TEST"],
            input="".join(json.dumps(e) + "\n" for e in events),
            text=True,
            env={"PAPER_ARCHIVE": "1"},
        )
        records = [json.loads(line) for line in result.splitlines()]
        self.assertIn("roster", records[0])
        self.assertTrue(any(r.get("action", {}).get("kind") == "accepted" for r in records))
        self.assertTrue(all("pnl_micros" in r for r in records if "action" in r or "fill" in r))
        fills = [r["fill"] for r in records if "fill" in r]
        self.assertTrue(any(r.get("quote", {}).get("qty_micros") for r in records if r.get("quote")))
        self.assertEqual(len(fills), 1)
        self.assertEqual(fills[0]["strategy_id"], "inventory-mm")
        self.assertEqual(fills[0]["qty_micros"], 5000000)

    def test_stale_book_cannot_fill(self):
        from daemon import route
        from datetime import timedelta

        books = {"TEST": self.book}
        route(books, self.snapshot)
        self.book.remote -= timedelta(seconds=12)
        events = route(books, self.trade)
        self.assertEqual([e["kind"] for e in events], ["market_status"])
        self.assertEqual(events[0]["status"], "halted")


class Persistence(unittest.TestCase):
    def test_session_retirement_and_private_fills(self):
        from daemon import Archive
        import tempfile
        import sqlite3
        from contextlib import closing

        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "current.json"
            old = Archive(path, 1000)
            old.record({"roster": [{"id": "old"}], "markets": ["private-market"]})
            old.record(
                {"fill": {"strategy_id": "old", "fill_ts_ms": 1100, "market_id": "private-market", "qty_micros": 100}}
            )
            self.assertFalse(path.exists())

            def report(name, ts):
                return {"as_of_ms": ts, "source": "paper", "strategies": [{"strategy_id": name, "net_pnl_usd": -1}]}

            old.record({"action": {"kind":"accepted","strategy_id":"old","market_id":"private-market","ts_ms":1110},
                        "pnl_micros": -5000})
            old.record(report("old", 1200))
            public = json.loads(path.read_text())["strategies"][0]
            self.assertEqual(public["activity"][0]["pnl"], -0.005)
            self.assertEqual(public["history"], [[1200, -1]])
            self.assertNotIn("private-market", path.read_text())
            old.record(report("old", 1500))
            new = Archive(path, 2000)
            new.record({"roster": [{"id": "old", "retired_reason": "redundant"}, {"id": "new"}]})
            new.record(report("new", 2100))
            old.record(report("old", 2300))
            self.assertEqual(json.loads(path.read_text())["started_ms"], 2000)
            self.assertNotIn("private-market", path.read_text())
            with closing(sqlite3.connect(new.db)) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 2)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM performance").fetchone()[0], 2)
                self.assertEqual(db.execute("SELECT strategy,ts FROM fills").fetchall(), [("old", 1100)])


class HistoricalCapture(unittest.TestCase):
    def test_incomplete_segments_are_discarded(self):
        import queue
        import tempfile
        from experiments import Recorder, WINDOW_MS

        with tempfile.TemporaryDirectory() as root:
            recorder = Recorder.__new__(Recorder)
            recorder.root = Path(root)
            recorder.specs = "[]"
            recorder.jobs = queue.Queue()
            recorder.lines = queue.Queue()
            for item in [(1, 0), (3, 5), (4, 10), (5, WINDOW_MS + 10)]:
                recorder.lines.put((*item, str(item[0]).encode() + b"\n"))
            recorder.segment()
            self.assertTrue(recorder.jobs.empty())
            recorder.segment()
            self.assertEqual(recorder.jobs.get_nowait().read_bytes(), b"4\n5\n")

    def test_summary_excludes_private_fields_and_damaged_reports(self):
        import tempfile
        from experiments import summaries, SCENARIOS

        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            private = {"strategy_id": "maker", "fill_count": 4, "market": "private", "net_pnl_usd": "secret"}
            scenario = dict(as_of_ms=900, strategies=[private, {"strategy_id": "unknown"}])
            (directory / "1.json").write_text(json.dumps(dict(markets=["private"], scenarios=dict.fromkeys(SCENARIOS, scenario))))
            (directory / "2.json").write_text("invalid")
            report, = summaries(directory, {"maker"})
            self.assertEqual(report["scenarios"]["base"], {"maker": {"fill_count": 4}})
            self.assertNotIn("private", json.dumps(report))

    def test_audit_marks_reversals_and_missing_evidence(self):
        from experiments import audit

        base = dict(net_pnl_usd=105, completed_episodes=40, extra_cost_pnl_usd=-1)
        result = audit({
            "base": {"maker": base},
            "param_minus": {"maker": dict(base, net_pnl_usd=-2)},
            "param_plus": {"maker": dict(base, completed_episodes=0)},
        }, 10, 3600010)
        self.assertEqual(result["maker"], [
            "inspect_profit", "cost_sensitive", "param_minus_reversal",
            "param_plus_inconclusive", "slow_inconclusive",
        ])

    def test_only_public_us_instruments_appear_with_paper_prices(self):
        import tempfile
        from daemon import Archive

        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "current.json"
            archive = Archive(path, 1000)
            archive.record({"roster": [], "markets": [{"market_id": "sample-show", "exchange": "polymarket_us"}]})
            quote = dict(side="buy", price_micros=530000, qty_micros=2500000)
            archive.record(dict(action=dict(kind="accepted", strategy_id="s", ts_ms=1010,
                                            market_id="sample-show"), pnl_micros=0, quote=quote))
            archive.record(dict(fill=dict(**quote, market_id="sample-show", strategy_id="s",
                                          role="maker", fill_ts_ms=1050, fee_micros=0, rebate_micros=0,
                                          order_id="hidden"), pnl_micros=20000))
            archive.record(dict(as_of_ms=1100, strategies=[dict(strategy_id="s", net_pnl_usd=0.02)]))
            rows = json.loads(path.read_text())["strategies"][0]["activity"]
            self.assertEqual([r["action"] for r in rows], ["buy", "accepted"])
            for row in rows:
                self.assertEqual((row["instrument"], row["side"], row["price_usd"], row["quantity"]),
                                 ("sample-show", "buy", 0.53, 2.5))
            self.assertNotIn("hidden", path.read_text())
