# BTC five-minute settlement and spot signals

## Contract and reference price

[Kalshi's contract terms](https://assets.kalshi.com/contract_terms/CRYPTO.pdf)
and the [KXBTC5M market record](https://api.elections.kalshi.com/trade-api/v2/markets/KXBTC5M-26DEC311805-05)
give a YES when the BRTI average over the 60 seconds before close is **at least**
the corresponding average before open. The record specifies 60 observations and
rounding to two decimals. For example, the market closing at 23:05 UTC on
December 31, 2026 recorded a $49,520.07 target and $49,398.15 final value, so
NO won. Across the 552 markets in the two days below, all published outcomes
matched the comparison of `expiration_value` and `floor_strike`. None were ties.

[CF Benchmarks](https://www.cfbenchmarks.com/data/indices/brti) aggregates
multiple order books. Its 5 Hz publication rate does not imply 300 settlement
observations. Kalshi documents a [roughly 1 Hz feed](https://docs.kalshi.com/websockets/cfbenchmarks-value)
and [entitled historical access](https://docs.kalshi.com/cfbenchmarks/rest-passthrough).
The quarter-hour average field on that feed cannot supply every five-minute
window. Exact tick selection needs reconciliation against Kalshi's published
fixings before using licensed ticks.

## Replay design

Use [Kraken XBT/USD trades](https://docs.kraken.com/api-reference/market-data/get-recent-trades)
as a single-venue proxy for **both** averages. No finalized strike, expiration
value or result enters a holdout forecast. At integer second `s`, take the last
print in `[s-10, s)`. Each window uses second ends `T-59` through `T`.
Round each complete proxy average half up to cents. Half-cent ties follow this
model convention because the market record only specifies nearest cent.
Require every opening and already-observed closing sample. A gap causes an
abstention, never a backfill from later trades.

Both models stop reading spot two seconds before the decision. This fixed
latency allowance uses exchange timestamps. Actual receipt times are unknown.
Estimate per-second volatility as the root mean square of USD changes over the
preceding 600 seconds, requiring 540 valid adjacent pairs.

- **Rolling nowcast.** For any decision in the last minute, retain observed
  seconds and project the latest eligible price across the remaining `n`.
  Under independent Gaussian increments the forecast variance of the mean
  is `sigma² × (g + sum(k² for k=1..n) / 3600) + basis_sd²`, where `g`
  counts lagged seconds before the averaging window. Each future shock
  affects a different number of samples. Convert this distribution to a YES
  probability at the opening target less half a cent. Select the residual
  USD scale from 1, 2, 4, 8, 16 and 32 by minimizing training Brier score
  on completed proxy margins versus official results. The optional `strike`
  parameter is for an independently timestamped opening target.
- **Spot lead–lag.** At minute three, take the trailing ten-second Kraken move,
  divide by `sigma × sqrt(10)` and clip to ±3. Regress the next minute's
  change in Kalshi YES midpoint on this signal through the origin in training.
  Add the fitted change to the current midpoint and clip to [0, 1]. Compare
  against an unchanged midpoint on the same future quotes. Separately score
  both against settlement even if a future quote is missing. Require
  `0 < bid < ask < 100` at each evaluated quote.

The first day starts December 29, 2026 at 23:00 UTC. Freeze parameters on
December 30 at 23:00 UTC, dropping the last training window so its settlement
cannot cross the cutoff. The latest included outcome was published at
22:55:06.874467 UTC. Test through December 31 at 23:00 UTC. The Kalshi data
has no windows from 08:00 to 10:00 UTC on December 31. This leaves 287 training
and 264 test markets before data quality filters. Each horizon contributes at
most once per market. Samples overlap across horizons.

## Holdout results

**Neither forecast shows a trading edge.** At 60 seconds remaining, only
122 of 238 nowcasts had a corresponding two-sided quote. On this matched
sample the model got 85.25% correct with a Brier score of 0.10196. The
midpoint got 86.89% correct and scored 0.10096. Lower Brier is better.
The other 116 markets were all correctly classified by the model, which
explains why using all predictions gives a much higher accuracy.

| Remaining | Forecasts | Rolling accuracy | Last print accuracy | Rolling Brier | Two-sided quotes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 60 s | 238 | 92.44% | 92.44% | 0.05233 | 122 |
| 30 s | 226 | 95.58% | 95.58% | 0.03256 | 0 |
| 10 s | 222 | 98.65% | 95.50% | 0.01328 | 0 |

The last-print control compares the latest eligible Kraken print against the
same opening proxy. At ten seconds, rolling the observed samples into the
projection gave 219 correct calls versus 212 for that control. The minute
candles give no price at either of the two later decisions. Even for the
first decision, the midpoint supplies a forecast benchmark with no evidence
of fillable size.

The spot coefficient was **−0.838 cents per standardized move**, fitted on
124 training quote changes. Its sign suggests mild reversal in training.
On 135 matched test pairs, next-minute root mean square error was 29.689¢
versus 29.727¢ for an unchanged midpoint. Among 225 eligible minute-three
observations, settlement Brier was 0.11807 versus 0.11792 for the midpoint.
This small change in quote error gives little reason to infer predictive
leadership from one day of coarse snapshots.

The replay used 315,778 distinct Kraken prints including warm-up. Only 153
training markets had complete opening and closing proxies, yielding a fitted
residual scale of $4. On the test day, **217 of 220** complete proxy comparisons
agreed with Kalshi. This last check uses data through close and measures
proxy error only. Missing or stale data can bias every subset. A useful next
test would pair timestamped BRTI with fresh depth on both sides and measure
performance after latency, spread and fees. No orders, fills or P&L are
inferred here.

## Reproduce

From the research directory, run the following with Python 3.12. The first
two commands read public history and keep data under `/tmp`. For cached runs
append `--offline` to each. The spot command accepts a different `--kalshi`
JSONL path and a UTC epoch `--split` with 24 hours of coverage on either side.

```sh
python btc/kalshi.py
python btc/spot.py
python -m pytest -q tests/test_btc_spot.py
ruff check btc/spot.py tests/test_btc_spot.py
```
