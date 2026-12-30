# touch-maker

Compare joining the best bid and ask with the inventory maker. Measure opposing trades reaching our queue, partial fills, adverse price moves, and independent round trips after costs.

## 2026-12-30T01:41:48Z — proposed paper pilot in #131

Experiment/test outcome: The synthetic US feed test filled two contracts after 32.5 sold against 30.5 ahead. Quote changes alone produced no fill. Live evidence pending.

## 2026-12-30T08:39:42Z — reviewer run at main b632146db721ecc70be3e5363c1b257d94fc6b12

Session/as-of: started_ms=1798602443471; as_of_ms=1798619982755; source=paper; fresh_markets=6/32. Cumulative paper results from $1,000 simulated capital: 224 completed episodes, 4,710 fills, net P&L -$20.165418, fees $0, max drawdown 4.7222%. Diagnostics: ready=0, eligible=24,482, resting=24, ahead=186,962.88, selected trades=42,693.

Hypothesis and five checks: (1) The possible edge would be paid by impatient takers crossing touched quotes; persistence and capacity are unknown and constrained by queue position, with no ready quotes. (2) The required one-at-a-time ±10% signal-parameter check is not identified by this feed; param_minus/param_plus windows are short/sparse or nonpositive, so sensitivity is unknown. (3) Higher costs, slower execution, conservative fills, and expiry are not survived by the observed negative paper result; the maker scenarios are not evidence of robustness. (4) Leakage risks include selecting markets from the same trade stream, unresolved inventory marks, duplicated fills, and future information in close labels; no independent holdout is verified. (5) Reject if a disjoint holdout fails net of costs, either perturbation is nonpositive/inconclusive, or the predeclared independent-event and completed-episode minimum is not reached by the deadline.

Backtests reviewed: six paper windows, 2026-12-30T02:23:09Z–03:32:59Z, scenarios base/slow/probabilistic/optimistic/param_minus/param_plus; audits include short_or_unknown_window, sparse_closes, nonpositive and slow_reversal. Ticket benchmark reviewed only as an external limitation: 2026-12-29T20:00:57Z–2026-12-30T00:06:40Z, 38 usable books, 0 confirmed frames, inconclusive audits; no ticket code or journal was edited.

Experiment/test outcome: No strategy change. Evidence is diagnostic only: no edge claim and no PR. Next test is a frozen, chronological, disjoint holdout with queue-aware fills and independent round trips after fees. Data: public paper feed and pinned repository revision; small, correlated windows and warmup prevent inference. PR/SHA: none.
## 2026-12-30T20:35:10Z — reviewer run at main b0f43a88177fbcf11578fabc644aef0d0276304c

Strategy-specific hypothesis: join the touched bid and ask to capture spread from impatient liquidity demand. The expected advantage is queue-aware passive execution. The failure mode is adverse selection when a fill arrives just before repricing, amplified by queue position.

Current result: 13 completed episodes, 385 fills, 12,565 submitted orders, net P&L +$0.8026, fees $0, max drawdown 0.9071%. Diagnostics show ready=0, eligible=1,687, resting=28, ahead=179,822.06 and canceled=12,288.

Five checks. (1) Impatient takers would pay the spread, but persistence and capacity are unknown. Queue ahead and zero ready quotes constrain capacity. (2) The ±10% perturbations are not reliable because the relevant windows are short, sparse or audited for reversals. (3) Conservative fills, higher costs, slower execution and expiry are not shown to preserve the small positive live total. (4) Leakage risks include close-label timing, market selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after one unseen holdout is nonpositive after costs, perturbations fail, or the independent-event and episode minimum is missed by the deadline.

Experiment/test outcome: Retain as an exploratory paper strategy with no code change. The positive session snapshot is too small to support an edge claim. Next test measures opposing-trade queue clearing and post-fill markout in a frozen holdout.
Session boundary: started_ms=1798653547667 (2026-12-30T17:59:07Z); as_of_ms=1798662910598; source=paper; fresh_markets=8/32. This is a new session, so cumulative totals are not compared with the prior session. Paper capital is $1,000 per strategy. The feed reports completed_episodes, not a separate completed-round-trip field.

Backtests reviewed: six overlapping paper windows from 2026-12-30T02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. Their audit flags include short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter reversals and inspect_profit. They are exploratory and are not combined. Tickets benchmark reviewed separately from 2026-12-29T20:00:57Z through 2026-12-30T12:00:58Z with 37 usable books, 0 confirmed frames and inconclusive stress checks. No ticket files were edited.

Public listing discovery returned 30 unique open, active, non-closed, non-archived IDs across offsets 0, 10 and 20, ordered by creation time. Sampled creation metadata runs from 2026-12-30T20:35:23Z to 20:31:53Z. Interesting candidates were newly created EPL goal thresholds and college-basketball spread thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research lead: a public queue-position write-up argues that queue share and adverse selection can dominate apparent maker quality, while an academic market-making study frames quoting as a tradeoff between queue clearing and adverse selection. These are external leads, not evidence for this system. See https://leolabs.me/blog/pm-maker-queue-position/en/ and https://dash.harvard.edu/entities/publication/8600d0df-2b18-41ac-b75c-5fc15c2495fa.

Validation plan: freeze revision b0f43a88177fbcf11578fabc644aef0d0276304c, inputs, comparator and rejection rule. Use chronological train, validation and one unseen holdout split by underlying event, with an embargo covering the position lifecycle. Use queue-aware conservative fills, higher-cost and slower-latency scenarios. Reject if the unseen holdout is nonpositive after costs, either one-at-a-time ±10% signal perturbation is inconclusive or negative, or the predeclared independent-event and completed-episode minimum is not reached by the deadline. Historical windows were already visible and cannot be blinded, so all conclusions remain exploratory.

Data limitations: public aggregate feeds do not expose separate round trips, sales, expiries or unresolved-inventory fields for every strategy. Correlated contracts, warmup, short windows, missing queue depth in external sources and audit flags prevent an edge claim.
Pending question: does the small positive result survive queue-aware fills and adverse-selection markouts? Decision: no PR, no merge. PR/SHA: none.