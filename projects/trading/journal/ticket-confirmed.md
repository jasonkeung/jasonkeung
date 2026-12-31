# ticket-confirmed

## 2026-12-29T23:48:19+00:00 — Initial paper review

Hypothesis: Require independent positive public evidence alongside order book pressure. Confirmation may arrive after prices adjust.

Experiment/test outcome: No confirmed replay frames. Measure timely coverage before comparing this filter with pressure alone.

The ticket review found 32 usable books and no fills. The rolling replay covered 57 events. No change to the roster. Reviewed revision 8c0bc98.

## 2026-12-30T07:57:17Z — Fresh paper review (main b632146db721ecc70be3e5363c1b257d94fc6b12)

Strategy: ticket-confirmed. Entry signal is rising pressure AND the pinned confirmation boolean; the specific failure mode is confirmation arriving after the price adjustment or being absent from otherwise usable books.

Session: 2026-12-30T07:57:17Z. Ticket feed as-of: 2026-12-30T07:50:03.908Z. Current paper feed as-of: 2026-12-30T07:57:44.735Z. Pinned reviewer/strategy revision: main b632146db721ecc70be3e5363c1b257d94fc6b12.

Cumulative metrics and deltas: 35 usable ticket books, 0 failures, 1 paired frame, 0 confirmation frames, 0 fills, 0 realized or marked net P&L, and 0 inventory. Prior journal reported 32 usable books and 57 events; the current ticket feed reports 59 events, so the observed changes are +3 usable books and +2 events, with no change in confirmation, fills or P&L. These are paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T00:06:40.862Z, 59 events and 1,700 frames. Base, zero-residual-fee, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios all show zero ticket-confirmed activity and zero P&L. Audit flags include sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. Confirmed frames are zero, so the incremental value of confirmation is untested. The window is exploratory, not an independent holdout; no overlapping windows were summed.

Five-question review:
1. Edge supplier: unknown. A possible edge would come from timely public confirmation that resolves uncertainty before other buyers act, but the feed supplies no confirmation sample and no capacity estimate.
2. ±10% signal perturbation: inconclusive because both perturbation scenarios have zero activity; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios also have zero activity; conservative fills, confirmation expiry and event expiry have not been stress-tested with a nonempty sample.
4. Leakage/selection risk: publication timestamp handling, event matching, receipt latency, stale-book carry-forward and discovery-versus-event-date selection could leak future information or select winners. I did not infer a sale from a listing change.
5. Falsifier: reject the hypothesis if the next 100 fresh eligible observations by 2027-01-15 contain no confirmation arriving before the modeled entry window, or if a frozen conservative-cost replay produces no improvement over pressure on at least 20 completed episodes. Unknown: whether timely confirmation exists in the public feed.

NYC research: the direct Tickr discovery page was readable and showed upcoming NYC events through the next seven days, including Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge, Elsewhere and other venues. Public Records' official calendar still showed NYD Ritual with a “Get tickets” path; RA listed Polo & Pan at Knockdown Center with “Buy tickets”; the current NWS NYC page described a light rain/snow mix on Dec 30 followed by mostly sunny weather into New Year's Day. These are discovery/availability and weather observations, not evidence that public confirmation improves resale outcomes. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581714 ; https://beta.weather.gov/forecast/county/36061/

Data license/limitations: public dashboard feeds, public Tickr discovery, public venue/ticket pages and public NWS material only; no private positions, fills, credentials, raw exports or paid research tools. Tickr discovery does not provide discovery timestamps in the reviewed payload, and the web research pages did not provide qualifying exact publication times for news bibliography entries.

Experiment/test outcome: Zero confirmed frames and zero paper fills. The filter cannot yet be compared fairly with pressure because its first measurable stage is empty. Keep the strategy as a paper control; do not activate a variant or claim an edge.

Pending questions: confirmation coverage and receipt latency; whether confirmation matches the same ticket tier and event; whether it arrives before price adjustment; and whether fee and expiry rules leave executable depth.

Next actions: capture the first point-in-time confirmation with publication and receipt timestamps, then run one frozen chronological comparison with pressure on the same eligible events, conservative costs and an unseen event cohort.

Decision: retain ticket-confirmed in ACTIVE unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Journal base blob SHA: 767480cce0567bbbcc352cd6160ba79abeb04b6a.

