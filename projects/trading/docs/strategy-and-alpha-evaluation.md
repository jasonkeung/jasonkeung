# Strategy Evaluation, Alpha Reality Check & Promotion Criteria

## 1. Realistic Chance of Discovering Repeatable Alpha

**Short answer:** Modest (maybe 20–35% over 6–12 months of disciplined research) for **small-capacity, niche alpha** ($5k–$50k deployable capital); **near zero** for naive taker momentum bots or unhedged market making on top-10 liquid markets.

### Why Most Prediction Market Bots Lose Money
1. **The fee wall is brutal for takers.** Once Polymarket US's 70% API rebate expires on Dec 31, 2026, a round-trip taker trade at 50¢ costs **$3.48 per 100 contracts** on Polymarket US and **$3.50** on Kalshi—a **~7% hurdle on capital deployed** *before* bid-ask spread (typically 1–3¢) and slippage. Almost no short-horizon technical signal overcomes a 9–12% round-trip cost.
2. **Adverse selection destroys naive market makers.** Binary contracts jump discontinuously (e.g., an NFL touchdown, a CPI release, a tweet, a court ruling). When your 49¢ passive bid fills, the counterfactual probability that fair value is already 40¢ is far higher than in continuous equities. If you aren't faster than informed flow—or quoting on markets where informed flow is slower—spread capture turns into picking up pennies in front of a steamroller.
3. **Institutional makers have structural advantages you don't.** On Polymarket US, Tier 4 makers (`$200M+` 30d volume) earn up to **-0.0104 rebate** (+26¢ per 100 at 50¢), co-locate in `us-east-1`, and connect via institutional FIX/gRPC (`polymarketexchange.com`). On Kalshi, professional market makers receive dedicated rate limits and liquidity incentives. You cannot out-speed them on `KXBTC15M` or prime-time NFL games from an OVH VPS.
4. **Selection bias & data illusions.** Backtesting on 1-minute snapshots, ignoring queue priority, or testing 50 parameter combinations on 2 weeks of data will reliably fabricate 3.0+ Sharpe strategies that immediately bleed money live.

### Where Structural Edge *Can* Still Exist for a Solo Engineer
1. **Fragmented cross-exchange price discovery** across Kalshi, Polymarket US, and Polymarket International. Liquidity pools are siloed (USD fiat vs USDC Polygon, different user demographics, separate KYC). During off-peak hours and across hundreds of mid-tier markets (economics, weather, politics, secondary sports, tech/culture), institutional arb desks do not maintain tight quotes on every contract simultaneously.
2. **Slow-moving structural/logical mispricings** across related contracts (mutually exclusive buckets summing != $1.00, nested date curves where P(by June) > P(by Dec), conditional brackets).
3. **Informed passive quoting:** Using a leading venue (or external spot/odds feed) strictly to **cancel stale quotes before getting picked off** and skew bids/asks—turning market making from blind spread capture into toxicity-filtered liquidity provision.
4. **Capacity advantage:** Institutional desks ignore strategies that only make $100–$500/day on $10k–$25k capital. A solo engineer can profitably harvest small edges that aren't worth a prop firm's engineering time.

---

## 2. Ranked Strategy Priorities (by Expected Research Value)

| Rank | Strategy Family | Expected Value for Solo Engineer | Execution Style | Primary Failure Mode |
| --- | --- | --- | --- | --- |
| **1** | **Cross-Exchange Price Discovery & Lead-Lag (Maker-Assisted)** | **Highest** | Passive maker quotes anchored to leading venue fair value; rare taker only when divergence >> fee + buffer | Contract equivalence mismatch (subtle resolution rule differences), stale feed latency, adverse selection if the "lagging" venue is actually informed |
| **2** | **Related-Market & Logical Consistency Mispricing** | **High** | Passive leg-in or hedged pair/basket trades across mutually exclusive / nested contracts | Settlement/void-rule edge cases (e.g., 50-50 cancel vs void refund), leg risk if only one side fills, capital lockup until expiry |
| **3** | **Inventory-Aware Market Making (Mid-Tier / Niche Markets)** | **Medium** | Strictly post-only passive quoting with inventory skew + cross-venue cancel triggers | Toxic flow / news jumps, sub-cent penny-jumping (`0.001` ticks on Poly US), inventory piling up on losing side |
| **4** | **LLM-Assisted Market Matching & Rule Auditing (Support Layer)** | **High (as tooling), Low (as alpha alone)** | Offline/async batch matching of equivalent contracts & resolution-rule diffing | Hallucinated equivalence—**never auto-trade an LLM-matched pair without deterministic verification or human sign-off** |
| **5** | **Momentum & Volume Breakout (Tweet-Inspired)** | **Lowest (Falsification Baseline)** | Taker or aggressive limit | Taker fee wall (`$3.48–$3.50` RT @ 50¢) + mean reversion after retail volume spikes. Worth testing *only* as a negative control and to check if **fading** (mean-reverting) volume spikes as a maker works instead |

