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
## 2026-12-31T08:35:37Z — reviewer run at main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc

Strategy-specific hypothesis: join touched bid and ask quotes to capture spread from impatient liquidity demand. The expected advantage is passive execution. The failure mode is adverse selection when a fill precedes repricing, especially with queue ahead.

Current result: 120 completed episodes, 2,570 fills, 18,866 submitted orders, net P&L -$38.466536, fees $0, max drawdown 4.1431%. Diagnostics show ready=0, eligible=15,430, resting=29, ahead=94,122.27 and canceled=16,748.

Five checks. (1) Takers would pay the spread, but persistence and capacity are unknown, and zero ready quotes constrain capacity. (2) The ±10% perturbation evidence is unavailable for the current session, while older windows are audited and stale. (3) The live loss does not show survival under conservative fills, higher costs, slower execution or expiry. (4) Leakage risks include close-label timing, selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the predeclared independent-event and episode minimum by the deadline.

Experiment/test outcome: Retain as exploratory with no code change. Next test measures opposing-trade queue clearing and post-fill markout in the frozen holdout.
Session/as-of: started_ms=1798693179957 (2026-12-31T04:59:39Z); as_of_ms=1798706137490; source=paper; fresh_markets=7/32. This is a new session and cumulative totals are not compared with the prior session. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping paper windows from 2026-12-30T02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. These windows predate the current session and carry short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. They remain exploratory and were not combined with current-session results. Ticket benchmark reviewed from 2026-12-29T20:00:57Z through 2026-12-31T00:06:25Z with 32 usable books, 0 confirmed frames and inconclusive stress audits. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2026-12-31T08:34:29Z to 08:21:13Z. Examples included a Japan baseball market, an NHL goals threshold and NBA player-stat thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: Polymarket’s public market-making guidance emphasizes inventory skew, canceling stale quotes, expiring quotes before catalysts and real-time updates. A Stanford working paper finds one-sided order flow can predict maker losses in prediction markets. These are external context, not system evidence. Sources: https://docs.polymarket.com/trading/market-making and https://law.stanford.edu/publications/adverse-selection-in-prediction-markets-evidence-from-kalshi/.

Validation plan: freeze revision 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc, inputs, comparator and rejection rule. Use the next complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, stale backtest windows and audit flags prevent an edge claim.
Pending question: whether queue-aware fill selection can distinguish genuine spread capture from adverse selection. Decision: no PR, no merge. PR/SHA: none.
## 2026-12-31T20:39:54Z — reviewer run at main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc

Strategy-specific hypothesis: join touched bid and ask quotes to capture spread from impatient liquidity demand. The expected advantage is passive execution. The failure mode is adverse selection when a fill precedes repricing, especially with queue ahead.

Current result: 140 completed episodes, 3,056 fills, 49,211 submitted orders, net P&L -$53.777186, fees $0, max drawdown 5.7763%. Delta since the prior observation: -$15.310650 and +20 episodes. Diagnostics show ready=0, eligible=18,205, resting=26, ahead=131,995.97 and canceled=46,810.

Five checks. (1) Takers would pay the spread, but persistence and capacity are unknown, and zero ready quotes constrain capacity. (2) Current-session ±10% perturbation evidence is unavailable and the audited historical windows are insufficient. (3) The loss does not show survival under conservative fills, higher costs, slower execution or expiry. (4) Leakage risks include close-label timing, selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the independent-event and episode minimum by the deadline.

Experiment/test outcome: Retain as exploratory with no code change. The cumulative loss worsened materially during the same session. Next test measures opposing-trade queue clearing and post-fill markout in a fresh holdout.
Session/as-of: started_ms=1798693179957 (2026-12-31T04:59:39Z); as_of_ms=1798749594581; source=paper; fresh_markets=8/32. This is the same session as the prior observation, so valid cumulative deltas are included below. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping windows from 2026-12-30T02:23:09Z through 03:32:59Z with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They predate the current session and retain short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. Ticket timing was reviewed separately from 2026-12-29T20:00:57Z through 2026-12-31T12:05:12Z. The ticket feed now reports 0 usable books, with an open_inventory flag in ticket-clock. This is a coverage failure, not evidence of zero opportunity. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2026-12-31T20:40:06Z to 20:31:37Z. Examples included an EBBEC market and NBA Boston-Utah totals. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: official market-making guidance emphasizes two-sided quotes, inventory skew, canceling stale quotes, GTD expiry around catalysts and real-time updates. Recent academic work finds adverse selection and one-sided order flow can predict maker losses. These sources are context only. Sources: https://docs.polymarket.com/trading/market-making and https://law.stanford.edu/publications/adverse-selection-in-prediction-markets-evidence-from-kalshi/.

