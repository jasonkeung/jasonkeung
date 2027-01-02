import asyncio
import base64
import json
import os
import re
import sqlite3
from contextlib import closing
from collections import defaultdict, deque
import time
import urllib.request
from decimal import Decimal, InvalidOperation
from datetime import datetime
from pathlib import Path
from urllib.parse import quote

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ed25519, padding
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

PATH = "/trade-api/ws/v2"
URL = "wss://external-api-ws.kalshi.com" + PATH


def now():
    return time.time_ns() // 1_000_000


def headers(key):
    ts = str(now())
    message = (ts + "GET" + PATH).encode()
    if isinstance(key, ed25519.Ed25519PrivateKey):
        signature = key.sign(message)
    else:
        pss = padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=padding.PSS.DIGEST_LENGTH)
        signature = key.sign(message, pss, hashes.SHA256())
    return {
        "KALSHI-ACCESS-KEY": os.environ["KALSHI_KEY_ID"],
        "KALSHI-ACCESS-TIMESTAMP": ts,
        "KALSHI-ACCESS-SIGNATURE": base64.b64encode(signature).decode(),
    }


def micros(value):
    n = Decimal(value) * 1_000_000
    if not n.is_finite() or n != int(n) or abs(n) > 10**15:
        raise ValueError("invalid decimal")
    return int(n)


def price(value):
    p = micros(value)
    if not 0 < p < 1_000_000 or p % 10_000:
        raise ValueError("expected linear cent price")
    return p


class Book:
    exchange = "kalshi"
    url = URL
    headers = staticmethod(headers)

    def subscriptions(self):
        for i, channel in enumerate(("orderbook_delta", "trade"), 1):
            params = dict(channels=[channel], market_ticker=self.ticker)
            if i == 1:
                params["use_yes_price"] = True
            yield dict(id=i, cmd="subscribe", params=params)

    def __init__(self, ticker):
        self.ticker = ticker
        self.seq = 0
        self.last = 0
        self.reset()

    def reset(self):
        self.remote = None
        self.levels = {}

    def event(self, kind, **fields):
        self.last = max(now(), self.last)
        return dict(
            kind=kind,
            market_id=self.ticker,
            exchange=self.exchange,
            exchange_ts_ms=self.last,
            recv_ts_ms=self.last,
            **fields,
        )

    def parse(self, frame):
        kind = frame["type"]
        if kind in ("subscribed", "ok"):
            return
        if kind not in ("orderbook_snapshot", "orderbook_delta", "trade"):
            raise ValueError("unexpected frame")
        msg = frame["msg"]
        if msg["market_ticker"] != self.ticker:
            raise ValueError("wrong ticker")
        if msg.get("ts_ms") is not None and abs(now() - int(msg["ts_ms"])) > 5000:
            raise ValueError("delayed market update")
        if kind == "trade":
            if self.remote is None:
                return
            size = micros(msg["count_fp"])
            if size <= 0:
                raise ValueError("invalid quantity")
            return self.event(
                "trade",
                price_micros=price(msg["yes_price_dollars"]),
                size_micros=size,
                aggressor_side={"yes": "buy", "no": "sell"}[msg["taker_side"]],
            )
        self.seq += 1
        if kind == "orderbook_snapshot":
            self.reset()
            sides = {"bids": [], "asks": []}
            for leg, side in (("yes", "bid"), ("no", "ask")):
                for px, qty in msg.get(leg + "_dollars_fp") or []:
                    p, q = price(px), micros(qty)
                    if q <= 0 or (side, p) in self.levels:
                        raise ValueError("invalid snapshot")
                    self.levels[side, p] = q
                    sides[side + "s"].append(dict(price_micros=p, size_micros=q))
            if not self.levels:
                raise ValueError("empty book")
            self.remote = frame["seq"]
            return self.event("book_snapshot", seq=self.seq, **sides)
        if self.remote is None or frame["seq"] != self.remote + 1:
            raise ValueError("sequence gap")
        self.remote = frame["seq"]
        side = {"yes": "bid", "no": "ask"}[msg["side"]]
        p = price(msg["price_dollars"])
        q = self.levels.get((side, p), 0) + micros(msg["delta_fp"])
        if q < 0:
            raise ValueError("negative level")
        self.levels[side, p] = q
        return self.event("book_delta", seq=self.seq, side=side, price_micros=p, size_micros=q)