### Crucial Warning on Cross-Exchange Contract Matching
Before treating two contracts across Kalshi, Polymarket US, and Polymarket International as equivalent, every pair must pass a structured **Equivalence Checklist**:
- Identical underlying event & resolution source (e.g., BLS CPI release vs Truflation; official league box score vs specific data provider).
- Identical timestamp cutoff and timezone (`11:59 PM ET` vs `23:59 UTC`).
- Identical cancellation/postponement rule (note: Polymarket US sports markets we inspected resolve **50-50** if canceled with no make-up game; other venues may void/refund at entry or hold open!).
- Identical boundary semantics (`>=` vs `>`).
- Verified outcome polarity (`YES`/`NO` alignment, team home/away mapping).

---

## 3. Objective Strategy Promotion Criteria (Go / No-Go Gates)

No strategy advances from backtest → paper trading → live capital unless it passes **every** gate below. Parameters must be frozen before touching the holdout or live paper period.

### Gate A: Historical Backtest (Chronological Walk-Forward)
1. **Strict temporal split:** Chronological Train (50%) / Validation (25%) / Locked Holdout Test (25%). Touch the holdout **once** per frozen strategy version.
2. **Conservative execution survival:** Positive net P&L after **2027 unrebated fees** (`Θ = 0.0695` Poly US, `0.07` Kalshi, `0.0175` Kalshi maker-exception series) under the **Conservative queue model** AND at **2× expected latency** (e.g., 250ms–500ms on OVH VPS).
3. **Minimum independent observations:** At least **200 completed round-trips or settlements** spanning at least **30 distinct, non-overlapping underlying events** (100 fills in the same NFL game or same BTC 15m window count as **1 clustered event**, not 100 independent samples).
4. **Statistical significance adjusted for multiple testing:**
   - Clustered / Newey-West adjusted `t`-stat of per-event returns **`> 2.5`** (unadjusted `p < 0.01`).
   - **Deflated Sharpe Ratio (DSR) > 0.95** accounting for the total number of strategy/parameter trials run in the experiment registry (SQLite logs every trial—no silent discarding of failed runs!).
   - Positive net P&L in **>= 65% of walk-forward calendar blocks** (not carried by a single outlier event).
5. **Microstructure sanity (for maker strategies):**
   - **Positive post-fill markout** at the strategy's natural holding horizon (e.g., 30s / 5m / settlement): `mean(markout_after_fees) > 0`.
   - Spread captured exceeds adverse selection cost (`half_spread_captured > adverse_selection_30s + fees`).
   - Sensitivity curve across `{Conservative, Probabilistic, Optimistic}` queue models and `{50ms, 150ms, 300ms, 500ms}` latency degrades smoothly—if profitability collapses between 50ms and 150ms, it is latency-arbitrage noise you cannot capture from a $10 VPS.

### Gate B: Forward Live Paper Trading (Minimum 3–4 Weeks)
1. **Backtest-to-paper reconciliation:** Live paper fill rate, markouts (1s/5s/30s/1m/5m/15m), and net expectancy must fall within **±30%** of the conservative historical replay on the same market regime. If live paper dramatically underperforms replay, assume a **simulator realism bug** (e.g., queue over-optimism or stale-book leakage) and fix the simulator before proceeding.
2. **Operational stability:** Zero unhandled feed gaps, zero crossed-book fills, zero collateral accounting mismatches, and clean recovery across WebSocket reconnects.
3. **Drawdown & risk bounds:** Max drawdown **< 15%** of virtual capital (`$1,000` baseline) with daily loss limit and per-market inventory cap enforced automatically.

### Gate C: Micro-Capital Live Validation (Future — Only After Gate A + B)
1. Confirm live **New York / NYC eligibility** on the target venue's current Terms of Service.
2. Start with **`$200–$500` total risk cap**, hard per-order max size (`<= 5 contracts`), hard daily loss kill-switch (`$25`), and external stop-file check before every order.
3. Compare **real exchange fills** vs simultaneous shadow paper-simulator fills on the exact same market stream to calibrate your queue model against reality.
