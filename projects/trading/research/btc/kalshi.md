# Kalshi BTC five-minute replay input

From `projects/trading`, using Python 3.12 and the standard library, run

```sh
python3 research/btc/kalshi.py
python3 research/btc/kalshi.py --offline --output /tmp/btc-kalshi-check.jsonl
cmp /tmp/btc-kalshi.jsonl /tmp/btc-kalshi-check.jsonl
```

The default interval runs from 2026-12-28 18:20 through 2026-12-31 23:05 UTC.
Use `--start` and `--end` with offset-aware ISO timestamps on five-minute
boundaries. Selection uses `start < close_time <= end`. The output is replaced
atomically. The downloader makes serial public GETs with at least 350 ms
between requests and backs off on transient errors. Each URL's SHA-256 names
its cached response under `/tmp/btc-kalshi-cache/public`. Use a fresh
`--cache` directory for a new snapshot, especially after an archive cutover,
late settlement or fee change. Offline mode fails on cache misses.

The [market list](https://docs.kalshi.com/api-reference/market/get-markets)
supplies outcomes, including rounds without usable quotes. A request spanning
the [archive cutoff](https://docs.kalshi.com/getting_started/historical_data)
also scans historical KXBTC5M markets, which lack a server-side date filter.
The sample only needed recent endpoints. Archived candles require a separate
[GET per market](https://docs.kalshi.com/api-reference/historical/get-historical-market-candlesticks).
An archive candle 404 is cached as null and counted as missing.

## Settlement and time

The [series](https://external-api-read.kalshi.com/trade-api/v2/series/KXBTC5M)
uses CF Benchmarks. The [market rules](https://external-api-read.kalshi.com/trade-api/v2/markets/KXBTC5M-26DEC311805-05)
compare two 60-second arithmetic averages of BRTI, one immediately before
open and the other immediately before close. Kalshi publishes values rounded
to two decimal places. YES wins if the final average equals or exceeds the
opening target. The [contract terms](https://assets.kalshi.com/contract_terms/CRYPTO.pdf)
provide for NO if the required source data is incomplete or unavailable.
The downloader takes the official binary result, verifies the dollar payout,
and checks `expiration_value >= floor_strike` when both values exist. It does
not reconstruct BRTI from a spot exchange. An unexpected rule, payout, grid
or comparison stops the export.

Each JSON line has `ticker`, `start`, `end`, `yes` and `frames`. Rounds and
frames are chronological. All times are Unix seconds UTC. The interval uses
`open_time` and `close_time`. In this sample `expected_expiration_time` was
five minutes later than close. The outcome is a label for scoring only.
Actual settlement follows close, so a replay cannot assume the result or
released funds are available at the next open.

## Frames and fees

* `at` is the [one-minute candle](https://docs.kalshi.com/api-reference/market/batch-get-market-candlesticks)
  end. Only minutes 1 through 4 qualify. There is no synthetic first bar,
  forward fill or final-minute lookahead. Missing bars are omitted. An
  empty array preserves a known outcome. Gaps without outcomes get no rows.
* `bid` and `ask` are YES bid and ask closes in cents. A missing bid is 0
  and a missing ask is 100. Every sampled [price grid](https://docs.kalshi.com/getting_started/fixed_point_migration)
  specified a single $0.01 step. The exporter rejects sub-cent prices.
* `volume` floors the bar's contract count to an integer. It measures trades
  throughout that minute. Quote sizes, queue position, arrival latency and
  executable volume at the close are unknown. Even a two-sided close with
  positive volume cannot establish a fill.
* The series reported quadratic fees with multiplier 1. The
  [fee history](https://external-api-read.kalshi.com/trade-api/v2/series/fee_changes?series_ticker=KXBTC5M&show_historical=true)
  returned no changes. The [fee schedule](https://kalshi.com/docs/kalshi-fee-schedule.pdf)
  gives a taker fee of `0.07 × quantity × p × (1 − p)` dollars for price
  `p` in dollars, no default maker fee and no settlement fee. Fees are
  excluded from JSONL. For one whole-contract fill at 50¢, direct-member
  rounding costs 1.75¢ and non-direct rounding costs 2¢. The
  [rounding rules](https://docs.kalshi.com/getting_started/fee_rounding)
  round the model fee up to a microdollar, then align balances to $0.0001
  for direct members or $0.01 for non-direct members. An order can receive
  rounding rebates across fills.

## Sample audit

On December 31 the public index returned no earlier KXBTC5M market and the
archive was empty. The default download took 25 GETs. Offline regeneration
matched SHA-256 `7014669059c29159696497ffbd72a236c72cade338986b0341a6307a78695077`.

* 897 results (447 YES, 450 NO). All matched the published comparison and
  payout, with no ties. All 895 adjacent pairs shared the same boundary
  BRTI value. No result was listed for the 24 slots from 08:00 to 10:00 UTC
  on December 31. The reason is unknown.
* 3,580 of 3,588 possible pre-close bars. 893 rounds had all four.
  December 28 starts at 18:25, 18:35, 18:50 and 20:30 UTC had 3, 1, 2 and
  2 bars respectively. Single-market queries confirmed the batch gaps.
* 2,985 bars had both sides, 284 lacked the bid and 311 lacked the ask.
  Of the two-sided bars, 2,811 had positive whole-contract volume.
* 2,851 bars had fractional volume. Flooring reduced the total from
  3,875,421.90 to 3,874,004 contracts. Two bars dropped from positive
  fractional volume to zero.
