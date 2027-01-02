# BTC five-minute experiments

The [original claim](https://x.com/ninedol/status/2138709949270159802) suggests that cheap bets explain a public wallet's profits. A different hypothesis is that trading both sides during reversals creates enough profitable pairs to cover the loss on unmatched positions. Evaluate the entire inventory at resolution. Neither the wallet's trade count nor its percentage of winning sides measures that edge.

This suite runs offline. The separate [live paper worker](../../paper/btc.py) now runs the three taker policies, both spot models and the cheap control. Passive replay remains offline. International Polymarket is an observational data source. Kalshi KXBTC5M is the US test market. Its [contract](https://assets.kalshi.com/contract_terms/CRYPTO.pdf) uses CF Benchmarks averages. A spot exchange, international market outcome and Kalshi settlement can disagree.

## Reproduce the first experiment

Start in `projects/trading` with Python 3.12 and Rust. Keep downloads, caches and individual fills outside Git.

```sh
cargo build --locked --manifest-path engine/Cargo.toml
python3 research/btc/kalshi.py
engine/target/debug/trading-engine btc-replay < /tmp/btc-kalshi.jsonl > /tmp/btc-ledger.jsonl
python3 research/btc/summary.py < /tmp/btc-ledger.jsonl
python3 research/btc/sensitivity.py /tmp/btc-kalshi.jsonl
```

[Input provenance and coverage](kalshi.md) · [Policy definitions](pairs.md)

Each sorted input line contains one non-overlapping five-minute round, a final binary outcome and pre-close quotes. The policy sees only elapsed time, quotes through the current observation, volume and previous fills. The Rust simulator submits a one-unit limit at the displayed offer, then checks the first quote at or after the assumed delay. An adverse price or missing offer cancels the order. Candle confirmation requires the exact delayed minute. The simulation assumes a unit at a quoted price even when candle data cannot establish size. No interpolation or fill on the decision quote. The 60s and 120s delays describe a sampling experiment. They are much longer than typical matching latency.

Each strategy can acquire four units per side each round. Each unit pays the conservative non-direct-member single-order [Kalshi taker fee](https://kalshi.com/docs/kalshi-fee-schedule.pdf) rounded up to a cent. No rebates. Settlement pays $1 per winning contract. FIFO pairs and remaining directional positions partition the same net P&L. No additional merge income. The report uses integer cents and drawdown at settlement only. This is a fixed-unit diagnostic without compounding, collateral recycling or annualization.

## Initial sample, December 28–31, 2026 UTC

897 settlements, 3,580 pre-close minute observations. The first six columns describe the 60-second baseline. The last column reruns the policy requiring both sides and at least one whole contract of bar volume at decision and confirmation. Volume can trade elsewhere in the book.

| Policy | Units filled | Pairs | Paired net | Residual net | Total net | Stricter net |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Paired | 876 | 28 | $15.56 | −$42.38 | −$26.82 | −$18.60 |
| Inventory | 776 | 28 | $15.56 | −$40.68 | −$25.12 | −$19.40 |
| Reversal | 18 | 0 | $0.00 | −$0.25 | −$0.25 | $0.07 |
| Cheap control | 339 | 0 | $0.00 | −$12.02 | −$12.02 | −$4.98 |

The control buys at most one side at 10¢ or below. The reversal policy has only eight fills under the stricter filter. With at most four frames, it cannot complete a pair after waiting for three observations and a confirmation. At 120s none of the policies can finish both legs. Even at 60s a decision at second 240 has no later executable frame. Consequently the last-minute inventory concession cannot help on this grid. Minute samples primarily test the risk of carrying unmatched units. Live pilots measure execution uncertainty. This evidence does not establish profitability.

## Sample higher frequency quotes locally

```sh
python3 research/btc/capture.py --seconds 900 > /tmp/btc-depth.jsonl
# Once the sampled contracts have settled
python3 research/btc/capture.py --settle < /tmp/btc-depth.jsonl > /tmp/btc-rounds.jsonl
engine/target/debug/trading-engine btc-replay < /tmp/btc-rounds.jsonl > /tmp/btc-depth-ledger.jsonl
python3 research/btc/summary.py < /tmp/btc-depth-ledger.jsonl
# Set TICKER to one settled ticker from the file
python3 research/btc/tape.py "$TICKER" < /tmp/btc-rounds.jsonl > /tmp/btc-tape.jsonl
engine/target/debug/trading-engine btc-passive < /tmp/btc-tape.jsonl
```

The finite public REST sampler records two-sided top-of-book snapshots roughly every three seconds, filtering slow or aged responses. It omits unusable snapshots and rounds without coverage. Discard partial first and last rounds for performance evaluation. Depth replays require a whole displayed unit at both observations and test one- and five-second minimum delays, expiring after ten seconds. These are sampled opportunities without continuous book sequence guarantees. The passive replay combines observed size with actual public aggressor prints using exchange timestamps for trades and local receipt times for snapshots. Clock skew, publication delay, hidden queue changes and missing trades remain concerns. Never generate queue fills from minute candles.

## Decision rule

Freeze policy parameters before the next collection. Compare matched rounds at the same size, including zero-trade rounds. Track missing data, fees, residual inventory, drawdown and daily concentration. The summary emits an exploratory daily bootstrap after 14 UTC dates. Partial days, serial dependence and multiple testing limit its interpretation. Require independent forward data, positive returns after stricter execution, and stability across regimes before replacing an existing pilot. Reserve a fresh chronological holdout for any tuned variant.

## Wallet reconciliation and spot models

The [independent audit](forensics.md) separates gross trading returns from position and economic P&L, tests the maker claim and compares international outcomes with Kalshi. Use the [wallet reconstruction](wallet.md) to reproduce cash-flow attribution. Rebate credits and realized proceeds from paired shares must each be counted once.

The [spot study](spot.md) trains on the earlier day, leaves a settlement gap, then evaluates the following day. To pass those estimates into the same Rust engine, run these commands from `projects/trading`.

```sh
python3 research/btc/spot.py
python3 research/btc/signals.py > /tmp/btc-estimates.jsonl
engine/target/debug/trading-engine btc-replay < /tmp/btc-estimates.jsonl > /tmp/btc-forecast-ledger.jsonl
python3 research/btc/summary.py < /tmp/btc-forecast-ledger.jsonl
# For later depth samples, keeping the original calibration
python3 research/btc/signals.py --depth /tmp/btc-rounds.jsonl --fetch-depth-spot > /tmp/btc-later.jsonl
engine/target/debug/trading-engine btc-replay < /tmp/btc-later.jsonl > /tmp/btc-later-ledger.jsonl
```

The impulse policy tests the next-minute price estimate as a directional signal at second 180. The nowcast policy estimates the settlement probability during the last minute. Each requires a two-sided quote and at least two cents of estimated edge after the one-unit fee, then a later confirmation before entering. Each holds a maximum of one contract to resolution. The impulse model targets a quote, so treating it as settlement value is itself a hypothesis. Its exact sample time can be absent in irregular depth data.

On the 264 later rounds the impulse model never cleared the cost threshold. The nowcast submitted 49 hypothetical orders at second 240. The historical sampling grid has no later pre-close quote, so none could fill. Shorter delays require higher-frequency evidence. The [passive model](passive.md) is a separate queue simulation driven by prints and sized quotes. It cannot be evaluated from the 897 candle records.

## Short-interval smoke test

On December 31, 2026 UTC, the local sampler observed 83 and 71 two-sided snapshots for the Kalshi rounds ending 23:15 and 23:20 respectively. Both subsequently finalized. In the first round, the nowcast bought one YES at 11¢ with 1¢ in fees, then lost 12¢ at settlement. The second round lacked two-sided samples during the final minute. Across both rounds the paired policy lost $1.32 and the inventory variant lost $0.80. These tiny, incomplete samples exercise the execution path only.

A separate partial first-round sample joined 17 millisecond-stamped fractional-size quotes to the 290 public prints from that round. No trade met the passive queue criteria under the default one-second freshness cutoff. The quote spacing exceeded that cutoff. This checks that missing evidence produces no fills, and tells us little about the true fill rate.

## Forward paper experiment

The [BTC dashboard](https://jasonkeung.com/trading?venue=btc) reports six additional $1,000 accounts alongside the existing ten prediction-market pilots. The US worker launches a separate process with a stripped environment and public GET access. Set PAPER_BTC=0 to stop it. No exchange orders or keys are used. SQLite in the private data volume preserves each fill, settlement, five-minute equity and open-round checkpoint across restarts.

Approximately every four seconds, the worker samples Kalshi best prices and displayed sizes. A simulated purchase must still be executable at its limit or better after 3–10 seconds, with a whole displayed contract. The per-round maximum is four units per side. Unmatched units use available exit bids less fees, with a zero mark on missing depth. This can temporarily inflate drawdowns. Binary payouts require the finalized Kalshi result. Missing results keep inventory open. The dashboard shows the latest 50 fills and settlements per account.

Kraken public trades feed the two spot policies. The frozen research fit uses a $4 basis uncertainty and a price impulse coefficient of −0.008376. The live impulse window covers seconds 180–189 to accommodate polling. Exact timestamps, quotes, fees and fills can differ from historical diagnostics. Avoid interpreting the nowcast as a direct BRTI feed. Keep the passive strategy offline until continuous depth and aggressor prints can be synchronized.
