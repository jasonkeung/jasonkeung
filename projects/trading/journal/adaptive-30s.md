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
