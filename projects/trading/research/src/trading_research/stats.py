"""Inference uses unannualized returns at a common sampling frequency."""

import math
from collections import defaultdict
from dataclasses import dataclass
from statistics import NormalDist, fmean, stdev
from typing import Literal

_NORMAL = NormalDist()
_GAMMA = 0.5772156649015329


def _finite(*values: float) -> bool:
    return all(type(x) in (float, int) and math.isfinite(x) for x in values)


def _validate(values: list[float], minimum: int = 2) -> None:
    if len(values) < minimum or not _finite(*values):
        raise ValueError(f"expected at least {minimum} finite observations")


@dataclass(frozen=True)
class ReturnMoments:
    mean: float
    std: float
    sharpe: float
    skewness: float
    kurtosis: float


def sample_return_moments(returns: list[float]) -> ReturnMoments:
    """Sample SD (n-1), empirical standardized moments m3/m2^1.5 and m4/m2²."""
    _validate(returns, 3)
    mean, std = fmean(returns), stdev(returns)
    if not std:
        raise ValueError("constant returns have undefined Sharpe")
    scale = std * math.sqrt((len(returns) - 1) / len(returns))
    z = [(x - mean) / scale for x in returns]
    return ReturnMoments(mean, std, mean / std, fmean(x**3 for x in z), fmean(x**4 for x in z))


def deflated_sharpe_probability(
    observed_sharpe: float,
    sample_count: int,
    trial_count: int,
    sr_std: float,
    skewness: float = 0.0,
    kurtosis: float = 3.0,
) -> float:
    """Bailey & López de Prado (2014), equations 1–2."""
    if (
        type(sample_count) is not int
        or sample_count < 3
        or type(trial_count) is not int
        or trial_count < 1
        or not _finite(observed_sharpe, sr_std, skewness, kurtosis)
        or sr_std < 0
        or kurtosis < 1
    ):
        raise ValueError("invalid DSR inputs")
    benchmark = 0.0
    if trial_count > 1:
        # Lower-tail symmetry avoids rounding 1 - epsilon to one.
        p = 1 / trial_count
        benchmark = -sr_std * ((1 - _GAMMA) * _NORMAL.inv_cdf(p) + _GAMMA * _NORMAL.inv_cdf(p / math.e))
    variance = 1 - skewness * observed_sharpe + (kurtosis - 1) / 4 * observed_sharpe * observed_sharpe
    if variance <= 0 or not _finite(variance, benchmark):
        raise ValueError("undefined Sharpe sampling variance or benchmark")
    return _NORMAL.cdf((observed_sharpe - benchmark) * math.sqrt(sample_count - 1) / math.sqrt(variance))


def aggregate_event_clusters(observations: list[tuple[str, float]]) -> dict[str, float]:
    """Sum additive return contributions on the same capital base per underlying event."""
    groups = defaultdict(list)
    for group, value in observations:
        if not isinstance(group, str) or not group.strip() or not _finite(value):
            raise ValueError("invalid event ID or return")
        groups[group.strip()].append(value)
    return {key: math.fsum(values) for key, values in groups.items()}


def clustered_t_stat(cluster_returns: list[float]) -> float:
    _validate(cluster_returns)
    sd = stdev(cluster_returns)
    if not sd:
        raise ValueError("zero cluster variance")
    return fmean(cluster_returns) * math.sqrt(len(cluster_returns)) / sd


@dataclass(frozen=True)
class HACResult:
    t_stat: float
    se: float
    n: int
    bandwidth: int


def newey_west_t_stat(returns: list[float], max_lag: int | None = None) -> HACResult:
    _validate(returns)
    n = len(returns)
    lag = min(n - 1, int(4 * (n / 100) ** (2 / 9))) if max_lag is None else max_lag
    if type(lag) is not int or not 0 <= lag < n:
        raise ValueError("expected integer bandwidth in [0, n)")
    avg = fmean(returns)
    x = [r - avg for r in returns]
    variance = math.fsum(v * v for v in x)
    for k in range(1, lag + 1):
        variance += 2 * (1 - k / (lag + 1)) * math.fsum(x[i] * x[i - k] for i in range(k, n))
    if variance <= 0 or not math.isfinite(variance):
        raise ValueError("undefined HAC variance")
    se = math.sqrt(variance) / n
    return HACResult(avg / se, se, n, lag)


@dataclass(frozen=True, kw_only=True)
class GateAEvidence:
    frozen_candidate_id: str
    split_train_val_test_ratios: tuple[float, float, float]
    chronological_split_verified: bool
    holdout_access_count: int
    unrebated_2027_fees_verified: bool
    conservative_net_pnl_usd: float
    double_latency_net_pnl_usd: float
    completed_episodes: int
    event_observations: list[tuple[str, float]]
    period_returns: list[float]
    comparable_trial_sharpes: list[float]
    walk_forward_block_pnls: list[float]
    maker_spread_capture_usd_per_contract: float
    adverse_selection_usd_per_contract: float
    net_cost_usd_per_contract: float
    queue_sensitivity_monotonic: bool


