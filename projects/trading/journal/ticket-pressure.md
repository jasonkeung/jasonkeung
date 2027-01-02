# ticket-pressure

## 2026-12-29T23:48:19+00:00 — Initial paper review

Hypothesis: Rising bids alongside thinning supply may precede higher resale prices. Sellers withdrawing listings can mimic demand.

Experiment/test outcome: No fills. Check how often consecutive fresh quotes satisfy the entry rule and whether bids remain available after transfer.

The ticket review found 32 usable books and no fills. The rolling replay covered 57 events. No change to the roster. Reviewed revision 8c0bc98.

## 2026-12-30T07:57:17Z — Fresh paper review (main b632146db721ecc70be3e5363c1b257d94fc6b12)

Strategy: ticket-pressure. Entry signal is the pinned pure predicate's rising-pressure boolean; the specific failure mode is that withdrawals or stale books can look like demand and the predicate has no independent confirmation.

Session: 2026-12-30T07:57:17Z. Ticket feed as-of: 2026-12-30T07:50:03.908Z. Current paper feed as-of: 2026-12-30T07:57:44.735Z. Pinned reviewer/strategy revision: main b632146db721ecc70be3e5363c1b257d94fc6b12.

Cumulative metrics and deltas: 35 usable ticket books, 0 failures, 1 paired frame, 0 lift frames, 0 fills, 0 realized or marked net P&L, and 0 inventory. Prior journal reported 32 usable books and 57 events; the current ticket feed reports 59 events, so the observed changes are +3 usable books and +2 events, with no change in fills or P&L. These are paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T00:06:40.862Z, 59 events and 1,700 frames. Base, zero-residual-fee, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios all show zero ticket-pressure activity and zero P&L. Audit flags include sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. The window is exploratory, not an independent holdout; no overlapping windows were summed.

Five-question review:
1. Edge supplier: unknown. A possible supplier is event-driven sellers withdrawing or repricing listings, but the feed does not establish why that behavior would persist or the capacity available at the same ticket tier.
2. ±10% signal perturbation: inconclusive because both perturbation scenarios have zero activity; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios also have zero activity; conservative fills and expiry have not been stress-tested with a nonempty sample.
4. Leakage/selection risk: event matching, public-news timing, stale-book carry-forward and discovery-versus-event-date selection could leak future information or select winners. I did not infer any fills from quote changes.
5. Falsifier: reject the hypothesis if the next 100 fresh, independently timestamped eligible event observations by 2027-01-15 contain no confirmed pressure-to-sale sequence, or if a predeclared conservative-cost replay remains nonpositive after at least 20 completed episodes. Unknown: whether the current feed can supply that sample.

NYC research: the direct Tickr discovery page was readable and showed upcoming NYC events through the next seven days, including Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge, Elsewhere and other venues. Public Records' official calendar still showed NYD Ritual with a “Get tickets” path; RA listed Polo & Pan at Knockdown Center with “Buy tickets”; the current NWS NYC page described a light rain/snow mix on Dec 30 followed by mostly sunny weather into New Year's Day. These are discovery/availability and weather observations, not proof of resale edge or sellout. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581714 ; https://beta.weather.gov/forecast/county/36061/

Data license/limitations: public dashboard feeds, public Tickr discovery, public venue/ticket pages and public NWS material only; no private positions, fills, credentials, raw exports or paid research tools. Tickr discovery does not provide discovery timestamps in the reviewed payload, and the web research pages did not provide qualifying exact publication times for news bibliography entries.

Experiment/test outcome: No paper fills and no measurable lift. Synthetic decision sequences with stale or delayed observations remain uninformative because the pinned predicate has not produced an eligible frame. Keep the strategy as a paper control; do not activate a variant or claim an edge.

Pending questions: how many fresh same-tier pairs pass each condition; whether a pressure frame survives transfer and expiry; whether news confirmation arrives before prices move; and whether the venue/fee terms are executable at the same quantity.

Next actions: collect the first nonempty pressure sequence, record withdrawals separately from sales, then run one frozen chronological comparison against the confirmation control with conservative costs and an unseen event cohort.

Decision: retain ticket-pressure in ACTIVE unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Journal base blob SHA: 58ef1f09c00291dcf47a2a555950af2c7646adcb.

## 2026-12-30T19:57:24Z — Fresh paper review (main b0f43a88177fbcf11578fabc644aef0d0276304c)

