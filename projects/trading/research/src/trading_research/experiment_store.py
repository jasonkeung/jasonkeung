"""Append-only runs and holdout reads. Legacy experiments remain untouched."""

import hashlib
import json
import math
import sqlite3
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

Split = Literal["train", "validation", "holdout"]

_SCHEMA = """
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS research_families (
 family_id TEXT PRIMARY KEY NOT NULL CHECK(trim(family_id) <> ''),
 description TEXT NOT NULL, created_at_iso TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidate_trials (
 trial_id INTEGER PRIMARY KEY,
 family_id TEXT NOT NULL REFERENCES research_families,
 strategy_id TEXT NOT NULL CHECK(trim(strategy_id) <> ''),
 config_hash TEXT NOT NULL, config_json TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'preregistered'
 CHECK(status IN ('preregistered','running','completed','failed','abandoned')),
 code_rev TEXT NOT NULL CHECK(trim(code_rev) <> ''), created_at_iso TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS holdout_access (
 access_id INTEGER PRIMARY KEY, trial_id INTEGER NOT NULL REFERENCES candidate_trials,
 dataset_slice TEXT NOT NULL CHECK(trim(dataset_slice) <> ''), accessed_at_iso TEXT NOT NULL,
 UNIQUE(access_id,trial_id,dataset_slice)
);
CREATE TABLE IF NOT EXISTS execution_runs (
 run_id INTEGER PRIMARY KEY, trial_id INTEGER NOT NULL REFERENCES candidate_trials,
 dataset_slice TEXT NOT NULL CHECK(trim(dataset_slice) <> ''),
 data_fingerprint TEXT NOT NULL CHECK(trim(data_fingerprint) <> ''),
 split_kind TEXT NOT NULL CHECK(split_kind IN ('train','validation','holdout')),
 queue_model TEXT NOT NULL, latency_ms INTEGER NOT NULL CHECK(latency_ms>=0),
 unrebated_2027_fees INTEGER NOT NULL CHECK(unrebated_2027_fees IN (0,1)),
 net_pnl_usd REAL NOT NULL, sharpe_per_period REAL NOT NULL,
 max_drawdown_pct REAL NOT NULL CHECK(max_drawdown_pct>=0),
 fill_count INTEGER NOT NULL CHECK(fill_count>=0),
 independent_events INTEGER NOT NULL CHECK(independent_events>=0),
 mean_markout_30s REAL NOT NULL, created_at_iso TEXT NOT NULL,
 access_id INTEGER, CHECK((split_kind='holdout')=(access_id IS NOT NULL)),
 FOREIGN KEY(access_id,trial_id,dataset_slice) REFERENCES holdout_access(access_id,trial_id,dataset_slice)
);
CREATE INDEX IF NOT EXISTS trial_family ON candidate_trials(family_id);
CREATE INDEX IF NOT EXISTS run_split ON execution_runs(trial_id,split_kind);
CREATE INDEX IF NOT EXISTS trial_reads ON holdout_access(trial_id);
"""


def _now() -> str:
    return datetime.now(UTC).isoformat()


@dataclass(frozen=True, kw_only=True)
class ExecutionRun:
    trial_id: int
    dataset_slice: str
    data_fingerprint: str
    split_kind: Split
    queue_model: str
    latency_ms: int
    unrebated_2027_fees: bool
    net_pnl_usd: float
    sharpe_per_period: float
    max_drawdown_pct: float
    fill_count: int
    independent_events: int
    mean_markout_30s: float
    access_id: int | None = None


