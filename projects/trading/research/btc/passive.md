# Passive paired accumulation on Kalshi BTC five-minute markets

`btc-passive` replays **one KXBTC5M contract per invocation**. It reads NDJSON on stdin and writes one JSON report on stdout. It uses no credentials, network calls or live orders. The simulator joins the two best bids and credits only the part of a qualifying trade that exceeds the queue ahead. **Minute bars, candle volume, price touches and quote changes cannot earn fills.**

## Synthetic example

Run from `projects/trading` with the following synthetic tape. The timestamps use a zero origin for readability.

```sh
cargo run --quiet --locked --manifest-path engine/Cargo.toml -- btc-passive <<'NDJSON'
{"ticker":"KXBTC5M-DEMO","open_ms":0,"params":{"clip_fp":100,"inventory_cap_fp":200}}
{"ticker":"KXBTC5M-DEMO","kind":"quote","ts_ms":0,"yes_bid":48,"yes_size_fp":150,"no_bid":50,"no_size_fp":200}
{"ticker":"KXBTC5M-DEMO","kind":"quote","ts_ms":150,"yes_bid":48,"yes_size_fp":500,"no_bid":50,"no_size_fp":500}
{"ticker":"KXBTC5M-DEMO","kind":"trade","ts_ms":200,"trade_id":"A","taker_outcome_side":"no","yes_price":48,"count_fp":250,"is_block_trade":false}
{"ticker":"KXBTC5M-DEMO","kind":"trade","ts_ms":220,"trade_id":"B","taker_outcome_side":"yes","yes_price":50,"count_fp":250,"is_block_trade":false}
{"ticker":"KXBTC5M-DEMO","kind":"settlement","ts_ms":300100,"winner":"no"}
NDJSON
```

At 120 ms the orders join behind 1.50 YES and 2.00 NO. The later additions join behind us. A fills 1.00 YES at 48¢ and B fills 0.50 NO at 50¢. Half a pair earns 1¢ gross. The unmatched 0.50 YES cost 24¢ and expire worthless, leaving **−23¢** overall (`settled_pnl_micros = -230000`). This is an accounting example, with no measured trading performance.

## Tape contract

Use integer Unix milliseconds on one consistent exchange clock. Line 1 specifies `ticker`, `open_ms`, and optionally `params`. Every subsequent line repeats that ticker and supplies `kind` and `ts_ms`. Preserve exchange order within each millisecond. Times must be nondecreasing. Market events must fall in `[open_ms, open_ms + 300000)`. Supply at least one valid quote. Missing fields, unknown event kinds, invalid values and duplicate trade IDs fail the replay.

Prices are integer cents from 1 to 99. **Every quantity ending in `_fp` is an integer number of hundredths of a contract**, from 1 through 100,000,000 on input. Convert Kalshi decimal strings exactly, e.g. `"2.75"` contracts becomes `275`, and `"0.4800"` dollars becomes `48`. Discard incompatible markets or invalid observations with a gap marker. Rounding displayed depth down would improve simulated priority.

