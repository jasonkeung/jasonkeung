# Verified Historical Datasets, Storage Strategy & Phased Roadmap

## 1. Verified Historical Dataset Catalog (Dec 29, 2026)

| Dataset / Provider | Venues | Granularity | Time Range | Cost / License | Known Caveats & Best Use |
| --- | --- | --- | --- | --- | --- |
| **PMData US (`pmdata.dev/polymarket-us-data`)** | Polymarket US | Tick-level full L2 book + trades (nanosecond timestamps, `us-east-1` colocated), daily Parquet per market | Since **Sep 10, 2026** | **Free:** 600 downloads at signup + 50/mo (data >3 weeks old). Plus: $49/mo per venue. | **Best free source for Polymarket US tick L2 replay.** 600 free daily market files is enough to backtest 20–30 active markets over 20–30 days immediately at $0. |
| **PMData Int'l (`pmdata.dev/polymarket-historical-data`)** | Polymarket Int'l | Tick-level L2 + trades + on-chain fills + Chainlink TWAP | Since **Mar 15, 2026** | Shares free/Plus pricing model | Ideal for synchronized Polymarket Int'l vs Polymarket US lead-lag backtests on overlapping dates (Sep 10, 2026+). |
| **Synpath (`Synpath-ai/synpath`)** | Kalshi (tick history) + 16-venue live SDK | Full-depth tick-level Kalshi L2 book changes + trades | Active 2026 live archive | **Free** (GitHub MIT SDK + free API signup, no card) | **Best zero-cost candidate for Kalshi tick-level L2 history.** Verify exact historical start date & rate limits in Phase 1. |
| **KalshiEye Sample (`KalshiEye/kalshi-order-book-sample`)** | Kalshi | Full tick `book_l2`, `trades`, `bbo`, `book_snap_1s`, `markets`, `settlements`, `incidents`, crypto spot | Oct 25, 2026 (1 full UTC day, 7 series, 69M+ L2 changes) | Free on HF (`CC BY-NC 4.0`) | **Immediate local benchmark dataset** for testing our Kalshi delta parser & simulator against real 40M+ L2 updates (`KXBTC15M`, `KXNFLGAME`, `KXHIGHNY`, `KXFEDDECISION`). |
| **Jon Becker (`Jon-Becker/prediction-market-analysis`)** | Kalshi + Polymarket Int'l | Market metadata + complete trade history (Parquet, 36 GiB `.tar.zst`) | Multi-year through Dec 2026 | Free (`MIT`, R2 mirror) | **Trades only (no L2 order book).** Best for macro calibration, liquidity tiering, category fee impact, and identifying which market pairs exist across venues. |
| **Joseph3222 (`Joseph3222/polymarket-orderbook`)** | Polymarket Int'l | Raw WS stream (~1.18 TB) + 1-min L2 snapshots (~192 GB), daily Parquet | Feb 22 – Aug 10, 2026 (164 days) | Free (`CC BY 4.0`, mirrors `pmxt`) | **Significant data quality traps:** Jun 12–17 missing; Feb 22–Apr 12 only ~50% of markets; 5–15% hourly drops; **1s timestamp resolution causes 10–15% crossed books in naive replays.** Use via DuckDB remote streaming with crossed-book guards, not for sub-second HFT. |
| **TrevorJS (`TrevorJS/kalshi-trades`)** | Kalshi | Cleaned trade history (Parquet) | Historical through Jan 2026 | Free (`CC BY 4.0`) | Useful secondary trade archive; no L2 books. |
| **Kalshi Native Historical API (`/historical/*`)** | Kalshi | Settled markets, trades, candlesticks | Full history past `/historical/cutoff` | Free (public/API) | Good for metadata & resolution verification; no historical L2 book deltas. |
| **Self-Recorded Synchronized Live Feed (Our VPS)** | Kalshi + Polymarket US + Polymarket Int'l | Full tick L2 + trades with synchronized local NTP `recvTsMs` + `exchangeTsMs` | Starting immediately | **$0 incremental** on `jason-vps` | **Gold standard for cross-exchange lead-lag.** Third-party archives rarely share clock synchronization across all 3 venues simultaneously. Recording 50–150 matched markets in Zstd Parquet uses ~50–200 MB/day. |

---

## 2. Storage & Compute Plan ($0 Incremental Budget)

Never download 1.4 TB onto an 8 GB RAM / modest-disk OVH VPS:
1. **Remote Parquet Partition Pruning with DuckDB (`httpfs`):** Query Hugging Face / R2 Parquet files remotely, filtering by `market_slug` / `date` so only the needed row groups (~10–50 MB per experiment) download over HTTP range requests.
2. **Curated Research Universe:** Select **20–50 matched liquid + mid-tier markets** across 4 categories (economics/Fed, weather, politics, sports) rather than ingesting all 250k markets.
3. **Local Workstation for Heavy Backtests, `jason-vps` for Live Recording + Paper Engine:**
   - `jason-vps` (via Coolify): Runs the lightweight TypeScript live recorder & 20-strategy paper engine (<1 GB RAM, Zstd-compressed hourly Parquet rotation, 14-day rolling retention locally + optional archive to existing Cloudflare R2 bucket if desired).
   - Local machine: Runs DuckDB queries, Python/Jupyter statistical notebooks, and multi-day historical replay sweeps.
