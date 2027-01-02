# adaptive-30s

Adjust maker width using a 30-second absolute move forecast. Compare against inventory-mm.

## 2026-12-29T08:47:09.352000+00:00 — initial observation

Active since session 1798533806961 on build 71706c3. Fresh books 6/12.

```json
{"completed_episodes": 0, "fees_paid_usd": 0.0, "fill_count": 0, "fill_rate": 0.0, "final_equity_usd": 1000.0, "halted": false, "max_drawdown_pct": 0.0, "net_pnl_usd": 0.0, "rebates_earned_usd": 0.0, "return_on_capital_pct": 0.0, "strategy_id": "adaptive-30s", "total_submitted_orders": 168, "training_samples": 2, "win_rate": null}
```

Keep collecting. Check feed continuity, warmup and independent fill opportunities before evaluating. This observation predates durable fill logging.

## 2026-12-29T09:07:17.678Z — scheduled review

Session/as-of: started_ms=1798534600592; as_of_ms=1798535237678; elapsed since prior journal session start was about 23m 14s, but the session identifier changed, so deltas are descriptive only and are not interval-performance estimates. Reviewer instructions were pinned to main commit c6bde9e4851b0f348109ece06bd3516cc0fc63aa.

Cumulative metrics at as_of_ms (source=paper, fresh_markets=3/12):
- total_submitted_orders: 374 (delta +206 versus prior journal snapshot, descriptive only)
- fill_count: 0; completed_episodes: 0; training_samples: 16 (delta +14)
- final_equity_usd: 1000.0; net_pnl_usd: 0.0; fees_paid_usd: 0.0; rebates_earned_usd: 0.0; max_drawdown_pct: 0.0; fill_rate: 0.0

Hypothesis: short-horizon move forecasts may improve maker width versus inventory-mm. Evidence remains unresolved: training samples increased, but there are no fills, completed episodes, or realized markouts.

Evidence and links: https://jasonkeung.com/trading/current.json; reviewer: https://github.com/jasonkeung/jasonkeung/blob/c6bde9e4851b0f348109ece06bd3516cc0fc63aa/projects/trading/REVIEWER.md; roster: https://github.com/jasonkeung/jasonkeung/blob/c6bde9e4851b0f348109ece06bd3516cc0fc63aa/projects/trading/engine/src/roster.json; Polymarket US public API: https://gateway.polymarket.us/v1/markets; Polymarket US data docs: https://docs.polymarket.us/data-guide/overview; Polymarket Institute data guide: https://institute.polymarket.com/data; research lead: https://arxiv.org/abs/2610.26789.

Data license/limitations: public API/web pages and public paper feed only; no signup, paid tool, private data, or downloaded research file. The US endpoint returned resolved 2025 records despite active/order parameters, so no new-US-market claim was made. The international Polymarket “new” page is a separate venue and was not used as US evidence. Public X search was sparse/inaccessible for a verifiable last-24-hour strategy lead; no post was treated as evidence.

Experiment/test outcome: no code or roster experiment. No deterministic test was added or run. Zero fills and zero completed episodes leave all strategies in warmup; no retirement, activation, or merge decision is justified.

Pending questions: feed continuity and why the US listing endpoint returns stale/resolved records; when independent fills and completed round trips begin; whether market-level data and valid listing timestamps become available.

Next actions: keep the four existing strategies unchanged; re-check feed freshness, fill logging, and independent observations before proposing any bounded hypothesis.

Decision: no strategy change, no reviewer-method change, no PR, no merge. PR: none. Main SHA: c6bde9e4851b0f348109ece06bd3516cc0fc63aa.

## 2026-12-29T12:34:40.828Z — scheduled review

Session/as-of: started_ms=1798534600592; as_of_ms=1798547676616; dashboard fetched 2026-12-29T12:34:40.828Z. The session identifier matches the prior journal snapshot, so elapsed-time deltas are descriptive interval changes over about 3h 27m 19s; they are not performance estimates beyond the observed cumulative fields. Reviewer instructions were pinned to main commit c6bde9e4851b0f348109ece06bd3516cc0fc63aa.

Cumulative metrics at as_of_ms (source=paper, fresh_markets=7/12):
- total_submitted_orders: 7160 (delta 6786 versus prior journal snapshot)
- fill_count: 0; completed_episodes/round trips: 0 (delta 0); training_samples: 367 (delta 351)
- final_equity_usd: 1000.0; net_pnl_usd: 0.00; fees_paid_usd: 0.00; rebates_earned_usd: 0.00; max_drawdown_pct: 0; fill_rate: 0.0

Hypothesis: A short-horizon move forecast may improve maker width versus inventory-mm, but there are still no fills or realized markouts.