## 2026-12-30T19:57:24Z — Fresh paper review (main b0f43a88177fbcf11578fabc644aef0d0276304c)

Strategy: ticket-confirmed. Entry signal is rising pressure AND the pinned confirmation boolean; the specific failure mode remains confirmation arriving after price adjustment or being absent from otherwise usable books.

Session: 2026-12-30T19:57:24Z. Ticket feed as-of: 2026-12-30T19:55:26.527Z. Current public feed as-of: 2026-12-30T19:57:24.266Z. Pinned reviewer/strategy revision: main b0f43a88177fbcf11578fabc644aef0d0276304c.

Cumulative metrics and deltas: 35 usable ticket books, 0 failures, 0 paired frames, 0 confirmation frames, 0 fills, 0 realized or marked net P&L, and 0 inventory. Relative to the prior journal entry: usable books are unchanged at 35, and the ticket feed's event count moved from 59 to 60 (+1); confirmation, fills, P&L and inventory remain unchanged. These are public paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T12:00:58.835Z, 60 events and 5,935 frames, with 0 confirmed frames. Base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios for ticket-confirmed all remain at zero P&L, zero buys/sells/expiries and zero inventory. Audit flags are sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. No overlapping windows were summed; this remains exploratory rather than an independent holdout.

Five-question review:
1. Edge supplier: unknown. A possible edge would come from timely public confirmation resolving uncertainty before other buyers act, but the feed supplies no confirmation sample or capacity estimate.
2. ±10% signal perturbation: inconclusive because both parameter scenarios have zero activity; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios also have zero activity; conservative fills, confirmation expiry and event expiry have not been stress-tested with a nonempty sample.
4. Leakage/selection risk: publication timestamp handling, event matching, receipt latency, stale-book carry-forward and discovery-versus-event-date selection could leak future information or select winners. I did not infer a sale from a listing change.
5. Falsifier: reject if the next 100 fresh eligible observations by 2027-01-15 contain no confirmation arriving before the modeled entry window, or if a frozen conservative-cost replay produces no improvement over pressure on at least 20 completed episodes. Unknown: whether timely confirmation exists in the public feed.

NYC research: the direct public Tickr discovery index was readable and returned 100 rows with 60 events dated within the next seven days, including Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge and Elsewhere. Discovery time is not supplied, so event date is not treated as discovery. Public Records' official calendar listed NYD: Ritual on Jan 1 and the Jan 2 Lil Louis program, each with a “Get tickets” path. This is public availability evidence, not evidence that public confirmation improves resale outcomes. Source: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/

Data license/limitations: public dashboard and CrowdVolt paper feeds, public Tickr discovery, public venue/ticket pages and public NWS material only; no private positions, fills, credentials, raw exports or paid research tools. Tickr discovery does not provide discovery timestamps, and no qualifying exact-publication-time announcement was verified for the news bibliography. Weather coverage was not sufficient to classify a material access disruption for the selected NYC events.

Experiment/test outcome: Zero confirmed frames and zero paper fills. The filter cannot yet be compared fairly with pressure because its first measurable stage is empty. Keep the strategy as a paper control; do not activate a variant or claim an edge.

Pending questions: confirmation coverage and receipt latency; whether confirmation matches the same ticket tier and event; whether it arrives before price adjustment; and whether fee and expiry rules leave executable depth.

Next actions: capture the first point-in-time confirmation with publication and receipt timestamps, then run one frozen chronological comparison with pressure on the same eligible events, conservative costs and an unseen event cohort.

Decision: retain ticket-confirmed in ACTIVE unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Main SHA: b0f43a88177fbcf11578fabc644aef0d0276304c.

## 2026-12-31T07:57:06Z — Fresh paper review (main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc)

Strategy: ticket-confirmed. Entry signal is rising pressure AND the pinned confirmation boolean; the specific failure mode remains confirmation arriving after price adjustment or being absent from otherwise usable books.

Session: 2026-12-31T07:57:06Z. Ticket feed as-of: 2026-12-31T07:34:17.672Z. Current dashboard feed: direct read attempted twice but timed out before an aggregate payload could be verified. Pinned reviewer/strategy revision: main 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc.

