# Paper research lessons

First review, 2026-12-29 UTC. These observations explain past decisions. Recheck the current feed and [strategy journals](https://github.com/jasonkeung/jasonkeung/tree/trading-research-journal/projects/trading/journal) before using them. The pilot windows have already been examined and cannot serve as final holdouts.

## What to measure before changing a strategy

When P&L is flat, find the first stage where observations disappear. Count distinct underlying events alongside totals. If the public feed lacks a count, mark it unknown and propose the smallest diagnostic that would answer the question.

| Observation | Next check | Decision it supports |
| --- | --- | --- |
| New US listings appear on consecutive pages | Deduplicate stable IDs, record page overlap and distinguish creation time from start time or first observation. | Report partial coverage when creation order or pagination is uncertain. |
| No breakout orders | Check continuous warmup, eligible markets, trade volume and the count passing each entry condition. | Separate missing inputs from a rare signal before changing thresholds. |
| Many maker orders, no fills | Compare quote lifetime and queue ahead with eligible opposing trades at the limit. Check cancellations, gaps and halts. | Diagnose execution before ranking makers. A touched quote alone cannot establish a fill. |
| Adaptive and fixed makers behave alike | Check label maturity and warmup per market. Compare actual tick-rounded quotes after warmup. | Aggregate training counts cannot show that any given market is ready. |
| Ticket pressure never enters | Count fresh same-tier pairs, pressure triggers, affordable quotes, delayed confirmations and withdrawals. | Identify whether coverage, the signal or transfer and execution rules bound the sample. |
| No news-confirmed entries | Check publication and receipt times, event matching, signal expiry and overlap with valid quotes. | With no confirmed frames, the incremental value of news remains untested. |
| A stress scenario has no trades | Compare eligible events, submissions, closes and unresolved inventory against the base case. | A zero return from abstaining cannot establish robustness. |

## Decisions worth remembering

**US breakout.** The pilot screened for a new one-hour midpoint high or low and modeled a delayed purchase at the displayed ask followed by resale at the bid. Two batches covered different contracts over the same day. They share market conditions and selection bias. Keep the price-only rule as a comparison. The live breakout also requires volume, which the screen could not test. Next compare the two rules on the same timestamped trade and book stream, including missed exits and costs. Freeze the universe before the test.

**CrowdVolt.** Keep timing-only entry as an offline benchmark after [its retirement](https://github.com/jasonkeung/jasonkeung/pull/124). The decision prioritized research time. It does not establish that buying before an event always loses money. Compare pressure with and without confirmation on the same eligible events. A listing can disappear because it was withdrawn. Never infer a sale from disappearance, interpolate continuous availability between snapshots or backfill historical news with knowledge acquired later.

**Costs.** Tickr collects quotes. CrowdVolt sets the economic terms. Check the buyer total and seller proceeds for the same ticket type, quantity and time before treating any fee schedule as verified. Adding fees to an all-in price can double count costs. Changing fees can also change entry eligibility, so report changes in trade count alongside P&L. See [ticket price assumptions](ticket-paper.md#assumptions-and-private-settings).

## Keep comparisons honest

- Record the strategy version, feed timestamp, session boundary and replay window separately. A US worker deployment resets paper balances. Compatible adaptive weights and sample counts survive, while historical replays start cold. Ticket recovery replays recorded eligibility. A new ticket strategy can have historical simulations before its first live entry.
- US recording is off by default. Scheduled researchers can [screen selected dates and markets using public data](../README.md#polymarket-us) in temporary scratch, then validate maker fills in forward paper trading. Only authorized operators can request private recordings and replays. Check saved report dates and build identity before attributing results to a change. Never pool overlapping sessions or add cumulative P&L snapshots.
- Treat posts, model suggestions and headline returns as leads. State who would pay for the proposed edge, why they would continue and how much size the book could absorb. A price gap across venues also requires matching resolution rules and executable depth before making an arbitrage claim.
- Use the [evaluation criteria](strategy-and-alpha-evaluation.md) for promotion decisions. Diagnostic flags guide investigation. Passing a screen or collecting many fills in one event cannot establish independent replication.

## Handoff to the next review

Keep durable methods here and dated decisions in the journal for each exact feed ID. Before activating a new ID, check that its journal exists. A missing file blocked the first ticket review. Follow the scheduler's write limits and report missing files rather than guessing another name.

The independent reviewer reports objections privately. Its schedule alone does not deliver those objections to the strategy researchers. Use the shared feed audit flags for repeatable checks and record any verified follow-up in the appropriate journal.

Each entry should explain what changed, what remains unknown and the next observation that could reverse the decision. Include the strategy-specific hypothesis and a dated outcome in the dashboard's [journal format](../REVIEWER.md#editable-research-methods). Check that the actual text is specific to the strategy before verifying the write. A byte-for-byte match can still preserve an unfilled template.

Keep raw observations, execution records, private experiment results, tuned parameters and credentials outside the public repo. Publish general methods and safe decision summaries only.