Evidence and links: https://jasonkeung.com/trading/current.json; reviewer at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/c6bde9e4851b0f348109ece06bd3516cc0fc63aa/projects/trading/REVIEWER.md; roster at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/c6bde9e4851b0f348109ece06bd3516cc0fc63aa/projects/trading/engine/src/roster.json; Polymarket US data guide: https://docs.polymarket.us/data-guide/overview; Polymarket market-making guide: https://docs.polymarket.com/trading/market-making.

Data license/limitations: public paper feed, public GitHub, public Polymarket documentation and public web search only; no signup, paid tool, private data, or downloaded research file. The Polymarket US listings endpoint returned resolved 2025 records despite its active/tradable-style fields, so no new-US-market candidate or listing-time claim was made. Public X search did not yield a verifiable recent strategy lead. Freshness is aggregate (7/12), contracts may be correlated, and maker warmup remains unresolved.

Experiment/test outcome: no strategy code, roster change, reviewer-method change, PR, or merge. The breakout baseline has one completed episode with negative net P&L; the three maker strategies have zero fills and zero completed episodes. These samples are insufficient for retirement, activation, or alpha inference.

Pending questions: whether feed continuity and durable fill/markout logging remain stable; when each maker has independent fills; whether listing metadata exposes trustworthy creation timestamps; whether the breakout result persists after a larger conservative sample.

Next actions: keep all four strategies unchanged; collect independent fills and completed round trips; compare adaptive-30s and adaptive-2m against inventory-mm under conservative queue assumptions and latency stress before proposing bounded offline code.

Decision: no strategy change, no reviewer-method change, no PR, no merge. PR: none. Main SHA: c6bde9e4851b0f348109ece06bd3516cc0fc63aa.

## 2026-12-29T16:36:09.925Z — scheduled review

Session/as-of: started_ms=1798534600592; as_of_ms=1798562168101; dashboard fetched 2026-12-29T16:36:09.925Z. The session identifier matches the prior journal snapshot, so elapsed-time deltas are descriptive interval changes over about 4h 01m 31s; they are not performance estimates beyond the observed cumulative fields. Reviewer instructions were pinned to main commit c6bde9e4851b0f348109ece06bd3516cc0fc63aa.

Cumulative metrics at as_of_ms (source=paper, fresh_markets=6/12):
- total_submitted_orders: 15549 (delta 8389 versus prior journal snapshot)
- fill_count: 0; completed_episodes/round trips: 0 (delta 0); training_samples: 792 (delta 425)
- final_equity_usd: 1000.0; net_pnl_usd: 0.00; fees_paid_usd: 0.00; rebates_earned_usd: 0.00; max_drawdown_pct: 0; fill_rate: 0.0

Hypothesis: A short-horizon move forecast may improve maker width versus inventory-mm, but 792 training samples have still produced no fills or realized markouts.

Evidence and links: https://jasonkeung.com/trading/current.json; reviewer at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/c6bde9e4851b0f348109ece06bd3516cc0fc63aa/projects/trading/REVIEWER.md; roster at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/c6bde9e4851b0f348109ece06bd3516cc0fc63aa/projects/trading/engine/src/roster.json; Polymarket US data guide: https://docs.polymarket.us/data-guide/overview; Polymarket market-making guide: https://docs.polymarket.com/trading/market-making.

Data license/limitations: public paper feed, public GitHub, public Polymarket documentation and public web search only; no signup, paid tool, private data, or downloaded research file. The Polymarket US listings endpoint returned a sample of resolved 2025 markets with old creation dates despite current-style fields, so no new-US-market candidate or listing-time claim was made. Public X search did not yield a verifiable recent strategy lead. Freshness is aggregate (6/12), contracts may be correlated, and the maker strategies remain fill-starved.

Experiment/test outcome: no strategy code, roster change, reviewer-method change, PR, or merge. The breakout baseline added two completed episodes and 82 fills since the prior snapshot, but cumulative net P&L declined to -$0.2747. The three maker strategies added substantial orders and, for the adaptive makers, training samples, but still have zero fills and zero completed episodes. These samples are insufficient for retirement, activation, or alpha inference.

Pending questions: whether feed continuity and durable fill/markout logging remain stable; when each maker has independent fills; whether the negative breakout result persists after a larger independent sample; whether listing metadata exposes trustworthy creation timestamps.

Next actions: keep all four strategies unchanged; collect independent maker fills and completed round trips; compare adaptive-30s and adaptive-2m against inventory-mm under conservative queue assumptions and latency stress; use a predeclared rejection rule before any bounded code change.

Decision: no strategy change, no reviewer-method change, no PR, no merge. PR: none. Main SHA: c6bde9e4851b0f348109ece06bd3516cc0fc63aa.

## 2026-12-29T20:34:55.887Z — scheduled review

