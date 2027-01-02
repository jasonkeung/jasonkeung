"""Public KXBTC5M paper worker. No authenticated endpoints or order transport."""

import fcntl
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

if not (Path(__file__).parent / "research").is_dir():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from research.btc import capture, spot

API = "https://external-api.kalshi.com/trade-api/v2"
NAMES = ("paired", "inventory", "reversal", "nowcast", "impulse", "cheap-control")
START = 100_000


def fetch(url):
    with urlopen(url, timeout=3) as response:
        if int(response.headers.get("Age", "0")) > 2:
            raise ValueError("stale response")
        return json.loads(response.read(2_000_000))


def prices_now(prices):
    count = 100 if prices else 1000
    trades = fetch(f"https://api.kraken.com/0/public/Trades?pair=XBTUSD&count={count}")["result"]["XXBTZUSD"]
    end = int(time.time())
    prices.update(
        spot.second_prices(((float(t[2]), float(t[0])) for t in trades if end - 1100 < float(t[2]) < end), end)
    )
    return {t: p for t, p in prices.items() if t >= end - 1100}, int(trades[-1][2])


def quote(prices):
    before = time.monotonic()
    rows = fetch(API + "/markets?series_ticker=KXBTC5M&status=open&limit=5")["markets"]
    now = time.time()
    if time.monotonic() - before > 2:
        return None
    for m in rows:
        q = capture.frame(m, now)
        if not q or not re.fullmatch(r"KXBTC5M-\d{2}[A-Z]{3}\d{6}-\d{2}", q["ticker"]):
            continue
        if q["at"] >= q["end"] - 60:
            p = spot.nowcast(prices, q["end"], q["at"], 4)
            if p is not None:
                q["nowcast_bps"] = round(p * 10000)
        if 180 <= q["at"] - q["start"] < 190:
            z = spot.impulse(prices, q["at"])
            if z is not None:
                p = (q["bid"] + q["ask"]) / 200 - 0.008375991356368837 * z
                q["impulse_bps"] = max(0, min(10000, round(p * 10000)))
        return q
    return None


def resolve(r):
    m = fetch(API + "/markets/" + r["ticker"])["market"]
    if m["status"] != "finalized":
        return None
    return next(capture.settled(r["frames"], lambda _: m), {}).get("yes")


