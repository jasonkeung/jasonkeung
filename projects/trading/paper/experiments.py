"""On-demand capture and replay of the normalized US feed."""

import argparse
import fcntl
import gzip
import hashlib
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

SCENARIOS = ("base", "slow", "probabilistic", "optimistic", "param_minus", "param_plus")
ENGINE = "/app/trading-engine"
ROOT = Path("/data/private/experiments")
MIB = 1024 * 1024
BUDGET = 10_000_000_000
CHUNK_BYTES = 16 * MIB
CHUNK_MS = 120_000
MAX_CAPTURE_MINUTES = 60
HEADROOM = 16 * MIB
RESERVE_BYTES = 2048 * MIB
SCENARIO_TIMEOUT = 900
STAMP = re.compile(rb'"recv_ts_ms":\s*(\d+)')


@dataclass(frozen=True, order=True)
class Chunk:
    session: int
    first: int
    last: int
    start: int
    end: int
    path: Path


def spans(root):
    groups = []
    chunks = []
    for path in root.glob("*.events.gz"):
        fields = path.name.removesuffix(".events.gz").split("-")
        if len(fields) == 5 and all(v.isdecimal() for v in fields):
            chunks.append(Chunk(*map(int, fields), path))
    for chunk in sorted(chunks):
        prev = groups[-1][-1] if groups else None
        if not prev or prev.session != chunk.session or prev.last + 1 != chunk.first or prev.end > chunk.start:
            groups.append([])
        groups[-1].append(chunk)
    return groups


def ranges(root):
    return [{"start_ms": group[0].start, "end_exclusive_ms": group[-1].end + 1,
             "chunks": len(group)} for group in spans(root)]


def select(root, start, end):
    if start >= end:
        raise ValueError("empty interval")
    matches = [group for group in spans(root) if group[0].start <= start and group[-1].end >= end - 1]
    if len(matches) != 1:
        raise ValueError("request must fit one retained, continuous session; check ranges")
    return [c for c in matches[0] if c.start < end and c.end >= start]


def blocks(chunks, start, end, specs):
    for chunk in chunks:
        with gzip.open(chunk.path, "rb") as stream:
            if stream.readline().decode().strip() != specs:
                raise ValueError("market configuration changed")
            if start <= chunk.start and chunk.end < end:
                while data := stream.read(256 * 1024):
                    yield data
            else:
                for line in stream:
                    stamp = STAMP.search(line)
                    if not stamp:
                        raise ValueError("missing event timestamp")
                    if start <= int(stamp[1]) < end:
                        yield line


def run_scenarios(source, specs, engine):
    def feed(writer):
        with writer:
            digest = hashlib.sha256()
            first = None
            for block in source():
                if first is None:
                    first = json.loads(block.split(b"\n", 1)[0])["recv_ts_ms"]
                digest.update(block)
                writer.write(block)
            if first is None:
                raise ValueError("no events in interval")
            return digest.hexdigest(), first

    runs = {}
    identity = None
    with ThreadPoolExecutor(max_workers=1) as pool:
        for scenario in SCENARIOS:
            read, write = os.pipe()
            with os.fdopen(read, "rb") as reader:
                sender = pool.submit(feed, os.fdopen(write, "wb"))
                result = subprocess.run([engine, "replay-universe", specs, scenario], stdin=reader,
                                        capture_output=True, timeout=SCENARIO_TIMEOUT, env={})
            observed = sender.result()
            result.check_returncode()
            if identity is not None and observed != identity:
                raise ValueError("archive changed during replay")
            identity = observed
            runs[scenario] = json.loads(result.stdout)
    with open(engine, "rb") as binary:
        build = hashlib.file_digest(binary, "sha256").hexdigest()
    return dict(sha256=identity[0], start_ms=identity[1], engine_sha256=build,
                markets=json.loads(specs), scenarios=runs)


def sweep(path, specs, engine=ENGINE):
    def source():
        with (gzip.open(path, "rb") if path.suffix == ".gz" else path.open("rb")) as stream:
            while data := stream.read(256 * 1024):
                yield data
    return run_scenarios(source, specs, engine)


def interval(root, start, end):
    chunks = select(root, start, end)
    with gzip.open(chunks[0].path, "rt") as stream:
        specs = stream.readline().strip()
    return chunks, specs


def replay_range(root, start, end, engine=ENGINE):
    chunks, specs = interval(root, start, end)
    return run_scenarios(lambda: blocks(chunks, start, end, specs), specs, engine)


def storage(root):
    files = [*root.parent.glob("paper.sqlite3*"), *root.parent.glob("models*"), root.parent.parent / "current.json"]
    try:
        files.extend(root.iterdir())
    except FileNotFoundError:
        pass
    sizes = {}
    for path in files:
        try:
            sizes[path] = path.stat().st_size
        except FileNotFoundError:
            continue
    return sizes


def archive_status(root):
    sizes = storage(root)
    available = ranges(root)
    return dict(bytes=sum(sizes.values()), budget_bytes=BUDGET, spans=len(available),
                latest=available[-1] if available else None)


def has_room(root):
    return (sum(storage(root).values()) + CHUNK_BYTES + HEADROOM <= BUDGET
            and shutil.disk_usage(root).free >= RESERVE_BYTES + CHUNK_BYTES + MIB)


def request_capture(root, minutes):
    if not 1 <= minutes <= MAX_CAPTURE_MINUTES:
        raise ValueError(f"capture requires 1 to {MAX_CAPTURE_MINUTES} minutes")
    root.mkdir(mode=0o700, exist_ok=True)
    until = time.time_ns() // 1_000_000 + minutes * 60_000
    (root / f"capture-{until}.request").touch(mode=0o600, exist_ok=False)
    return until


