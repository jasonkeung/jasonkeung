# Offline CrowdVolt maker simulation

Run from the research directory in an environment with the package installed, or set `PYTHONPATH=src`. The module only reads a local JSONL file and optionally writes private diagnostics. It has no connection to the live service.

```sh
python -m trading_research.tickets.maker PATH_TO_JSONL
python -m trading_research.tickets.maker PATH_TO_JSONL \
  --strategy spread --model conservative --cost base
python -m trading_research.tickets.maker PATH_TO_JSONL \
  --strategy distressed --model moderate --cost extra \
  --start-from "$FROM" --start-before "$UNTIL" \
  --diagnostics "$PRIVATE_DIR/new-events.jsonl"
```

By default one pass compares two strategies, three execution assumptions and three fee schedules, each with a separate $1,000 account. A cash control stays flat. The JSON report on stdout contains aggregates only. Keep the optional event diagnostics in a private directory outside the repository. The CLI creates a new file with mode 0600, refuses to overwrite and emits one JSON line per event per scenario. Treat both outputs as private research.

## Input and time

Supply one update per line in ascending `at` order, breaking ties by event and tier. Fields are `event`, `title`, `venue`, `city`, `start`, `at`, `tier`, `bids` and `asks`. Both times are ISO timestamps with UTC offset. Each side is an array of objects with dollar `price` and positive whole `qty`. The parser sums duplicate prices. An empty side, malformed level, off-tick price or locked/crossed book invalidates the tier and cancels its order. Identical repeated rows at one time are ignored. Conflicting simultaneous books, changed event schedules and backward clocks fail the run.

Use a completed event cohort. The default processes every event. `--start-from` includes starts on or after the given time and prevents earlier decisions. Earlier quotes can warm up the signal. `--start-before` excludes events starting at or after that time. Both accept ISO timestamps with offsets. Each invocation starts flat. There is no interpolation, backdating or use of later coverage to choose events. At end of file the clock advances through all expirations and payout releases without creating any further fills. A truncated capture can therefore exaggerate unsold losses.

## Strategies

* **spread** joins the best bid if selling at the current ask would cover entry and exit costs with a positive margin. It tests whether a patient seller can earn the spread after waiting for transfer.
* **distressed** improves the best bid by one tick after the ask falls at least 10% relative to the preceding valid update for that tier within 40 minutes. It requires the same positive net margin and a strictly passive price. This synthetic rule tests a possible urgency discount. A lower ask could also reflect falling demand.

Both post at the then-current best ask on the first valid same-tier update after transfer, even at a loss. Limits stay fixed until fill, cancellation or timeout. An unfilled order can be resubmitted on a subsequent eligible update. One order per event is allowed, and the first purchase fixes the tier and prevents re-entry. No exit is guaranteed.

## Evidence and queue

**The JSONL contains no execution records. Conservative runs therefore have zero fills.** Neither a smaller displayed quantity nor a missing level proves a transaction. The other models are hypothetical sensitivity tests, with no calibrated fill probabilities.

| Model | Volume allowed to consume the queue |
| --- | --- |
| conservative | Independent executions only, with the opposite aggressor at our exact price. |
| moderate | In the absence of a tape, the decrease in displayed quantity at the exact limit between valid updates, only if the level remains present and the opposing quote has not crossed our limit. Assume half of each such decrease traded, rounded down to whole units. Vary `--depletion-pct` from 0 to 100. This is a sensitivity assumption, not a calibrated probability. |
| optimistic | All qualifying depletion plus newly crossing opposing depth priced at our limit or better. A cross uses this source alone, then cancels any remainder. |

The default delay is five minutes. The first valid update for the same event and tier after the delay places the order. A marketable order at placement is rejected. Placement itself never fills. A later update is required, through minute 60 inclusive from submission. A gap longer than 40 minutes between resting observations cancels the order. A crossing update without qualifying execution evidence cancels the remainder in every model. Unlike a marketable limit replay, a passive order can wait through several non-crossing updates.

All displayed units at the limit at placement are ahead, plus optional extra queue stress. Additions join behind. Each interval consumes queue ahead first and can fill only the remaining order size, always at the posted price. Residual depth losses remove orders behind first, then reduce queue ahead to at most current displayed depth plus the extra queue allowance. A disappearing level alone only removes queue. New depth can build behind the order before a subsequent decrease. The historical book excludes our hypothetical order. We assume no market impact or hidden priority beyond the stated stress.

For synthetic tests or a separate verified tape, call `Simulator.step(quote, executions)` with a `Quote` from `parse(row, tick)` and the executions for that exact event and tier. Each `Execution(trade_id, at, aggressor, price, qty)` has a unique ID within the tier, an aware timestamp, aggressor `buy` or `sell`, integer cents and whole units. Only prints in the interval after the preceding observation through the current one can count. Duplicate IDs are ignored and future prints rejected. Supply an empty list for tape intervals without trades. Passing any list disables both quote proxies for that interval. Fill accounting uses the current observation time. The CLI never synthesizes a tape.

## Portfolio and reporting

* Buy decisions begin seven days before start. Orders must leave time for placement and a subsequent fill by 48 hours before start. Pending buys reserve their full cost. The event cap is $200 including fees. No shorts or borrowing.
* One separately transferable ticket is assumed. Larger `--quantity` values test partial fills under the same total event cap. The transfer lock lasts 24 hours after the latest partial purchase. Sales realize P&L immediately, but the net proceeds stay locked until 72 hours after start. Unsold units lose their full cost at start.
* Base costs on each side are 5% rounded up to cents plus 25 cents per unit. Extra costs use 7.5% plus 25 cents. Zero removes both. These are assumptions. Net sale proceeds have a zero floor. Costs affect entry eligibility as well as realized results.
* Stress parameters include `--tick-cents` (1), `--extra-ahead` (0), `--quantity` (1), `--latency-minutes` (5), `--ttl-minutes` (60) and `--transfer-hours` (24). For the shorter research window use `--ttl-minutes 40`.
* Money is in integer cents. `attempts` counts submitted orders on both sides. Evidence counters, purchases, sales, cancellations by unit and expiries count tickets. `partial_fills` counts fill updates leaving a remainder. `drawdown` measures peak-to-trough realized P&L. `peak_reserved` and `peak_locked` measure separate capital constraints. `largest_spend_bps` is the largest event's share of gross purchase cost in basis points. Optional counters absent from a result are zero.

Keep losing scenarios in the comparison. Sparse quote updates obscure order priority, cancellations and execution timing. Even a profitable hypothetical replay cannot establish a tradable edge.

For quiet portfolios, compare `queued`, `queue_updates`, `timeout_before_queue` and `timeout_resting`. A quote confirming placement cannot also prove a subsequent trade. The first count is orders, the second is subsequent valid book updates and the timeout counts distinguish missing placement evidence from a lack of qualifying fills.
