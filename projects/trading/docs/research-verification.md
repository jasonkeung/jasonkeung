# Independent Verification Report

**Verification date:** December 29, 2026. Every item below was checked directly against primary exchange documentation, live public REST endpoints, Hugging Face metadata, and GitHub repositories rather than relying on secondary summaries.

---

## 1. Corrections & Material Findings vs. Initial Assumptions

| Topic | Initial Assumption | Verified Reality (Dec 29, 2026) | Impact on Research |
| --- | --- | --- | --- |
| **Polymarket US 70% API taker rebate** | Expires Dec 31, 2026 | **Confirmed (`docs.polymarket.us/fees.md`)**: Started Nov 21, 2026, ends **Dec 31, 2026** (2 days from now). Applies to both straight and combo API taker trades at `Θ = 0.0695`. | Model **unrebated** `Θ = 0.0695` (`$1.74` per 100 @ 50¢, `$3.48` RT) as the 2027 baseline. Never validate a strategy on expiring promo economics. |
| **Polymarket US public REST host** | Public REST available on API | **`https://api.polymarket.us/v1/markets` returns HTTP 401.** Public unauthenticated REST is on **`https://gateway.polymarket.us`** (`GET /v1/markets` verified 200 OK). | Separate public gateway ingestion from signed `api.polymarket.us` calls. |
| **Polymarket US WebSockets & sandbox** | WS requires credentials | **Both `wss://api.polymarket.us/v1/ws/markets` and `/private` require Ed25519 auth. There is NO retail sandbox and NO read-only API key scope.** Any key can submit real orders. | Never hold funded capital on the API account used for VPS market-data collection during paper trading, and keep order-entry code physically out of the ingestion service. |
| **Polymarket US tick sizes & book format** | Standard 1¢ ticks assumed | Verified live via `gateway.polymarket.us/v1/markets`: markets use **`orderPriceMinTickSize: 0.001`** (0.1¢ sub-cent ticks!). WS `marketData` delivers **full order-book snapshots** on each update, not incremental deltas. | Sub-cent ticks make penny-jumping 10× cheaper (0.1¢), severely eroding naive queue-priority assumptions. Fixed-point prices must support at least `0.001` (we use `1e-6` micros). |
| **Polymarket US combo fees** | "Separate fees" | **Combo makers are NOT free**: `0.03 × C × p × (1 - p)` (`$0.75` per 100 @ 50¢). Combo takers pay an asymmetric polynomial formula (`C × x × [Θ(1-x) + 0.06(1-x)^4] + 0.60 × p^8 × C × p × (1-p)`). | Exclude combo markets from zero-fee maker strategies. |
| **Polymarket US maker rebates** | Higher-volume makers earn rebates | Tier 1 (`<$10M` trailing 30d maker premium volume): **0% rebate**. Tier 2 (`$10M–$50M`): `-0.0035` (~5%). Tier 3 (`$50M–$200M`): `-0.0070` (~10%). Tier 4 (`$200M+`): `-0.0104` (~15%). | As a solo trader you face an institutional handicap of up to **26¢ per 100 contracts** against Tier 4 makers on the exact same quote. |
| **Kalshi maker fees & rounding** | Maker fees vary by market | Standard maker fee is **$0**, EXCEPT **150+ designated series** charge `0.0175 × M × C × p × (1 - p)`. Retail direct members (`kalshi.com/account`) round balances to **`$0.0001`** (not `$0.01`) with a **per-order 6-decimal fee accumulator** (`ceil_6dp`) that rebates accumulated rounding overpayment across partial fills. | Fee simulator must track per-order rounding accumulators and per-series maker multipliers. |
| **Kalshi WebSocket auth & sandbox** | Investigate real-time feeds | **All Kalshi WS connections require RSA-PSS/Ed25519 auth headers during handshake**, even for public channels (`ticker`, `trade`). `orderbook_delta` requires an explicit `market_tickers` filter and emits `orderbook_snapshot` + sequenced `orderbook_delta` (`seq`). **Kalshi HAS a full demo sandbox** (`demo.kalshi.co`). | Greatly eases integration testing vs Polymarket US. |
| **Polymarket International fees** | Sports $1.25, weather/econ $0.25, geopolitics $0 | **Verified exact (`docs.polymarket.com/trading/fees.md`)**: Maker = `0` everywhere. Taker = `C × feeRate × p × (1-p)`: `0.05` for BTC 5m/15m, Sports, Finance, Tech, Elections, Combos, Other; `0.01` for other Crypto, non-election/non-geo Politics, Economics, Culture, Weather, Mentions; `0.00` **only** for Geopolitics. | Even if used strictly as a signal, international fee tiers explain spread width differences across categories. |
| **NYC / New York regulatory risk** | "Intended execution venues are Polymarket US and Kalshi" | **Active litigation:** NY AG & Governor sued Polymarket US (QCX LLC) in Sept 2026 as an unlicensed gambling operator; Polymarket countersued in SDNY. Kalshi has a NY state court TRO barring sports contracts for under-21s. Both remain accessible after initial TRO rulings, but state injunctions remain an active risk. | Build venue-agnostic abstractions; do not couple the research platform to a single venue's NY availability. |
| **Headline volume ($18.08B / $3.33B / $1.83B)** | GammaPredict Dec 1–27, 2026 | **Numbers confirmed verbatim on GammaPredict** (sourced via DeFiLlama). **Critical caveat:** headline figures count **$1.00 face-value notional**, NOT cash staked. Buying 1,000 contracts at 5¢ ($50 cash) reports $1,000 volume (20× cash!). Multi-leg parlays and 15m crypto churn (e.g., 3.4M trades/day on `KXBTC15M` alone) heavily inflate totals. Meanwhile, Polymarket US fee tiers measure **cash premium** (`C × p` or `C × (1-p)`). | Never judge tradeable liquidity from platform headline volume; measure **top-of-book depth within 1–2¢ of mid** per market. |
| **`Joseph3222/polymarket-orderbook` dataset** | 164 days, ~1.18 TB raw, CC BY 4.0, 5–15% missing | **Confirmed (`huggingface.co/datasets/Joseph3222/polymarket-orderbook`)** + critical extra caveats: **Jun 12–17 completely missing**; Feb 22–Apr 12 (`v1`) covers only ~50% of markets; Aug 10 partial; **1-second source timestamp resolution causes ~10–15% crossed books at end-of-day in naive replays!** | Treat `Joseph3222` as medium-horizon/sanity-check data only; filter/guard crossed books; never use for sub-second queue modeling. |