class Capture:
    """Consume one-shot requests on dashboard updates, outside the feed loop."""

    def __init__(self, root, specs):
        self.root = root
        self.specs = specs
        self.recorder = None
        self.state = "off"

    def poll(self):
        if self.recorder and not self.recorder.thread.is_alive():
            self.state = self.recorder.state
            self.recorder = None
        for path in self.root.glob("capture-*.request"):
            match = re.fullmatch(r"capture-([0-9]{13})\.request", path.name)
            if not match:
                continue
            try:
                path.unlink()
            except FileNotFoundError:
                continue
            until = int(match[1])
            remaining = until - time.time_ns() // 1_000_000
            if self.recorder is None and 0 < remaining <= MAX_CAPTURE_MINUTES * 60_000:
                self.recorder = Recorder(self.root, self.specs, until, remaining)
        return self.recorder.state if self.recorder else self.state

    def offer(self, at, line):
        recorder = self.recorder
        if recorder is not None:
            recorder.offer(at, line)


class Recorder:
    def __init__(self, directory, specs, until, remaining):
        self.until = until
        self.deadline = time.monotonic() + remaining / 1000
        self.root = directory
        self.specs = specs
        self.lines = queue.Queue(maxsize=1024)
        self.state = "starting"
        self.sequence = 0
        self.session = time.time_ns()
        self.thread = threading.Thread(target=self.capture, daemon=True)
        try:
            self.thread.start()
        except RuntimeError:
            self.state = "error"

    def offer(self, at, line):
        if at >= self.until or time.monotonic() >= self.deadline:
            return
        self.sequence += 1
        if len(line) > 65536 or not self.thread.is_alive():
            return
        try:
            self.lines.put_nowait((self.sequence, at, line))
        except queue.Full:
            pass  # Sequence numbers expose missing inputs even between files.

    def capture(self):
        try:
            with (self.root / "capture.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                while time.monotonic() < self.deadline:
                    if not has_room(self.root):
                        self.state = "storage_limit"
                        return
                    self.state = "recording"
                    self.segment()
        except queue.Empty:
            pass
        except OSError:
            self.state = "error"
            print("Historical capture stopped. Check private storage and writer lock.", flush=True)
            return
        self.state = "off"

    def next_line(self):
        return self.lines.get(timeout=max(0, self.deadline - time.monotonic()))

    def segment(self):
        seq, start, line = self.next_line()
        number, at = seq, start
        tmp = self.root / f"capture-{self.session}.partial"
        try:
            with tmp.open("xb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=4) as tape:
                tape.write(self.specs.encode() + b"\n")
                while True:
                    tape.write(line)
                    if raw.tell() >= CHUNK_BYTES or at - start >= CHUNK_MS:
                        break
                    try:
                        following, at, line = self.next_line()
                    except queue.Empty:
                        break
                    if following != number + 1:
                        print("Discarded incomplete archive chunk", flush=True)
                        return False
                    number = following
            tmp.replace(self.root / f"{self.session}-{seq}-{number}-{start}-{at}.events.gz")
        finally:
            tmp.unlink(missing_ok=True)
        return True


def save_report(root, result):
    tmp = root / f"{time.time_ns()}.tmp"
    try:
        with os.fdopen(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as stream:
            json.dump(dict(result, saved_ms=time.time_ns() // 1_000_000), stream, sort_keys=True, allow_nan=False)
        tmp.replace(tmp.with_suffix(".json"))
    finally:
        tmp.unlink(missing_ok=True)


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
            if type(report.get("saved_ms")) is int:
                item["saved_ms"] = report["saved_ms"]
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


def timestamp(value):
    if value.isdecimal():
        return int(value)
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise argparse.ArgumentTypeError("include a timezone")
    return int(dt.timestamp() * 1000)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Query the private US archive, excluding the end timestamp.")
    parser.add_argument("--archive", type=Path, default=ROOT, help="directory containing private .events.gz files")
    commands = parser.add_subparsers(dest="action", required=True)
    capture = commands.add_parser("capture", help="request a timed recording from the running US paper daemon")
    capture.add_argument("minutes", type=int)
    commands.add_parser("ranges")
    events = commands.add_parser("events", help="stream normalized NDJSON without starting the engine")
    replay = commands.add_parser("replay", help="run a research experiment on demand")
    for command in (events, replay):
        command.add_argument("start", type=timestamp)
        command.add_argument("end", type=timestamp)
    replay.add_argument("--engine", default=ENGINE, help="path to the candidate trading-engine binary")
    replay.add_argument("--save-report", action="store_true", help="save a report for the dashboard in the archive")
    args = parser.parse_args()
    if args.action == "capture":
        try:
            print(json.dumps(dict(requested_until_ms=request_capture(args.archive, args.minutes))))
        except (OSError, ValueError) as error:
            parser.error(str(error))
        sys.exit()
    if not args.archive.is_dir():
        parser.error("archive directory unavailable")
    try:
        if args.action == "ranges":
            print(json.dumps(ranges(args.archive)))
        elif args.action == "events":
            chunks, specs = interval(args.archive, args.start, args.end)
            for block in blocks(chunks, args.start, args.end, specs):
                sys.stdout.buffer.write(block)
        else:
            result = replay_range(args.archive, args.start, args.end, args.engine)
            if args.save_report:
                save_report(args.archive, result)
            print(json.dumps(result))
    except (OSError, EOFError, ValueError, zlib.error, subprocess.SubprocessError) as error:
        parser.error(f"Cannot read requested interval ({type(error).__name__}). Check ranges and archive integrity.")
