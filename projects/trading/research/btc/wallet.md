# ply-pm0 from first public activity through December 31, 2026

**21,972 reconciled BTC five-minute rounds earned $88,326.30 after fees, before rebates.** Profitable pairs covered heavy losses on excess shares in aggregate. The split depends on how fills are matched. The wallet also changed how it traded, and two rounds account for 78% of the gain on 1–10¢ purchases.

This extends the [325-round check](forensics.md) for [ply-pm0](https://polymarket.com/@ply-pm0), proxy wallet `0x764fd57b0b885cbeada5a119cdf0a113ee4ec347`. The longer reconstruction reproduces that window's 9,562 fills and $4,240.20 trading gain. All dates and times below are UTC. Dollar amounts are nominal collateral units, rounded independently.

## Wallet cash flows

[Public activity](https://docs.polymarket.com/api-reference/feeds/list-account-activity) spans October 1 at 17:20:21 through December 31 at 23:02:00, across 92 dates with partial first and last days. The three cursor walks returned 1,045,991 rows after trimming their overlaps. All rows belonged to this proxy. Every trade was a buy.

| Recorded event | Count | Cash change |
| --- | ---: | ---: |
| Buys, including fees | 999,871 | −$9,014,376.22 |
| Merges | 13,224 | +$3,896,801.17 |
| Redemptions | 32,738 | +$5,207,324.17 |
| Trading cash subtotal | | **+$89,749.12** |
| Maker rebate credits | 68 | +$26,445.45 |
| Taker rebate credits | 90 | +$17,536.90 |
| Net recorded cash | | **+$133,731.46** |

Buy debits use `usdc_size`. Execution price times shares summed to $8,939,181.14. The $75,195.08 difference measures embedded charges. Subtracting fees again would understate performance. The [maker](https://docs.polymarket.com/programs/maker-rebates) and [taker](https://docs.polymarket.com/programs/taker-rebates) credits lack condition IDs and can lag fills. They stay at wallet level.

The [wallet snapshot](https://data-api.polymarket.com/v2/user-stats?user=0x764fd57b0b885cbeada5a119cdf0a113ee4ec347) was 47 minutes 12 seconds older, at 22:14:48. Truncating activity there reproduced its 999,590 fills, 19,957,699.886 shares, $8,934,928.93 gross notional and $75,119.62 fees. The snapshot's $134,829.70 economic P&L includes unrealized value. Another 281 buys appear by our cutoff. Recorded cash includes spending on open and unredeemed shares. It cannot establish account equity, required capital or return on capital.

The wallet traded 26,244 markets, including 4,240 outside BTC five-minute rounds. These included longer BTC contracts and ETH, SOL and BNB markets. Of 26,207 reconciled rounds across all markets, 4,235 outside the BTC sample contributed $2,013.36. Combined trading cash on reconciled rounds was **$90,339.66**.

## Settlement checks

For each slug, verify the condition ID and a closed [Gamma market](https://docs.polymarket.com/market-data/market-details) with ordered Up/Down outcomes and final prices of 1 and 0 in either order. One merge pays $1 per pair and consumes one share of each side. Require merge proceeds no greater than the smaller side and total merge plus redemption cash equal to original winning shares, within $0.0001 per market. A zero payout qualifies when the wallet held only losing shares. This keeps losses even when no redemption appears.

- Of 26,276 elapsed five-minute slots, Gamma supplied 26,251 final binary BTC markets. The wallet traded 22,003 of them and one live round. Complete traded starts ran from October 1 at 17:20 through December 31 at 22:45.
- Exclude 31 elapsed BTC rounds that failed the cash check. The final two closed starts at 22:50 and 22:55 lacked $49.75 and $514.92 in receipts. The other 29 discrepancies totaled $0.60, plus $0.04 in five non-BTC rounds. Exclude the open 23:00 start with $77.29 spent. No settlement value is assigned to it.
- Valuing all elapsed rounds at the published winner, including unmatched receipts, gives $88,381.59 for BTC five-minute rounds and $90,391.90 across the wallet before rebates. This sensitivity replaces receipts with winning-share value. It never adds both.

## Paired and excess inventory

The BTC sample contains 914,020 buys costing $8,510,105.28, including $72,277.13 in fees. Merges returned $3,717,848.82 and redemptions $4,880,582.76. Gross trading gain was $160,603.43. Only 10,643 rounds (48.4%) earned positive trading cash. An extra half cent per share across 18,927,089 shares would turn the net result into **−$6,309**, holding fills fixed.

Of 21,972 rounds, 20,053 bought both sides. Match the smaller quantity in each round for 7,839,020 pairs, leaving 3,249,049 shares exposed. Each pair pays $1 regardless of resolution. Excess shares pay $1 only on the winner. Both allocations use fee-inclusive debits and leave a further −$0.17 cash reconciliation difference across all rounds.

| Cost allocation | Paired net | Excess net | Combined at resolution |
| --- | ---: | ---: | ---: |
| Average cost per side | +$421,120.35 | −$332,793.88 | +$88,326.47 |
| Oldest shares on each side first (FIFO) | +$229,309.50 | −$140,983.03 | +$88,326.47 |

Average-cost pairs earned $479,854.15 before fees. Of two-sided rounds, 12,515 had combined average prices below $1 before fees and 12,203 after fees. Excess positions generated $265,107.62 in gains and $597,901.50 in losses. Within two-sided rounds alone their net was −$341,015.50. The 1,919 single-sided rounds earned $8,221.62. Both methods put the paired component above zero and the excess component below zero in each of October, November and December. These allocations describe the final inventory. They do not establish that the trader could lock in the spread when buying the first leg.

## Timing and execution

Match the [taker-only trade feed](https://data-api.polymarket.com/v2/trades?user=0x764fd57b0b885cbeada5a119cdf0a113ee4ec347&taker_only=true&limit=1) by transaction, token, side, price, quantity and second, preserving multiplicity. All 231,437 taker rows matched and had inferred fees above $0.000005. None of the 768,434 other fills did. The last inferred maker fill was December 15 at 13:55:39.

The denominator matters for the [reported maker fraction](forensics.md). Inferred makers account for **76.85% of fills, 61.44% of gross notional** ($5,492,249 of $8,939,181) **and 56.22% of shares** across the wallet. The published 62% is close to the dollar-weighted result. The public data cannot establish which weighting or cutoff the author used.

| BTC complete starts | Rounds | Buys | Taker share | Median first fill | Median opposite-side gap | Trading cash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| October | 7,424 | 459,850 | 9.1% | 7s | 16s | +$28,663.66 |
| November | 7,190 | 307,949 | 16.5% | 11s | 30s | +$17,236.54 |
| December | 7,358 | 146,221 | 85.7% | 26s | 54s | +$42,426.10 |
| Dec 25–31 subset | 1,913 | 54,549 | 100% | 5s | 45s | −$700.29 |

Across BTC rounds the median first and last fills were 10 and 226 seconds after start. First fills came before second 60 in 19,305 rounds. On two-sided rounds, first fills on opposite sides were a median 28 seconds apart (10th–90th percentiles 3–115 seconds). Only 462 began both sides in the same second. Purchases in seconds 240–299 accounted for $1,804,409 (21.2%) of BTC debits. The last fill timestamp reached or passed second 300 in 122 rounds. Public block timestamps cannot identify decision times, resting duration, canceled orders, latency, quotes available at entry or queue position.

In the last seven UTC dates average-cost pairs earned $6,147.76 against −$6,848.06 excess. FIFO gave −$7,479.99 and +$6,779.70. Even the sign of each component changed over this shorter sample.

## Cheap purchases and concentration

Assign each buy its winning payout less actual debit. In BTC rounds, 66,068 buys at 1–10¢ inclusive cost $107,813.62 (1.27% of debits) and earned $33,948.33. In 36,021 cases the purchased side was smaller at the start of that second, consistent with some hedging. A fill can overshoot the imbalance.

The [December 24 23:30 round](https://polymarket.com/event/btc-updown-5m-1798155000) contributed $16,982.46 on cheap buys and $16,846.88 across the whole round. [December 23 11:50](https://polymarket.com/event/btc-updown-5m-1798026600) contributed another $9,493.91 on cheap buys. Without those two rounds the cheap component falls to $7,471.96. Whole-round trading cash across the remaining BTC sample was $62,778.07. Removing the top five leaves about $3,585. These are concentration checks. Changing the fills would also change later decisions and inventory.

| Individual fill price | BTC five-minute gain | All reconciled markets |
| --- | ---: | ---: |
| Below 20¢ | +$25,942 | +$27,309 |
| 20¢ to below 50¢ | +$7,885 | +$8,545 |
| 50¢ to below 80¢ | +$24,986 | +$22,592 |
| 80¢ and above | +$29,513 | +$31,893 |

The price bands and paired inventory each allocate the same settlement result. The 1–10¢ group is a subset of the first band. Neither identifies a standalone entry rule. The observed inventory losses, changing execution mix and sensitivity to small costs warrant testing all legs with realistic timing and depth before drawing conclusions about portability.

## Reproduction

From `projects/trading` with Python 3.12 or later, run the [collector and analysis](wallet.py) using only the standard library.

```sh
python3 research/btc/wallet.py
python3 research/btc/wallet.py --offline
```

The cutoff is fixed to the last observed second. The script walks [v2 cursors](https://docs.polymarket.com/api-reference/data-api/overview) in three descending windows split at October 15 and November 1, checks the overlapping row at both joins and confirms the oldest timestamp with an ascending query. It checks offsets and wallet identity and retains 67 repeated event signatures because distinct fills can look identical. Default activity excludes opt-in tips. No private orders, chain balances or external funding history were inspected.

Each feed waits at least 320 ms between requests. Four workers handle the activity and trade feeds while the main thread fetches Gamma batches of 100. An 800-second download budget leaves time for offline aggregation. Rerunning resumes cached pages under `/tmp/btc-wallet`, where the script also writes `rounds.json`. Offline mode requires the cache. Fresh API responses can reflect corrections and the public wallet snapshot advances independently.
