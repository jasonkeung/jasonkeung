"""Public, read-only weather inputs. Rust owns decisions and paper cash flows."""

import asyncio
import fcntl
import json
import os
import sqlite3
import subprocess
import sys
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS action(id INTEGER PRIMARY KEY, strategy TEXT, body TEXT);
        CREATE INDEX IF NOT EXISTS weather_log ON action(strategy,id);
        CREATE TABLE IF NOT EXISTS equity(strategy TEXT, bucket INTEGER, at INTEGER, pnl REAL,
            PRIMARY KEY(strategy,bucket));
        CREATE TABLE IF NOT EXISTS tape(at INTEGER PRIMARY KEY, frame BLOB NOT NULL);
    """)


def read(db):
    item = db.execute("SELECT body FROM checkpoint WHERE id=1").fetchone()
    return json.loads(item[0]) if item else dict(state={}, sensors={}, now=0)


def get(call, arg):
    try:
        return call(arg)
    except Exception as exc:
        # Never pass provider response bodies to the dashboard or container logs.
        print("Weather input unavailable", call.__name__, type(exc).__name__, flush=True)
        return None


def collect(checkpoint):
    import weather_feed as feed
    import weather_station as station

    rows = {}
    settlements = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        # Obtain independent observations before requesting the tradable prices.
        sensors = {
            s: (pool.submit(get, station.observe, c), pool.submit(get, station.forecast, c))
            for s, c in feed.CITIES.items()
        }
        for s, (obs, forecast) in sensors.items():
            rows[s] = (obs.result(), forecast.result(), pool.submit(get, feed.checked_markets, s))
        for portfolio in checkpoint["state"].values():
            for ticker, position in portfolio["holdings"].items():
                if position["close"] <= time.time() and ticker not in settlements:
                    settlements[ticker] = pool.submit(get, feed.result, ticker)
    return (
        {s: (obs, forecast, books.result()) for s, (obs, forecast, books) in rows.items()},
        {k: v.result() for k, v in settlements.items() if v.result() in ("yes", "no", "void")},
    )


def features(series, city, inputs, memory, now):
    obs, outlook, books = inputs
    zone = ZoneInfo(city["zone"])

    def day(t):
        return datetime.fromtimestamp(t, zone).date().isoformat()

    today = day(now)
    prev = memory.get("obs")
    temp = prior = high = change = None
    changed = False
    if (
        obs
        and obs["station"] == city["station"]
        and now - 4500 <= obs["observed"] <= obs["at"] <= now
        and day(obs["observed"]) == today
        and (not prev or obs["observed"] >= prev["observed"])
    ):
        temp = obs["temp_f"]
        if not prev or obs["observed"] != prev["observed"]:
            memory["prior"] = prev
            # A newly fetched old reading cannot establish a latency trade.
            changed = now - obs["observed"] <= 1200
        memory["obs"] = obs
        p = memory.get("prior")
        if p and day(p["observed"]) == today and 300 <= obs["observed"] - p["observed"] <= 5400:
            prior = p["temp_f"]
    prev_fc = memory.get("forecast")
    if (
        outlook
        and now - 43200 <= outlook["issued"] <= outlook["at"] <= now
        and now - outlook["at"] <= 900
        and (not prev_fc or outlook["issued"] >= prev_fc["issued"])
    ):
        high = outlook["highs"].get(today)
        if (
            high is not None
            and prev_fc
            and today in prev_fc["highs"]
            and 0 < outlook["issued"] - prev_fc["issued"] <= 21600
            and now - prev_fc["at"] <= 3600
            and now - outlook["issued"] <= 3600
        ):
            change = high - prev_fc["highs"][today]
        memory["forecast"] = outlook

    usable = []
    for b in books or ():
        if (
            b["day"] != today
            or b["series"] != series
            or not now - 30 <= b["at"] <= now
            or b["close"] <= now
            or not 0 <= b["bid"] < b["ask"] <= 100
        ):
            continue
        # The engine may still need a book for a pending exit during a station outage.
        known = temp is not None and obs["at"] <= b["at"]
        fc_known = high is not None and outlook["at"] <= b["at"]
        usable.append(
            dict(
                b,
                at=int(b["at"]),
                close=int(b["close"]),
                temp=temp if known else None,
                new_reading=known and changed,
                prior=prior if known else None,
                forecast=high if fc_known else None,
                revision=change if fc_known else None,
            )
        )
    station = dict(
        series=series,
        station=city["station"],
        day=today,
        temp_f=temp,
        observed_ms=obs["observed"] * 1000 if temp is not None else None,
        forecast_f=high,
        source=obs["source"] if temp is not None else "unavailable",
        books=len(usable),
        updated_ms=max((b["at"] * 1000 for b in usable), default=None),
    )
    return usable, station


def step(db, binary, checkpoint, inputs, results, cities, now):
    if int(now) <= checkpoint["now"]:
        raise ValueError("nonmonotonic paper clock")
    sensors = checkpoint["sensors"]
    books, stations = [], []
    failures = 0
    for series, city in cities.items():
        incoming = inputs[series]
        updates, station = features(series, city, incoming, sensors.setdefault(series, {}), now)
        books.extend(updates)
        stations.append(station)
        failures += sum(item is None for item in incoming)
    now = int(now)
    frame = dict(now=now, books=books, results=results)
    raw = json.dumps(dict(frame, state=checkpoint["state"]), allow_nan=False)
    response = subprocess.run(
        [binary, "weather-step"], input=raw, text=True, capture_output=True, check=True, timeout=10, env={}
    )
    output = json.loads(response.stdout)
    reports = output["strategies"]
    with db:
        state = dict(now=now, state=output["state"], sensors=sensors)
        db.execute("INSERT OR REPLACE INTO checkpoint VALUES(1,?)", (json.dumps(state, allow_nan=False),))
        # One week of compact inputs for audit, independent of the persistent ledger.
        tape = json.dumps(
            dict(frame, stations=stations, observations={s: v[:2] for s, v in inputs.items()}),
            separators=(",", ":"),
            allow_nan=False,
        ).encode()
        db.execute("INSERT INTO tape VALUES(?,?)", (now, zlib.compress(tape)))
        db.execute("DELETE FROM tape WHERE at<?", (now - 7 * 86400,))
        for report in reports:
            key = report["strategy_id"]
            db.executemany(
                "INSERT INTO action(strategy,body) VALUES(?,?)", [(key, json.dumps(a)) for a in report["activity"]]
            )
            db.execute(
                "INSERT OR REPLACE INTO equity VALUES(?,?,?,?)", (key, now // 900, now * 1000, report["net_pnl_usd"])
            )
            report["history"] = db.execute(
                "SELECT at,pnl FROM equity WHERE strategy=? ORDER BY bucket DESC LIMIT 192", (key,)
            ).fetchall()[::-1]
            report["activity"] = [
                json.loads(row[0])
                for row in db.execute("SELECT body FROM action WHERE strategy=? ORDER BY id DESC LIMIT 50", (key,))
            ]
    return dict(
        as_of_ms=now * 1000,
        source="kalshi-weather-paper",
        strategies=reports,
        active_ids=[s["strategy_id"] for s in reports],
        stations=stations,
        usable_books=len(books),
        failures=failures,
        backtests=[],
    )


def serve(root, binary):
    import weather_feed as feed

    os.umask(0o077)
    root.mkdir(exist_ok=True, parents=True, mode=0o700)
    with (root / "weather.lock").open("a") as lock, closing(sqlite3.connect(root / "weather.sqlite3")) as db:
        fcntl.flock(lock, fcntl.LOCK_EX)
        initialize(db)
        while True:
            started = time.monotonic()
            checkpoint = read(db)
            inputs, results = collect(checkpoint)
            report = step(db, binary, checkpoint, inputs, results, feed.CITIES, time.time())
            temp = root / "weather.tmp"
            temp.write_text(json.dumps(report, allow_nan=False))
            temp.replace(root / "weather.json")
            print(
                "Weather paper",
                report["as_of_ms"],
                "books",
                report["usable_books"],
                "measurements",
                sum(s["temp_f"] is not None for s in report["stations"]),
                "failures",
                report["failures"],
                flush=True,
            )
            time.sleep(max(5, 60 - (time.monotonic() - started)))


async def supervise(root, binary, script=__file__):
    # A worker crash must never take down the authenticated WebSocket process.
    while True:
        try:
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-u", str(script), str(root), binary, env={"PYTHONDONTWRITEBYTECODE": "1"}
            )
            try:
                await proc.wait()
            finally:
                if proc.returncode is None:
                    proc.terminate()
                    await proc.wait()
        except OSError:
            pass
        await asyncio.sleep(60)


if __name__ == "__main__":
    serve(Path(sys.argv[1]), sys.argv[2])
