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
## 2026-12-31T08:35:37Z — reviewer run at main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc

Strategy-specific hypothesis: a one-minute price and volume breakout may continue far enough to pay taker fees. The failure mode is late entry after the move, leaving insufficient continuation.

Current result: 171 completed episodes, 379 fills, 423 submitted orders, net P&L -$19.688, fees $20.42, max drawdown 1.9688%. Diagnostics show signal=325, baseline=29,849 and high=1,016.

Five checks. (1) The possible edge would come from slower or mispriced participants, but persistence and capacity are unknown. (2) Current-session ±10% evidence is unavailable, while older audited windows are nonpositive or inconclusive. (3) The live loss after fees does not support higher costs, slower execution, conservative fills or expiry. (4) Leakage risks include future close labels, selection on the same trade stream, duplicate fills, correlated contracts and fee or unit errors. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the independent-event and episode minimum by deadline.

Experiment/test outcome: Retain as exploratory with no code change. Next test freezes the signal and compares after-fee continuation against breakout-baseline on disjoint events with explicit latency stress.
Session/as-of: started_ms=1798693179957 (2026-12-31T04:59:39Z); as_of_ms=1798706137490; source=paper; fresh_markets=7/32. This is a new session and cumulative totals are not compared with the prior session. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping paper windows from 2026-12-30T02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. These windows predate the current session and carry short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. They remain exploratory and were not combined with current-session results. Ticket benchmark reviewed from 2026-12-29T20:00:57Z through 2026-12-31T00:06:25Z with 32 usable books, 0 confirmed frames and inconclusive stress audits. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2026-12-31T08:34:29Z to 08:21:13Z. Examples included a Japan baseball market, an NHL goals threshold and NBA player-stat thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: Polymarket’s public market-making guidance emphasizes inventory skew, canceling stale quotes, expiring quotes before catalysts and real-time updates. A Stanford working paper finds one-sided order flow can predict maker losses in prediction markets. These are external context, not system evidence. Sources: https://docs.polymarket.com/trading/market-making and https://law.stanford.edu/publications/adverse-selection-in-prediction-markets-evidence-from-kalshi/.

Validation plan: freeze revision 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc, inputs, comparator and rejection rule. Use the next complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, stale backtest windows and audit flags prevent an edge claim.
Pending question: whether any continuation remains after actual execution costs. Decision: no PR, no merge. PR/SHA: none.
## 2026-12-31T20:39:54Z — reviewer run at main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc

Strategy-specific hypothesis: a one-minute price and volume breakout may continue far enough to pay taker fees. The failure mode is late entry after the move, leaving insufficient continuation.

Current result: 250 completed episodes, 737 fills, 789 submitted orders, net P&L -$30.3005, fees $27.67, max drawdown 3.0301%. Delta since the prior observation: -$10.6125 and +79 episodes. Diagnostics show signal=441, baseline=32,217 and high=1,234.

Five checks. (1) The possible edge would come from slower or mispriced participants, but persistence and capacity are unknown. (2) Current-session ±10% evidence is unavailable, while older audited windows are nonpositive or inconclusive. (3) The live loss after fees does not support higher costs, slower execution, conservative fills or expiry. (4) Leakage risks include future close labels, selection on the same trade stream, duplicate fills, correlated contracts and fee or unit errors. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the independent-event and episode minimum by deadline.

Experiment/test outcome: Retain as exploratory with no code change. The cumulative loss worsened despite more episodes. Next test freezes the signal and compares after-fee continuation against breakout-baseline on disjoint events with explicit latency stress.
Session/as-of: started_ms=1798693179957 (2026-12-31T04:59:39Z); as_of_ms=1798749594581; source=paper; fresh_markets=8/32. This is the same session as the prior observation, so valid cumulative deltas are included below. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping windows from 2026-12-30T02:23:09Z through 03:32:59Z with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They predate the current session and retain short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. Ticket timing was reviewed separately from 2026-12-29T20:00:57Z through 2026-12-31T12:05:12Z. The ticket feed now reports 0 usable books, with an open_inventory flag in ticket-clock. This is a coverage failure, not evidence of zero opportunity. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2026-12-31T20:40:06Z to 20:31:37Z. Examples included an EBBEC market and NBA Boston-Utah totals. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: official market-making guidance emphasizes two-sided quotes, inventory skew, canceling stale quotes, GTD expiry around catalysts and real-time updates. Recent academic work finds adverse selection and one-sided order flow can predict maker losses. These sources are context only. Sources: https://docs.polymarket.com/trading/market-making and https://law.stanford.edu/publications/adverse-selection-in-prediction-markets-evidence-from-kalshi/.

