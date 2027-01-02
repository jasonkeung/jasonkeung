"""Generate candidates for a NEW forward cohort without changing active accounts."""

import json
import re
import time
from urllib.request import Request, urlopen


def public(path):
    time.sleep(0.35)
    request = Request(
        "https://data-api.polymarket.com/v2/" + path, headers={"User-Agent": "jasonkeung.com paper research/1.0"}
    )
    with urlopen(request, timeout=12) as response:
        return json.load(response)["data"]


def screen(points, trades, now):
    cutoff = now // 86400 * 86400
    by_time = {p["timestamp"]: p["position_pnl"] for p in points if p["timestamp"] <= cutoff}
    if not all(cutoff - day * 86400 in by_time for day in (0, 7, 30, 60)):
        return None
    changes = [by_time[cutoff] - by_time[cutoff - day * 86400] for day in (7, 30, 60)]
    relevant = [t for t in trades if t["timestamp"] <= now]
    if (
        min(changes) <= 0
        or changes[1] <= 5000
        or len({t["condition_id"] for t in relevant}) < 10
        or max(t["timestamp"] for t in relevant) < now - 86400
    ):
        return None
    return [round(x) for x in changes]


if __name__ == "__main__":
    seen = set()
    now = int(time.time())
    for suffix in ("limit=40", "category=politics&limit=15"):
        for leader in public("leaderboard?time_period=month&" + suffix):
            address = leader["user_id"].lower()
            if address in seen or not re.fullmatch("0x[0-9a-f]{40}", address):
                continue
            seen.add(address)
            history = public("user-pnl?interval=all&fidelity=1d&user=" + address)
            trades = public("trades?limit=100&taker_only=false&user=" + address)
            if any(t["proxy_wallet"].lower() != address for t in trades) or history["proxy_wallet"].lower() != address:
                raise ValueError("identity mismatch")
            pnl = screen(history["points"], trades, now)
            if pnl:
                print(json.dumps(dict(address=address, pnl=pnl, screened=now)))
