"""Private, bounded capture of the exact normalized inputs consumed by the US engine."""

import hashlib
import json
import queue
import shutil
import subprocess
import threading
import time

SCENARIOS = ("base", "slow", "probabilistic", "optimistic", "param_minus", "param_plus")
ENGINE = "/app/trading-engine"
MAX_BYTES = 64 * 1024 * 1024
WINDOW_MS = 2 * 3600_000


def sweep(path, specs, engine=ENGINE):
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
        runs = {}
        for scenario in SCENARIOS:
            source.seek(0)
            result = subprocess.run(
                [engine, "replay-universe", specs, scenario], stdin=source,
                capture_output=True, check=True, timeout=90, env={},
            )
            runs[scenario] = json.loads(result.stdout)
    with open(engine, "rb") as binary:
        build = hashlib.file_digest(binary, "sha256").hexdigest()
    return dict(sha256=digest, engine_sha256=build, markets=json.loads(specs), scenarios=runs)


class Recorder:
    def __init__(self, directory, specs):
        self.root = directory
        self.specs = specs
        self.lines = queue.Queue(maxsize=1024)
        self.sequence = 0
        self.jobs = queue.Queue(maxsize=1)
        self.thread = threading.Thread(target=self.capture, daemon=True)
        self.thread.start()
        threading.Thread(target=self.research, daemon=True).start()

    def offer(self, at, line):
        self.sequence += 1
        if len(line) > 65536 or not self.thread.is_alive():
            return
        try:
            self.lines.put_nowait((self.sequence, at, line))
        except queue.Full:
            pass  # The consumer sees a sequence gap and discards the incomplete segment.

    def capture(self):
        try:
            self.root.parent.mkdir(mode=0o700, exist_ok=True)
            self.root.mkdir(mode=0o700, exist_ok=True)
            while not self.segment(10 * 60_000):
                pass
            while True:
                self.segment()
        except OSError:
            print("Historical capture stopped. Check private storage.", flush=True)

    def segment(self, window_ms=WINDOW_MS):
        if shutil.disk_usage(self.root).free < 2 * MAX_BYTES:
            raise OSError("insufficient free space")
        seq, start, line = self.lines.get()
        at = start
        tmp = self.root / f"{time.time_ns()}.partial"
        count = 0
        with tmp.open("xb") as file:
            while True:
                file.write(line)
                count += 1
                if file.tell() >= MAX_BYTES or (count > 1 and at - start >= window_ms):
                    break
                number, at, line = self.lines.get()
                if number != seq + count:
                    tmp.unlink()
                    print("Historical window discarded after capture gap.", flush=True)
                    return
        path = tmp.with_suffix(".ndjson")
        tmp.replace(path)
        path.with_suffix(".specs").write_text(self.specs)
        for old in sorted(self.root.glob("*.ndjson"))[:-6]:
            old.unlink()
            old.with_suffix(".specs").unlink(missing_ok=True)
        for old in sorted(self.root.glob("*.partial")):
            if time.time() - old.stat().st_mtime > 86400:
                old.unlink(missing_ok=True)
        try:
            self.jobs.put_nowait(path)
        except queue.Full:
            print("Replay backlog. Window retained for offline review.", flush=True)

        return True

    def research(self):
        while True:
            path = self.jobs.get()
            try:
                result = sweep(path, self.specs)
                with path.open("rb") as tape:
                    result["start_ms"] = json.loads(tape.readline())["recv_ts_ms"]
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(result, sort_keys=True))
                tmp.replace(path.with_suffix(".json"))
                for old in sorted(self.root.glob("*.json"))[:-180]:
                    old.unlink(missing_ok=True)
                print("Historical diagnostic", json.dumps({
                    scenario: [(r["strategy_id"], r["completed_episodes"], r["net_pnl_usd"])
                               for r in output["strategies"]]
                    for scenario, output in result["scenarios"].items()
                }), flush=True)
            except (OSError, ValueError, subprocess.SubprocessError):
                print("Historical replay failed. Live portfolios unaffected.", flush=True)


def summaries(root, ids):
    """Only numeric metrics for current strategy IDs may leave private storage."""
    output = []
    for path in sorted(root.glob("*.json"), reverse=True)[:6]:
        try:
            report = json.loads(path.read_bytes())
            start = report.get("start_ms")
            end = report["scenarios"]["base"]["as_of_ms"]
            if type(end) is not int or (start is not None and type(start) is not int):
                continue
            scenarios = {}
            for key in SCENARIOS:
                if key not in report["scenarios"]:
                    continue
                rows = report["scenarios"][key]["strategies"]
                scenarios[key] = {
                    row["strategy_id"]: {
                        field: row[field] for field in (
                            "net_pnl_usd", "extra_cost_pnl_usd", "fill_count", "completed_episodes",
                            "max_drawdown_pct", "total_submitted_orders", "fees_paid_usd",
                        ) if type(row.get(field)) in (int, float)
                    } for row in rows if row["strategy_id"] in ids
                }
            item = dict(start_ms=start, end_ms=end, scenarios=scenarios, audit=audit(scenarios, start, end))
            json.dumps(item, allow_nan=False)
            output.append(item)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return output


def audit(scenarios, start, end):
    """Exploratory vetoes only. Episodes may be highly correlated."""
    result = {}
    for key, base in scenarios["base"].items():
        flags = []
        pnl = base.get("net_pnl_usd", 0)
        closed = base.get("completed_episodes", 0)
        if start is None or end - start < 3600000:
            flags.append("short_or_unknown_window")
        if closed < 30:
            flags.append("sparse_closes")
        if pnl <= 0:
            flags.append("nonpositive")
        elif pnl >= 100 or not closed or base.get("max_drawdown_pct") == 0:
            flags.append("inspect_profit")
        if "extra_cost_pnl_usd" not in base:
            flags.append("cost_untested")
        elif pnl > 0 and base["extra_cost_pnl_usd"] <= 0:
            flags.append("cost_sensitive")
        for variant in ("param_minus", "param_plus", "slow"):
            row = scenarios.get(variant, {}).get(key, {})
            if "net_pnl_usd" not in row or not row.get("completed_episodes"):
                flags.append(variant + "_inconclusive")
            elif pnl > 0 and row["net_pnl_usd"] <= 0:
                flags.append(variant + "_reversal")
        result[key] = flags
    return result
