"""Public Polymarket research only. Read-only endpoints, no private keys or orders."""

import fcntl
import json
import math
import os
import re
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

# Fixed before the experiment. Closed-day position P&L excludes rebates.
LEADERS = {
    "4924": ("0x492442…3782", "0x492442eab586f242b53bda933fd5de859c8a3782", [672024, 2356709, 3186546]),
    "juice": ("juice-fruit", "0x5fdd66ffd0325d4e8d1d86fbec50caa31770a747", [659600, 1268829, 1537150]),
    "skk": ("skk1ch", "0x349606c1b77f3ba668879cbc9347f15a44cf8fc4", [180936, 1723164, 1723164]),
    "cedar": ("CosmicCedar", "0xdacf9f8d0341fa3770fae5c7ccd9dcfed23e3c74", [2211, 5757, 8387]),
    "b886": ("0xb88658…81b3", "0xb886580698ede4b18de3e446b2d8da8bcedd81b3", [75153, 109854, 66566]),
    "zzz": ("Zzz1618", "0x1e1128398409d89cc6e65bdf66635fab53fc27dc", None),
    "ply": ("ply-pm0", "0x764fd57b0b885cbeada5a119cdf0a113ee4ec347", None),
    "temp": ("HighTempTation", "0x6011655c4afb76f36dd1b08a137a1ba73466b31e", None),
}
UNIT = 1_000_000
QTY = 10
START = 1000 * UNIT


def get(url, max_age=10):
    with urlopen(
        Request(url, headers={"User-Agent": "jasonkeung.com paper research/1.0", "Accept": "application/json"}),
        timeout=4,
    ) as response:
        if int(response.headers.get("Age", "0")) > max_age:
            raise ValueError("cached response")
        return json.loads(response.read(4_000_000))


def trades(address, first=False):
    if first:
        return get(
            f"https://data-api.polymarket.com/v2/trades?user={address}&taker_only=false&limit=1&end={int(time.time())}"
        )["data"]
    return get(
        f"https://data-api.polymarket.com/v2/trades?user={address}&taker_only=false&limit=100&start={int(time.time()) - 120}"
    )["data"]


def market(s):
    d = get("https://gamma-api.polymarket.com/markets/slug/" + quote(s["slug"], safe=""), max_age=1800)
    ids = json.loads(d["clobTokenIds"])
    if d["conditionId"] != s["condition"] or len(ids) != 2 or s["token"] not in ids:
        raise ValueError("wrong market")
    if d["closed"]:
        resolution = get("https://clob.polymarket.com/markets/" + s["condition"])
        winners = [t["token_id"] for t in resolution["tokens"] if t["winner"]]
        if (
            resolution["closed"]
            and resolution["condition_id"] == s["condition"]
            and len(winners) == 1
            and winners[0] in ids
        ):
            return dict(payout=UNIT if winners[0] == s["token"] else 0)
        return {}
    if not d["active"] or not d["acceptingOrders"] or d.get("negRisk") is True:
        return {}
    schedule = d.get("feeSchedule") or {}
    rate = 0 if d["feesEnabled"] is False else float(schedule["rate"])
    if not 0 <= rate <= 1 or (rate and schedule.get("exponent") != 1):
        raise ValueError("unknown fees")
    return dict(rate=rate, end=datetime.fromisoformat(d["endDate"]).timestamp())


def depth(s):
    b = get("https://clob.polymarket.com/book?token_id=" + s["token"])
    if b["asset_id"] != s["token"] or b["market"] != s["condition"] or not 0 < float(b["min_order_size"]) <= QTY:
        raise ValueError("invalid book")
    ts = int(b["timestamp"]) / 1000
    if not time.time() - 15 <= ts <= time.time() + 1:
        raise ValueError("stale book")
    result = dict(ts=ts)
    for side in ("asks", "bids"):
        levels = [(round(float(x["price"]) * UNIT), float(x["size"])) for x in b[side]]
        if not levels:
            return {}
        p, size = sorted(levels, reverse=side == "bids")[0]
        if not 0 < p < UNIT or not 0 < size < 1e10:
            raise ValueError("invalid level")
        result[side] = (p, size)
    if result["asks"][0] <= result["bids"][0]:
        raise ValueError("crossed")
    return result


def fee(price, rate):
    return 10 * math.ceil(rate * QTY * price * (UNIT - price) / UNIT / 10)


def fresh():
    return dict(
        cursor=None,
        positions={},
        pending={},
        seen={},
        signals=0,
        skips=0,
        gaps=0,
        realized=0,
        fees=0,
        bought=0,
        sold=0,
        settled=0,
        peak=0,
        dd=0,
        last=None,
    )


