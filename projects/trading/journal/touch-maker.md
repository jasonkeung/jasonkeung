# touch-maker

Compare joining the best bid and ask with the inventory maker. Measure opposing trades reaching our queue, partial fills, adverse price moves, and independent round trips after costs.

## 2026-12-30T01:41:48Z — proposed paper pilot in #131

Experiment/test outcome: The synthetic US feed test filled two contracts after 32.5 sold against 30.5 ahead. Quote changes alone produced no fill. Live evidence pending.

## 2026-12-30T08:39:42Z — reviewer run at main b632146db721ecc70be3e5363c1b257d94fc6b12

Session/as-of: started_ms=1798602443471; as_of_ms=1798619982755; source=paper; fresh_markets=6/32. Cumulative paper results from $1,000 simulated capital: 224 completed episodes, 4,710 fills, net P&L -$20.165418, fees $0, max drawdown 4.7222%. Diagnostics: ready=0, eligible=24,482, resting=24, ahead=186,962.88, selected trades=42,693.

Hypothesis and five checks: (1) The possible edge would be paid by impatient takers crossing touched quotes; persistence and capacity are unknown and constrained by queue position, with no ready quotes. (2) The required one-at-a-time ±10% signal-parameter check is not identified by this feed; param_minus/param_plus windows are short/sparse or nonpositive, so sensitivity is unknown. (3) Higher costs, slower execution, conservative fills, and expiry are not survived by the observed negative paper result; the maker scenarios are not evidence of robustness. (4) Leakage risks include selecting markets from the same trade stream, unresolved inventory marks, duplicated fills, and future information in close labels; no independent holdout is verified. (5) Reject if a disjoint holdout fails net of costs, either perturbation is nonpositive/inconclusive, or the predeclared independent-event and completed-episode minimum is not reached by the deadline.

Backtests reviewed: six paper windows, 2026-12-30T02:23:09Z–03:32:59Z, scenarios base/slow/probabilistic/optimistic/param_minus/param_plus; audits include short_or_unknown_window, sparse_closes, nonpositive and slow_reversal. Ticket benchmark reviewed only as an external limitation: 2026-12-29T20:00:57Z–2026-12-30T00:06:40Z, 38 usable books, 0 confirmed frames, inconclusive audits; no ticket code or journal was edited.

Experiment/test outcome: No strategy change. Evidence is diagnostic only: no edge claim and no PR. Next test is a frozen, chronological, disjoint holdout with queue-aware fills and independent round trips after fees. Data: public paper feed and pinned repository revision; small, correlated windows and warmup prevent inference. PR/SHA: none.