Strategy: ticket-pressure. Entry signal is the pinned pure predicate's rising-pressure boolean; the specific failure mode remains that withdrawals or stale books can look like demand and the predicate has no independent confirmation.

Session: 2026-12-30T19:57:24Z. Ticket feed as-of: 2026-12-30T19:55:26.527Z. Current public feed as-of: 2026-12-30T19:57:24.266Z. Pinned reviewer/strategy revision: main b0f43a88177fbcf11578fabc644aef0d0276304c.

Cumulative metrics and deltas: 35 usable ticket books, 0 failures, 0 paired frames, 0 lift frames, 0 fills, 0 realized or marked net P&L, and 0 inventory. Relative to the prior journal entry: usable books are unchanged at 35, and the ticket feed's event count moved from 59 to 60 (+1); fills, P&L and inventory remain unchanged. These are public paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T12:00:58.835Z, 60 events and 5,935 frames. Base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios for ticket-pressure all remain at zero P&L, zero buys/sells/expiries and zero inventory. Audit flags are sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. No overlapping windows were summed; this remains exploratory rather than an independent holdout.

Five-question review:
1. Edge supplier: unknown. A possible supplier is event-driven sellers withdrawing or repricing listings, but the feed does not establish persistence, motivation or capacity at the same ticket tier.
2. ±10% signal perturbation: inconclusive because both parameter scenarios have zero activity; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios also have zero activity; conservative fills and expiry have not been stress-tested with a nonempty sample.
4. Leakage/selection risk: event matching, public-news timing, stale-book carry-forward and discovery-versus-event-date selection could leak future information or select winners. I did not infer fills from quote changes.
5. Falsifier: reject if the next 100 fresh, independently timestamped eligible event observations by 2027-01-15 contain no confirmed pressure-to-sale sequence, or if a predeclared conservative-cost replay remains nonpositive after at least 20 completed episodes. Unknown: whether the current feed can supply that sample.

NYC research: the direct public Tickr discovery index was readable and returned 100 rows with 60 events dated within the next seven days, including Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge and Elsewhere. Discovery time is not supplied, so event date is not treated as discovery. Public Records' official calendar listed NYD: Ritual on Jan 1 and the Jan 2 Lil Louis program, each with a “Get tickets” path. This is public availability evidence, not proof of resale edge or sellout. Source: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/

Data license/limitations: public dashboard and CrowdVolt paper feeds, public Tickr discovery, public venue/ticket pages and public NWS material only; no private positions, fills, credentials, raw exports or paid research tools. Tickr discovery does not provide discovery timestamps, and no qualifying exact-publication-time announcement was verified for the news bibliography. Weather coverage was not sufficient to classify a material access disruption for the selected NYC events.

Experiment/test outcome: No paper fills and no measurable lift. Synthetic and stress scenarios remain uninformative because the pinned predicate has not produced an eligible frame. Keep the strategy as a paper control; do not activate a variant or claim an edge.

Pending questions: how many fresh same-tier pairs pass each condition; whether a pressure frame survives transfer and expiry; whether news confirmation arrives before prices move; and whether venue/fee terms are executable at the same quantity.

Next actions: collect the first nonempty pressure sequence, record withdrawals separately from sales, then run one frozen chronological comparison against the confirmation control with conservative costs and an unseen event cohort.

Decision: retain ticket-pressure in ACTIVE unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Main SHA: b0f43a88177fbcf11578fabc644aef0d0276304c.

## 2026-12-31T07:57:06Z — Fresh paper review (main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc)

Strategy: ticket-pressure. Entry signal is the pinned pure predicate's rising-pressure boolean; the specific failure mode remains that withdrawals or stale books can look like demand and the predicate has no independent confirmation.

Session: 2026-12-31T07:57:06Z. Ticket feed as-of: 2026-12-31T07:34:17.672Z. Current dashboard feed: direct read attempted twice but timed out before an aggregate payload could be verified. Pinned reviewer/strategy revision: main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc.

Cumulative ticket metrics and deltas: 32 usable ticket books, 0 failures, 0 paired frames, 0 lift frames, 0 fills, 0 realized or marked net P&L, and 0 inventory. Relative to the prior journal entry: usable books decreased from 35 to 32 (-3); the event count stayed at 60; fills, P&L and inventory remain unchanged. The usable-book decrease is a data-coverage change, not a trading signal. Current-feed metrics and deltas are unknown because the direct dashboard read timed out. These are public paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T12:59:45.114Z, 60 events and 10,242 frames, with 0 confirmed frames. Base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios for ticket-pressure all remain at zero P&L, zero buys/sells/expiries and zero inventory. Audit flags are sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. No overlapping windows were summed; this remains exploratory rather than an independent holdout.