class PolymarketUS(Book):
    exchange = "polymarket_us"
    path = "/v1/ws/markets"
    url = "wss://api.polymarket.us" + path

    def __init__(self, ticker, tick):
        super().__init__(ticker)
        self.tick = tick

    def headers(self, key):
        ts = str(now())
        signature = key.sign((ts + "GET" + self.path).encode())
        return {
            "X-PM-Access-Key": os.environ["PM_US_KEY_ID"],
            "X-PM-Timestamp": ts,
            "X-PM-Signature": base64.b64encode(signature).decode(),
        }

    def subscriptions(self):
        for channel in ("MARKET_DATA", "TRADE"):
            yield {
                "subscribe": {
                    "requestId": channel,
                    "subscriptionType": "SUBSCRIPTION_TYPE_" + channel,
                    "marketSlugs": [self.ticker],
                    "responsesDebounced": False,
                }
            }

    def level(self, px, qty):
        p, q = micros(px["value"]), micros(qty)
        if px.get("currency", "USD") != "USD" or not 0 < p < 1_000_000 or p % self.tick or q <= 0:
            raise ValueError("invalid level")
        return dict(price_micros=p, size_micros=q)

    def parse(self, frame):
        if frame.get("error"):
            raise ValueError("subscription error")
        if "heartbeat" in frame:
            return
        trade = "trade" in frame
        msg = frame["trade" if trade else "marketData"]
        if msg["marketSlug"] != self.ticker:
            raise ValueError("wrong market")
        if not trade and msg["state"] != "MARKET_STATE_OPEN":
            self.reset()
            return self.event("market_status", status="halted")
        timestamp = datetime.fromisoformat(msg["tradeTime" if trade else "transactTime"])
        if timestamp.tzinfo is None or abs(now() - timestamp.timestamp() * 1000) > 5000:
            raise ValueError("delayed update")
        if trade:
            if self.remote is None:
                return
            side = {"ORDER_SIDE_BUY": "buy", "ORDER_SIDE_SELL": "sell"}[msg["taker"]["side"]]
            return self.event("trade", aggressor_side=side, **self.level(msg["price"], msg["quantity"]["value"]))
        if self.remote is not None and timestamp < self.remote:
            raise ValueError("out of order snapshot")
        bids = [self.level(x["px"], x["qty"]) for x in msg.get("bids", [])]
        asks = [self.level(x["px"], x["qty"]) for x in msg.get("offers", [])]
        if not bids or not asks or max(x["price_micros"] for x in bids) >= min(x["price_micros"] for x in asks):
            self.reset()
            return self.event("market_status", status="halted")
        self.remote = timestamp
        self.seq += 1
        return self.event("book_snapshot", seq=self.seq, bids=bids, asks=asks)


def metadata(slug):
    url = "https://gateway.polymarket.us/v1/market/slug/" + quote(slug, safe="")
    with urllib.request.urlopen(url, timeout=10) as response:
        market = json.load(response, parse_float=Decimal)["market"]
    return contract(market, slug)


def contract(market, slug):
    if (
        market["slug"] != slug
        or not market["active"]
        or market["closed"]
        or market["status"] != "MARKET_STATUS_OPEN"
        or "combo" in market["marketType"].lower()
    ):
        raise ValueError("select an open standard US market")
    tick = micros(market["orderPriceMinTickSize"])
    minimum = micros(market["minimumTradeQty"])
    if tick not in (1000, 10000) or not 0 < minimum <= 5000000:
        raise ValueError("unsupported tick or minimum")
    return tick, minimum


def universe(slugs):
    books, specs = {}, []
    if not 1 <= len(slugs) <= 32:
        raise ValueError("expected 1 to 32 markets")
    for slug in dict.fromkeys(slugs):
        try:
            tick, minimum = metadata(slug)
        except (ValueError, KeyError, OSError, TypeError, InvalidOperation) as exc:
            print("Skipping unavailable market", type(exc).__name__, flush=True)
            continue
        specs.append((slug, tick, minimum))
        books[slug] = PolymarketUS(slug, tick)
    if not books:
        raise ValueError("no supported markets")
    return books, specs


