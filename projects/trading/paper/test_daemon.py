import gzip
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
            compressed = tape.with_suffix(".ndjson.gz")
            compressed.write_bytes(gzip.compress(tape.read_bytes()))
            self.assertEqual(replay, sweep(compressed, args, binary))
            compressed.write_bytes(compressed.read_bytes()[:-6])
            with self.assertRaises(EOFError):
                sweep(compressed, args, binary)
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

    def test_discovery_only_adds_supported_live_liquid_markets(self):
        from daemon import discover
        from io import BytesIO
        from unittest.mock import patch

        market = dict(active=True, closed=False, marketType="moneyline", status="MARKET_STATUS_OPEN",
                      orderPriceMinTickSize="0.01", minimumTradeQty="1",
                      bestBidQuote={"value":"0.49"}, bestAskQuote={"value":"0.51"})
        rows = [dict(market, slug="closed", closed=True), dict(market, slug="combo", marketType="combo"),
                dict(market, slug="one", bestBidQuote={}), dict(market, slug="TEST")]
        rows.extend(dict(market, slug=str(i)) for i in range(35))
        events = [dict(live=False, markets=[dict(market, slug="inactive")]), dict(live=True, markets=rows)]
        books, specs = {"TEST":self.book}, [("TEST",1000,1000000)]
        with patch("daemon.urllib.request.urlopen", return_value=BytesIO(json.dumps(dict(events=events)).encode())):
            discover(books, specs)
        self.assertEqual(list(books), ["TEST", *map(str,range(31))])
        self.assertEqual(len(specs),32)

    def test_live_models_are_private_horizon_specific_and_never_used_for_replay(self):
        from daemon import route
        import tempfile

        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        tape = "".join(json.dumps(e) + "\n" for e in route({"TEST":self.book}, self.snapshot))
        specs = json.dumps([["TEST",1000,1000000]])
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "models.json"
            saved = {"TEST":[[30000,{"weights":[0.05,0,0],"samples":42}]]}
            path.write_text(json.dumps({"adaptive-30s":saved, "adaptive-2m":saved}))
            def run(args):
                proc = subprocess.run([binary,*args], input=tape, text=True, capture_output=True, check=True,
                                      env={"PAPER_MODELS":str(path),"PAPER_ARCHIVE":"1"})
                data = json.loads(proc.stdout.splitlines()[-1])
                self.assertNotIn("weights", json.dumps(data))
                return {r["strategy_id"]:r["training_samples"] for r in data["strategies"]}
            live = run(["paper-universe",specs])
            self.assertEqual(live["adaptive-30s"],42)
            self.assertEqual(live["adaptive-2m"],0)
            self.assertEqual(run(["replay-universe",specs,"base"])["adaptive-30s"],0)

    def test_us_print_consumes_visible_queue_before_partial_fill(self):
        from collections import defaultdict
        from daemon import route

        stats = defaultdict(int)
        books = {"TEST": self.book}
        events = route(books, self.snapshot, stats)
        for qty in ("30", "2.5"):
            self.trade["trade"]["quantity"]["value"] = qty
            events.extend(route(books, self.trade, stats))
        self.assertEqual(stats["routed"], 2)
        for i, event in enumerate(events):
            event["exchange_ts_ms"] = event["recv_ts_ms"] = 1000 + i * 200
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        proc = subprocess.run(
            [binary, "paper-universe", json.dumps([["TEST", 1000, 1000000]])],
            input="".join(json.dumps(e) + "\n" for e in events),
            env={"PAPER_ARCHIVE": "1"}, text=True, capture_output=True, check=True,
        )
        records = [json.loads(line) for line in proc.stdout.splitlines()]
        fills = [r["fill"] for r in records if r.get("fill", {}).get("strategy_id") == "touch-maker"]
        self.assertEqual([(f["fill_ts_ms"], f["qty_micros"]) for f in fills], [(1600, 2_000_000)])

    def test_default_daemon_keeps_live_feed_and_paper_state_without_recording(self):
        import asyncio
        import sqlite3
        import tempfile
        from contextlib import closing
        from unittest.mock import patch
        from daemon import main, route, send

        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        config = ({"TEST": self.book}, None, ["paper-universe", '[["TEST",1000,1000000]]'])

        async def sample(stream, books, key, recorder, stats):
            events = route(books, self.snapshot, stats)
            for qty in ("30", "2.5"):
                self.trade["trade"]["quantity"]["value"] = qty
                events.extend(route(books, self.trade, stats))
            for i, event in enumerate(events):
                event["exchange_ts_ms"] = event["recv_ts_ms"] = 1000 + i * 200
                await send(stream, event, recorder)
            stream.close()

        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(os.environ, PAPER_VENUE="polymarket_us"),
            patch("daemon.polymarket_config", return_value=config),
            patch("daemon.pump", sample),
        ):
            data = Path(directory)
            private = data / "private"
            private.mkdir()
            saved = {"adaptive-30s": {"TEST": [[30000, {"weights": [0.05, 0, 0], "samples": 42}]]}}
            (private / "models-v1.json").write_text(json.dumps(saved))
            with self.assertRaises(ExceptionGroup) as stopped:
                asyncio.run(main(data, binary))
            self.assertEqual([str(e) for e in stopped.exception.exceptions], ["paper engine exited"])
            current = json.loads((data / "current.json").read_text())
            self.assertEqual(current["feed"], {"received": 2, "routed": 2})
            self.assertEqual(current["archive"]["capture"], "off")
            self.assertEqual(current["archive"]["spans"], 0)
            self.assertEqual(current["backtests"], [])
            self.assertFalse((private / "experiments").exists())
            rows = {r["strategy_id"]: r for r in current["strategies"]}
            self.assertEqual(rows["adaptive-30s"]["training_samples"], 42)
            with closing(sqlite3.connect(private / "paper.sqlite3")) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM performance").fetchone()[0], len(rows))
                self.assertEqual(db.execute("SELECT ts FROM fills WHERE strategy='touch-maker'").fetchall(), [(1600,)])

    def test_fast_breakout_can_trade_before_hourly_control(self):
        from daemon import route

        books = {"TEST":self.book}
        events = route(books, self.snapshot)
        events.extend(route(books, self.trade))
        self.trade["trade"]["price"]["value"] = "0.515"
        self.trade["trade"]["taker"]["side"] = "ORDER_SIDE_BUY"
        events.extend(route(books, self.trade))
        events.extend(route(books, self.snapshot))
        for event, ts in zip(events, (1000, 1000, 1250, 6250, 6500), strict=True):
            event["exchange_ts_ms"] = event["recv_ts_ms"] = ts
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        proc = subprocess.run(
            [binary,"replay-universe",json.dumps([["TEST",1000,1000000]]),"base"],
            input="".join(json.dumps(e) + "\n" for e in events), text=True, capture_output=True, check=True,
        )
        rows = {r["strategy_id"]:r for r in json.loads(proc.stdout)["strategies"]}
        self.assertEqual(rows["breakout-60s"]["fill_count"],1)
        self.assertGreater(rows["breakout-60s"]["fees_paid_usd"],0)
        self.assertEqual(rows["breakout-baseline"]["total_submitted_orders"],0)

    def test_stale_book_cannot_fill(self):
        from daemon import route
        from datetime import timedelta

        books = {"TEST": self.book}
        route(books, self.snapshot)
        self.book.remote -= timedelta(seconds=12)
        from collections import defaultdict
        stats = defaultdict(int)
        events = route(books, self.trade, stats)
        self.assertEqual(dict(stats), {"received": 1, "gaps": 1, "without_book": 1})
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
            new.record({"models": {"new": "private-model"}})
            old.record({"models": {"old": "stale"}})
            self.assertEqual(json.loads((new.db.parent / "models-v1.json").read_text()), {"new": "private-model"})
            self.assertNotIn("private-model", path.read_text())
            old.record(report("old", 2300))
            self.assertEqual(json.loads(path.read_text())["started_ms"], 2000)
            self.assertNotIn("private-market", path.read_text())
            with closing(sqlite3.connect(new.db)) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 2)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM performance").fetchone()[0], 2)
                self.assertEqual(db.execute("SELECT strategy,ts FROM fills").fetchall(), [("old", 1100)])