class ExperimentStore:
    def __init__(self, db_path: str | Path) -> None:
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path)
        self._conn.executescript(_SCHEMA)

    def close(self) -> None:
        self._conn.close()

    def create_family(self, family_id: str, description: str) -> None:
        with self._conn:
            self._conn.execute("INSERT INTO research_families VALUES (?,?,?)", (family_id, description, _now()))

    def preregister_trial(self, family_id: str, strategy_id: str, config: dict[str, Any], code_rev: str) -> int:
        encoded = json.dumps(config, sort_keys=True, separators=(",", ":"), allow_nan=False)
        digest = hashlib.sha256(encoded.encode()).hexdigest()
        with self._conn:
            return self._conn.execute(
                """INSERT INTO candidate_trials
                (family_id,strategy_id,config_hash,config_json,code_rev,created_at_iso)
                VALUES (?,?,?,?,?,?)""",
                (family_id, strategy_id, digest, encoded, code_rev, _now()),
            ).lastrowid

    def set_trial_status(self, trial_id: int, status: str) -> None:
        with self._conn:
            changed = self._conn.execute(
                """UPDATE candidate_trials SET status=?
                WHERE trial_id=? AND status IN ('preregistered','running')
                AND ? <> 'preregistered'""",
                (status, trial_id, status),
            )
            if not changed.rowcount:
                raise ValueError("unknown trial or invalid status transition")

    def record_holdout_access(self, trial_id: int, dataset_slice: str) -> int:
        """Commit before opening the holdout. Reuse the ID for scenarios on that read."""
        with self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            if not self._conn.execute(
                """SELECT 1 FROM execution_runs JOIN candidate_trials USING(trial_id)
                   WHERE trial_id=? AND split_kind='validation' AND status='running'""", (trial_id,)
            ).fetchone():
                raise ValueError("validate before opening a holdout")
            if self._conn.execute(
                """SELECT 1 FROM holdout_access WHERE dataset_slice=? OR trial_id=?
                   UNION ALL SELECT 1 FROM execution_runs WHERE dataset_slice=?""",
                (dataset_slice, trial_id, dataset_slice),
            ).fetchone():
                raise ValueError("slice already seen or trial already unsealed")
            return self._conn.execute(
                """INSERT INTO holdout_access
                (trial_id,dataset_slice,accessed_at_iso) VALUES (?,?,?)""",
                (trial_id, dataset_slice, _now()),
            ).lastrowid

    def record_run(self, run: ExecutionRun) -> int:
        if not all(
            math.isfinite(x)
            for x in (run.net_pnl_usd, run.sharpe_per_period, run.max_drawdown_pct, run.mean_markout_30s)
        ):
            raise ValueError("nonfinite run metrics")
        if run.split_kind == "holdout" and run.access_id is None:
            raise ValueError("record holdout access before reading the slice")
        with self._conn:
            changed = self._conn.execute(
                """UPDATE candidate_trials SET status='running'
                WHERE trial_id=? AND status IN ('preregistered','running')""",
                (run.trial_id,),
            )
            if not changed.rowcount:
                raise ValueError("unknown or closed trial")
            if run.split_kind != "holdout" and self._conn.execute(
                "SELECT 1 FROM holdout_access WHERE trial_id=? OR dataset_slice=?",
                (run.trial_id, run.dataset_slice),
            ).fetchone():
                raise ValueError("cannot tune after holdout access or reuse a holdout")
            if self._conn.execute(
                """SELECT 1 FROM execution_runs WHERE
                   (data_fingerprint=? AND (split_kind='holdout' OR ?='holdout') AND access_id IS NOT ?)
                   OR (access_id=? AND data_fingerprint<>?)""",
                (run.data_fingerprint, run.split_kind, run.access_id, run.access_id, run.data_fingerprint),
            ).fetchone():
                raise ValueError("holdout fingerprint conflict")
            return self._conn.execute(
                """INSERT INTO execution_runs
                (trial_id,dataset_slice,data_fingerprint,split_kind,queue_model,latency_ms,
                unrebated_2027_fees,net_pnl_usd,sharpe_per_period,max_drawdown_pct,
                fill_count,independent_events,mean_markout_30s,access_id,created_at_iso)
                VALUES (:trial_id,:dataset_slice,:data_fingerprint,:split_kind,:queue_model,
                :latency_ms,:unrebated_2027_fees,:net_pnl_usd,:sharpe_per_period,
                :max_drawdown_pct,:fill_count,:independent_events,:mean_markout_30s,
                :access_id,:created_at_iso)""",
                dict(asdict(run), created_at_iso=_now()),
            ).lastrowid

    def total_trial_count(self, family_id: str | None = None) -> int:
        return self._conn.execute(
            "SELECT count(*) FROM candidate_trials WHERE ? IS NULL OR family_id=?", (family_id, family_id)
        ).fetchone()[0]

    def holdout_access_count(self, trial_id: int) -> int:
        return self._conn.execute("SELECT count(*) FROM holdout_access WHERE trial_id=?", (trial_id,)).fetchone()[0]

    def comparable_trial_sharpes(self, family_id: str, split_kind: Split) -> list[float]:
        """Record the primary scenario first. Include measured trials even if later abandoned."""
        if split_kind not in ("train", "validation", "holdout"):
            raise ValueError("invalid split")
        rows = self._conn.execute(
            """SELECT sharpe_per_period FROM execution_runs
            WHERE run_id IN (SELECT min(run_id) FROM execution_runs JOIN candidate_trials USING(trial_id)
                WHERE family_id=? AND split_kind=? GROUP BY trial_id)
            ORDER BY trial_id""",
            (family_id, split_kind),
        )
        return [row[0] for row in rows]