Validation plan: freeze revision 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc, inputs, comparator and rejection rule. Use a new complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, stale backtest windows, missing ticket coverage and audit flags prevent an edge claim.
Pending question: whether any continuation remains after actual execution costs. Decision: no PR, no merge. PR/SHA: none.
## 2027-01-01T08:40:25Z — reviewer run at main 60d760939241a6779d21063a0127df65c2034341

Strategy-specific hypothesis: a one-minute price and volume breakout may continue far enough to pay taker fees. The failure mode is late entry after the move, leaving insufficient continuation.

Current result: 247 completed episodes, 531 fills, 573 submitted orders, net P&L -$26.53058, fees $27.12, max drawdown 2.6531%. Diagnostics show signal=526, baseline=18,226 and high=1,154.

Five checks. (1) The possible edge would come from slower or mispriced participants, but persistence and capacity are unknown. (2) Current-session ±10% evidence is unavailable, while older audited windows are nonpositive or inconclusive. (3) The live loss after fees does not support higher costs, slower execution, conservative fills or expiry. (4) Leakage risks include future close labels, selection on the same trade stream, duplicate fills, correlated contracts and fee or unit errors. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the independent-event and episode minimum by deadline.

Experiment/test outcome: Retain as exploratory with no code change. The loss remains substantial after fees. Next test freezes the signal and compares after-fee continuation against breakout-baseline on disjoint events with explicit latency stress.
Session/as-of: started_ms=1798759567097 (2026-12-31T23:26:07Z); as_of_ms=1798792825345; source=paper; fresh_markets=4/32. This is a new session relative to the prior review, so cumulative totals are not compared across sessions. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping windows from 2026-12-30T02:23:09Z through 03:32:59Z with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They predate the current session and retain short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. Ticket timing was reviewed separately through 2027-01-01T00:09:33Z. The ticket feed reports 0 usable books, so its current benchmark cannot support claims. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2027-01-01T08:40:26Z to 08:36:09Z. Examples included NHL Florida–Nashville player-stat thresholds and NBA Orlando–Detroit player-stat thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: official market-making guidance emphasizes inventory skew, canceling stale quotes, GTD expiry around catalysts and real-time updates. Academic work identifies adverse selection and thin-book execution as central risks. These sources are context only. Sources: https://docs.polymarket.com/trading/market-making and https://papers.ssrn.com/sol3/Delivery.cfm/6615739.pdf?abstractid=6615739&mirid=1.

Validation plan: freeze revision 60d760939241a6779d21063a0127df65c2034341, inputs, comparator and rejection rule. Use a complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, only 4 fresh markets, stale backtest windows, missing ticket coverage and audit flags prevent an edge claim.
Pending question: whether any continuation remains after actual execution costs. Decision: no PR, no merge. PR/SHA: none.
## 2027-01-01 paper review — breakout-60s


Review date: 2027-01-01 UTC
Pinned main SHA: 60d760939241a6779d21063a0127df65c2034341
Source/session: current.json, source=paper, started_ms=1798759567097 (2026-12-31T23:26:07.097Z), as_of_ms=1798835861715 (2027-01-01T20:37:41.715Z), fresh_markets=1, market_count=32. This is the same paper session as the prior observation; each strategy starts with $1,000 simulated capital. The feed reports completed_episodes; it does not expose a separate completed-round-trip count.

Backtests reviewed: six current.json windows, all from 2026-12-30 02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They are stale relative to this session and carry short/sparse/nonpositive, cost-sensitive, slow-reversal and/or inconclusive audit flags; no backtest result is treated as validation. tickets.json was also reviewed: source=crowdvolt-paper, as_of_ms=1798835508452, one window from 2026-12-29 20:00:57.968Z to 2027-01-01 12:00:58.187Z, zero usable_books, and sparse/open-inventory/nonpositive plus stress-test inconclusive flags. This is an offline benchmark only; no ticket paths were edited.

Public listing discovery: offsets 0, 10 and 20 returned 30 unique IDs, no repeated page, nonincreasing creation timestamps, and open/active/non-closed/non-archived statuses. Observed creation metadata ranged 2027-01-01T20:35:49Z–20:37:40Z, including 4103496 (astatc-setkameua-tuzole-melval-2027-01-01-sw4), 4103492 (astatc-nba-bos-uta-2027-01-01-pts-brisen-gte5), and 4103485 (tsc-cbb-wvir-kan-2027-01-02-tt-kan-fg-75pt5). Coverage is partial; creation time is not trading-start time.