Session/as-of: started_ms=1798574321987; as_of_ms=1798576489822; dashboard fetched 2026-12-29T20:34:55.887Z. The session identifier changed from the prior journal snapshot, so prior cumulative metrics are not comparable and no interval deltas are computed. Reviewer instructions were pinned to main commit 3a878e61468df44560ee82460827af9490829117.

Cumulative metrics at as_of_ms (source=paper, fresh_markets=6/12):
- total_submitted_orders: 1264; fill_count: 0; completed_episodes/round trips: 0; training_samples: 41
- final_equity_usd: 1000.0; net_pnl_usd: 0.00; fees_paid_usd: 0.00; rebates_earned_usd: 0.00; max_drawdown_pct: 0; fill_rate: 0.0

Hypothesis: A short-horizon move forecast may improve maker width versus inventory-mm, but this new session has only 41 training samples and no fills.

Evidence and links: https://jasonkeung.com/trading/current.json; reviewer at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/3a878e61468df44560ee82460827af9490829117/projects/trading/REVIEWER.md; roster at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/3a878e61468df44560ee82460827af9490829117/projects/trading/engine/src/roster.json; listing query: https://gateway.polymarket.us/v1/markets?active=true&closed=false&orderBy=created_at&orderDirection=desc&limit=10&offset=0; Polymarket US data guide: https://docs.polymarket.us/data-guide/overview; Polymarket market-making guide: https://docs.polymarket.com/trading/market-making.

Listing discovery: three pages of 10 records were fetched with offsets 0, 10, and 20. The sampled creation range was 2026-12-29T20:28:44Z through 2026-12-29T20:32:33Z. The records were active, open, and unarchived, and creation times descended within pages. ID 3998951 appeared at the end of offset 0 and the start of offset 10, so coverage is partial and no gap-free claim is made. Three newest sampled candidates were IDs/slugs 3998965/astatc-setkameua-chafed-chuval-2026-12-29-sw4, 3998964/tsc-cbb-ore-ohiost-2026-12-30-158pt5, and 3998958/atc-engnl-hal-car-2027-01-05-car. Listing response data did not include resolution rules, spread, depth, or volume for these records.

Data license/limitations: public paper feed, public GitHub, public Polymarket JSON, public Polymarket documentation and public web search only; no signup, paid tool, private data, or downloaded research file. The paper session reset, fresh coverage is aggregate (6/12), contracts may be correlated, and all strategies are in warmup. Public X search returned no verifiable recent strategy post; no social claim was treated as evidence.

Experiment/test outcome: no strategy code, roster change, reviewer-method change, PR, or merge. The reset invalidates cross-session performance deltas. With zero fills and zero completed episodes in this session, no strategy can be evaluated, retired, or activated.

Pending questions: whether the new session remains continuous; when independent fills and durable markouts appear; whether listing pagination stabilizes without overlap; and whether any candidate has observable spread, depth, volume, and resolution metadata.

Next actions: keep all four strategies unchanged; collect a continuous session with independent fills; re-check listing pagination; compare adaptive-30s and adaptive-2m against inventory-mm under conservative queue assumptions and latency stress before proposing bounded code.

Decision: no strategy change, no reviewer-method change, no PR, no merge. PR: none. Main SHA: 3a878e61468df44560ee82460827af9490829117.

## 2026-12-29T23:44:45.063Z — scheduled review

Session/as-of: session identifier was not exposed by the current paper feed; as_of_ms=1798587885063 (2026-12-29T23:44:45.063Z). Reviewer instructions were pinned to main commit 8c0bc98c8c51b9dd1b80d0087c3f5c1653b0c4d2.

Cumulative metrics at as_of_ms (source=paper, fresh_markets=3/12; feed age was under two minutes when read):
- inventory-mm: 588 submitted orders, 0 fills, 0 completed round trips, 0 training samples, net P&L $0.00, fees $0.00, max drawdown 0%.
- breakout-baseline: 0 submitted orders, 0 fills, 0 completed round trips, 0 training samples, net P&L $0.00, fees $0.00, max drawdown 0%.
- adaptive-30s: 588 submitted orders, 0 fills, 0 completed round trips, 18 training samples, net P&L $0.00, fees $0.00, max drawdown 0%.
- adaptive-2m: 588 submitted orders, 0 fills, 0 completed round trips, 0 training samples, net P&L $0.00, fees $0.00, max drawdown 0%.
The session identifier was unavailable, so no cumulative deltas were computed. The paper feed backtests array was empty; no paper window, scenario, audit flag, completed episode, expiry, inventory, or adverse-case result was available.

Hypothesis: STRATEGY_HYPOTHESIS Evidence remains unresolved because this session has no fills or completed round trips.