@dataclass(frozen=True)
class GateResult:
    status: Literal["PASS", "FAIL", "INSUFFICIENT_EVIDENCE"]
    checks: dict[str, bool]

    @property
    def passed(self) -> bool:
        return self.status == "PASS"


@dataclass(frozen=True)
class GateAResult(GateResult):
    independent_events: int
    t_stat: float | None
    moments: ReturnMoments | None
    trial_count: int
    sr_std: float | None
    dsr_probability: float | None
    positive_block_fraction: float
    net_markout: float | None


def evaluate_gate_a(e: GateAEvidence) -> GateAResult:
    clusters = {}
    t = moments = dispersion = dsr = None
    trials = e.comparable_trial_sharpes
    try:
        clusters = aggregate_event_clusters(e.event_observations)
        t = clustered_t_stat(list(clusters.values()))
    except ValueError:
        pass  # Undefined estimates remain missing, never imputed as zero.
    try:
        moments = sample_return_moments(e.period_returns)
        _validate(trials, 1)
        dispersion = stdev(trials) if len(trials) > 1 else 0.0
        dsr = deflated_sharpe_probability(
            moments.sharpe, len(e.period_returns), len(trials), dispersion, moments.skewness, moments.kurtosis
        )
    except ValueError:
        pass
    blocks = e.walk_forward_block_pnls
    positive = sum(_finite(x) and x > 0 for x in blocks) / len(blocks) if blocks else 0.0
    spread, adverse, cost = (
        e.maker_spread_capture_usd_per_contract,
        e.adverse_selection_usd_per_contract,
        e.net_cost_usd_per_contract,
    )
    net = spread - (adverse + cost) if _finite(spread, adverse, cost) else None
    base, slow = e.conservative_net_pnl_usd, e.double_latency_net_pnl_usd
    evidence = {
        "frozen_candidate": isinstance(e.frozen_candidate_id, str) and bool(e.frozen_candidate_id.strip()),
        "chronological_split": e.chronological_split_verified is True
        and e.split_train_val_test_ratios == (0.5, 0.25, 0.25),
        "single_holdout_access": type(e.holdout_access_count) is int and e.holdout_access_count == 1,
        "unrebated_2027_fees": e.unrebated_2027_fees_verified is True,
        "min_episodes_200": type(e.completed_episodes) is int and e.completed_episodes >= 200,
        "min_independent_events_30": len(clusters) >= 30,
        "valid_inference": t is not None and dsr is not None,
        "valid_walk_forward_blocks": len(blocks) >= 4 and _finite(*blocks),
        "valid_economics": _finite(base, slow, net),
    }
    checks = {
        **evidence,
        "conservative_net_positive": _finite(base) and base > 0,
        "double_latency_net_positive": _finite(slow) and slow > 0,
        "clustered_t_stat_gt_2_5": t is not None and t > 2.5,
        "dsr_gt_0_95": dsr is not None and dsr > 0.95,
        "positive_walk_forward_blocks_65pct": positive >= 0.65,
        "positive_post_fill_markout": net is not None and net > 0,
        "queue_sensitivity_monotonic": e.queue_sensitivity_monotonic is True,
    }
    status = "PASS" if all(checks.values()) else "FAIL" if all(evidence.values()) else "INSUFFICIENT_EVIDENCE"
    return GateAResult(status, checks, len(clusters), t, moments, len(trials), dispersion, dsr, positive, net)


@dataclass(frozen=True, kw_only=True)
class GateBEvidence:
    """Fill rates are fractions, markout and expectancy USD, drawdown percentage points."""

    paper_days: int
    regime_match: bool
    replay_fill_rate: float
    paper_fill_rate: float
    replay_markout_30s: float
    paper_markout_30s: float
    replay_expectancy: float
    paper_expectancy: float
    critical_feed_incidents: int
    accounting_incidents: int
    max_drawdown_pct: float
    risk_limit_breaches: int


def evaluate_gate_b(e: GateBEvidence) -> GateResult:
    def reconciles(reference: float, actual: float, floor: float) -> bool:
        if not _finite(reference, actual):
            return False
        diff, tolerance = abs(actual - reference), max(floor, 0.3 * abs(reference))
        return diff <= tolerance or math.isclose(diff, tolerance, rel_tol=1e-14)

    checks = {
        "min_21_days": type(e.paper_days) is int and e.paper_days >= 21,
        "regime_match": e.regime_match is True,
        "fill_rate": reconciles(e.replay_fill_rate, e.paper_fill_rate, 0.001)
        and 0 <= e.paper_fill_rate <= 1
        and 0 <= e.replay_fill_rate <= 1,
        "markout_30s": reconciles(e.replay_markout_30s, e.paper_markout_30s, 0.0001),
        "expectancy": reconciles(e.replay_expectancy, e.paper_expectancy, 0.0001),
        "no_critical_feed_incidents": e.critical_feed_incidents == 0,
        "no_accounting_incidents": e.accounting_incidents == 0,
        "drawdown": _finite(e.max_drawdown_pct) and 0 <= e.max_drawdown_pct < 15,
        "no_risk_limit_breaches": e.risk_limit_breaches == 0,
    }
    return GateResult("PASS" if all(checks.values()) else "FAIL", checks)