Five-question review:
1. Edge supplier: unknown. A possible supplier is event-driven sellers withdrawing or repricing listings, but the feed does not establish persistence, motivation or capacity at the same ticket tier.
2. ±10% signal perturbation: inconclusive because both parameter scenarios have zero activity; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios also have zero activity; conservative fills and expiry have not been stress-tested with a nonempty sample.
4. Leakage/selection risk: event matching, public-news timing, stale-book carry-forward and discovery-versus-event-date selection could leak future information or select winners. I did not infer fills from quote changes.
5. Falsifier: reject if the next 100 fresh, independently timestamped eligible event observations by 2027-01-15 contain no confirmed pressure-to-sale sequence, or if a predeclared conservative-cost replay remains nonpositive after at least 20 completed episodes. Unknown: whether the current feed can supply that sample.

NYC research: the direct public Tickr discovery index was readable and returned 100 rows, 347 total, with 58 event dates in the next seven days. The window includes Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge and Elsewhere. Discovery time is not supplied, so event date is not treated as discovery. Public Records' official calendar listed NYD: Ritual on Jan 1 and the Jan 2 Lil Louis program, each with a “Get tickets” path. Resident Advisor independently showed a New York &ME New Year's Eve event at Duggal Greenhouse with “Buy tickets.” These are public availability observations, not proof of resale edge or sellout. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581211

Data license/limitations: public dashboard and CrowdVolt paper feeds, public Tickr discovery, public venue/ticket pages and public NWS search results only; no private positions, fills, credentials, raw exports or paid research tools. The dashboard feed could not be verified because the browser timed out twice. Tickr discovery does not provide discovery timestamps. No qualifying exact-publication-time announcement was verified for the news bibliography, and weather coverage was insufficient to classify a material access disruption.

Experiment/test outcome: No paper fills and no measurable lift. The pinned predicate has no eligible paired frame, and the dashboard feed is unavailable for this run's aggregate comparison. Keep the strategy as a paper control; do not activate a variant or claim an edge.

Pending questions: whether the usable-book drop is temporary coverage loss; how many fresh same-tier pairs pass each condition; whether a pressure frame survives transfer and expiry; whether news confirmation arrives before prices move; and whether venue/fee terms are executable at the same quantity.

Next actions: re-establish a verifiable dashboard read, collect the first nonempty pressure sequence, record withdrawals separately from sales, then run one frozen chronological comparison against the confirmation control with conservative costs and an unseen event cohort.

Decision: retain ticket-pressure in ACTIVE unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Main SHA: 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc.

## 2026-12-31T20:03:52Z — Fresh paper review (main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc)

Session: 2026-12-31T20:03:52Z. Ticket feed as-of: 2026-12-31T19:56:52.692Z. Current public feed as-of: 2026-12-31T20:04:19.896Z. Pinned reviewer and strategy revision: main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc.

Cumulative ticket metrics and deltas: 0 usable books, 0 failures, 0 paired frames, 0 lift frames, 0 fills, 0 realized or marked net P&L, and 0 inventory for both active ticket strategies. Relative to the prior journal entry, usable books decreased from 32 to 0; this is a coverage/data-quality change, not a trading signal. Current feed was readable with 6 fresh of 32 markets and no ticket-specific backtests. These are public paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T12:31:52.507Z, 61 events, 14,152 frames, and 0 confirmed frames. For ticket-pressure and ticket-confirmed, base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios remain at zero activity and zero P&L. Audit flags include sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. No overlapping windows were summed; this remains exploratory and is not an independent holdout. The ticket feed also contains a separate ticket-clock control with negative P&L and open inventory in some stress scenarios; I treat that as a simulator/audit warning, not evidence for either active strategy.