Five-question review:
1. Edge supplier, persistence, capacity: unknown. Any edge would have to come from counterparties paying for immediacy or from temporary forecast advantage; no realized fill evidence or capacity estimate exists.
2. ±10% signal perturbation: unknown and not testable from this feed because there are no realized trades or backtests.
3. Higher costs, slower execution, conservative fills, expiry: unknown; no paper backtest scenarios or resolved inventory are present. Treat the hypothesis as unvalidated.
4. Future-information leakage/selection: potential risk from aggregate market snapshots and winner selection; no event-level, point-in-time, or disjoint holdout evidence was available.
5. Rejection rule: reject this hypothesis for activation or scaling if, by a future continuous session with at least 30 independent completed round trips and a predeclared ±10% parameter/stress suite, net P&L is non-positive after fees in either the base or conservative-fill scenario, or if the audit flags remain inconclusive. Deadline: next 7 daily reviews; until then this remains exploratory.

Evidence and links: https://jasonkeung.com/trading/current.json; reviewer at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/8c0bc98c8c51b9dd1b80d0087c3f5c1653b0c4d2/projects/trading/REVIEWER.md; roster at pinned main SHA: https://github.com/jasonkeung/jasonkeung/blob/8c0bc98c8c51b9dd1b80d0087c3f5c1653b0c4d2/projects/trading/engine/src/roster.json; listing query: https://gateway.polymarket.us/v1/markets?active=true&closed=false&orderBy=created_at&orderDirection=desc&limit=10&offset=0; Polymarket market-making documentation: https://docs.polymarket.com/trading/market-making; Polymarket orderbook documentation: https://docs.polymarket.com/concepts/prices-orderbook; public research on prediction-market adverse selection: https://papers.ssrn.com/sol3/Delivery.cfm/6615739.pdf?abstractid=6615739&mirid=1&type=2.