def discover(books, specs):
    url = "https://gateway.polymarket.us/v1/events?live=true&active=true&closed=false&limit=100"
    try:
        with urllib.request.urlopen(url, timeout=8) as response:
            events = json.load(response, parse_float=Decimal)["events"]
        candidates = {}
        for event in events:
            if event.get("live") is not True:
                continue
            for market in event.get("markets") or ():
                try:
                    slug = market["slug"]
                    tick, minimum = contract(market, slug)
                    bid = micros(market["bestBidQuote"]["value"])
                    ask = micros(market["bestAskQuote"]["value"])
                    if 0 < bid < ask < 1_000_000 and slug not in books:
                        candidates[slug] = (ask - bid, tick, minimum)
                except (KeyError, ValueError, TypeError, InvalidOperation):
                    continue
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print("Live discovery unavailable, retaining configured markets", flush=True)
        return
    for slug in sorted(candidates, key=lambda s: candidates[s][0])[:32 - len(books)]:
        _, tick, minimum = candidates[slug]
        books[slug] = PolymarketUS(slug, tick)
        specs.append((slug, tick, minimum))


def polymarket_config():
    raw = os.getenv("PM_US_MARKET_SLUGS") or os.environ["PM_US_MARKET_SLUG"]
    books, specs = universe([s.strip() for s in raw.split(",") if s.strip()])
    if os.getenv("PM_US_DISCOVER", "1") == "1":
        discover(books, specs)
    seed = base64.b64decode(os.environ["PM_US_SECRET_KEY"], validate=True)
    if len(seed) not in (32, 64):
        raise ValueError("invalid key size")
    key = ed25519.Ed25519PrivateKey.from_private_bytes(seed[:32])
    return books, key, ["paper-universe", json.dumps(specs)]


async def send(stream, event, recorder=None):
    line = json.dumps(event).encode() + b"\n"
    stream.write(line)
    if recorder is not None:
        recorder.offer(event["recv_ts_ms"], line)
    await stream.drain()


def route(books, frame, stats=None):
    if stats is None:
        stats = defaultdict(int)
    trade = "trade" in frame
    if trade:
        stats["received"] += 1
    if "heartbeat" in frame and not frame.get("error"):
        return []
    msg = frame.get("marketData") or frame.get("trade")
    book = books[msg["marketSlug"]] if msg else None
    if not book or frame.get("error"):
        raise ValueError("invalid subscription or market")
    expired = book.remote is not None and now() - book.remote.timestamp() * 1000 > 10000
    prefix = []
    if expired:
        stats["gaps"] += 1
        book.reset()
        prefix.append(book.event("market_status", status="halted"))
    was_open = book.remote is not None
    try:
        event = book.parse(frame)
    except (ValueError, KeyError, TypeError, InvalidOperation):
        stats["invalid_trade" if trade else "invalid_book"] += 1
        book.reset()
        return [book.event("market_status", status="halted")]
    if trade:
        stats["routed" if event else "without_book"] += 1
    if not event:
        return prefix
    if event["kind"] == "book_snapshot" and not was_open:
        opened = {k: event[k] for k in ("exchange", "market_id", "exchange_ts_ms", "recv_ts_ms")}
        return prefix + [dict(opened, kind="market_status", status="open"), event]
    return [event]


async def pump(stream, books, key, recorder=None, stats=None):
    single = isinstance(books, Book)
    if single:
        books = {books.ticker: books}
    first = next(iter(books.values()))
    delay = 1
    clock = 0
    while True:
        try:
            async with connect(first.url, additional_headers=first.headers(key), close_timeout=2) as ws:
                for subscription in first.subscriptions():
                    if not single:
                        subscription["subscribe"]["marketSlugs"] = list(books)
                    await ws.send(json.dumps(subscription))
                while True:
                    frame = json.loads(await asyncio.wait_for(ws.recv(), 60))
                    events = [first.parse(frame)] if single else route(books, frame, stats)
                    for event in events:
                        if event is None:
                            continue
                        clock = max(clock, event["recv_ts_ms"])
                        event["exchange_ts_ms"] = event["recv_ts_ms"] = clock
                        if event["kind"] == "book_snapshot":
                            if single:
                                await send(
                                    stream,
                                    dict(
                                        kind="market_status",
                                        status="open",
                                        market_id=first.ticker,
                                        exchange=first.exchange,
                                        exchange_ts_ms=clock,
                                        recv_ts_ms=clock,
                                    ),
                                )
                            delay = 1
                        await send(stream, event, recorder)
        except (WebSocketException, OSError, ValueError, KeyError, TypeError, InvalidOperation) as exc:
            print("Feed interrupted", type(exc).__name__, flush=True)
            for book in books.values():
                book.reset()
                event = book.event("market_status", status="halted")
                clock = max(clock, event["recv_ts_ms"])
                event["exchange_ts_ms"] = event["recv_ts_ms"] = clock
                await send(stream, event, recorder)
            await asyncio.sleep(delay)
            delay = min(60, delay * 2)