Five-question review:
1. Edge supplier: unknown. A possible supplier is event-driven sellers withdrawing or repricing listings, while confirmation could supply a separate timing edge; this run provides no usable book sample, persistence evidence, or capacity estimate.
2. ±10% signal perturbation: inconclusive because both parameter scenarios have zero activity for the active ticket strategies; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios have zero activity; conservative fills and expiry cannot be stress-tested. The negative ticket-clock stress results reinforce that simulator economics and residual inventory require audit before crediting gains.
4. Leakage/selection risk: event matching, public-news timing, stale-book carry-forward, simulator clocks, and discovery-date versus event-date selection could leak future information or select winners. I did not infer fills from quotes, availability, or event listings.
5. Falsifier: reject the current hypothesis if the next 100 fresh, independently timestamped eligible event observations by 2027-01-15 contain no confirmed pressure-to-sale sequence, or if a frozen conservative-cost replay remains nonpositive after at least 20 completed episodes. For confirmation, reject if no confirmation arrives before the modeled entry window in the next 100 eligible observations. Unknown: whether the public feed can supply that sample.

NYC research: the direct public Tickr discovery index was readable and returned 100 rows, 348 total, with 59 event dates in the next seven days. The window includes Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge and Elsewhere; discovery time is not supplied, so event date is not treated as discovery. Public Records independently lists NYD: Ritual with a Get tickets path; Resident Advisor lists Polo & Pan at Knockdown Center with Buy tickets. NWS material describes dry, seasonably cool conditions through New Year's Day, so no material weather-access disruption was verified. These are public availability and forecast observations, not proof of resale edge or sellout. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581714 ; https://beta.weather.gov/forecast/county/36061/

Data license/limitations: public dashboard and CrowdVolt paper feeds, public Tickr discovery, public venue/ticket pages and public NWS material only; no private positions, fills, credentials, raw exports or paid research tools. Tickr discovery has no discovery timestamps. No qualifying public announcement with an exact publication timestamp in the last 24 hours was verified for the bibliography.

Experiment/test outcome: No paper fills and no measurable lift. Usable ticket books fell to zero, so the pressure predicate cannot produce a valid entry and the pressure-versus-confirmation comparison remains untestable. Keep ticket-pressure as paper controls; do not activate a variant or claim an edge.

Pending questions: whether the zero usable books is temporary coverage loss; how many fresh same-tier pairs pass each condition; whether pressure survives transfer and expiry; whether confirmation arrives before price adjustment; and whether venue/fee terms leave executable depth.

Next actions: re-establish nonzero and fresh ticket coverage, collect the first point-in-time pressure and confirmation sequences, audit clocks/units/fees/open inventory, then run one frozen chronological comparison on the same eligible events with conservative costs and an unseen event cohort.

Decision: retain the active strategy unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Main SHA: 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc.


## 2027-01-01T08:02:11Z — Fresh paper review (main 60d760939241a6779d21063a0127df65c2034341)

Strategy: ticket-pressure. Rising-pressure remains the pinned predicate; withdrawals or stale books may look like demand without confirmation.

Session: 2027-01-01T08:02:11Z. Ticket feed as-of: 2027-01-01T08:00:34.921Z. Current public feed as-of: 2027-01-01T08:02:34.718Z. Pinned reviewer and strategy revision: main 60d760939241a6779d21063a0127df65c2034341.

Ticket feed: 0 usable books, 0 failures, 0 paired frames, 0 fills, 0 realized or marked net P&L, and 0 inventory; unchanged from the prior entry. Current feed: readable, 3 fresh of 32 markets; its backtests were inspected and no ticket-specific strategy records were present. Public paper observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-31T00:09:36.311Z, 61 events, 18,092 frames, 0 confirmed frames. Active-strategy scenarios (base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus, param-plus) show zero activity and zero P&L. Audit flags: sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive, slower_transfer_inconclusive. A separate ticket-clock control has negative P&L/open inventory in stress results; this is a simulator warning, not strategy evidence. No overlapping windows were summed; exploratory, not holdout.

Five-question review:
1. Edge supplier: unknown; possible event-driven sellers or timely confirmation, but persistence and capacity are unobserved.
2. ±10% signal parameter: inconclusive because perturbation scenarios have zero activity.
3. Higher cost, slower execution, conservative fills and expiry: inconclusive because stress scenarios have zero activity; audit the clock/open-inventory warning before crediting gains.
4. Leakage/selection: event matching, public-news timing, stale-book carry-forward, receipt latency, simulator clocks, and discovery-date versus event-date selection.
5. Falsifier: reject after 100 fresh independently timestamped eligible observations by 2027-01-15 with no required sequence, or after 20 completed episodes if frozen conservative-cost replay remains nonpositive; unknown whether the feed can supply this sample.

