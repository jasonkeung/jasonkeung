# Prediction Market Trading Research Engine

A quantitative research, order-book replay, and paper-trading experimentation engine for US-accessible prediction markets (**Polymarket US**, **Kalshi**) with **Polymarket International** as a read-only pricing signal.

Built with a **Rust execution & replay core (`engine/`)** and a **Python research, DuckDB Parquet, & statistics layer (`research/`)**.

> **Paper trading & research only.** This repository contains **zero live order-submission code**. Polymarket US has **no retail sandbox** and **no documented read-only API keys**—every authenticated Polymarket US key can place real-money orders. Keep real-money execution physically separated from research infrastructure until a strategy clears all out-of-sample and forward paper-trading gates.

## Wallet research

[Forward copy experiment](docs/copy-paper.md) tracks eight public Polymarket wallets with independent hypothetical portfolios.

## Bitcoin five-minute research

[Reproduce the wallet and Kalshi experiments](research/btc/README.md). Six additional [paper portfolios](https://jasonkeung.com/trading?venue=btc) run alongside the original roster.

## Weather research

[Kalshi daily highs](docs/weather-paper.md) covers the four paper strategies, historical evidence, fill rules and feed limitations.

## Ticket resale research

The [NYC ticket paper runner](docs/ticket-paper.md) uses the Python research environment and a separate whole-ticket simulator. It can discover events, capture read-only Tickr quotes, journal simulated portfolios and replay local archives. Try the offline synthetic example with `uv run --locked --project projects/trading/research trading-research tickets demo`. Live capture defaults to observation only.

## Architecture

Unified Rust core consuming interchangeable data sources (`trait MarketEventSource`):

```text
Historical Parquet (DuckDB stream) ──┐
                                     ├──▶ MarketEvent Interface
Live WebSocket Feeds (Phase 1) ──────┘              │
                                                    ▼
                                         In-Memory L2 OrderBook
                                                    │
                                                    ▼
                                      Strategy Engine (20+ isolated)
                                        ▲           │
                                        │           ▼ (risk + collateral check)
                                        └── Execution Simulator
                                            (latency PQ + 3 queue models + fees)
                                                    │
                                                    ▼
                                    Virtual Portfolios & Performance Analytics
                                          (markouts, DSR, SQLite registry)
```

- **Why Rust for `engine/`:** Multi-million events/sec tick replay, zero GC pauses, `BTreeMap` order books, `BinaryHeap` event-time latency queue, exact `i64` fixed-point arithmetic, and ~50 MB RAM footprint for Coolify deployment on `jason-vps` (4 vCPU / 8 GB RAM).
- **Why Python for `research/`:** Native DuckDB remote/local Parquet querying (without importing terabytes into a database), SQLite experiment tracking (recording every trial for Deflated Sharpe), statistical promotion gates, and seamless interop with `pmdata.dev`, `Synpath`, `Jon-Becker`, and `pm-hftbacktest`.

## Executive Verdict (Skeptical Assessment)

Can a solo software engineer discover repeatable alpha here? **Possibly in narrow, capacity-constrained niches—very unlikely via high-frequency market making or viral breakout bots.**

1. **The viral 111x tweet ($133.70 → $14,880 in 8h) should be treated as noise/marketing**, not a prior. Buying 1-hour breakouts as a taker on Polymarket US after December 31, 2026 costs **$3.48 per 100 contracts round-trip at 50¢** (`Θ = 0.0695`)—meaning you need >3.5¢ of pure directional edge *plus* spread and slippage just to break even.
2. **Where a solo engineer has a realistic shot:**
   - **Cross-exchange lead-lag using passive maker quotes** (highest expected research value).
   - **Related-market & structural mispricing** (second highest).
   - **Passive market making in mid-tier/niche markets** (conditional—on liquid top markets you compete against Tier 4 institutional makers earning up to 15% rebates while you earn 0%).
3. **Critical NYC regulatory risk (verified Dec 29, 2026):** NY AG Letitia James and Gov. Kathy Hochul sued Polymarket US (QCX LLC) in September 2026 seeking an injunction under NY gambling law; Polymarket countersued in federal court. Kalshi is under a NY court TRO restricting sports contracts to users 21+. Both platforms remain accessible for now after initial TRO denials, but **New York geo-blocking is a live tail risk**. Verify live KYC/state eligibility before ever funding capital.

## Repository Structure

```text
projects/trading/
├── README.md
├── docs/
│   ├── research-verification.md         # Verified APIs, fees, volumes, NY law, OSS ecosystem
│   ├── strategy-and-alpha-evaluation.md # Skeptical alpha assessment, ranked strategies, promotion gates
│   ├── architecture-and-simulator.md    # Unified MarketEventSource architecture & L2 queue math
│   └── datasets-and-roadmap.md          # Verified datasets, DuckDB streaming, Phases 0–5 roadmap
├── engine/                              # Rust core crate (`trading-engine`)
│   ├── Cargo.toml
│   ├── Cargo.lock
│   └── src/
│       ├── types.rs                     # Fixed-point i64 PriceMicros/QtyMicros/UsdMicros, MarketEventSource
│       ├── fees.rs                      # Exact Polymarket US (straight+combo), Kalshi (accumulator), Poly Int'l
│       ├── orderbook.rs                 # BTreeMap L2 orderbook, snapshot+delta, gap/cross guard, YES/NO mirror
│       ├── simulator.rs                 # BinaryHeap latency queue + 3 queue models (conservative/prob/optimistic)
│       ├── portfolio.rs                 # Binary collateral accounting, realized/unrealized P&L, settlement
│       ├── analytics.rs                 # P&L, drawdown, Sharpe/Sortino, 1s–15m markouts, adverse selection
│       ├── engine.rs                    # Multi-strategy deterministic replay runner + pre-trade risk manager
│       ├── strategies.rs                # Cross-exchange lead-lag, inventory-aware MM, breakout baseline
│       ├── sources.rs                   # VecEventSource, NdjsonReplaySource (DuckDB stream), synthetic demo
│       └── main.rs                      # CLI: `replay-demo`, `replay-ndjson <path>`, `bench`
└── research/                            # Python 3.12+ quant & data pipeline (`uv`)
    ├── pyproject.toml
    ├── uv.lock
    ├── src/trading_research/
    │   ├── snapshots.py                 # Keyless read-only REST snapshotters (Poly US, Kalshi, Poly Int'l)
    │   ├── parquet_bridge.py            # DuckDB Parquet -> normalized MarketEvent NDJSON stream
    │   ├── experiment_store.py          # SQLite experiment registry (tracks all trials for DSR)
    │   ├── stats.py                     # Clustered t-stat, Deflated Sharpe Ratio, Gate A/B evaluator
    │   └── cli.py                       # CLI: `snapshot-live`, `export-parquet`, `evaluate-gate`
    └── tests/
        └── test_research.py             # DuckDB Parquet bridge, SQLite registry, stats, snapshot tests
```

## Quick Start

### Rust Core Engine
```sh
# Run unit & invariant tests
cargo test --manifest-path projects/trading/engine/Cargo.toml

# Run deterministic multi-strategy replay across conservative / probabilistic / optimistic queue models
cargo run --release --manifest-path projects/trading/engine/Cargo.toml -- replay-demo

# Benchmark single-core replay throughput (events/sec)
cargo run --release --manifest-path projects/trading/engine/Cargo.toml -- bench
```

### Python Research Layer (`uv`)
```sh
# Install dependencies from lockfile and run tests
uv sync --locked --project projects/trading/research
uv run --locked --directory projects/trading/research python -m pytest

# Fetch live, keyless, read-only public market snapshots (Kalshi, Polymarket US, Polymarket Int'l)
uv run --locked --project projects/trading/research trading-research snapshot-live
```

## Documentation Index

- **[Paper research lessons](docs/research-lessons.md)** — Diagnose quiet runs, understand prior decisions and choose the next experiment.
- **[Independent Verification Report](docs/research-verification.md)** — Verified fee formulas, API endpoints, December 31, 2026 promo expiration, sub-cent ticks, NY legal risk, volume methodology distortions, and open-source ecosystem audit.
- **[Alpha Evaluation & Objective Promotion Criteria](docs/strategy-and-alpha-evaluation.md)** — Honest assessment of alpha odds, ranked research priorities, failure modes, and strict quantitative go/no-go gates.
- **[Technical Architecture & Queue-Aware Simulator Spec](docs/architecture-and-simulator.md)** — Unified Rust + Python design, `jason-vps` Coolify & storage plan, and full L2 queue modeling specification.
- **[Datasets & Phased Implementation Plan](docs/datasets-and-roadmap.md)** — Verified free/low-cost datasets (`pmdata.dev`, `Synpath`, `KalshiEye`, `Joseph3222/polymarket-orderbook`, `Jon-Becker`), DuckDB remote streaming, and Phases 0–5 roadmap.

## Public dashboard

[Paper trading](https://jasonkeung.com/trading) compares independent simulated portfolios. US rows show the current worker session. Ticket rows reflect the restored paper run. Select a strategy to see execution costs and round trips. The page polls `/trading/current.json` or `/trading/tickets.json` every 30 seconds. The US timestamp tracks the last received event. The ticket timestamp tracks the last poll. The dashboard marks US results older than two minutes, ticket results older than thirty minutes and retained results after a refresh failure as last known.

Until a paper runner publishes data, nginx returns HTTP 204 and the site shows the labeled conservative synthetic replay. Regenerate the example from the repository root with

```sh
cargo run -q --manifest-path projects/trading/engine/Cargo.toml -- dashboard-demo > projects/site/web/src/trading/demo.json
```

### Live paper pilot

The default is `PAPER_VENUE=polymarket_us`. Set `PM_US_MARKET_SLUG` to an active standard market with bids and offers. Store `PM_US_KEY_ID` and `PM_US_SECRET_KEY` (the original base64 secret from the [developer portal](https://polymarket.us/developer)) in Coolify as **runtime-only secrets** on the paper service. Never use web build arguments. Treat the key as trading-capable. Only the Python feed process uses it to authenticate the [markets socket](https://docs.polymarket.us/api-reference/websocket/markets). The adapter subscribes to book snapshots and trades. It uses the market's tick and minimum size and the Rust US API fee schedule. It does not connect to the private stream or submit orders.

Books replace prior visible depth. The documented US messages lack contiguous sequence numbers. Local numbering preserves arrival order but cannot detect lost frames. Non-open, one-sided or crossed books halt simulation until a valid snapshot. Updates older than five seconds trigger reconnection. Both simulation clocks use local receipt time. The pilot has no automatic rotation, settlement or restart persistence.

For multiple US contracts set the runtime-only `PM_US_MARKET_SLUGS` to a comma-separated list of up to 32 slugs. It takes precedence over the single slug. One socket serves all supported markets. At startup the runner skips unsupported contracts and fills unused slots with two-sided live US events, narrowest spread first. Set `PM_US_DISCOVER=0` for configured candidates only. Discovery failure leaves configured markets in place. The subscription pool stays fixed until restart. Every minute of event time, strategies select up to 16 markets ranked by observed trade count, then book activity, then prior selection and slug. Orders in flight can fill during cancellation. Makers cancel rotated-out quotes and only submit inventory-reducing orders there. Residual holdings below the minimum can remain. Replay uses the recorded pool and the same ranking logic.

The best bid and ask pilot joins the displayed queue with five contracts and requotes on a one-tick move. The fast breakout tests a 60-second lookback in six-second buckets with a 1.1× volume threshold. Both use the same execution and risk checks as their controls. Compare activity against fees and post-fill price moves. The touch pilot has no spread parameter to perturb. Treat its spread sensitivity scenarios as duplicates.

Feed details separate received, routed, invalid and missing-book trades. Feed and strategy counters can differ slightly while buffered messages are processed. Eligible prints reach an opposing resting order, even when all quantity goes to the queue ahead. The dashboard compares the latest available base replay per strategy. Check window dates before comparing strategies. US replays run on demand over a researcher-selected interval. Feed details show recording status separately from total paper storage and the latest saved interval. A saved interval can predate the current live session. Short runs have limited warmup and cannot establish profitability.

`fresh_markets` counts valid books received in the preceding ten seconds. A disconnected socket halts all books. A stale book loses its resting orders before new trades can fill them.

Each US strategy shares its $1,000 portfolio across markets. Two adaptive makers run alongside the fixed inventory maker and volume breakout. Independent online linear regressions per contract predict absolute midprice movement over 30 or 120 seconds from spread and absolute top-three depth imbalance. Each non-overlapping label uses the first book within five seconds after maturity. Gaps discard pending labels. After 30 samples per market, the predicted movement plus half a cent sets the target half-spread, bounded to 0.5–3 cents before tick alignment. Requoting still requires a one-cent change. Training counts sum across markets. These are experimental forecasts, with no automatic promotion or risk-limit adjustment. Correlated contracts, mark-to-market exposure and limited trades constrain conclusions.

Use a Coolify Dockerfile application from main with base directory `/projects/trading`, Dockerfile `/Dockerfile`, watch path `projects/trading/**`, no public port or domain, and the image health check. Mount a dedicated persistent directory owned by UID 10001 at `/data`, with the same directory mounted read-only at `/var/lib/trading` on the web app. Use a single writer. Verify a fresh timestamp at `/trading/current.json`. Only aggregate results are public.

For the optional Kalshi adapter set `PAPER_VENUE=kalshi` and runtime-only variables `KALSHI_TICKER` (one active linear-cent standard-fee market), `KALSHI_KEY_ID` and `KALSHI_PEM_BASE64` (base64 of a dedicated read-only key's PEM). Keep the key out of build arguments and logs. Confirm “Book synchronized” and advancing timestamps on the public page.

The Python adapter subscribes to the [Kalshi order book](https://docs.kalshi.com/websockets/orderbook-updates) in YES prices and public trades. It normalizes signed deltas to absolute levels, halts on gaps and reconnects with a fresh snapshot. It uses local arrival time for both engine clocks, rejecting updates with a supplied ts_ms more than five seconds off local time. This pilot measures forward behavior with arrival ordering. It cannot establish exchange-time latency or exact queue position. The Rust process gets no credentials. Its two independent $1,000 portfolios run the inventory maker and volume breakout baseline with conservative queues and 120 ms simulated latency. Results are marked to market. Reconnects preserve portfolios, process restarts reset them. Switch the ticker manually before expiry. No automatic settlement or cross-venue trading is enabled.

Run the container tests from this directory with

```sh
docker build -t jk-paper .
docker run --rm -v "$PWD/paper/test_daemon.py:/app/test_daemon.py:ro" -e ENGINE=/app/trading-engine jk-paper python -m unittest -v
```

### Strategy lifecycle and research memory

The Polymarket US runner compiles [roster.json](engine/src/roster.json) into the image. Keep one to six active entries including controls. Four of the ten prediction market slots are reserved for the weather pilots. Keep a unique lowercase ID for each version, including retired versions. Set a nonempty `retired_reason` to retire an entry on the next deployment. Never remove its history. Add a replacement in the same PR if appropriate. Invalid rosters fail engine tests and startup. A deployment starts new portfolios. Live adaptive weights and sample counts are saved about every 30 seconds of book activity to `/data/private/models-v1.json` and restored for matching strategy, market and horizon lists. Pending labels never survive a restart. Replays always start cold. Change the ID when changing features or label definitions. Historical results remain separate by session.

A maker without horizons uses the fixed spread control. One to four distinct increasing `horizons_ms` between 5000 and 900000 train separate forecasts. Multiple horizons combine their target half-widths with equal weights after **every** model has 30 samples for that market. The reported sample count sums the least-trained component's count per market. A composite consumes one slot and one portfolio. For example, this is an optional candidate:

```json
{"id":"width-blend-v1","kind":"maker","horizons_ms":[30000,120000]}
```

Before each experiment, read the [per-strategy journals](https://github.com/jasonkeung/jasonkeung/tree/trading-research-journal/projects/trading/journal). Append observations and decisions there after every review, including no-change runs. Keep the journal branch separate from main so note updates do not trigger portfolio resets. Record parent IDs, baselines, sample sizes, data provenance, fees, drawdowns, falsification criteria, ablations, unresolved work and PR links. Distinguish insufficient evidence from evidence of failure. A temporary lack of fills alone does not establish saturation.

The daemon stores simulated executions and results on the persistent volume at `/data/private/paper.sqlite3`. The Python writer commits fills individually outside the Rust matching loop. The sessions table stores the roster and market metadata. The performance table keeps the latest cumulative strategy report in each 15-minute UTC bucket, refreshed on dashboard snapshots. The fills table stores individual executions, including partial fills, micro-unit prices and quantities, fees, rebates and fill timestamps. Join on started and filter by strategy. Do not sum cumulative reports or combine overlapping deployment sessions. History starts with this release. Abrupt termination can lose records still in transit. Back up the volume and monitor disk use. No automatic pruning or position recovery is enabled. Keep the database out of Git and public HTTP responses.

### Public strategy activity

Each prediction strategy shows up to 25 recent fills and 25 recent order events in its current session. Net P&L at execution uses the portfolio mark visible to the strategy. Non-fill summaries flush with each dashboard update and retain only the last 100 per strategy per session. The chart uses up to 96 quarter-hour samples, including the latest incomplete bucket. The public feed shows the subscribed US market slug, trade side, unit price and contract quantity for fills. Accepted or replaced orders show limit price and remaining size when available. They are not trades. Full records and order IDs remain private.

CrowdVolt shows the last 50 journal actions and up to 144 poll marks per strategy. Actions within one update share the closing portfolio P&L. Closed ticket P&L uses the matched purchase cost and net resale proceeds, with zero proceeds at expiry. Activity uses public event titles and shows one ticket per simulated order or fill. Submitted and canceled orders display the limit. Executed prices exclude separately reported fees. Internal identifiers, raw books, ticket tiers and tuning settings remain private.

## Private historical experiments

US comparisons run on demand. CrowdVolt comparisons run on their own schedule. Neither promotes or retires a strategy. Treat fills as simulated and keep the raw inputs and results off Git. The experiments use independent $1,000 portfolios and start each window flat. Do not add P&L across windows, particularly overlapping ones.

### Polymarket US

Raw US feed recording is **off by default**. The live paper engine still processes all subscribed books and trades, learns online, checkpoints models, saves simulated executions and performance, and reports feed diagnostics. SQLite cannot reconstruct order books. Previously saved recordings and reports remain available. No US capture or replay is scheduled.

#### Public data first

For general screening, request [public US display prices](https://docs.polymarket.us/api-reference/price-history/get-price-history) by slug. For example, use `https://gateway.polymarket.us/v1/price-history?symbol=SLUG&fixedInterval=INTERVAL_1H&fidelity=1`. The two sides can reflect a spread. They do not measure trades or depth. [International price history](https://docs.polymarket.com/api-reference/markets/get-a-tokens-price-history) and [international trade data](https://docs.polymarket.com/market-data/public-analytics) are read-only signals from a separate venue. Match outcome definitions, deadlines and information availability before comparing markets.

For historical US trade and volume screens, start with the exchange's own CSVs. Check the manifest for file sizes and dates, then fetch only the relevant business days locally. Keep the originals and derived tables outside Git. Availability in a manifest does not establish completeness or redistribution rights.

- [Time & Sales](https://www.polymarketexchange.com/time-and-sales.html) · [file manifest](https://www.polymarketexchange.com/files/time-and-sales/manifest.json). The December 29, 2026 CSV has transaction time with UTC offset, symbol, last price and last quantity. Preserve subsecond precision and fractional sizes. The tape omits aggressor side and book depth. [Block trades](https://polymarketexchange.com/block-trades.html) can appear even though they execute away from the order book.
- [Daily Market Report](https://www.polymarketexchange.com/daily-market-report.html) · [file manifest](https://www.polymarketexchange.com/files/daily-market-report/manifest.json). Use daily volumes, price ranges, open interest and settlement for coverage and outcomes. Only use information available before each decision. Never select intraday trades using that day's closing statistics.

Test only the selected markets and dates in isolated temporary scratch space. After downloading, run offline without secrets or network. Journal the sources, observation window, gaps, test design, results after fees, limitations and decision for each strategy. The [execution tape](https://docs.polymarket.us/faqs/execution-tape) cannot establish queue position or maker fills. Screen the signal first, then validate simulated maker execution prospectively against live US books and opposing prints under conservative queues and latency. Scheduled researchers have no private archive or VPS access.

#### Optional recording for a specific experiment

An authorized operator can request a short window inside the running US paper container. For example, to request 15 minutes without restarting the paper session, run

```sh
python /app/experiments.py capture 15
```

Choose 1–60 whole minutes. The command returns a requested deadline in epoch milliseconds. The daemon checks for requests on dashboard updates, so the first few seconds may be absent. Requests expire even if the feed is idle. Overlapping requests do not extend a running capture. An interrupted recording needs a new request. Check `archive.capture` in the dashboard JSON for `starting`, `recording`, `off`, `storage_limit`, `error` or `unavailable`. Check `ranges` for actual coverage.

One private writer records normalized books, trades and status changes for the existing subscription pool (up to 32 markets). It closes gzip files after about two minutes, 16 MiB compressed or the deadline. Files contain market specs followed by events. A missing input discards the incomplete chunk. Gaps and restarts separate ranges. Only closed files support replay.

Capture stops before starting a chunk if the next 16 MiB plus 16 MiB headroom would exceed the 10 GB recording budget (10,000,000,000 bytes), or disk space is too low to maintain a 2 GiB reserve. The budget counts the experiments directory, paper SQLite files, model checkpoints and current dashboard JSON. No existing recordings or reports are evicted. Monitor disk usage separately as the ledger and manually saved reports can grow independently.

#### On-demand replay

For local research, copy selected closed `*.events.gz` files to a private directory outside Git using authorized storage access. Run from `projects/trading` on Linux or macOS with Python 3.12. Choose times within one listed range using UTC or epoch milliseconds. Start is inclusive and end exclusive.

```sh
set -o pipefail
archive="$HOME/private/us-events"
python3 paper/experiments.py --archive "$archive" ranges
python3 paper/experiments.py --archive "$archive" events "$start" "$end" | gzip > "$HOME/private/selected-events.ndjson.gz"
cargo build --release --locked --manifest-path engine/Cargo.toml
python3 paper/experiments.py --archive "$archive" replay "$start" "$end" --engine engine/target/release/trading-engine
```

The events command streams NDJSON without starting the engine. Check its exit status before accepting an export. Replay starts one engine per scenario with a 15-minute timeout, preserving state across file boundaries. All scenarios must consume identical events. A gap, empty selection, corrupt file or missing coverage fails the replay. Use the same input hash and bounds when comparing two builds. Results are private JSON on stdout by default.

Inside the paper container, use `python /app/experiments.py` with the same subcommands. The defaults select the private mounted archive and installed engine. Only add `--save-report` to a replay intended for the dashboard. The report stays in the archive and its sanitized summary appears on the next dashboard refresh. Recording and replay are independent. Closing a file never starts a backtest.

The same roster is replayed at 120 ms submission and cancellation latency under conservative, probabilistic and optimistic queues. The slow scenario uses 500 ms and conservative queues. Keep optimistic results as sensitivity checks only. Each replay starts without prior training, working orders or inventory. Short intervals may not provide enough warmup. Display-only price histories cannot stand in for these inputs.

### CrowdVolt

The ticket worker evaluates up to 14 days of private frames after the first poll in each UTC half-day. It preserves recorded news availability, never refetches observations during replay, and writes a timestamped JSON report under the private tickets directory in `experiments/`. Each report records parameters, input digest, coverage and strategy outcomes in cents. Compare the configured fee stress with zero residual fees, a longer transfer hold and two alternative timing windows. The baseline uses the saved profile. Only the timing strategy uses the clock entry parameter. Missing signals or no closed positions mean insufficient evidence. No automatic ticket report expiry.

For an offline time split use a private run name and explicit UTC bounds. Both bounds are inclusive, so avoid reusing a boundary frame by advancing the next start past the prior end.

```sh
uv run --locked --project projects/trading/research trading-research tickets sweep "$name" "$start" "$end"
```

Use chronological discovery and validation windows with a gap at least as long as the position lifecycle, and a separate untouched forward period. Group outcomes by underlying event and compare the same eligible universe. Count expiries and unresolved inventory. Report every tested variant. Require completed independent episodes, adverse assumptions and held-out replication before making roster decisions.

### Scheduled research inputs

Both public paper feeds expose an additive `backtests` array. Read it directly from the dashboard JSON. Each item contains UTC millisecond window bounds and a map of scenarios keyed by strategy ID within each scenario. Missing windows or IDs mean unavailable evidence. The Polymarket US feed carries up to six completed replay reports (legacy starts can be null). Ticket results show the latest rolling sweep and convert money to USD. New reports appear on a subsequent dashboard update. Keep raw captures, event identifiers, parameters, weights and private configurations off the public feed.

The ticket worker reads Tickr directly every ten minutes plus processing time, prioritizing exposed events within a 75-event poll budget. New live frames record eligible entry IDs. During restore, legacy frames permit the original signals only. Offline sweeps test today's active predicates against prior observations and include the retired timing benchmark. A changed predicate requires a fresh ID. Preserve past implementations. The scheduled ticket reviewer follows [its own instructions](TICKET_REVIEWER.md).

### Challenging replay results

Each window includes an `audit` map keyed by strategy ID. Treat it as a screening aid. Empty flags cannot establish profitability. The review checks for nonpositive results, sparse closes (under 30), stress reversals, inconclusive scenarios and unusual profits. Positive P&L without closes, with zero measured drawdown or at least $100 on a $1,000 starting portfolio triggers investigation. These are diagnostic thresholds, not significance tests. US segments shorter than an hour or without start times also receive a warning. Tickets flag open inventory. Episodes may share a single underlying event.

- US `param_minus` and `param_plus` scale maker half-width or the breakout volume ratio by 0.9 and 1.1. Tick rounding and width bounds may erase the change. Historical `extra_cost_pnl_usd` removes rebates and subtracts another 1% of traded dollar volume holding fills fixed. This is a hypothetical cost sensitivity, not a venue fee schedule.
- Ticket variants scale the minimum bid coverage required for entry by the same factors, rounding to whole percentage points within bounds. `higher_cost` increases each side by one percentage point and reruns the fill decisions. For new signals, separately perturb the signal's own key threshold before claiming stability. Prior captures without stress metrics remain inconclusive.

For registered offline experiments, validate first and reserve a new uniquely named holdout with `ExperimentStore.record_holdout_access` before opening it. One trial gets one reservation. Keep a single fingerprint and access ID across its prespecified execution scenarios. The local ledger blocks reused slices, conflicting fingerprints and further training or validation for that trial. Callers must still isolate underlying events and use stable content fingerprints. The ledger cannot detect partially overlapping data or reads outside it. Public replay windows never qualify as untouched holdouts.