4. **SQLite Experiment Registry:** Store every strategy config, parameter hash, dataset slice, trial count (for Deflated Sharpe!), and summary metric in a local SQLite database (`data/experiments.sqlite`).

---

## 3. Phased Implementation Plan

### Phase 0 — Verification & Core Foundation (**Completed in this PR**)
- Independently verify exchange APIs, fee schedules (including Dec 31, 2026 Polymarket US promo expiry and Kalshi rounding accumulator), NYC legal risks, datasets, and OSS tools.
- Ship **Rust core engine (`projects/trading/engine`)** + **Python research layer (`projects/trading/research`)**:
  - Fixed-point `i64` normalized event/order-book model (`0.001` & `0.01` ticks) and interchangeable `MarketEventSource` trait.
  - Exact exchange fee models (`Polymarket US` straight+combo, `Kalshi` + accumulator, `Polymarket Int'l`).
  - `BinaryHeap` event-time latency + 3-model queue-aware execution simulator (`conservative`, `probabilistic`, `optimistic`).
  - Independent multi-strategy virtual portfolios (`$1k` each), risk manager, and 1s–15m markout analytics.
  - Python DuckDB Parquet-to-NDJSON bridge (querying Parquet directly without DB import), SQLite experiment registry, Gate A/B statistical evaluator, and keyless read-only public REST snapshotter.
  - Full Rust (`cargo test` + `clippy`) & Python (`pytest` + `ruff`) suite wired into monorepo CI.

### Phase 1 — Live WebSocket `MarketEventSource` & Synchronized Recorder (Weeks 1–2)
- Validate DuckDB Parquet bridge against real `pmdata.dev` (Polymarket US + Int'l, first ~100 of 600 free downloads), `KalshiEye/kalshi-order-book-sample`, and `Synpath` Kalshi tick L2 history.
- Add `tokio-tungstenite` WebSocket `MarketEventSource` to the Rust binary and deploy a **read-only live recorder** on `jason-vps` (via Coolify) capturing synchronized `exchange_ts_ms` + `recv_ts_ms` across Kalshi, Polymarket US (dedicated $0-balance API key), and Polymarket International for 30–100 manually verified matched market pairs.
- **Exit Gate:** Deterministic Rust replay reproduces 100% of a real `KalshiEye` / `PMData` day with zero accounting drift and verified cross-venue clock offset (<50ms NTP drift).

### Phase 2 — Cross-Exchange Lead-Lag Empirical Study (Weeks 3–4)
- Measure empirical price discovery in Python/DuckDB before writing complex execution code:
  - Cross-correlation & information share (Hasbrouck / Granger) across `{Kalshi, Poly US, Poly Int'l}` by category and liquidity tier.
  - Distribution of cross-venue divergence magnitude, persistence half-life, and convergence direction.
  - Check whether convergence survives **2027 unrebated fees** as taker vs **conservative-queue maker**.
- Cross-validate our Rust simulator's fill rates against `mileswangs/pm-hftbacktest` on identical PMData files.
- **Exit Gate:** Documented empirical report showing whether measurable lead-lag survives conservative maker execution. If no edge exists, pivot effort immediately to Strategy #2 (structural/related-market mispricing).

### Phase 3 — Multi-Strategy Paper Trading Engine on `jason-vps` (Weeks 5–8)
- Run 20+ independent `$1,000` virtual portfolios simultaneously in the Rust daemon on live WebSocket feeds (varying strategy family, queue model, latency assumption, and inventory skew):
  - Lead-lag maker & hybrid strategies
  - Mid-tier inventory-aware market makers
  - Related-market / mutually-exclusive basket mispricing detectors
  - Tweet-inspired breakout baseline (and its maker mean-reversion inverse) as controls
- Store structured trade/markout logs in SQLite + lightweight read-only status endpoint (`/health` returning `git_sha` per `docs/deployment.md`, plus summary JSON/dashboard view).
- **Exit Gate:** 3–4 continuous weeks of live paper data reconciled within ±30% of historical replay.

### Phase 4 — Rigorous Walk-Forward Validation & Holdout Evaluation (Weeks 9–10)
- Run locked-holdout evaluation enforcing Gate A & Gate B (DSR > 0.95, clustered `t`-stat > 2.5, conservative queue survival, positive post-fill markout).
- Kill every strategy that fails; resist the temptation to "tweak one more threshold" on the holdout.

### Phase 5 — Optional Micro-Capital Live Calibration (Only if Gate A + B Pass)
- Verify live NYC eligibility for Polymarket US / Kalshi.
- Separate live execution service with hard risk limits (`$200–$500` total capital, `$25` daily kill-switch, stop-file check, idempotency keys, live-vs-shadow simulator fill calibration).
- Only scale if real live fills match shadow simulator expectations over 100+ live fills.