NYC research: direct Tickr discovery was readable: 342 total events, 53 event dates in the next seven days on the first 100-row page; discovery time is absent, so event date is not discovery. Public Records lists NYD: Ritual Jan 1 with Get tickets; Resident Advisor lists Polo & Pan at Knockdown Center Jan 1 with Buy tickets; NWS lists dry, partly cloudy, seasonably chilly New Year's Day and no alerts for five days. These are availability/forecast observations, not resale-edge or sellout proof. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581714 ; https://beta.weather.gov/forecast/county/36061/

Data license/limitations: public dashboard/paper feeds, Tickr, venue/ticket pages and NWS only; no private data, credentials, raw exports or paid tools. No qualifying public announcement with exact publication timestamp in the last 24 hours was verified for news.json.

Experiment/test outcome: No paper fills or measurable lift. Zero usable books prevent a valid entry and pressure-versus-confirmation comparison. Keep as paper control; no edge claim.

Pending questions: whether coverage recovers; how many fresh same-tier pairs pass; whether pressure survives transfer/expiry; and whether venue/fee terms leave executable depth.

Next actions: collect the first point-in-time pressure sequence, separate withdrawals from sales, then run one frozen chronological comparison against confirmation with conservative costs and an unseen event cohort.

Decision: retain ticket-pressure in ACTIVE unchanged. No strategy PR, method PR, merge. PR/merge status: none. Main SHA: 60d760939241a6779d21063a0127df65c2034341.

## 2027-01-01T19:55:32Z — Fresh paper review (main 60d760939241a6779d21063a0127df65c2034341)

Strategy: ticket-pressure. Rising-pressure remains the pinned predicate; withdrawals or stale books may look like demand without confirmation.

Session: 2027-01-01T19:55:32Z. Ticket feed as-of: 2027-01-01T19:51:43.560Z. Current public feed as-of: 2027-01-01T19:55:42.934Z. Pinned reviewer and strategy revision: main 60d760939241a6779d21063a0127df65c2034341.

Ticket feed: 0 usable books, 0 failures, 0 paired/lift frames, 0 fills, 0 realized or marked net P&L, and 0 inventory for both active ticket strategies; unchanged from the prior entry. Current feed: readable with 4 fresh of 32 markets, but its backtests array contains no ticket-specific strategy records. These are public paper observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2027-01-01T12:00:58.187Z, 61 events, 19,942 frames, and 0 confirmed frames. Ticket-pressure and ticket-confirmed base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios remain at zero activity and zero P&L. Audit flags remain sparse_closes, nonpositive, param-minus/plus-inconclusive, higher-cost-inconclusive and slower-transfer-inconclusive. The separate ticket-clock control remains negative with open inventory in some scenarios; treat this as a simulator/audit warning, not evidence. No overlapping windows were summed; exploratory, not holdout.

Five-question review:
1. Edge supplier: unknown; possible event-driven sellers or timely confirmation, but persistence and capacity remain unobserved.
2. ±10% signal parameter: inconclusive because perturbation scenarios have zero activity.
3. Higher cost, slower execution, conservative fills and expiry: inconclusive because stress scenarios have zero activity; clock/open-inventory anomalies require audit first.
4. Leakage/selection: event matching, public-news timing, stale-book carry-forward, receipt latency, simulator clocks, and discovery-date versus event-date selection.
5. Falsifier: reject after 100 fresh independently timestamped eligible observations by 2027-01-15 with no required sequence, or after 20 completed episodes if frozen conservative-cost replay remains nonpositive; unknown whether the feed can supply the sample.

NYC research: direct Tickr discovery remained readable with 342 total events and 53 event dates in the next seven days on the first 100-row page; discovery time is absent, so event date is not discovery. Public Records and Resident Advisor both listed NYD: Ritual on Jan 1 with tickets; Resident Advisor listed Polo & Pan at Knockdown Center with tickets. NWS listed dry, partly cloudy, seasonably chilly New Year's Day conditions. These are availability/forecast observations, not resale-edge or sellout proof. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2588564 ; https://ra.co/events/2581714 ; https://beta.weather.gov/forecast/county/36061/

Data license/limitations: public dashboard/paper feeds, Tickr, venue/ticket pages and NWS only; no private data, credentials, raw exports or paid tools. No qualifying public announcement with exact publication timestamp in the last 24 hours was verified for news.json.