Validation plan: freeze revision 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc, inputs, comparator and rejection rule. Use a new complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, stale backtest windows, missing ticket coverage and audit flags prevent an edge claim.
Pending question: whether queue-aware fill selection can distinguish genuine spread capture from adverse selection. Decision: no PR, no merge. PR/SHA: none.
## 2027-01-01T08:40:25Z — reviewer run at main 60d760939241a6779d21063a0127df65c2034341

Strategy-specific hypothesis: join touched bid and ask quotes to capture spread from impatient liquidity demand. The expected advantage is passive execution. The failure mode is adverse selection when a fill precedes repricing, especially with queue ahead.

Current result: 166 completed episodes, 2,378 fills, 33,108 submitted orders, net P&L +$13.190225, fees $0, max drawdown 2.7074%. Diagnostics show ready=0, eligible=11,524, resting=24, ahead=122,086 and canceled=31,023.

Five checks. (1) Takers would pay the spread, but persistence and capacity are unknown, and zero ready quotes constrain capacity. (2) Current-session ±10% perturbation evidence is unavailable and historical windows are insufficient. (3) The positive total has not survived a conservative unseen holdout with higher costs, slower execution and expiry. (4) Leakage risks include close-label timing, selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after a failed unseen holdout, failed perturbation, or failure to reach the independent-event and episode minimum by the deadline.

Experiment/test outcome: Retain as exploratory with no code change. This is the strongest current result, but it comes from only 4 fresh markets and no current-session holdout. Next test measures opposing-trade queue clearing and post-fill markout.
Session/as-of: started_ms=1798759567097 (2026-12-31T23:26:07Z); as_of_ms=1798792825345; source=paper; fresh_markets=4/32. This is a new session relative to the prior review, so cumulative totals are not compared across sessions. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping windows from 2026-12-30T02:23:09Z through 03:32:59Z with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They predate the current session and retain short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. Ticket timing was reviewed separately through 2027-01-01T00:09:33Z. The ticket feed reports 0 usable books, so its current benchmark cannot support claims. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2027-01-01T08:40:26Z to 08:36:09Z. Examples included NHL Florida–Nashville player-stat thresholds and NBA Orlando–Detroit player-stat thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: official market-making guidance emphasizes inventory skew, canceling stale quotes, GTD expiry around catalysts and real-time updates. Academic work identifies adverse selection and thin-book execution as central risks. These sources are context only. Sources: https://docs.polymarket.com/trading/market-making and https://papers.ssrn.com/sol3/Delivery.cfm/6615739.pdf?abstractid=6615739&mirid=1.

Validation plan: freeze revision 60d760939241a6779d21063a0127df65c2034341, inputs, comparator and rejection rule. Use a complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, only 4 fresh markets, stale backtest windows, missing ticket coverage and audit flags prevent an edge claim.
Pending question: whether the positive result persists across a broader fresh-market universe. Decision: no PR, no merge. PR/SHA: none.
## 2027-01-01 paper review — touch-maker


Review date: 2027-01-01 UTC
Pinned main SHA: 60d760939241a6779d21063a0127df65c2034341
Source/session: current.json, source=paper, started_ms=1798759567097 (2026-12-31T23:26:07.097Z), as_of_ms=1798835861715 (2027-01-01T20:37:41.715Z), fresh_markets=1, market_count=32. This is the same paper session as the prior observation; each strategy starts with $1,000 simulated capital. The feed reports completed_episodes; it does not expose a separate completed-round-trip count.

Backtests reviewed: six current.json windows, all from 2026-12-30 02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They are stale relative to this session and carry short/sparse/nonpositive, cost-sensitive, slow-reversal and/or inconclusive audit flags; no backtest result is treated as validation. tickets.json was also reviewed: source=crowdvolt-paper, as_of_ms=1798835508452, one window from 2026-12-29 20:00:57.968Z to 2027-01-01 12:00:58.187Z, zero usable_books, and sparse/open-inventory/nonpositive plus stress-test inconclusive flags. This is an offline benchmark only; no ticket paths were edited.

Public listing discovery: offsets 0, 10 and 20 returned 30 unique IDs, no repeated page, nonincreasing creation timestamps, and open/active/non-closed/non-archived statuses. Observed creation metadata ranged 2027-01-01T20:35:49Z–20:37:40Z, including 4103496 (astatc-setkameua-tuzole-melval-2027-01-01-sw4), 4103492 (astatc-nba-bos-uta-2027-01-01-pts-brisen-gte5), and 4103485 (tsc-cbb-wvir-kan-2027-01-02-tt-kan-fg-75pt5). Coverage is partial; creation time is not trading-start time.

Research context: official Polymarket market-making guidance emphasizes inventory-aware quote skew, cancel/replace of stale quotes, GTD expiry, and real-time book/order updates. This supports testing latency, stale-quote and inventory stress; it is not evidence of alpha.

