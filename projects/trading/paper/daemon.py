import asyncio
import base64
import json
import os
import time
import urllib.request
from decimal import Decimal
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
            exchange="kalshi",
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


async def send(stream, event):
    stream.write(json.dumps(event).encode() + b"\n")
    await stream.drain()


async def pump(stream, book, key):
    delay = 1
    while True:
        try:
            async with connect(URL, additional_headers=headers(key), close_timeout=2) as ws:
                for i, channel in enumerate(("orderbook_delta", "trade"), 1):
                    params = dict(channels=[channel], market_ticker=book.ticker)
                    if i == 1:
                        params["use_yes_price"] = True
                    await ws.send(json.dumps(dict(id=i, cmd="subscribe", params=params)))
                while True:
                    event = book.parse(json.loads(await asyncio.wait_for(ws.recv(), 60)))
                    if event:
                        if event["kind"] == "book_snapshot":
                            await send(
                                stream,
                                book.event("market_status", status="open")
                                | {k: event[k] for k in ("exchange_ts_ms", "recv_ts_ms")},
                            )
                            print("Book synchronized", flush=True)
                            delay = 1
                        await send(stream, event)
        except (WebSocketException, OSError, ValueError, KeyError, TypeError) as exc:
            print("Feed interrupted", type(exc).__name__, flush=True)
            book.reset()
            await send(stream, book.event("market_status", status="halted"))
            await asyncio.sleep(delay)
            delay = min(60, delay * 2)


def publish(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_bytes(data)
    temp.replace(path)


async def output(stream, path):
    started = now()
    while line := await stream.readline():
        snapshot = json.loads(line)
        snapshot["started_ms"] = started
        await asyncio.to_thread(publish, path, json.dumps(snapshot).encode())
    raise RuntimeError("paper engine exited")


async def main():
    ticker = os.environ["KALSHI_TICKER"]
    key = serialization.load_pem_private_key(base64.b64decode(os.environ["KALSHI_PEM_BASE64"]), None)
    url = "https://external-api.kalshi.com/trade-api/v2/markets/" + quote(ticker, safe="")
    with urllib.request.urlopen(url, timeout=10) as response:
        market = json.load(response)["market"]
    if market["status"] != "active" or market["price_level_structure"] != "linear_cent":
        raise ValueError("select an active linear-cent market")
    engine = await asyncio.create_subprocess_exec(
        "/app/trading-engine",
        "paper-kalshi",
        ticker,
        env={},
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(pump(engine.stdin, Book(ticker), key))
        tasks.create_task(output(engine.stdout, Path("/data/current.json")))


if __name__ == "__main__":
    asyncio.run(main())