Listing discovery: offsets 0, 10, and 20 returned 10 records each. IDs differed except ID 4009337 repeated at the offset-10/offset-20 boundary, so pagination is partial and no gap-free claim is made. Observed creation metadata (the API's startDate field) ranged from 2026-12-29T23:42:04Z through 2026-12-29T23:42:21Z, descending across pages with a boundary tie. All sampled records reported MARKET_STATUS_OPEN, active=true, closed=false, archived=false. Newest sampled candidates were IDs 4009356, 4009355, and 4009354; their descriptions supplied NHL resolution conditions, while spread, depth, and volume were null. These are listing candidates only, not evidence of a tradable edge.

Ticket benchmark: tickets.json was read separately as an offline benchmark. Its only backtest window was start_ms=1798574457968 to end_ms=1798584882636, with base, zero_residual, slower_transfer, earlier_entry, and later_entry scenarios. It had 57 events, 1160 frames, and 0 confirmed frames; all strategies had zero P&L, zero fees, zero inventory, and zero expiries. Audit flags included sparse_closes, nonpositive, and inconclusive parameter/cost/transfer checks. It is a different venue and was not used to support paper-strategy performance.

Data license/limitations: public GitHub, public paper/ticket JSON feeds, public Polymarket US JSON, public Polymarket documentation, and public papers/web search; no signup, paid tool, Firecrawl, private data, or downloaded research file. Fresh coverage was aggregate only (3/12), the paper session identifier was unavailable, paper backtests were absent, and the listing pagination overlapped. Public X search produced only stale/trending summaries and no verifiable last-24-hour strategy post, so no social claim was used as evidence.

Experiment/test outcome: no strategy code, roster change, reviewer-method change, PR, or merge. No offline test was run because the available paper feed had no backtest data and no independent fills. No strategy can be activated, retired, or credited with an edge from this observation.

Pending questions: whether the paper session becomes continuous; when independent fills and durable markouts appear; whether backtests with audit flags and stress scenarios are populated; whether listing pagination stops overlapping; and whether candidate markets expose usable spread, depth, volume, and point-in-time resolution metadata.

Next actions: keep all four active strategies unchanged; collect a continuous session with independent fills; require the predeclared stress/perturbation suite and chronological holdout before any bounded hypothesis change.

Decision: no strategy change, no reviewer-method change, no PR, no merge. PR: none. Main SHA: 8c0bc98c8c51b9dd1b80d0087c3f5c1653b0c4d2. Journal branch: trading-research-journal.

## 2026-12-29T23:48:19+00:00 — Hypothesis clarification for the previous review

Hypothesis: Use a 30-second movement forecast to widen passive quotes ahead of volatility. Fewer fills could outweigh lower adverse selection.

Experiment/test outcome: No fills to assess. Compare against the fixed maker on the same contracts after warmup.

The preceding review left a template token in the hypothesis. This note corrects it. Use started_ms for future session comparisons. No strategy change. Reviewed revision 8c0bc98.

## 2026-12-30T20:35:10Z — reviewer run at main b0f43a88177fbcf11578fabc644aef0d0276304c

Strategy-specific hypothesis: use a 30-second movement forecast to adjust passive quote width. The expected advantage is lower adverse selection during short bursts. The failure mode is warmup or forecast noise causing the strategy to quote too narrowly into informed flow.

Current result: 23 completed episodes, 106 fills, 21,691 submitted orders, 6,295 training samples, net P&L -$3.65335, fees $0, max drawdown 0.5632%. Diagnostics show ready=22, eligible=372, resting=29, ahead=274,386.19, front=7 and canceled=21,566.

Five checks. (1) Uninformed liquidity demand would pay the spread, but persistence and capacity are unknown. (2) ±10% perturbations show short, sparse windows with cost sensitivity and parameter reversals, so survival is unknown. (3) The strategy trails inventory-mm in this session and has no stress-surviving evidence under higher costs, slower execution or conservative fills. (4) Leakage risks include training-label maturity, warmup, close outcomes, correlated contract selection, duplicate fills and inventory marks. (5) Reject after the unseen holdout is nonpositive, perturbations fail, or the independent-event and episode minimum is missed by the deadline.

Experiment/test outcome: Retain as exploratory with no code change. It does not justify activation changes or an edge claim. Next test freezes the model revision after warmup and compares against inventory-mm on disjoint events with queue-aware fills.
Session boundary: started_ms=1798653547667 (2026-12-30T17:59:07Z); as_of_ms=1798662910598; source=paper; fresh_markets=8/32. This is a new session, so cumulative totals are not compared with the prior session. Paper capital is $1,000 per strategy. The feed reports completed_episodes, not a separate completed-round-trip field.

Backtests reviewed: six overlapping paper windows from 2026-12-30T02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. Their audit flags include short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter reversals and inspect_profit. They are exploratory and are not combined. Tickets benchmark reviewed separately from 2026-12-29T20:00:57Z through 2026-12-30T12:00:58Z with 37 usable books, 0 confirmed frames and inconclusive stress checks. No ticket files were edited.

Public listing discovery returned 30 unique open, active, non-closed, non-archived IDs across offsets 0, 10 and 20, ordered by creation time. Sampled creation metadata runs from 2026-12-30T20:35:23Z to 20:31:53Z. Interesting candidates were newly created EPL goal thresholds and college-basketball spread thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research lead: a public queue-position write-up argues that queue share and adverse selection can dominate apparent maker quality, while an academic market-making study frames quoting as a tradeoff between queue clearing and adverse selection. These are external leads, not evidence for this system. See https://leolabs.me/blog/pm-maker-queue-position/en/ and https://dash.harvard.edu/entities/publication/8600d0df-2b18-41ac-b75c-5fc15c2495fa.

Validation plan: freeze revision b0f43a88177fbcf11578fabc644aef0d0276304c, inputs, comparator and rejection rule. Use chronological train, validation and one unseen holdout split by underlying event, with an embargo covering the position lifecycle. Use queue-aware conservative fills, higher-cost and slower-latency scenarios. Reject if the unseen holdout is nonpositive after costs, either one-at-a-time ±10% signal perturbation is inconclusive or negative, or the predeclared independent-event and completed-episode minimum is not reached by the deadline. Historical windows were already visible and cannot be blinded, so all conclusions remain exploratory.

Data limitations: public aggregate feeds do not expose separate round trips, sales, expiries or unresolved-inventory fields for every strategy. Correlated contracts, warmup, short windows, missing queue depth in external sources and audit flags prevent an edge claim.
Pending question: whether its extra training data improves markout after costs. Decision: no PR, no merge. PR/SHA: none.
## 2026-12-31T08:35:37Z — reviewer run at main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc

Strategy-specific hypothesis: use a 30-second movement forecast to adjust passive quote width. The expected advantage is lower adverse selection during short bursts. The failure mode is warmup or forecast noise causing narrow quotes into informed flow.

Current result: 86 completed episodes, 615 fills, 23,483 submitted orders, 5,615 training samples, net P&L +$10.759341, fees $0, max drawdown 2.0807%. Diagnostics show ready=25, eligible=1,601, resting=29, ahead=118,986.83, front=8 and canceled=22,916.

Five checks. (1) Uninformed liquidity demand would pay the spread, but persistence and capacity are unknown. (2) The current session has no independent ±10% perturbation result. Older windows are nonpositive, cost-sensitive or contain parameter reversals. (3) The positive session total has not survived a current unseen holdout with conservative fills, higher costs, slower latency and expiry. (4) Leakage risks include training-label maturity, warmup, close outcomes, selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after the unseen holdout is nonpositive, perturbations fail, or the independent-event and episode minimum is missed by the deadline.

Experiment/test outcome: Retain as exploratory with no activation or parameter change. This is the strongest live result in the session, but it is not evidence of alpha yet. Next test freezes the model after warmup and compares against inventory-mm on disjoint events.
Session/as-of: started_ms=1798693179957 (2026-12-31T04:59:39Z); as_of_ms=1798706137490; source=paper; fresh_markets=7/32. This is a new session and cumulative totals are not compared with the prior session. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping paper windows from 2026-12-30T02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. These windows predate the current session and carry short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. They remain exploratory and were not combined with current-session results. Ticket benchmark reviewed from 2026-12-29T20:00:57Z through 2026-12-31T00:06:25Z with 32 usable books, 0 confirmed frames and inconclusive stress audits. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2026-12-31T08:34:29Z to 08:21:13Z. Examples included a Japan baseball market, an NHL goals threshold and NBA player-stat thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: Polymarket’s public market-making guidance emphasizes inventory skew, canceling stale quotes, expiring quotes before catalysts and real-time updates. A Stanford working paper finds one-sided order flow can predict maker losses in prediction markets. These are external context, not system evidence. Sources: https://docs.polymarket.com/trading/market-making and https://law.stanford.edu/publications/adverse-selection-in-prediction-markets-evidence-from-kalshi/.

Validation plan: freeze revision 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc, inputs, comparator and rejection rule. Use the next complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, stale backtest windows and audit flags prevent an edge claim.
Pending question: whether the positive result persists after queue-aware markouts and a fresh perturbation test. Decision: no PR, no merge. PR/SHA: none.
## 2026-12-31T20:39:54Z — reviewer run at main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc

Strategy-specific hypothesis: use a 30-second movement forecast to adjust passive quote width. The expected advantage is lower adverse selection during short bursts. The failure mode is warmup or forecast noise causing narrow quotes into informed flow.

Current result: 97 completed episodes, 788 fills, 65,432 submitted orders, 11,117 training samples, net P&L -$2.796656, fees $0, max drawdown 2.1137%. Delta since the prior observation: -$13.555997 and +11 episodes. Diagnostics show ready=27, eligible=2,529, resting=26, ahead=238,485.66, front=2 and canceled=64,682.

Five checks. (1) Uninformed liquidity demand would pay the spread, but persistence and capacity are unknown. (2) The current session has no independent ±10% perturbation result, and historical windows include cost sensitivity and parameter reversals. (3) The earlier positive snapshot reversed to negative before the session ended, so it does not survive a basic continuation check, much less worse fills or latency. (4) Leakage risks include training-label maturity, warmup, close outcomes, selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after the unseen holdout is nonpositive, perturbations fail, or the independent-event and episode minimum is missed by the deadline.

Experiment/test outcome: Retain as exploratory with no activation or parameter change. The same-session reversal is evidence against claiming an edge. Next test freezes the model after warmup and compares against inventory-mm on disjoint events.
Session/as-of: started_ms=1798693179957 (2026-12-31T04:59:39Z); as_of_ms=1798749594581; source=paper; fresh_markets=8/32. This is the same session as the prior observation, so valid cumulative deltas are included below. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping windows from 2026-12-30T02:23:09Z through 03:32:59Z with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They predate the current session and retain short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. Ticket timing was reviewed separately from 2026-12-29T20:00:57Z through 2026-12-31T12:05:12Z. The ticket feed now reports 0 usable books, with an open_inventory flag in ticket-clock. This is a coverage failure, not evidence of zero opportunity. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2026-12-31T20:40:06Z to 20:31:37Z. Examples included an EBBEC market and NBA Boston-Utah totals. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: official market-making guidance emphasizes two-sided quotes, inventory skew, canceling stale quotes, GTD expiry around catalysts and real-time updates. Recent academic work finds adverse selection and one-sided order flow can predict maker losses. These sources are context only. Sources: https://docs.polymarket.com/trading/market-making and https://law.stanford.edu/publications/adverse-selection-in-prediction-markets-evidence-from-kalshi/.

Validation plan: freeze revision 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc, inputs, comparator and rejection rule. Use a new complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, stale backtest windows, missing ticket coverage and audit flags prevent an edge claim.
Pending question: whether the positive intermediate result was sampling noise or a regime effect. Decision: no PR, no merge. PR/SHA: none.
## 2027-01-01T08:40:25Z — reviewer run at main 60d760939241a6779d21063a0127df65c2034341

Strategy-specific hypothesis: use a 30-second movement forecast to adjust passive quote width. The expected advantage is lower adverse selection during short bursts. The failure mode is warmup or forecast noise causing narrow quotes into informed flow.

Current result: 74 completed episodes, 492 fills, 39,778 submitted orders, 5,685 training samples, net P&L -$27.781485, fees $0, max drawdown 2.8200%. Diagnostics show ready=27, eligible=1,705, resting=24, ahead=197,463.06, front=2 and canceled=39,243.

Five checks. (1) Uninformed liquidity demand would pay the spread, but persistence and capacity are unknown. (2) Current-session ±10% perturbation evidence is unavailable, and historical windows include cost sensitivity and parameter reversals. (3) The loss does not survive the basic cost and latency concerns. (4) Leakage risks include training-label maturity, warmup, close outcomes, selection, duplicate fills, inventory marks and correlated contracts. (5) Reject after the unseen holdout is nonpositive, perturbations fail, or the independent-event and episode minimum is missed by the deadline.

Experiment/test outcome: Retain as exploratory with no activation or parameter change. It is negative while touch-maker is positive, so the result is regime- or execution-dependent. Next test freezes the model after warmup and compares against inventory-mm on disjoint events.
Session/as-of: started_ms=1798759567097 (2026-12-31T23:26:07Z); as_of_ms=1798792825345; source=paper; fresh_markets=4/32. This is a new session relative to the prior review, so cumulative totals are not compared across sessions. Each strategy has $1,000 simulated capital. The feed reports completed_episodes and does not expose a separate completed-round-trip field.

Backtests reviewed: six overlapping windows from 2026-12-30T02:23:09Z through 03:32:59Z with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They predate the current session and retain short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter-reversal and inspect_profit flags. Ticket timing was reviewed separately through 2027-01-01T00:09:33Z. The ticket feed reports 0 usable books, so its current benchmark cannot support claims. No ticket files were edited.

Listings: offsets 0, 10 and 20 returned 30 unique open, active, non-closed and non-archived IDs in descending creation order. Sampled creation metadata ran from 2027-01-01T08:40:26Z to 08:36:09Z. Examples included NHL Florida–Nashville player-stat thresholds and NBA Orlando–Detroit player-stat thresholds. Creation time is metadata, not trading start. Coverage is partial to the first 30 results.

Research evidence: official market-making guidance emphasizes inventory skew, canceling stale quotes, GTD expiry around catalysts and real-time updates. Academic work identifies adverse selection and thin-book execution as central risks. These sources are context only. Sources: https://docs.polymarket.com/trading/market-making and https://papers.ssrn.com/sol3/Delivery.cfm/6615739.pdf?abstractid=6615739&mirid=1.

Validation plan: freeze revision 60d760939241a6779d21063a0127df65c2034341, inputs, comparator and rejection rule. Use a complete 24-hour paper session for validation, split by underlying event into chronological train, validation and one unseen holdout cohort with a position-lifecycle embargo. Apply queue-aware conservative fills, higher costs, slower latency and expiry handling. Reject if the unseen cohort is nonpositive after costs, either one-at-a-time ±10% signal perturbation is negative or inconclusive, or the independent-event and completed-episode minimum is missed by the deadline. Previously viewed rolling windows cannot be blinded and remain exploratory.

Data limitations: separate round trips, sales, expiries and unresolved inventory are not exposed consistently. Correlated contracts, warmup, only 4 fresh markets, stale backtest windows, missing ticket coverage and audit flags prevent an edge claim.
Pending question: whether the forecast is adding value after queue-aware markouts. Decision: no PR, no merge. PR/SHA: none.
## 2027-01-01 paper review — adaptive-30s


Review date: 2027-01-01 UTC
Pinned main SHA: 60d760939241a6779d21063a0127df65c2034341
Source/session: current.json, source=paper, started_ms=1798759567097 (2026-12-31T23:26:07.097Z), as_of_ms=1798835861715 (2027-01-01T20:37:41.715Z), fresh_markets=1, market_count=32. This is the same paper session as the prior observation; each strategy starts with $1,000 simulated capital. The feed reports completed_episodes; it does not expose a separate completed-round-trip count.

Backtests reviewed: six current.json windows, all from 2026-12-30 02:23:09Z through 03:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. They are stale relative to this session and carry short/sparse/nonpositive, cost-sensitive, slow-reversal and/or inconclusive audit flags; no backtest result is treated as validation. tickets.json was also reviewed: source=crowdvolt-paper, as_of_ms=1798835508452, one window from 2026-12-29 20:00:57.968Z to 2027-01-01 12:00:58.187Z, zero usable_books, and sparse/open-inventory/nonpositive plus stress-test inconclusive flags. This is an offline benchmark only; no ticket paths were edited.

Public listing discovery: offsets 0, 10 and 20 returned 30 unique IDs, no repeated page, nonincreasing creation timestamps, and open/active/non-closed/non-archived statuses. Observed creation metadata ranged 2027-01-01T20:35:49Z–20:37:40Z, including 4103496 (astatc-setkameua-tuzole-melval-2027-01-01-sw4), 4103492 (astatc-nba-bos-uta-2027-01-01-pts-brisen-gte5), and 4103485 (tsc-cbb-wvir-kan-2027-01-02-tt-kan-fg-75pt5). Coverage is partial; creation time is not trading-start time.

Research context: official Polymarket market-making guidance emphasizes inventory-aware quote skew, cancel/replace of stale quotes, GTD expiry, and real-time book/order updates. This supports testing latency, stale-quote and inventory stress; it is not evidence of alpha.

Current metrics: training samples 5,837, net P&L -$27.781635, fees $0, completed episodes 75, fills 493, max drawdown 2.8200%, orders 61,070, fill rate 0.6812%; diagnostics ready=27, eligible=1,721, resting=20, canceled=60,539, ahead volume=108,969.18, front=2. Since the last observation, P&L changed by -$0.00015, with +1 episode and +1 fill.

Hypothesis and decision: a 30-second adaptive forecast might improve quote placement, but current evidence is negative with very low fill rate and stale/inconclusive stress evidence. Retain exploratory only; no change or PR.

Five pre-proposal questions:
1. Edge supplier/persistence/capacity: short-horizon forecast error from other participants could supply edge; persistence and capacity are unknown and likely constrained by latency and queue depth.
2. ±10% key-parameter perturbation: no valid fresh perturbation result is available; unknown.
3. Costs/latency/fills/expiry: cost-sensitive and slow-reversal flags remain unresolved; conservative fills and slower execution are required before interpretation.
4. Leakage/selection: adaptive training/selection and post-outcome windows could leak future information; the feed is not a blinded holdout.
5. Rejection rule: reject if frozen unseen holdout is nonpositive after costs, latency and expiry, or if ±10% perturbations are not directionally stable by the predeclared deadline.

Experiment/test outcome: No code/test change. Next test freezes revision, inputs and comparator, then uses disjoint chronological cohorts with a lifecycle embargo and conservative stress. Decision: exploratory/no activation. PR: none; SHA: 60d760939241a6779d21063a0127df65c2034341.
## 2027-01-02 paper review — adaptive-30s


Review date: 2027-01-02 UTC
Pinned main SHA: 3326589053f0505b9b505304a8f6e7bbd2119a63
Pinned REVIEWER.md blob SHA: 132af3f6cad7c072a306d56092f977778915453c; reviewer markers were present exactly once each and the file was complete.
Source/session: current.json, source=paper, started_ms=1798866679757 (2027-01-02T05:11:19.757Z), as_of_ms=1798879236451 (2027-01-02T08:40:36.451Z), fresh_markets=12, market_count=32. The snapshot was within the two-minute freshness requirement. This is a new paper session; each strategy starts with $1,000 simulated capital. The feed reports completed_episodes, not a separate completed-round-trip field.

Backtests reviewed: six current.json windows from 2027-01-02T05:03:09Z through 05:32:59Z, with base, slow, probabilistic, optimistic, param_minus and param_plus scenarios. Audits included short_or_unknown_window, sparse_closes, nonpositive, cost_sensitive, slow_reversal, parameter reversals, inspect_profit and inconclusive flags. These windows are too short and correlated to validate an edge. tickets.json was reviewed separately: source=crowdvolt-paper, as_of_ms=1798878915999, one window from 2027-01-01T23:20:57.968Z through 2027-01-02T23:22:08.076Z, zero usable books, and sparse_closes/open_inventory/nonpositive plus stress-test inconclusive flags. No ticket paths were edited.

Listing discovery limitation: offsets 0, 10 and 20 each returned 10 records, but the combined sample had only 19 unique IDs, timestamps were not nonincreasing across pages, and the endpoint returned status values such as MARKET_STATUS_OPEN rather than the requested literal open value. I therefore treat the listing sample as invalid/partial and make no supported claim about new listings.

Research context: public research identifies adverse selection and one-sided flow as maker-loss risks in prediction markets, and latency as a risk to market-making profitability. This supports stress testing only; it is not evidence of alpha.

Current metrics: training samples 5,159, net P&L +$10.013002, fees $0, completed episodes 9, fills 245, max drawdown 1.0582%, orders 15,854, fill rate 1.3750%; diagnostics ready=14, eligible=793, resting=30, canceled=15,612, ahead=49,799.85, front=7. The positive snapshot is especially underpowered because only 9 episodes completed.

Five questions:
1. Edge supplier/persistence/capacity: short-horizon forecast errors by other participants could supply edge; persistence and capacity are unknown and latency constrained.
2. ±10% parameter robustness: no valid fresh perturbation result is available; unknown.
3. Costs/latency/fills/expiry: historical audits include cost sensitivity and parameter reversals; conservative fills and slower execution remain unresolved.
4. Leakage/selection: adaptive training, event selection and post-outcome labeling could leak future information; no blinded holdout exists.
5. Rejection rule: reject if the frozen unseen holdout is nonpositive after stress, perturbations are unstable/inconclusive, or the independent-event minimum is unmet.

Experiment/test outcome: No code or test change. Do not infer alpha from the positive snapshot. Decision: exploratory/no activation; next test uses disjoint chronological cohorts and lifecycle embargo.