def describe(t):
    return dict(
        at=t["timestamp"] * 1000,
        instrument=t["title"][:130],
        side=t["side"],
        outcome=t["outcome"][:60],
        price=round(t["price"], 6),
    )


def observe(a, address, rows, now):
    watermark = a["cursor"]
    if any(t["proxy_wallet"].lower() != address or t["timestamp"] > now + 5 for t in rows):
        raise ValueError("unexpected trade feed")
    a["cursor"] = max(watermark or now, max((t["timestamp"] for t in rows), default=0))
    last_poll = a.get("polled", now)
    a["polled"] = now
    if watermark is None:
        if rows:
            a["last"] = describe(rows[0])
        return
    if now - last_poll > 120 or (len(rows) >= 100 and min(t["timestamp"] for t in rows) > watermark):
        a["gaps"] += 1
        a["cursor"] = now
        a["skips"] += len(a["pending"])
        a["pending"].clear()
        return
    for t in sorted(rows, key=lambda t: t["timestamp"]):
        ts = t["timestamp"]
        if ts <= watermark:
            continue
        key = t["condition_id"]
        token = t["token_id"]
        if not re.fullmatch(r"0x[0-9a-f]{64}", key) or not re.fullmatch("[0-9]{1,80}", token):
            continue
        p = round(t["price"] * UNIT)
        if not 0 < p < UNIT:
            continue
        a["last"] = describe(t)
        if key in a["positions"] or key in a["pending"]:
            item = a["positions"].get(key) or a["pending"][key]
            if (t["side"] == "SELL" and token == item["token"]) or (t["side"] == "BUY" and token != item["token"]):
                if key in a["pending"]:
                    del a["pending"][key]
                    a["skips"] += 1
                else:
                    item["exit"] = "leader_exit"
                    item.setdefault("exit_at", now)
            continue
        if key in a["seen"] or t["side"] != "BUY" or p * t["size"] < 100 * UNIT:
            continue
        a["signals"] += 1
        a["seen"][key] = now
        if now - ts > 60 or len(a["positions"]) + len(a["pending"]) >= 5:
            a["skips"] += 1
            continue
        a["pending"][key] = dict(
            token=token,
            condition=key,
            slug=t["slug"],
            instrument=t["title"][:130] + " (" + t["outcome"][:60] + ")",
            observed=now,
            leader_at=ts,
            leader=p,
        )


def action(s, kind, p, charge, why, now, pnl=None):
    item = dict(
        at=now * 1000,
        action=kind,
        price_usd=p / UNIT,
        quantity=QTY,
        fee=charge / UNIT,
        instrument=s["instrument"],
        reason=why,
        leader_price=s["leader"] / UNIT,
        leader_ms=s["leader_at"] * 1000,
    )
    if pnl is not None:
        item["trade_pnl"] = pnl / UNIT
    return item


