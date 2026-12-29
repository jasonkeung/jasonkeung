# Prediction Market Trading Research Engine

A quantitative research, order-book replay, and paper-trading experimentation engine for US-accessible prediction markets (**Polymarket US**, **Kalshi**) with **Polymarket International** as a read-only pricing signal.

> **Paper trading & research only.** This repository contains **zero live order-submission code**. Polymarket US has **no retail sandbox** and **no documented read-only API keys**—every authenticated Polymarket US key can place real-money orders. Keep real-money execution physically separated from research infrastructure until a strategy clears all out-of-sample and forward paper-trading gates.

## Executive Verdict (Skeptical Assessment)

Can a solo software engineer discover repeatable alpha here? **Possibly in narrow, capacity-constrained niches—very unlikely via high-frequency market making or viral breakout bots.**

1. **The viral 111x tweet ($133.70 → $14,880 in 8h) should be treated as noise/marketing**, not a prior. Buying 1-hour breakouts as a taker on Polymarket US after December 31, 2026 costs **$3.48 per 100 contracts round-trip at 50¢** (`Θ = 0.0695`)—meaning you need >3.5¢ of pure directional edge *plus* spread and slippage just to break even.
2. **Where a solo engineer has a realistic shot:**
   - **Cross-exchange lead-lag using passive maker quotes** (highest expected research value): Polymarket US, Kalshi, and Polymarket International fragment liquidity across different user bases (sports/retail vs macro/crypto). Professional firms dominate the top 10 markets, leaving smaller/newly-listed/non-tier-1 markets where cross-venue fair value updates can guide passive quoting or selective entries.
   - **Related-market & structural mispricing** (second highest): Logical inconsistencies across mutually exclusive outcomes, nested thresholds, deadline curves, and cross-venue equivalents—especially outside the highest-liquidity headline sports/crypto contracts.
   - **Passive market making in mid-tier/niche markets** (conditional): Viable *only* if you solve adverse selection and inventory risk; on liquid markets you are competing against Tier 3/4 institutional makers earning **10–15% maker rebates** ($50M–$200M+ 30-day maker volume) while you earn **0%**.
3. **Critical NYC regulatory risk (verified Dec 29, 2026):** NY AG Letitia James and Gov. Kathy Hochul sued Polymarket US (QCX LLC) in September 2026 seeking an injunction under NY gambling law; Polymarket countersued in federal court. Kalshi is under a NY court TRO restricting sports contracts to users 21+. Both platforms remain accessible for now after initial TRO denials, but **New York geo-blocking is a live tail risk**. Verify live KYC/state eligibility before ever funding capital.

## Repository Structure

```text
projects/trading/
├── README.md
├── package.json
├── tsconfig.json
├── docs/
│   ├── research-verification.md        # Independent verification of APIs, fees, volumes, NY law, OSS repos
│   ├── strategy-and-alpha-evaluation.md # Skeptical alpha assessment, ranked strategies, promotion gates
│   ├── architecture-and-simulator.md   # System design, Coolify/VPS budget, queue-aware L2 simulator math
│   └── datasets-and-roadmap.md         # Verified historical datasets, storage plan, Phases 0–5 roadmap
├── src/
│   ├── types.ts                        # Branded IDs, fixed-point integer prices/qty, discriminated events
│   ├── fees.ts                         # Exact Polymarket US (straight+combo), Kalshi (accumulator), Poly Int'l
│   ├── orderbook.ts                    # Snapshot + sequenced delta L2 book, binary mirror, microprice/imbalance
│   ├── simulator.ts                    # Event-time latency + 3-model queue simulator (conservative/prob/optimistic)
│   ├── portfolio.ts                    # Independent virtual portfolios, collateral locking, binary settlement
│   ├── analytics.ts                    # P&L, Sharpe/Sortino, drawdown, 1s–15m post-fill markouts, DSR
│   ├── engine.ts                       # Deterministic multi-strategy replay runner + risk manager
│   ├── strategies.ts                   # Cross-exchange lead-lag, inventory-aware MM, breakout baseline
│   ├── feeds/public-snapshot.ts        # Keyless read-only REST snapshotters (Polymarket US, Kalshi, Poly Int'l)
│   └── cli.ts                          # CLI: replay-demo (multi-model sensitivity) & snapshot-live
└── test/
    ├── fees.test.ts                    # Official doc worked examples, promo expiry, Kalshi rounding accumulator
    ├── simulator.test.ts               # 49¢/300-ahead queue invariant, 3-model monotonicity, latency races
    └── engine.test.ts                  # Portfolio conservation, 20+ concurrent strategies, markout verification
```

## Quick Start

Requires Node.js 24+ (zero external runtime dependencies for the core TypeScript engine).

```sh
# Type-check
npm run typecheck --prefix projects/trading

# Run the full verification test suite
npm test --prefix projects/trading

# Run deterministic multi-strategy replay across conservative / probabilistic / optimistic queue models
node projects/trading/src/cli.ts replay-demo

# Fetch live, keyless, read-only public market snapshots from Kalshi, Polymarket US, and Polymarket Int'l
node projects/trading/src/cli.ts snapshot-live
```

## Documentation Index

- **[Independent Verification Report](docs/research-verification.md)** — Verified fee formulas, API endpoints, December 31, 2026 promo expiration, sub-cent ticks, NY legal risk, volume methodology distortions, and open-source ecosystem audit.
- **[Alpha Evaluation & Objective Promotion Criteria](docs/strategy-and-alpha-evaluation.md)** — Honest assessment of alpha odds, ranked research priorities, failure modes, and strict quantitative go/no-go gates.
- **[Technical Architecture & Queue-Aware Simulator Spec](docs/architecture-and-simulator.md)** — Unified replay/paper architecture, `jason-vps` Coolify & storage plan, and full L2 queue modeling specification.
- **[Datasets & Phased Implementation Plan](docs/datasets-and-roadmap.md)** — Verified free/low-cost datasets (`pmdata.dev`, `Synpath`, `KalshiEye`, `Joseph3222/polymarket-orderbook`, `Jon-Becker`), DuckDB remote streaming, and Phases 0–5 roadmap.