def init(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY,body TEXT);
    CREATE TABLE IF NOT EXISTS actions(id INTEGER PRIMARY KEY,name TEXT,body TEXT);
    CREATE INDEX IF NOT EXISTS by_name ON actions(name,id);
    CREATE TABLE IF NOT EXISTS equity(name TEXT,bucket INTEGER,at INTEGER,pnl INTEGER,PRIMARY KEY(name,bucket));
    """)


def read(db):
    row = db.execute("SELECT body FROM checkpoint WHERE id=1").fetchone()
    if row:
        return json.loads(row[0])
    return dict(
        now=0, rounds={}, accounts={n: dict(realized=0, fees=0, bought=0, expired=0, peak=0, dd=0) for n in NAMES}
    )


def advance(db, binary, state, q, results, now, failures=0):
    if now <= state["now"]:
        raise ValueError("clock did not advance")
    state["now"] = now
    rounds = state["rounds"]
    accounts = state["accounts"]
    events = {n: [] for n in NAMES}
    for ticker, yes in results.items():
        r = rounds[ticker]
        if now < r["end"] or type(yes) is not bool:
            continue
        for n, report in r["reports"].items():
            for fill in report["executions"]:
                payout = 100 if (fill["side"] == "Yes") == yes else 0
                pnl = payout - fill["price"] - fill["fee"]
                accounts[n]["realized"] += pnl
                accounts[n]["expired"] += 1
                events[n].append(
                    dict(
                        at=now * 1000,
                        instrument=ticker + " · " + fill["side"],
                        action="settle",
                        quantity=1,
                        price_usd=payout / 100,
                        trade_pnl=pnl / 100,
                        reason="yes" if yes else "no",
                    )
                )
        del rounds[ticker]
    if q and q["at"] == now and q["start"] <= now < q["end"]:
        ticker = q["ticker"]
        r = rounds.setdefault(
            ticker,
            dict(
                ticker=ticker,
                start=q["start"],
                end=q["end"],
                frames=[],
                reports={},
                blocked=[n for n, a in accounts.items() if START + a["realized"] < 800 * (1 + len(rounds))],
            ),
        )
        r["frames"].append(q)
        data = dict(ticker=ticker, start=r["start"], end=r["end"], frames=r["frames"], spot_models=True)
        run = subprocess.run(
            [binary, "btc-live"],
            input=json.dumps(data, allow_nan=False),
            text=True,
            check=True,
            capture_output=True,
            timeout=3,
            env={},
        )
        for n, report in json.loads(run.stdout).items():
            if n in r["blocked"]:
                continue
            old = r["reports"].get(n, {}).get("executions", [])
            fills = report["executions"]
            if fills[: len(old)] != old or any(f["at"] != now for f in fills[len(old) :]):
                # A changed policy may not rewrite fills from before a deployment.
                r["blocked"].append(n)
                continue
            for fill in fills[len(old) :]:
                accounts[n]["fees"] += fill["fee"]
                accounts[n]["bought"] += 1
                events[n].append(
                    dict(
                        at=now * 1000,
                        instrument=ticker + " · " + fill["side"],
                        action="buy",
                        quantity=1,
                        price_usd=fill["price"] / 100,
                        fee=fill["fee"] / 100,
                        role="Taker",
                        reason="confirmed",
                        submitted_ms=fill["submitted"] * 1000,
                        limit_usd=fill["limit"] / 100,
                    )
                )
            r["reports"][n] = report
    else:
        q = None
    rows = []
    with db:
        for n, a in accounts.items():
            pnl = a["realized"]
            submitted = 0
            for r in rounds.values():
                report = r["reports"].get(n, {})
                if now < r["end"]:
                    submitted += report.get("submitted", 0)
                fills = report.get("executions", [])
                y = sum(f["side"] == "Yes" for f in fills)
                no = len(fills) - y
                pnl += 100 * min(y, no) - sum(f["price"] + f["fee"] for f in fills)
                if q and q["ticker"] == r["ticker"]:
                    bid, size = (q["bid"], q["bid_qty"]) if y > no else (100 - q["ask"], q["ask_qty"])
                    fee = (7 * bid * (100 - bid) + 9999) // 10000
                    pnl += min(size, abs(y - no)) * (bid - fee)
            a["peak"] = max(a["peak"], pnl)
            a["dd"] = max(a["dd"], a["peak"] - pnl)
            for e in events[n]:
                e["pnl"] = pnl / 100
                db.execute("INSERT INTO actions(name,body) VALUES(?,?)", (n, json.dumps(e)))
            db.execute("INSERT OR REPLACE INTO equity VALUES(?,?,?,?)", (n, now // 300, now * 1000, pnl))
            actions = [
                json.loads(t[0])
                for t in db.execute("SELECT body FROM actions WHERE name=? ORDER BY id DESC LIMIT 50", (n,))
            ]
            history = db.execute(
                "SELECT at,pnl/100.0 FROM equity WHERE name=? ORDER BY bucket DESC LIMIT 288", (n,)
            ).fetchall()[::-1]
            rows.append(
                dict(
                    strategy_id="btc-" + n,
                    realized_usd=a["realized"] / 100,
                    net_pnl_usd=pnl / 100,
                    final_equity_usd=(START + pnl) / 100,
                    fees_paid_usd=a["fees"] / 100,
                    max_drawdown_usd=a["dd"] / 100,
                    return_on_capital_pct=pnl / 1000,
                    bought=a["bought"],
                    sold=0,
                    expired=a["expired"],
                    inventory=a["bought"] - a["expired"],
                    fill_count=a["bought"],
                    history=history,
                    activity=actions,
                    submitted=submitted,
                )
            )
        db.execute("INSERT OR REPLACE INTO checkpoint VALUES(1,?)", (json.dumps(state, allow_nan=False),))
    return dict(
        source="kalshi-btc-paper",
        as_of_ms=now * 1000,
        strategies=rows,
        failures=failures,
        usable_books=int(bool(q)),
        quote=q,
    )


def serve(root, binary):
    os.umask(0o077)
    root.mkdir(exist_ok=True, parents=True, mode=0o700)
    prices = {}
    last_print = None
    verified = 0
    with (root / "btc.lock").open("a") as lock, sqlite3.connect(root / "btc.sqlite3") as db:
        fcntl.flock(lock, fcntl.LOCK_EX)
        init(db)
        while True:
            started = time.monotonic()
            state = read(db)
            results = {}
            failures = 0
            for ticker, r in list(state["rounds"].items()):
                if time.time() >= r["end"]:
                    if not any(x["executions"] for x in r["reports"].values()):
                        del state["rounds"][ticker]
                    elif time.time() >= r.get("retry", 0):
                        r["retry"] = int(time.time()) + 30
                        try:
                            result = resolve(r)
                            if result is not None:
                                results[ticker] = result
                        except Exception:
                            failures += 1
            try:
                prices, last_print = prices_now(prices)
            except Exception:
                failures += 1
            q = None
            try:
                if time.time() >= verified:
                    series = fetch(API + "/series/KXBTC5M")["series"]
                    if (series["ticker"], series["fee_type"], series["fee_multiplier"]) != ("KXBTC5M", "quadratic", 1):
                        raise ValueError("unknown fees")
                    verified = time.time() + 300
                q = quote(prices)
            except Exception:
                failures += 1
            now = int(time.time())
            if now > state["now"]:
                report = advance(db, binary, state, q, results, now, failures)
                report["spot_age"] = now - last_print if last_print else None
                path = root / "btc.tmp"
                path.write_text(json.dumps(report, allow_nan=False))
                path.replace(root / "btc.json")
                if any(e["activity"] and e["activity"][0]["at"] == now * 1000 for e in report["strategies"]):
                    print("BTC paper update", now, [e["fill_count"] for e in report["strategies"]], flush=True)
            time.sleep(max(1, 4 - (time.monotonic() - started)))


if __name__ == "__main__":
    serve(Path(sys.argv[1]), sys.argv[2])