def enter(a, s, meta, b, now):
    if (
        not b
        or "rate" not in meta
        or meta["end"] <= now + 90
        or now - s["leader_at"] > 90
        or not s["observed"] + 5 <= b["ts"] <= now + 1
    ):
        return None
    p, size = b["asks"]
    charge = fee(p, meta["rate"])
    cost = QTY * p + charge
    if (
        size < QTY
        or p < 100000
        or p > 900000
        or p - b["bids"][0] > 40000
        or p > s["leader"] + min(20000, s["leader"] // 20)
        or cost > START + a["realized"] - sum(x["cost"] for x in a["positions"].values())
    ):
        return None
    a["positions"][s["condition"]] = dict(
        s, cost=cost, at=now, mark=QTY * b["bids"][0] - fee(b["bids"][0], meta["rate"]) if b["bids"][1] >= QTY else 0
    )
    a["bought"] += 1
    a["fees"] += charge
    return action(s, "buy", p, charge, "delayed_copy", now)


def manage(a, s, meta, b, now):
    s["mark"] = 0
    if "payout" in meta:
        p, charge, why, kind = meta["payout"], 0, "resolution", "settle"
        a["settled"] += 1
    else:
        if not b or "rate" not in meta or b["bids"][1] < QTY:
            return None
        p = b["bids"][0]
        charge = fee(p, meta["rate"])
        s["mark"] = QTY * p - charge
        if s.get("exit") and b["ts"] < s["exit_at"] + 5:
            return None
        if not s.get("exit") and b["ts"] - s["at"] < 86400:
            return None
        why, kind = s.get("exit", "time_limit"), "sell"
        a["sold"] += 1
    delta = QTY * p - charge - s["cost"]
    a["realized"] += delta
    a["fees"] += charge
    del a["positions"][s["condition"]]
    return action(s, kind, p, charge, why, now, delta)


def init(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS state(address TEXT PRIMARY KEY,body TEXT);
    CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY,address TEXT,body TEXT);
    CREATE INDEX IF NOT EXISTS ledger_wallet ON ledger(address,id);
    CREATE TABLE IF NOT EXISTS history(address TEXT,bucket INTEGER,at INTEGER,pnl INTEGER,PRIMARY KEY(address,bucket));
    """)


def tick(db, key):
    name, address, prior = LEADERS[key]
    old = db.execute("SELECT body FROM state WHERE address=?", (address,)).fetchone()
    a = json.loads(old[0]) if old else fresh()
    failed = 0
    events = []
    try:
        feed = trades(address, first=a["cursor"] is None)
        observe(a, address, feed, int(time.time()))
    except Exception:
        failed += 1
    now = int(time.time())
    a["seen"] = {k: v for k, v in a["seen"].items() if now - v < 86400}
    for opened in (True, False):
        items = a["positions"] if opened else a["pending"]
        for condition, s in list(items.items()):
            if not opened and now - s["observed"] < 5:
                continue
            if opened:
                s["mark"] = 0
            else:
                del items[condition]
            event = None
            try:
                meta = market(s)
                b = depth(s) if "rate" in meta else {}
                now = int(time.time())
                if opened:
                    event = manage(a, s, meta, b, now)
                elif not failed:
                    event = enter(a, s, meta, b, now)
            except Exception:
                failed += 1
            if event:
                events.append(event)
            elif not opened:
                a["skips"] += 1
    now = int(time.time())
    pnl = a["realized"] + sum(s["mark"] - s["cost"] for s in a["positions"].values())
    a["peak"] = max(a["peak"], pnl)
    a["dd"] = max(a["dd"], a["peak"] - pnl)
    with db:
        for e in events:
            e["pnl"] = pnl / UNIT
            db.execute("INSERT INTO ledger(address,body) VALUES(?,?)", (address, json.dumps(e)))
        db.execute("INSERT OR REPLACE INTO state VALUES(?,?)", (address, json.dumps(a, allow_nan=False)))
        db.execute("INSERT OR REPLACE INTO history VALUES(?,?,?,?)", (address, now // 900, now * 1000, pnl))
    activity = [
        json.loads(r[0])
        for r in db.execute("SELECT body FROM ledger WHERE address=? ORDER BY id DESC LIMIT 25", (address,))
    ]
    history = db.execute(
        "SELECT at,pnl/1000000.0 FROM history WHERE address=? ORDER BY bucket DESC LIMIT 192", (address,)
    ).fetchall()[::-1]
    return dict(
        strategy_id="copy-" + key,
        leader=name,
        address=address,
        prior=prior,
        last=a["last"],
        signals=a["signals"],
        skips=a["skips"],
        gaps=a["gaps"],
        pending=len(a["pending"]),
        history=history,
        activity=activity,
        as_of_ms=now * 1000,
        bought=a["bought"],
        sold=a["sold"],
        expired=a["settled"],
        inventory=len(a["positions"]),
        fill_count=a["bought"] + a["sold"],
        realized_usd=a["realized"] / UNIT,
        net_pnl_usd=pnl / UNIT,
        fees_paid_usd=a["fees"] / UNIT,
        final_equity_usd=(START + pnl) / UNIT,
        return_on_capital_pct=pnl / UNIT / 10,
        max_drawdown_usd=a["dd"] / UNIT,
    ), failed


def serve(root):
    os.umask(0o077)
    root.mkdir(exist_ok=True, parents=True, mode=0o700)
    with (root / "follow.lock").open("a") as lock, sqlite3.connect(root / "follow.sqlite3") as db:
        fcntl.flock(lock, fcntl.LOCK_EX)
        init(db)
        while True:
            start = time.monotonic()
            rows = []
            errors = 0
            for key in LEADERS:
                row, failed = tick(db, key)
                rows.append(row)
                errors += failed
                time.sleep(0.25)
            snapshot = dict(
                source="international-copy-paper",
                as_of_ms=int(time.time() * 1000),
                failures=errors,
                usable_books=0,
                strategies=rows,
            )
            tmp = root / "follow.tmp"
            tmp.write_text(json.dumps(snapshot, allow_nan=False))
            tmp.replace(root / "follow.json")
            time.sleep(max(2, 20 - (time.monotonic() - start)))


if __name__ == "__main__":
    serve(Path(sys.argv[1]))