class HistoricalCapture(unittest.TestCase):
    def recorder(self, root, session=1):
        import queue
        from experiments import Recorder

        recorder = Recorder.__new__(Recorder)
        recorder.deadline = 0
        recorder.root = Path(root)
        recorder.specs = '[["TEST",1000,10000]]'
        recorder.lines = queue.Queue()
        recorder.session = session
        return recorder

    def test_expired_request_leaves_old_recordings_and_reports_readable(self):
        import tempfile
        from unittest.mock import patch
        from daemon import Archive
        from experiments import Capture, request_capture

        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            root = data / "private/experiments"
            archive = Archive(data / "current.json", 10, Capture(root, "[]"))
            archive.record({"roster": []})
            until = request_capture(root, 1)
            saved = dict(start_ms=1, scenarios={"base": dict(as_of_ms=2, strategies=[])})
            (root / "1.json").write_text(json.dumps(saved))
            (root / "1-1-2-1-2.events.gz").write_bytes(gzip.compress(b"[]\n"))
            (root / "legacy.ndjson").write_bytes(b"old")
            (root / "capture-1.partial").write_bytes(b"interrupted")
            expected = {p.name: p.read_bytes() for p in root.iterdir() if p.suffix != ".request"}
            with patch("experiments.time.time_ns", return_value=until * 1_000_000):
                archive.record(dict(as_of_ms=until, strategies=[dict(strategy_id="s", net_pnl_usd=0)], feed={}))
            current = json.loads(archive.path.read_text())
            self.assertEqual(current["archive"]["capture"], "off")
            self.assertEqual(current["archive"]["spans"], 1)
            self.assertEqual(current["backtests"][0]["end_ms"], 2)
            self.assertEqual({p.name: p.read_bytes() for p in root.iterdir()}, expected)

    def test_timed_capture_seals_short_window_and_reverts_to_read_only(self):
        import sys
        import tempfile
        import threading
        from unittest.mock import patch
        from daemon import Archive
        from experiments import Capture, blocks, interval, request_capture

        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            root = data / "private/experiments"
            capture = Capture(root, "[]")
            archive = Archive(data / "current.json", 1, capture)
            archive.record({"roster": []})
            for invalid in (0, -1, 61):
                with self.assertRaises(ValueError):
                    request_capture(root, invalid)
            cli = [sys.executable, str(Path(__file__).with_name("experiments.py")), "--archive", str(root)]
            until = json.loads(subprocess.check_output([*cli, "capture", "1"]))["requested_until_ms"]
            ready = threading.Event()
            release = threading.Event()

            def room(_):
                ready.set()
                return release.wait(5)

            with patch("experiments.has_room", room), patch("experiments.time") as clock:
                clock.time_ns.return_value = (until - 1000) * 1_000_000
                clock.monotonic.return_value = 10
                capture.poll()
                recorder = capture.recorder
                self.assertTrue(ready.wait(5))
                capture.offer(until - 1, b"before\n")
                capture.offer(until, b"after\n")
                clock.monotonic.return_value = 11
                release.set()
                recorder.thread.join(5)
                self.assertFalse(recorder.thread.is_alive())

            archive.record(dict(as_of_ms=until, strategies=[dict(strategy_id="s", net_pnl_usd=0)], feed={}))
            status = json.loads(archive.path.read_text())["archive"]
            self.assertEqual(status["capture"], "off")
            self.assertEqual(status["latest"]["end_exclusive_ms"], until)
            chunks, specs = interval(root, until - 1, until)
            self.assertEqual(b"".join(blocks(chunks, until - 1, until, specs)), b"before\n")
            self.assertFalse(list(root.glob("*.partial")))
            self.assertFalse(list(root.glob("*.json")))
            self.assertEqual(Capture(root, "[]").poll(), "off")

    def test_capture_gaps_and_restarts_cannot_be_stitched(self):
        import tempfile
        from experiments import CHUNK_MS, ranges, select
        with tempfile.TemporaryDirectory() as root:
            recorder = self.recorder(root)
            for item in [(1, 0), (3, 5), (4, 10), (5, CHUNK_MS + 10),
                         (7, CHUNK_MS + 20), (8, 2 * CHUNK_MS + 20)]:
                recorder.lines.put((*item, str(item[0]).encode() + b"\n"))
            self.assertFalse(recorder.segment())
            self.assertTrue(recorder.segment())
            self.assertTrue(recorder.segment())
            recorder.session += 1
            recorder.lines.put((9, 3 * CHUNK_MS, b"9\n"))
            recorder.lines.put((10, 4 * CHUNK_MS, b"10\n"))
            recorder.segment()
            self.assertEqual(len(ranges(Path(root))), 3)
            for bounds in [(10, 2 * CHUNK_MS), (CHUNK_MS + 20, 4 * CHUNK_MS), (0, 100)]:
                with self.assertRaises(ValueError):
                    select(Path(root), *bounds)
            self.assertFalse(list(Path(root).glob("*.partial")))

    def test_range_across_chunks_matches_exact_continuous_replay(self):
        import tempfile
        from experiments import CHUNK_MS, sweep, replay_range
        binary = os.getenv("ENGINE", str(Path(__file__).resolve().parents[1] / "engine/target/release/trading-engine"))
        with tempfile.TemporaryDirectory() as root:
            recorder = self.recorder(root)
            events = []
            for seq, ts in enumerate([1, CHUNK_MS + 1, CHUNK_MS + 201, 2 * CHUNK_MS + 201], 1):
                event = dict(exchange="polymarket_us", market_id="TEST", recv_ts_ms=ts, exchange_ts_ms=ts)
                if seq == 3:
                    event.update(kind="trade", price_micros=490000, size_micros=5000000, aggressor_side="sell")
                else:
                    event.update(kind="book_snapshot", seq=seq, bids=[dict(price_micros=490000,size_micros=1000000)],
                                 asks=[dict(price_micros=510000,size_micros=1000000)])
                events.append(json.dumps(event).encode() + b"\n")
                recorder.lines.put((seq, ts, events[-1]))
            recorder.segment()
            recorder.segment()
            tape = Path(root) / "expected.ndjson"
            tape.write_bytes(b"".join(events[1:3]))
            result = replay_range(Path(root), CHUNK_MS + 1, 2 * CHUNK_MS + 201, binary)
            self.assertEqual(result, sweep(tape, recorder.specs, binary))
            import sys
            from experiments import summaries

            cli = [sys.executable, str(Path(__file__).with_name("experiments.py")), "--archive", root]
            bounds = [str(CHUNK_MS + 1), str(2 * CHUNK_MS + 201)]
            self.assertEqual(subprocess.check_output([*cli, "events", *bounds]), tape.read_bytes())
            command = [*cli, "replay", *bounds, "--engine", binary]
            self.assertEqual(json.loads(subprocess.check_output(command)), result)
            self.assertEqual(summaries(Path(root), {"touch-maker"}), [])
            subprocess.check_output([*command, "--save-report"])
            saved, = summaries(Path(root), {"touch-maker"})
            self.assertEqual(saved["start_ms"], CHUNK_MS + 1)
            self.assertGreater(saved["saved_ms"], saved["end_ms"])
            makers = {r["strategy_id"]:r for r in result["scenarios"]["base"]["strategies"]}
            self.assertEqual(makers["touch-maker"]["fill_count"], 1)
            with self.assertRaises(ValueError):
                replay_range(Path(root), 2, CHUNK_MS, binary)

    def test_storage_limit_stops_capture_without_evicting_any_history(self):
        import tempfile
        from types import SimpleNamespace
        from unittest.mock import patch
        from experiments import Capture, request_capture, has_room, RESERVE_BYTES, CHUNK_BYTES, HEADROOM

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "private" / "experiments"
            root.mkdir(parents=True)
            ledger = root.parent / "paper.sqlite3"
            ledger.write_bytes(b"L" * 100)
            report = root / "1.json"
            report.write_bytes(b"{}")
            legacy = root / "0.ndjson"
            legacy.write_bytes(b"x" * 100)
            old, new = [root / f"1-{n}-{n}-{n}-{n}.events.gz" for n in (1, 2)]
            old.write_bytes(b"a" * 100)
            new.write_bytes(b"b" * 100)
            with patch("experiments.shutil.disk_usage", return_value=SimpleNamespace(free=RESERVE_BYTES)):
                self.assertFalse(has_room(root))
            with patch("experiments.BUDGET", CHUNK_BYTES + HEADROOM + 401):
                capture = Capture(root, "[]")
                request_capture(root, 5)
                capture.poll()
                capture.recorder.thread.join(5)
                self.assertEqual(capture.poll(), "storage_limit")
            self.assertTrue(all(path.exists() for path in (legacy, old, new, ledger, report)))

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