| Kind | Additional fields and meaning |
| --- | --- |
| `quote` | `yes_bid`, `yes_size_fp`, `no_bid`, `no_size_fp` are simultaneous best prices and displayed quantities. Bids must sum to less than 100. NO bid equals 100 minus the YES ask in cents, with the YES ask size. |
| `trade` | Require a unique nonempty `trade_id`, `taker_outcome_side` of `yes` or `no`, `yes_price`, `count_fp` and boolean `is_block_trade`. A NO aggressor hits the YES bid at `yes_price`. A YES aggressor hits the NO bid at `100 - yes_price`. Block trades never advance either queue. See [Kalshi trades](https://docs.kalshi.com/api-reference/market/get-trades). |
| `gap` | No extra fields. Use for feed outages, sequence gaps, halts, ambiguous ordering or missing book sides. Clears orders and queue state while retaining fills and inventory. |
| `settlement` | Optional last line at or after close. Set `winner` to the official binary result, `yes` or `no`. Omit if unknown. |

Use an ordered, complete top-of-book feed with corresponding aggressor prints for the same ticker. The simulator validates fields but cannot authenticate provenance or detect every dropped event. Do not mix delayed snapshots with earlier prints, infer aggressors from candle direction, or convert the minute history or whole-contract polling sample into a queue tape. An input with only sized quotes returns zero fills.

The optional `tape.py` adapter uses fractional sizes and local millisecond receipt times from `capture.py` plus historical trade times. It is a plumbing diagnostic only. It cannot provide a continuous exchange sequence, and clock skew can misorder events. Do not infer a production fill rate from its results.

## Strategy and timing

| Parameter | Default | Meaning |
| --- | ---: | --- |
| `submit_ms` | 120 | Submit latency, 0 to 300000 ms |
| `cancel_ms` | 120 | Cancel latency, 0 to 300000 ms |
| `max_age_ms` | 1000 | Maximum quote age, 1 to 5000 ms |
| `clip_fp` | 100 | Maximum order size |
| `inventory_cap_fp` | 200 | Maximum absolute difference between YES and NO quantities |
| `side_cap_fp` | 400 | Cumulative purchases per outcome including completed pairs |
| `pair_cap_cents` | 98 | Maximum gross combined price, 2 to 99 cents |
| `stress_maker_fee` | false | Optional hypothetical maker fee scenario |

- At each quote, join each eligible bid with at most one order per outcome, including pending and canceling orders. Require the price plus the opposite bid, each unmatched opposite lot price and any working opposite price to pass the pair cap separately. Size for remaining side and inventory capacity assuming the opposite order never fills. A completed order can replenish only on another quote.
- Join behind the full displayed quantity at arrival, using the last quote at or before that time. Skip an arrival if that price is no longer visible at the best bid. No print at or before arrival counts. Later size decreases give no priority credit and increases join behind. Only exact-price, opposite-aggressor prints at a still-visible bid consume the original queue, then the remaining order, once per print.
- Request cancellation when the bid moves or the price test fails. The deadline is `max(request_ms, arrival_ms) + cancel_ms`. A qualifying print before that deadline can still fill. Cancellation wins a tie. Replacement waits for a new quote after cancellation takes effect and loses priority.
- A quote older than `max_age_ms` resets both queues before processing the next market event. Resets discard uncertain orders and may hide adverse fills. They do not model guaranteed successful exchange cancellations. No fills are extrapolated past the tape. Order counters reflect transitions processed by market events through the last observation.

## Fees and report

Checked **2026-12-31** against [KXBTC5M series metadata](https://external-api-read.kalshi.com/trade-api/v2/series/KXBTC5M), [series fee changes](https://external-api-read.kalshi.com/trade-api/v2/series/fee_changes?series_ticker=KXBTC5M&show_historical=true) and the [Kalshi fee schedule](https://kalshi.com/fee-schedule). The series returned `fee_type=quadratic`, `fee_multiplier=1` and no listed changes. Standard resting fills carry **zero maker fees**. The multiplier applies to the taker formula here. This replay never takes liquidity. Recheck the applicable schedule for other dates.

With `stress_maker_fee=true` the engine instead applies the [designated-series maker formula](https://kalshi.com/docs/kalshi-fee-schedule.pdf) of `0.0175 × contracts × p × (1 − p)` dollars, with price `p` in dollars. It uses the shared direct-member fee routine with per-order rounding state across partial fills. This sensitivity test leaves the gross entry threshold unchanged.

The report echoes the effective config, trade and order counts, queue consumed, and individual fills with trade ID, arrival and print times, depth ahead immediately before the print, price, quantity, fee and pending-cancel flag. Quantities use the same hundredths as input. Monetary fields ending in `_micros` use millionths of a dollar.

Match purchases FIFO. `paired_gross_pnl_micros` includes only completed pairs before fees. `unpaired_cost_micros` is the premium on excess inventory. Each `pnl_if_*_micros` equals the winning quantity times $1 less **all** premiums and fees. `settled_pnl_micros` and `winner` remain null without settlement. Include zero-fill and one-sided rounds when evaluating results. Top-of-book replay cannot establish actual queue position, market impact or profitability.

Run the regression tests with `cargo test --locked --manifest-path engine/Cargo.toml btc::passive`.