---

## 2. Verified Exchange Specifications

### Polymarket US (CFTC DCM/DCO — QCX LLC)
- **Public REST (no auth):** `https://gateway.polymarket.us` (`/v1/markets`, `/v1/events`, order books)
- **Private REST (Ed25519 signed):** `https://api.polymarket.us` (`X-PM-Access-Key`, `X-PM-Timestamp`, `X-PM-Signature`)
- **WebSockets (both require Ed25519 auth):**
  - `wss://api.polymarket.us/v1/ws/markets` (`marketData` full book, `marketDataLite` BBO, `trade`)
  - `wss://api.polymarket.us/v1/ws/private` (`order`, `position`, `accountBalance`)
- **Tick size:** Market-specific (`orderPriceMinTickSize`, observed `0.001` on live NFL markets)
- **Matching:** Price-time priority (FIFO)
- **Fees (verified `docs.polymarket.us/fees.md`):**
  - Straight taker: `Fee = Θ × C × p × (1 - p)`, `Θ = 0.0695` for all API traders (web app tiers: `0.11` / `0.10` / `0.09` / `0.0695`).
  - API taker promo: 70% rebate through **December 31, 2026** (effective net `Θ = 0.02085`). Reverts to unrebated `0.0695` on January 1, 2027 (with standard daily taker rebate tiers starting at `$250k` 30d volume = 3%).
  - Straight maker: `$0` fee; rebates `-0.0035` / `-0.0070` / `-0.0104` only at `$10M` / `$50M` / `$200M+` 30d maker volume.
  - Combo maker: `0.03 × C × p × (1 - p)`.
  - Combo taker: `C × x × [Θ(1-x) + 0.06(1-x)^4] + 0.60 × p^8 × C × p × (1-p)` where `x = p` (buy) or `1 - p` (sell).
  - Rounding: Banker's rounding (round half to even) to nearest `$0.01`; multi-fill aggressive order capped at banker's-rounded cumulative exact fee.
  - Deposit fees (effective Dec 1, 2026): 2% card/PayPal, 0% ACH/Venmo/USDC/wire (first deposit waived).

### Kalshi (CFTC DCM)
- **Public REST (no auth):** `https://api.elections.kalshi.com/trade-api/v2` (and `external-api-read.kalshi.com/trade-api/v2`)
- **Demo Sandbox:** `https://demo-api.kalshi.co/trade-api/v2` and `wss://external-api-ws.demo.kalshi.co/trade-api/ws/v2`
- **Production WebSocket (auth required on handshake):** `wss://external-api-ws.kalshi.com/trade-api/ws/v2`
  - Channels: `ticker`, `trade`, `market_lifecycle_v2`, `orderbook_delta` (requires `market_tickers` filter; sends initial `orderbook_snapshot` then `seq`-numbered deltas).
  - Heartbeat: Server sends WS Ping every ~10s; client responds with Pong.
