"""Re-run the same round policy under stricter historical quote filters."""

import argparse
import json
import subprocess
from pathlib import Path

from summary import summarize


def run(binary, data, strict):
    rows = []
    for line in data:
        row = json.loads(line)
        for q in row["frames"]:
            if "bid_qty" in q or "ask_qty" in q:
                raise ValueError("use this sensitivity check on candle data only")
            if strict and not (0 < q["bid"] < q["ask"] < 100 and q["volume"] >= 1):
                # Preserve time and gaps. Unusable minutes still expire pending orders.
                q.update(bid=0, ask=100)
        rows.append(json.dumps(row))
    process = subprocess.run([binary, "btc-replay"], input="\n".join(rows), capture_output=True, text=True)
    if process.returncode:
        raise ValueError(process.stderr)
    return list(summarize(map(json.loads, process.stdout.splitlines())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rounds", type=Path)
    parser.add_argument("--binary", default=Path(__file__).resolve().parents[2] / "engine/target/debug/trading-engine")
    args = parser.parse_args()
    for strict in (False, True):
        with args.rounds.open() as data:
            for record in run(args.binary, data, strict):
                print(json.dumps(dict(record, require_two_sided_and_volume=strict)))