Current metrics: net P&L +$13.294375, fees $0, completed episodes 166, fills 2,382, max drawdown 2.7074%, orders 54,326, fill rate 3.7054%; diagnostics ready=0, eligible=11,561, resting=20, canceled=52,242, ahead volume=64,865.42, front=0, selected trades=18,603, trades=18,849. Since the last observation, P&L increased $0.10415 and fills increased by 4 with no episode increase.

Hypothesis and decision: passive touch participation may earn spread when queue position is favorable, but the likely opposing force is adverse selection after fast repricing. Retain as exploratory only; no strategy change or PR.

Five pre-proposal questions:
1. Edge supplier/persistence/capacity: counterparties crossing stale or mispriced quotes may supply the edge; persistence and capacity are unknown, and the queue/market capacity is bounded by available resting liquidity.
2. ±10% key-parameter perturbation: current feed does not provide an independently valid fresh perturbation result; unknown, so no robustness claim.
3. Costs/latency/fills/expiry: stale-quote, slower-execution and conservative-fill effects are unresolved; higher costs and delayed cancellation could erase the small positive P&L.
4. Leakage/selection: overlapping windows, winner selection, inventory marking, and any post-event fill attribution could leak outcomes; this run does not credit those gains.
5. Rejection rule: reject if the next frozen, disjoint validation plus unseen holdout has nonpositive net P&L after conservative fills/costs, fails either one-at-a-time ±10% perturbation, or has fewer than a predeclared minimum of independent events by the deadline.

Experiment/test outcome: No code/test change. Next test is a fresh at-least-24-hour paper session with frozen revision and inputs, chronological train/validation/holdout cohorts, lifecycle embargo, conservative fills, slower latency, higher costs and quote expiry. Keep all cohorts event-disjoint; do not tune on holdout. Pending questions are fill attribution, adverse selection and sensitivity. Decision remains exploratory/no activation. PR: none; SHA: 60d760939241a6779d21063a0127df65c2034341.
## 2027-01-02 paper review — touch-maker


Review date: 2027-01-02 UTC
Pinned main SHA: 3326589053f0505b9b505304a8f6e7bbd2119a63
Pinned REVIEWER.md blob SHA: 132af3f6cad7c072a306d56092f977778915453c; reviewer markers were present exactly once each and the file was complete.
Source/session: current.json, source=paper, started_ms=1798866679757 (2027-01-02T05:11:19.757Z), as_of_ms=1798879236451 (2027-01-02T08:40:36.451Z), fresh_markets=12, market_count=32. The snapshot was within the two-minute freshness requirement. This is a new paper session; each strategy starts with $1,000 simulated capital. The feed reports completed_episodes, not a separate completed-round-trip field.

Backtests reviewed: six current.json windows from 2027-01-02T05:03:09Z through 05:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. Audits included short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter reversals, inspect_profit and inconclusive flags. These windows are too short and correlated to validate an edge. tickets.json was reviewed separately: source=crowdvolt-paper, as_of_ms=1798878915999, one window from 2027-01-01T23:20:57.968Z through 2027-01-02T23:22:08.076Z, zero usable books, and sparse_closes/open_inventory/nonpositive plus stress-test inconclusive flags. No ticket paths were edited.

Listing discovery limitation: offsets 0, 10 and 20 each returned 10 records, but the combined sample had only 19 unique IDs, timestamps were not nonincreasing across pages, and the endpoint returned status values such as MARKET_STATUS_OPEN rather than the requested literal open value. I therefore treat the listing sample as invalid/partial and make no supported claim about new listings.

Research context: public research identifies adverse selection and one-sided flow as maker-loss risks in prediction markets, and latency as a risk to market-making profitability. This supports stress testing only; it is not evidence of alpha.

Current metrics: net P&L -$28.6743, fees $0, completed episodes 67, fills 1,528, max drawdown 3.3320%, orders 13,294, fill rate 9.0492%; diagnostics ready=0, eligible=7,862, resting=30, canceled=12,138, ahead=34,223.89, front=0. The new session is negative and has limited episode count.

Five questions:
1. Edge supplier/persistence/capacity: stale or mispriced counterparties could supply spread, but persistence is unknown and capacity is bounded by queue depth and available liquidity.
2. ±10% parameter robustness: current fresh feed has no independent perturbation result; unknown.
3. Costs/latency/fills/expiry: adverse selection, slower cancellation and conservative fills could worsen the negative result; expiry remains untested.
4. Leakage/selection: short windows, correlated contracts, inventory marks and post-outcome attribution could leak information.
5. Rejection rule: reject after a frozen validation/holdout if net P&L is nonpositive after costs and latency, perturbations are unstable, or the predeclared independent-event minimum is unmet.

Experiment/test outcome: No code or test change. Next test is a fresh at-least-24-hour session with frozen revision and inputs, disjoint chronological cohorts, lifecycle embargo, conservative fills, higher costs, slower latency, expiry and ±10% perturbations. Decision: exploratory/no activation. PR: none; SHA: 3326589053f0505b9b505304a8f6e7bbd2119a63.