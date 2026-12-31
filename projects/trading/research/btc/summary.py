"""Aggregate Rust btc-replay output. Keep each evidence type and delay separate."""

import json
import random
import sys
from collections import defaultdict
from datetime import datetime, UTC


def summarize(rows):
    groups = defaultdict(list)
    for row in rows:
        groups[row["depth"], row["delay"], row["strategy"]].append(row)
    if not groups:
        raise ValueError("empty replay")
    for (depth, delay, name), sample in sorted(groups.items()):
        days = defaultdict(int)
        total = defaultdict(int)
        peak = drawdown = 0
        last = -1
        for row in sample:
            if row["start"] <= last:
                raise ValueError("repeated or unordered round")
            last = row["start"]
            d = datetime.fromtimestamp(last, UTC).date()
            result = row["cents"]
            if result["net"] != result["paired_net"] + result["residual_net"]:
                raise ValueError("ledger imbalance")
            days[d] += result["net"]
            total["traded"] += bool(result["fills"])
            total["with_quotes"] += bool(row["frames"])
            total["unmatched_units"] += abs(result["yes_units"] - result["no_units"])
            for k in ("submitted", "fills", "fees", "pairs", "paired_net", "residual_net", "net"):
                total[k] += result[k]
            peak = max(peak, total["net"])
            drawdown = max(drawdown, peak - total["net"])
        ci = None
        if len(days) >= 14:
            rng = random.Random(277)
            daily = list(days.values())
            draws = sorted(sum(rng.choices(daily, k=len(daily))) / len(daily) for _ in range(5000))
            ci = [round(draws[i], 2) for i in (125, 4874)]
        yield dict(
            strategy=name,
            mode="sampled_depth" if depth else "candle_proxy",
            delay_s=delay,
            rounds=len(sample),
            days=len(days),
            **total,
            settled_drawdown=drawdown,
            mean_daily_cents_95pct=ci,
        )


if __name__ == "__main__":
    for report in summarize(map(json.loads, sys.stdin)):
        print(json.dumps(report))