Research context: official Polymarket market-making guidance emphasizes inventory-aware quote skew, cancel/replace of stale quotes, GTD expiry, and real-time book/order updates. This supports testing latency, stale-quote and inventory stress; it is not evidence of alpha.

Current metrics: net P&L -$26.53058, fees $27.12, completed episodes 247, fills 531, max drawdown 2.6531%, orders 573, fill rate 90.4014%; diagnostics signal=526, baseline=18,229, high=1,154. No valid current P&L or fill delta from the prior observation.

Hypothesis and decision: short breakout continuation may capture genuine repricing, but the negative net result after fees and stale/sparse/nonpositive audits does not support an edge. Retain as a baseline comparator only; no change or PR.

Five pre-proposal questions:
1. Edge supplier/persistence/capacity: delayed reaction by other participants could supply continuation; persistence and capacity are unknown and likely event-dependent.
2. ±10% key-parameter perturbation: stale backtests do not establish robustness; current answer is unknown.
3. Costs/latency/fills/expiry: fees are material and slower execution/conservative fills may worsen entry; expiry handling is not independently validated.
4. Leakage/selection: event selection, lookahead around breakouts and duplicated fills must be ruled out before attribution.
5. Rejection rule: reject if the next frozen unseen holdout is nonpositive after fees and latency, or if ±10% perturbations are unstable by deadline.

Experiment/test outcome: No code/test change. Next test freezes signal/comparator and uses disjoint chronological cohorts plus cost, latency, conservative-fill and expiry sensitivity. Decision: control only/no activation. PR: none; SHA: 60d760939241a6779d21063a0127df65c2034341.
## 2027-01-02 paper review — breakout-60s


Review date: 2027-01-02 UTC
Pinned main SHA: 3326589053f0505b9b505304a8f6e7bbd2119a63
Pinned REVIEWER.md blob SHA: 132af3f6cad7c072a306d56092f977778915453c; reviewer markers were present exactly once each and the file was complete.
Source/session: current.json, source=paper, started_ms=1798866679757 (2027-01-02T05:11:19.757Z), as_of_ms=1798879236451 (2027-01-02T08:40:36.451Z), fresh_markets=12, market_count=32. The snapshot was within the two-minute freshness requirement. This is a new paper session; each strategy starts with $1,000 simulated capital. The feed reports completed_episodes, not a separate completed-round-trip field.

Backtests reviewed: six current.json windows from 2027-01-02T05:03:09Z through 05:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. Audits included short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter reversals, inspect_profit and inconclusive flags. These windows are too short and correlated to validate an edge. tickets.json was reviewed separately: source=crowdvolt-paper, as_of_ms=1798878915999, one window from 2027-01-01T23:20:57.968Z through 2027-01-02T23:22:08.076Z, zero usable books, and sparse_closes/open_inventory/nonpositive plus stress-test inconclusive flags. No ticket paths were edited.

Listing discovery limitation: offsets 0, 10 and 20 each returned 10 records, but the combined sample had only 19 unique IDs, timestamps were not nonincreasing across pages, and the endpoint returned status values such as MARKET_STATUS_OPEN rather than the requested literal open value. I therefore treat the listing sample as invalid/partial and make no supported claim about new listings.

Research context: public research identifies adverse selection and one-sided flow as maker-loss risks in prediction markets, and latency as a risk to market-making profitability. This supports stress testing only; it is not evidence of alpha.

Current metrics: net P&L -$27.0580, fees $15.77, completed episodes 125, fills 321, max drawdown 2.7058%, orders 337, fill rate 93.4718%; diagnostics signal=218, baseline=12,415, high=548. The result remains negative after fees.

Five questions:
1. Edge supplier/persistence/capacity: delayed reaction to directional repricing may supply continuation; persistence and capacity are unknown.
2. ±10% parameter robustness: current historical parameter scenarios are short and not independent; no robustness claim.
3. Costs/latency/fills/expiry: fees are material, and slower execution or conservative fills can worsen entry; expiry is unresolved.
4. Leakage/selection: breakout timing, event selection and duplicated fills could leak outcomes or overstate performance.
5. Rejection rule: reject if the frozen unseen holdout remains nonpositive after fees and latency, perturbations are unstable, or the independent-event minimum is unmet.

Experiment/test outcome: No code or test change. Retain as a baseline comparator only. Decision: no activation or PR.