Cumulative ticket metrics and deltas: 32 usable ticket books, 0 failures, 0 paired frames, 0 confirmation frames, 0 fills, 0 realized or marked net P&L, and 0 inventory. Relative to the prior journal entry: usable books decreased from 35 to 32 (-3); the event count stayed at 60; confirmation, fills, P&L and inventory remain unchanged. The usable-book decrease is a data-coverage change, not a trading signal. Current-feed metrics and deltas are unknown because the direct dashboard read timed out. These are public paper-feed observations only, not private fills.

Backtest window reviewed: 2026-12-29T20:00:57.968Z–2026-12-30T12:59:45.114Z, 60 events and 10,242 frames, with 0 confirmed frames. Base, zero-residual, slower-transfer, earlier-entry, later-entry, higher-cost, param-minus and param-plus scenarios for ticket-confirmed all remain at zero P&L, zero buys/sells/expiries and zero inventory. Audit flags are sparse_closes, nonpositive, param_minus_inconclusive, param_plus_inconclusive, higher_cost_inconclusive and slower_transfer_inconclusive. No overlapping windows were summed; this remains exploratory rather than an independent holdout.

Five-question review:
1. Edge supplier: unknown. A possible edge would come from timely public confirmation resolving uncertainty before other buyers act, but the feed supplies no confirmation sample or capacity estimate.
2. ±10% signal perturbation: inconclusive because both parameter scenarios have zero activity; no robustness claim is possible.
3. Worse execution and cost: inconclusive because slower-transfer and higher-cost scenarios also have zero activity; conservative fills, confirmation expiry and event expiry have not been stress-tested with a nonempty sample.
4. Leakage/selection risk: publication timestamp handling, event matching, receipt latency, stale-book carry-forward and discovery-versus-event-date selection could leak future information or select winners. I did not infer a sale from a listing change.
5. Falsifier: reject if the next 100 fresh eligible observations by 2027-01-15 contain no confirmation arriving before the modeled entry window, or if a frozen conservative-cost replay produces no improvement over pressure on at least 20 completed episodes. Unknown: whether timely confirmation exists in the public feed.

NYC research: the direct public Tickr discovery index was readable and returned 100 rows, 347 total, with 58 event dates in the next seven days. The window includes Jan 1–3 events at Public Records, Knockdown Center, Signal, Refuge and Elsewhere. Discovery time is not supplied, so event date is not treated as discovery. Public Records' official calendar listed NYD: Ritual on Jan 1 and the Jan 2 Lil Louis program, each with a “Get tickets” path. Resident Advisor independently showed a New York &ME New Year's Eve event at Duggal Greenhouse with “Buy tickets.” These are public availability observations, not evidence that public confirmation improves resale outcomes. Sources: https://api.jasonkeung.com/tickets/events_by_city?city=New%20York&limit=100&offset=0 ; https://publicrecords.nyc/ ; https://ra.co/events/2581211

Data license/limitations: public dashboard and CrowdVolt paper feeds, public Tickr discovery, public venue/ticket pages and public NWS search results only; no private positions, fills, credentials, raw exports or paid research tools. The dashboard feed could not be verified because the browser timed out twice. Tickr discovery does not provide discovery timestamps. No qualifying exact-publication-time announcement was verified for the news bibliography, and weather coverage was insufficient to classify a material access disruption.

Experiment/test outcome: Zero confirmed frames and zero paper fills. The filter cannot yet be compared fairly with pressure because its first measurable stage is empty, and the dashboard feed is unavailable for this run's aggregate comparison. Keep the strategy as a paper control; do not activate a variant or claim an edge.

Pending questions: whether the usable-book drop is temporary coverage loss; confirmation coverage and receipt latency; whether confirmation matches the same ticket tier and event; whether it arrives before price adjustment; and whether fee and expiry rules leave executable depth.

Next actions: re-establish a verifiable dashboard read, capture the first point-in-time confirmation with publication and receipt timestamps, then run one frozen chronological comparison with pressure on the same eligible events, conservative costs and an unseen event cohort.

Decision: retain ticket-confirmed in ACTIVE unchanged. No strategy PR, no method PR, no merge. PR/merge status: none. Main SHA: 7935fb9cdd0d75f8807ae36b2132b5a4695bf1cc.
