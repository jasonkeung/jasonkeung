# Technical Architecture & Queue-Aware Maker Simulator Specification

## 1. System Architecture

The core design invariant is **single-codebase parity**: historical Parquet replay (streamed via DuckDB) and live WebSocket feeds implement the exact same Rust `MarketEventSource` trait, feeding normalized `MarketEvent` records into the exact same `L2OrderBook`, `Strategy`, `RiskManager`, `ExecutionSimulator`, `VirtualPortfolio`, and `Analytics` pipeline.

```text
Historical Parquet (DuckDB stream) ──┐
                                     ├──▶ MarketEvent Interface (`trait MarketEventSource`)
Live WebSocket Feeds (Phase 1) ──────┘       (exchange_ts_ms, recv_ts_ms, seq)
                                                     │
                                                     ▼
                                           In-Memory L2 OrderBooks
                                      (BTreeMap, snapshot+delta, gap/cross guard)
                                                     │
                                                     ▼
                                       Strategy Engine (20+ isolated)
                                         ▲           │
                                         │           ▼ (pre-trade risk + collateral lock)
                                         └── Event-Time Execution Simulator
                                       (BinaryHeap latency PQ + 3 queue models + fees)
                                                     │
                                                     ▼
                                    Independent Virtual Portfolios ($1k ea)
                                                     │
                                                     ▼
                              Performance Analytics & SQLite Experiment Registry
                                    (1s–15m markouts, DSR, DuckDB/Python stats)
```

### Language Split & Hot-Path Rules
- **Rust core (`engine/`):** Owns the hot path—`BTreeMap` order books, `BinaryHeap` event-time latency scheduler, 3-model L2 queue simulator, exact fee calculators, virtual portfolios, strategies, and deterministic replay/live event loop. Zero GC pauses, millions of events/sec, single static binary (~50 MB RAM on `jason-vps`).
- **Python research layer (`research/`):** Owns DuckDB Parquet querying (streaming remote/local Parquet straight to `engine/` without loading into a database), SQLite experiment tracking, statistical significance testing (clustered `t`-stat, Deflated Sharpe), and read-only public REST snapshots.
- **Zero database writes, zero disk I/O, zero LLM calls on the hot path.** All order-book updates, strategy callbacks, and simulated executions run purely in memory; telemetry and fills flush asynchronously in batches.
- **Deterministic fixed-point arithmetic (`i64`).** All prices are signed 64-bit integers in **micro-dollars (`PriceMicros`, `$1.00 = 1_000_000`)** and quantities are **micro-contracts (`QtyMicros`, `1 contract = 1_000_000`)**. This cleanly supports Kalshi `$0.01` ticks (`10_000`), Polymarket US `$0.001` sub-cent ticks (`1_000`), fractional shares, and exact banker's rounding / Kalshi 6-decimal fee accumulators with zero IEEE-754 float drift.
- **Monorepo & Coolify Deployment (`jason-vps`: 4 vCPU, 8 GB RAM):**
  - Per `AGENTS.md` and `docs/deployment.md`, any long-running paper-trading or market-recorder process on `jason-vps` must run as a **Coolify application** built from `main` via Dockerfile—never as an ad-hoc systemd unit or standalone Docker Compose stack.
  - Resource budget on `jason-vps`: the Rust live paper engine targets **< 128 MB RAM** and **< 0.5 vCPU** across 50–200 matched active markets.
  - **Heavy historical backtesting runs via DuckDB streaming (`httpfs`) into the Rust engine**, never by downloading terabytes onto the VPS disk. Retain only compressed Parquet extracts of target market universes (typically 100 MB–5 GB) and SQLite experiment results (< 100 MB).

---

## 2. Queue-Aware Maker Execution Simulator Specification

Naive fill simulation ("fill if market trades at or through limit price") overstates maker Sharpe by 2×–10×. Our simulator implements an **event-time latency priority queue** paired with **L2 queue-position tracking** adapted from `hftbacktest` (`RiskAdverse`, `Prob`, and `Optimistic` models).

### 2.1 Event-Time Latency Model
Every strategy command (`submit`, `cancel`, `replace`) is **not** applied instantaneously at `event.recvTsMs`:
- `submit` placed at `t` enters the simulated matching engine at **`t_ack = t + submitLatencyMs`** (configurable, default e.g. `120ms` for OVH VPS → `us-east-1`).
- `cancel` placed at `t` reaches the matching engine at **`t_cancel = t + cancelLatencyMs`**.
- **Crucial adverse-selection consequence:** If a market sweeps through our resting bid *after* the strategy decided to cancel at `t`, but *before* `t + cancelLatencyMs`, **our resting order STILL FILLS** (the classic cancel-race adverse-selection fill!).
- Deterministic ordering: all pending exchange commands with `effectiveTsMs <= nextMarketEvent.exchangeTsMs` are processed *before* applying that market event.

