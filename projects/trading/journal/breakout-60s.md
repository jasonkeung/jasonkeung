# breakout-60s

Test whether a one-minute price breakout with elevated volume generates enough continuation to survive spread and taker fees. Compare closed episodes with the hourly control on identical markets and windows.

## 2026-12-30T01:41:48Z — proposed paper pilot in #131

Experiment/test outcome: A synthetic price and volume breakout triggered a fee-bearing fill before the hourly control entered. Live evidence pending.

## 2026-12-30T20:35:10Z — reviewer run at main b0f43a88177fbcf11578fabc644aef0d0276304c

Strategy-specific hypothesis: a one-minute price and volume breakout may continue far enough to pay taker fees. The failure mode is late entry after the move, leaving insufficient continuation.

Current result: 69 completed episodes, 251 fills, 258 submitted orders, net P&L -$8.3898, fees $6.75, max drawdown 0.8390%. Diagnostics show signal=94, baseline=1,868, high=194 and no ready quote.

Five checks. (1) The possible edge would come from slower or mispriced participants, but persistence and capacity are unknown. (2) The ±10% parameter checks are nonpositive or inconclusive in the short audited windows. (3) The live loss after fees does not support higher costs, slower execution, conservative fills or expiry. (4) Leakage risks include future close labels, selection on the same trade stream, duplicate fills, correlated contracts and fee or unit errors. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the independent-event and episode minimum by the deadline.

Experiment/test outcome: Retain as exploratory with no code change. It remains negative and cannot support an edge claim. Next test freezes the signal and compares after-fee continuation against breakout-baseline on disjoint events with explicit latency stress.
Session boundary: started_ms=1798653547667 (2026-12-30T17:59:07Z); as_of_ms=1798662910598; source=paper; fresh_markets=8/32. This is a new session, so cumulative totals are not compared with the prior session. Paper capital is $1,000 per strategy. The feed reports completed_episodes, not a separate completed-round-trip field.

Backtests reviewed: six overlapping paper windows from 2026-12-30T02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. Their audit flags include short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter reversals and inspect_profit. They are exploratory and are not combined. Tickets benchmark reviewed separately from 2026-12-29T20:00:57Z through 2026-12-30T12:00:58Z with 37 usable books, 0 confirmed frames and inconclusive stress checks. No ticket files were edited.

Public listing discovery returned 30 unique open, active, non-closed, non-archived IDs across offsets 0, 10 and 20, ordered by creation time. Sampled creation metadata runs from 2026-12-30T20:35:23Z to 20:31:53Z. Interesting candidates were newly created EPL goal thresholds and college-basketball spread thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research lead: a public queue-position write-up argues that queue share and adverse selection can dominate apparent maker quality, while an academic market-making study frames quoting as a tradeoff between queue clearing and adverse selection. These are external leads, not evidence for this system. See https://leolabs.me/blog/pm-maker-queue-position/en/ and https://dash.harvard.edu/entities/publication/8600d0df-2b18-41ac-b75c-5fc15c2495fa.

Validation plan: freeze revision b0f43a88177fbcf11578fabc644aef0d0276304c, inputs, comparator and rejection rule. Use chronological train, validation and one unseen holdout split by underlying event, with an embargo covering the position lifecycle. Use queue-aware conservative fills, higher-cost and slower-latency scenarios. Reject if the unseen holdout is nonpositive after costs, either one-at-a-time ±10% signal perturbation is inconclusive or negative, or the predeclared independent-event and completed-episode minimum is not reached by the deadline. Historical windows were already visible and cannot be blinded, so all conclusions remain exploratory.

Data limitations: public aggregate feeds do not expose separate round trips, sales, expiries or unresolved-inventory fields for every strategy. Correlated contracts, warmup, short windows, missing queue depth in external sources and audit flags prevent an edge claim.
Pending question: whether any continuation remains after actual execution costs. Decision: no PR, no merge. PR/SHA: none.