def publish(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_bytes(data)
    temp.replace(path)


def public_instrument(event, slugs):
    # US market IDs are public slugs validated at subscription time.
    slug = event.get("market_id")
    if isinstance(slug, str) and slug in slugs and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}", slug):
        return {"instrument": slug}
    return {}


class Archive:
    def __init__(self, path, started, capture=None):
        self.capture = capture
        self.path = path
        self.started = started
        self.slugs = set()
        self.pending = defaultdict(lambda: deque(maxlen=100))
        directory = path.parent / "private"
        directory.mkdir(mode=0o700, exist_ok=True)
        self.db = directory / "paper.sqlite3"

    def activity(self, db, row):
        strategy = row["strategy_id"]
        key = (self.started, strategy)
        events = []
        for ts, raw in db.execute(
            "SELECT ts,execution FROM fills WHERE started=? AND strategy=? ORDER BY ts DESC,id DESC LIMIT 25", key
        ):
            fill = json.loads(raw)
            if fill.get("side") not in ("buy", "sell"):
                continue
            events.append(dict(at=ts, action=fill["side"], role=fill["role"],
                               side=fill["side"], price_usd=fill["price_micros"]/1e6,
                               **public_instrument(fill, self.slugs),
                               price=fill["price_micros"]/1e6, quantity=fill["qty_micros"]/1e6,
                               fee=(fill["fee_micros"]-fill["rebate_micros"])/1e6,
                               pnl=fill["pnl_micros"]/1e6 if "pnl_micros" in fill else None))
        events.extend(json.loads(r[0]) for r in db.execute(
            "SELECT summary FROM actions WHERE started=? AND strategy=? ORDER BY id DESC LIMIT 25", key
        ))
        row["activity"] = sorted(events, key=lambda x: x["at"], reverse=True)
        row["history"] = [[ts, json.loads(raw)["net_pnl_usd"]] for ts, raw in db.execute(
            "SELECT ts,report FROM performance WHERE started=? AND strategy=? ORDER BY bucket DESC LIMIT 96", key
        )][::-1]

    def record(self, data):
        if "action" in data:
            event = data["action"]
            details = public_instrument(event, self.slugs)
            quote = data.get("quote")
            if quote and quote["side"] in ("buy", "sell"):
                details.update(side=quote["side"], price_usd=quote["price_micros"]/1e6,
                               quantity=quote["qty_micros"]/1e6)
            self.pending[event["strategy_id"]].append(json.dumps(dict(
                at=event["ts_ms"], action=event["kind"], reason=event.get("reason"),
                pnl=data["pnl_micros"]/1e6, **details,
            )))
            return
        with closing(sqlite3.connect(self.db, timeout=10)) as db, db:
            db.execute("PRAGMA foreign_keys=ON")
            if "models" in data:
                if db.execute("SELECT MAX(started) FROM sessions").fetchone()[0] == self.started:
                    publish(self.db.parent / "models-v1.json", json.dumps(data["models"]).encode())
                return
            if "roster" in data:
                self.slugs = {m["market_id"] for m in data.get("markets", ())
                              if isinstance(m, dict) and m.get("exchange") == "polymarket_us"}
                db.executescript("""
                    CREATE TABLE IF NOT EXISTS sessions(
                        started INTEGER PRIMARY KEY, configuration TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS fills(
                        id INTEGER PRIMARY KEY, started INTEGER REFERENCES sessions,
                        strategy TEXT NOT NULL, ts INTEGER NOT NULL, execution TEXT NOT NULL);
                    CREATE INDEX IF NOT EXISTS by_strategy ON fills(strategy, started, ts);
                    CREATE TABLE IF NOT EXISTS actions(
                        id INTEGER PRIMARY KEY, started INTEGER REFERENCES sessions,
                        strategy TEXT NOT NULL, summary TEXT NOT NULL);
                    CREATE INDEX IF NOT EXISTS recent_actions ON actions(started,strategy,id);
                    CREATE TABLE IF NOT EXISTS performance(
                        started INTEGER REFERENCES sessions, strategy TEXT, bucket INTEGER,
                        ts INTEGER NOT NULL, report TEXT NOT NULL,
                        PRIMARY KEY(started, strategy, bucket));
                """)
                db.execute("INSERT INTO sessions VALUES (?,?)", (self.started, json.dumps(data)))
                return
            if "fill" in data:
                fill = data["fill"]
                if "pnl_micros" in data:
                    fill["pnl_micros"] = data["pnl_micros"]
                db.execute(
                    "INSERT INTO fills(started,strategy,ts,execution) VALUES (?,?,?,?)",
                    (self.started, fill["strategy_id"], fill["fill_ts_ms"], json.dumps(fill)),
                )
                return
            ts = data["as_of_ms"]
            data["started_ms"] = self.started
            db.executemany(
                """INSERT INTO performance VALUES (?,?,?,?,?)
                              ON CONFLICT(started,strategy,bucket) DO UPDATE SET
                              ts=excluded.ts,report=excluded.report""",
                [(self.started, r["strategy_id"], ts // 900000, ts, json.dumps(r)) for r in data["strategies"]],
            )
            # During a rolling deploy the older writer must not replace a newer public session.
            if db.execute("SELECT MAX(started) FROM performance").fetchone()[0] == self.started:
                for row in data["strategies"]:
                    key = (self.started, row["strategy_id"])
                    batch = self.pending.pop(row["strategy_id"], ())
                    if batch:
                        db.executemany("INSERT INTO actions(started,strategy,summary) VALUES (?,?,?)",
                                       [(*key, item) for item in batch])
                        db.execute("""DELETE FROM actions WHERE id IN (SELECT id FROM actions
                                      WHERE started=? AND strategy=? ORDER BY id DESC LIMIT -1 OFFSET 100)""", key)
                    self.activity(db, row)
                db.commit()
                from experiments import archive_status, summaries
                root = self.db.parent / "experiments"
                if self.capture is not None:
                    try:
                        data["archive"] = {"capture": self.capture.poll(), **archive_status(root)}
                    except OSError:
                        data["archive"] = {"capture": "unavailable"}
                try:
                    data["backtests"] = summaries(root, {r["strategy_id"] for r in data["strategies"]})
                except OSError:
                    data["backtests"] = []
                try:
                    data["copy"] = json.loads((self.db.parent / "follow.json").read_text())
                except (OSError, ValueError):
                    pass
                try:
                    data["btc"] = json.loads((self.db.parent / "btc.json").read_text())
                except (OSError, ValueError):
                    pass
                try:
                    data["weather"] = json.loads((self.db.parent / "weather.json").read_text())
                except (OSError, ValueError):
                    pass
                publish(self.path, json.dumps(data).encode())


async def output(stream, path, stats=None, capture=None):
    archive = Archive(path, now(), capture)
    while line := await stream.readline():
        record = json.loads(line)
        if stats is not None and "strategies" in record:
            record["feed"] = dict(stats)
        await asyncio.to_thread(archive.record, record)
    raise RuntimeError("paper engine exited")


def kalshi_config():
    ticker = os.environ["KALSHI_TICKER"]
    key = serialization.load_pem_private_key(base64.b64decode(os.environ["KALSHI_PEM_BASE64"]), None)
    url = "https://external-api.kalshi.com/trade-api/v2/markets/" + quote(ticker, safe="")
    with urllib.request.urlopen(url, timeout=10) as response:
        market = json.load(response)["market"]
    if market["status"] != "active" or market["price_level_structure"] != "linear_cent":
        raise ValueError("select an active linear-cent market")
    return Book(ticker), key, ["paper-kalshi", ticker]


async def main(data=Path("/data"), binary="/app/trading-engine"):
    venue = os.getenv("PAPER_VENUE", "polymarket_us")
    book, key, args = {"kalshi": kalshi_config, "polymarket_us": polymarket_config}[venue]()
    engine = await asyncio.create_subprocess_exec(
        binary,
        *args,
        env={"PAPER_ARCHIVE": "1", "PAPER_MODELS": str(data / "private/models-v1.json")},
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        limit=1024 * 1024,
    )
    async with asyncio.TaskGroup() as tasks:
        capture = stats = None
        if venue == "polymarket_us":
            from experiments import Capture
            from weather import supervise

            if os.getenv("PAPER_COPY", "1") == "1":
                tasks.create_task(supervise(data / "private", binary, Path(__file__).with_name("follow.py")))
            if os.getenv("PAPER_BTC", "1") == "1":
                tasks.create_task(supervise(data / "private", binary, Path(__file__).with_name("btc.py")))
            if os.getenv("PAPER_WEATHER", "1") == "1":
                tasks.create_task(supervise(data / "private", binary))
            stats = defaultdict(int)
            capture = Capture(data / "private/experiments", args[1])
        tasks.create_task(pump(engine.stdin, book, key, capture, stats))
        tasks.create_task(output(engine.stdout, data / "current.json", stats, capture))


if __name__ == "__main__":
    asyncio.run(main())