- **Order book structure:** Unified binary book—REST returns YES bids and NO bids only; a YES ask at `p` is synthetically a NO bid at `1 - p`.
- **Historical API:** Native `/historical/cutoff`, `/historical/markets`, `/historical/trades`, `/historical/candlesticks` (no native historical L2 order-book delta endpoint).
- **Fees:**
  - Taker: `M × 0.07 × C × p × (1 - p)` (default `M = 1`, max `$1.75` per 100 at 50¢).
  - Maker: `$0` on standard series; `M × 0.0175 × C × p × (1 - p)` on 150+ exception series.
  - Rounding: 6-decimal `ceil_6dp` trade fee + alignment to `$0.0001` (direct retail member) or `$0.01` (FCM/non-direct) + per-order rounding fee accumulator that rebates overpayments across fills.

### Polymarket International (Polygon CLOB — Signal Only)
- **Public REST (no auth):** Gamma API (`https://gamma-api.polymarket.com`) & CLOB REST (`https://clob.polymarket.com`)
- **Public WebSocket (no auth):** CLOB market WS (`book`, `price_change`, `last_trade_price`, `tick_size_change`)
- **Fees:** `$0` maker everywhere; taker `C × feeRate × p × (1-p)` with `feeRate ∈ {0.05, 0.01, 0}`. Strictly excluded from US execution.

---

## 3. Open-Source Ecosystem Audit (Build vs. Reuse)

Every repository below was checked via the GitHub API on December 29, 2026:

| Project | Lang / License | Stars / Last Push | What It Actually Does | Verdict for Our Engine |
| --- | --- | --- | --- | --- |
| **`mileswangs/pm-hftbacktest`** | Rust + Python / MIT | 140 ★ / Nov 2026 | Tick-level Polymarket, Polymarket US, Predict.fun, and Kalshi backtester built on `nkaz001/hftbacktest` with venue fee models and Numba JIT. | **Best benchmark / reference for Rust/Numba HFT backtests.** Use in Phase 2+ to cross-validate our TypeScript simulator's fill rates and speed up massive parameter sweeps. |
| **`Synpath-ai/synpath`** | Python / MIT | 241 ★ / Nov 2026 | Unified SDK across 16 venues (Kalshi, Polymarket, Polymarket US, etc.) **plus free tick-level Kalshi L2 order-book history** via API key. | **High value for free Kalshi L2 tick data.** Evaluate data completeness and licensing terms before depending on it long-term. |
| **`pmxt-dev/pmxt`** | TypeScript + Python / MIT | 2,252 ★ / Sep 2026 | "CCXT for prediction markets" — unified TypeScript/Python adapter for Polymarket, Kalshi, etc. Originally ran `archive.pmxt.dev` (now partially wound down). | **Borrow adapter patterns or wrap selectively**, but keep our internal normalized event schema independent so upstream churn doesn't break replay determinism. |
| **`evan-kolberg/prediction-market-backtesting`** | Python / NOASSERTION | 1,329 ★ / May 2026 | NautilusTrader extension for Polymarket & Kalshi L2 replay, queue modeling, Brier score tearsheets. | **Heavyweight & unclear license (`NOASSERTION`).** NautilusTrader (`LGPL-3.0`) is powerful but adds major Python/Rust operational complexity for a solo TypeScript-first researcher. Study its analytics/Brier reporting; don't adopt wholesale yet. |
| **`Jon-Becker/prediction-market-analysis`** | Python / MIT | 4,018 ★ / Dec 26, 2026 | 36 GiB compressed Polymarket + Kalshi historical market & trade archive + indexers + microstructure research scripts. | **Essential for Phase 1–2 macro/trade-level analysis** (calibration, category liquidity, cross-exchange market matching), though it contains trades/markets rather than full tick L2 books. |
| **`nkaz001/hftbacktest`** | Rust + Python / MIT | 5,291 ★ / Dec 2025 | Gold-standard open-source L2/L3 queue-position and feed/order latency simulation math (`RiskAdverseQueueModel`, `ProbQueueModel`, `PowerProbQueueModel`). | **Adopt its exact queue-reconciliation math** inside our TypeScript simulator (so replay and live paper trading share one deterministic codebase). |

### Build vs. Reuse Conclusion
Do **not** adopt `NautilusTrader` for v1—its complexity slows hypothesis iteration and its `evan-kolberg` extension lacks a clear license. Instead:
1. **Own a lean Rust core engine (`projects/trading/engine`)** so historical replay and live paper trading execute the **exact same compiled Rust code** with multi-million-events/sec replay speed, zero GC pauses, and ~50 MB RAM footprint on `jason-vps`.
2. **Adopt `hftbacktest`'s proven L2 queue reconciliation math** directly in Rust (and cross-check key strategies against `mileswangs/pm-hftbacktest` to catch simulator bugs).
3. **Use Python (`projects/trading/research`) with DuckDB** to query remote/local Parquet datasets (`Jon-Becker`, `pmdata.dev`, `Synpath`, `KalshiEye`) directly without importing terabytes into a database, and run statistical validation & SQLite experiment tracking.