Experiment/test outcome: No paper fills or measurable lift. Zero usable books prevent a valid entry and pressure-versus-confirmation comparison. Keep as paper control; no edge claim.

Pending questions: whether coverage recovers; how many fresh same-tier pairs pass; whether pressure survives transfer/expiry; and whether venue/fee terms leave executable depth.

Next actions: collect the first point-in-time pressure sequence, separate withdrawals from sales, then run one frozen chronological comparison against confirmation with conservative costs and an unseen event cohort.

Decision: retain ticket-pressure in ACTIVE unchanged. No strategy PR, method PR, merge. PR/merge status: none. Main SHA: 60d760939241a6779d21063a0127df65c2034341.

## 2027-01-02T07:56:18Z — Fresh paper review (main 60d760939241a6779d21063a0127df65c2034341)

Strategy: ticket-pressure. Rising-pressure remains the pinned predicate; withdrawals or stale books may look like demand without confirmation.

Session: 2027-01-02T07:56:18Z. Ticket feed as-of: 2027-01-02T07:25:09.421Z. Current public feed as-of: 2027-01-02T07:34:19.034Z. Pinned reviewer and strategy revision: main 60d760939241a6779d21063a0127df65c2034341.

Ticket feed: 0 usable books, 0 failures, 0 paired/lift frames, 0 fills, 0 realized or marked net P&L, and 0 inventory; unchanged from the prior entry. Current feed: readable with 8 fresh of 32 markets; its backtests array was inspected and contains no ticket-specific strategy records. These are public paper observations only, not private fills. Delta versus the prior ticket entry: unchanged at zero.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2027-01-01T20:55:28.076Z, 61 events, 21,291 frames, and 0 confirmed frames. Ticket-pressure base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios remain at zero activity and zero P&L. Audit flags include sparse_closes, nonpositive, param_minus/plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. The separate ticket-clock control has negative P&L and open inventory in stress results; this is a simulator/audit warning. No overlapping windows were summed; exploratory, not holdout.

Five-question review:
1. Edge supplier: unknown; possible event-driven sellers or timely confirmation, but persistence and capacity remain unobserved.
2. ±10% signal parameter: inconclusive because perturbation scenarios have zero activity.
3. Higher cost, slower execution, conservative fills and expiry: inconclusive because stress scenarios have zero activity; audit clock, fees and open inventory before crediting gains.
4. Leakage/selection: event matching, public-news timing, stale-book carry-forward, receipt latency, simulator clocks, and discovery-date versus event-date selection.
5. Falsifier: reject after 100 fresh independently timestamped eligible observations by 2027-01-15 with no required pressure-to-sale sequence, or after 20 completed episodes if frozen conservative-cost replay remains nonpositive; unknown whether the feed can supply the sample.

NYC research: direct Tickr discovery returned 100 rows and reported 309 total events; upcoming rows include Jan 2–9 events at Public Records, Knockdown Center, Signal, Refuge, Elsewhere and other venues. Discovery timestamps are absent, so event date is not treated as discovery. Public Records lists Jan 2 Sound Room programming with ticket links; RA lists Polo & Pan at Knockdown Center with ticket purchase available. NWS reports a low-impact Saturday morning rain/snow chance and no significant impacts through midweek; no material access disruption was verified. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581714 ; https://beta.weather.gov/tools/afd/okx/8b7c7ee3-271b-4264-9711-93cc111c0cf9/

Data license/limitations: public dashboard/paper feeds, Tickr, public venue/ticket pages and NWS only; no private data, credentials, raw exports or paid tools. Tickr discovery has no discovery timestamps. No qualifying public announcement with exact publication timestamp in the last 24 hours was verified for news.json.

Experiment/test outcome: No paper fills or measurable lift. Zero usable books prevent a valid entry and pressure-versus-confirmation comparison. Keep as paper control; no edge claim.

Pending questions: whether coverage recovers; how many fresh same-tier pairs pass; whether pressure survives transfer/expiry; and whether venue/fee terms leave executable depth.

Next actions: collect the first point-in-time pressure sequence, separate withdrawals from sales, audit clocks/units/fees/open inventory, then run one frozen chronological comparison against confirmation with conservative costs and an unseen event cohort.

Decision: retain ticket-pressure in ACTIVE unchanged. No strategy PR, method PR, or merge. PR/merge status: none. Main SHA: 60d760939241a6779d21063a0127df65c2034341.