### 2.2 Order Entry Rules (At `t_ack`)
1. **Market status & staleness check:** Reject if market is `pre_open`, `suspended`, `halted`, `expired`, or if book data is older than `maxBookAgeMs` or crossed (`bestBid >= bestAsk`).
2. **Tick & minimum size validation:** Reject if `priceMicros % market.tickSizeMicros !== 0`, `priceMicros <= 0`, `priceMicros >= 1_000_000`, or `qtyMicros < market.minOrderSizeMicros`.
3. **Crossing check (Post-Only vs Taker):**
   - For a BUY at `p`: crosses if `bestAsk !== null && p >= bestAsk`.
   - For a SELL at `p`: crosses if `bestBid !== null && p <= bestBid`.
   - If `postOnly === true` and it crosses → **Reject** (`post_only_would_cross`).
   - If `postOnly === false` and it crosses → **Walk the opposite side of the L2 book** level-by-level up to limit price `p` (consuming available simulated level liquidity at each price and paying **taker fees**). Any unfilled remainder for GTC rests on the book at `p` with `queueAhead = existingSizeAt(p)` (0 if we created a new price level).
4. **Resting placement (FIFO):**
   - If non-crossing, order rests at price `p` with initial `queueAheadMicros = currentBookSizeAt(side, p)` (we join the **back** of the FIFO queue).

### 2.3 Reconciling Trades & L2 Book Updates Without Double-Counting
In L2 feeds (both snapshot-based like Polymarket US and delta-based like Kalshi), a trade at price `p` typically coincides with a matching decrease in displayed L2 depth at `p`. Naively subtracting *both* trade volume *and* book-depth decrease would double-count queue advancement!

Our simulator tracks a per-level `tradeConsumedSinceLastBookMicros` ledger:
1. **When a `trade` event arrives at `(side_hit, p, tradeQty)`:**
   - **Price-through:** If the trade prints strictly *through* our resting price (e.g., sell trade at `48¢` when our resting bid is `49¢`), the model clears queue ahead and allocates up to the remaining reported trade size at our limit price `49¢`. Each virtual portfolio has its own allocation.
   - **Trade at our price `p`:** Advance queue strictly from the front:
     - `aheadReduction = min(order.queueAhead, tradeQty)`
     - `order.queueAhead -= aheadReduction`
     - `overflow = tradeQty - aheadReduction`
     - `fillQty = min(order.remainingQty, overflow)` → emit maker fill (`fillQty` at `p`) and deduct venue maker fee/rebate.
   - Record `tradeConsumedAtLevel[side][p] += tradeQty`.
2. **When a `book_snapshot` or `book_delta` updates level `(side, p)` from `prevSize` to `newSize`:**
   - A touch or cross in displayed prices alone cannot fill a resting order. Only an opposing trade can. Missing prints can therefore undercount fills. If a book reduction arrives before its corresponding trade, the ordering ambiguity can overstate queue progress.
   - Compute raw size drop: `rawDrop = max(0, prevSize - newSize)`.
   - Subtract volume already accounted for by trades since the prior book update:
     - `netCancelEstimate = max(0, rawDrop - tradeConsumedAtLevel[side][p])`
     - Reset `tradeConsumedAtLevel[side][p] = 0`.
   - Attribute `netCancelEstimate` between orders **ahead of us** (`Q_ahead`) and orders **behind us** (`Q_behind = max(0, prevSize - Q_ahead)`) according to the selected **Queue Model**:
     1. **`conservative` (Risk-Adverse):** Assume ambiguous cancellations happen **behind** our order first. `Q_ahead` only shrinks once `netCancelEstimate` exceeds `Q_behind`:
        `aheadCancel = max(0, netCancelEstimate - Q_behind)`
        *(Equivalently, `Q_ahead = min(Q_ahead, newSize)`.)*
     2. **`probabilistic` (Proportional / Power-Law):** Estimate the fraction of cancellations occurring ahead vs behind using queue share `f(Q_ahead, Q_behind) = Q_ahead^alpha / (Q_ahead^alpha + Q_behind^alpha)` (default `alpha = 1`, configurable):
        `aheadCancel = min(Q_ahead, round(netCancelEstimate * f))`
        Then clamp `Q_ahead = min(Q_ahead, newSize)`.
     3. **`optimistic` (Front-Cancel):** Assume ambiguous cancellations happen **ahead** of our order first:
        `aheadCancel = min(Q_ahead, netCancelEstimate)`
        *(Always guarantees `fills_conservative <= fills_probabilistic <= fills_optimistic`.)*
3. **Order replacement / modification priority:**
   - Reducing quantity at the same price **preserves** `queueAhead`.
   - Increasing quantity or changing price **resets** `queueAhead = currentBookSizeAt(side, newPrice)` (loses FIFO priority).

### 2.4 Explicit Limitations of L2 Simulation
- **Aggregated L2 cannot distinguish individual order cancellations.** Two orders of size 100 ahead and behind us look identical to a single order of size 200; the `{conservative, probabilistic, optimistic}` bracket bounds this uncertainty instead of pretending precision exists.
- **No market impact feedback.** Historical counterparties do not react to our simulated quotes (e.g., penny-jumping us by `$0.001` on Polymarket US or lifting our quote selectively).
- **1-minute snapshots cannot run this simulator.** Queue tracking requires tick-level trade + L2 book streams (PMData, Synpath, KalshiEye, or self-recorded live WebSockets).
- **Sensitivity testing is mandatory.** Every research report must display metrics across all three queue models and a latency ladder (`50ms`, `150ms`, `300ms`, `500ms`).
