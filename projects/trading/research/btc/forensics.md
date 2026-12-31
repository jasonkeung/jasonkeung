# What ply-pm0’s public record supports

The [December 31 post](https://x.com/ninedol/status/2138709949270159802) quotes a plausible **gross** hourly average. Over the 30 days ending at 18:00 UTC, the last whole hour before publication, [Polymarket’s cumulative series](https://data-api.polymarket.com/v2/user-pnl?user=0x764fd57b0b885cbeada5a119cdf0a113ee4ec347&interval=all&fidelity=1h) rose **$90,112 before fees** ($125.16/hour), **$43,288 after fees** ($60.12/hour) and **$48,606 including rebates** ($67.51/hour). At 19:00 the corresponding 30-day changes were $90,257, $43,349 and $48,667. These are endpoint differences divided by 720 hours. Neither a constant earning rate nor required capital can be inferred.

I checked the post text through a [public mirror](https://api.fxtwitter.com/ninedol/status/2138709949270159802) because X did not load directly. The recent sample shows aggressive trading with frequent purchases of the opposite outcome. Evidence for passive fills is concentrated earlier. Cheap purchases alone explain little of the recent cash result.

## Accounting and the post

The [profile](https://polymarket.com/@ply-pm0) showed about $166K in total P&L. Its rounded figure matches the compatibility chart measure in the [v2 wallet snapshot](https://data-api.polymarket.com/v2/user-stats?user=0x764fd57b0b885cbeada5a119cdf0a113ee4ec347) through December 31, 2026 at 22:14:48 UTC, several hours after the post. Amounts below are cumulative USDC, rounded independently.

| Measure | Amount |
| --- | ---: |
| Gross chart P&L, `trade_pnl` | $165,966.98 |
| Fee charges | −$75,119.62 |
| Position P&L including $9.78 unrealized | $90,847.36 |
| Maker rebates | +$26,445.45 |
| Taker rebates | +$17,536.90 |
| Economic P&L | **$134,829.70** |

The [v2 schema](https://data-api.polymarket.com/v2/openapi.json) defines the components. Here gross plus signed fees equals position P&L. Adding wallet income once gives economic P&L. Refunds, LP P&L and other income were zero. [Rebate activity](https://data-api.polymarket.com/v2/activity?user=0x764fd57b0b885cbeada5a119cdf0a113ee4ec347&type=MAKER_REBATE,TAKER_REBATE,REWARD&limit=200) independently sums to $43,982.34 across 68 maker and 90 taker credits, covering 58.5% of fees. The last maker credit was December 8, while taker credits continued through December 31. Payout dates can lag fills. [Maker](https://docs.polymarket.com/programs/maker-rebates) and [taker](https://docs.polymarket.com/programs/taker-rebates) programs have separate eligibility and rates.

- The snapshot lists 26,231 distinct markets and 999,590 recorded fills, about 285 markets and 10,865 fills per calendar day across 92 dates. Those aggregates support the scale in the post. They cannot establish uninterrupted operation, submitted order counts or exclusive lifetime focus on BTC.
- [Daily economic P&L](https://data-api.polymarket.com/v2/user-pnl?user=0x764fd57b0b885cbeada5a119cdf0a113ee4ec347&interval=all&fidelity=1d) added $52,574 in October, $34,198 in November and $48,058 in December through the snapshot. Using UTC boundaries, a zero starting balance for cumulative P&L and partial first and last days gives 68 positive days out of 92. Peak-to-trough loss was $9,057 on daily observations and $11,630 on the hourly grid. The API reports daily source fidelity on the all-history hourly request. Neither grid establishes intraday maximum loss.
- The post’s three entry buckets sum to about $182K, omit the top price band and leave the allocation of fees and opposite-side trades unclear. A $729 purchase at exactly 3.1¢ buys about 23,516 shares, implying $23,516 payout if all win, before fees. The reported $17,778 needs additional position or sizing details. The snapshot’s largest resolved win was $16,847. These figures do not identify a common trade.

## Testing the maker claim

The supplied 12,000-row [v2 trade](https://data-api.polymarket.com/v2/openapi.json) pulls with `taker_only=false` and `true` were byte-identical across 399 BTC five-minute markets, December 30 at 12:47 through December 31 at 22:04 UTC. Every row was a buy. All 9,591 trades in the overlapping 10,000 activity rows matched the trade prefix. Every buy’s cash debit exceeded quantity times price. The $4,080.33 excess agrees with $4,080.32 from the [BTC taker formula](https://docs.polymarket.com/trading/fees), 0.05 × shares × price × (1 − price). All but two rows agreed within $0.00001. Rounded or aggregated executions can differ from per-match charges.

As a positive control, compare complete 12:00–12:15 UTC windows, excluding the endpoint. Subtract the taker multiset from all fills by transaction, token, side, quantity and price. All taker rows matched and no window required pagination.

| 2026 date | All fills | Taker | Inferred maker |
| --- | ---: | ---: | ---: |
| October 15 | 334 | 2 | 332 |
| November 15 | 239 | 28 | 211 |
| December 15 | 36 | 36 | 0 |
| December 31 | 85 | 85 | 0 |

The filter distinguishes roles in earlier periods. A historical 62% maker fraction could coexist with zero recent maker fills. These selected windows cannot estimate that lifetime percentage. Unfilled orders, cancellations and queue position are invisible.

## Cash test across 325 complete traded rounds

Drop both boundary markets from the activity sample. From December 30 at 18:50 through December 31 at 22:00 UTC, 325 of 326 possible intervals had trades. For each, multiply winning shares by the [v2 resolution](https://data-api.polymarket.com/v2/openapi.json) payout and subtract actual buy debits. Independently, merge plus redemption cash equaled the winning share count in every round. A merge consumes one share of each outcome for $1. Counting both merged cash and the original winning shares would duplicate proceeds.

- Across 9,562 buys, gross cost was $208,192.82, fees $4,074.03 and payout $216,507.05. Trading earned **$4,240.20 before rebates**. The lone $1,076.40 taker credit in the wider activity sample has no round attribution and was excluded. Of 325 rounds, 192 were profitable. The best five contributed $3,409.14. A uniform extra cent per purchased share would reduce the result to **−$446.22**.
- 302 rounds bought both outcomes. Of 627 distinct round-side holdings, 320 paid out (51.0%). Every two-sided round mechanically contributes one winning and one losing side. That explains why a near-half position win rate conveys little about profitability.
- The first purchases of opposite sides were a median 38.5 seconds apart, with just five same-second starts. Combined side VWAPs fell below $1 in 189 rounds before fees and 176 after fees. A favorable average assembled over time does not demonstrate simultaneous executable arbitrage.
- Matching the smaller side’s quantity at each side’s fee-inclusive average assigns **+$6,364.68 to pairs and −$2,124.48 to remaining exposure**. Matching each buy against the oldest unmatched opposite shares in forward activity sequence instead gives **+$2,410.22 and +$1,829.98**. Both allocate the same total. This sign change prevents attributing the edge uniquely to pairing or directional forecasts.
- Prices from 1¢ through 10¢ accounted for 678 buys and $2,532.42, just 1.19% of debits. They earned $649.28, including $810.08 from one round. In 391 of those buys the purchased side was smaller at the start of the second, consistent with some hedging. A buy can overshoot a hedge. Removing trades retrospectively would also change subsequent inventory and decisions.
- With individual execution prices and lower-inclusive bands, settlement less actual debits was +$429 below 20¢, +$7,671 from 20¢ to below 50¢, −$51 from 50¢ to below 80¢ and −$3,809 at 80¢ and above. This short late-period ranking differs from the post. It cannot resolve lifetime attribution or show a stable price rule.

## Adverse selection

For the four control windows, use the latest 1,000 public taker prints per traded market. Exclude this wallet, convert Down prices to Up equivalents, then take the median price each second. For each buy, convert back to its side and subtract execution price. Use the first populated second from each horizon through two seconds later, before expiry. Require the fill to be inside available tape coverage, drop the oldest partial second and retain the same observations across horizons.

| Share-weighted change before fees | Fills | Rounds | 1 second | 5 seconds | 15 seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| Inferred maker | 303 | 6 | −0.53¢ | −0.35¢ | +0.90¢ |
| Taker | 72 | 7 | +2.35¢ | +2.78¢ | +1.59¢ |

Initial movement against passive fills is consistent with adverse selection. Omitting one round at a time puts the five-second maker estimate between −0.80¢ and +0.35¢. The sign is fragile. These are block timestamps and later trade prints, subject to spread bounce, reporting lag and late-round selection. They do not measure executable exits. Dates and roles differ, and hundreds of fills share a handful of price paths. A credible test needs synchronized quotes, order arrival and cancellation times, queue estimates and independent days.

## Kalshi transfer stress

[Polymarket](https://gamma-api.polymarket.com/markets/slug/btc-updown-5m-1798754400) compared Chainlink 60-second BTC/USD TWAPs at the endpoints. [Kalshi KXBTC5M](https://external-api.kalshi.com/trade-api/v2/markets/KXBTC5M-26DEC311805-05) compared 60-second BRTI averages with two-decimal rounding. Both award ties to Up or YES. Matching the [settled markets](https://external-api.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC5M&status=settled&min_close_ts=1798656300&max_close_ts=1798754700&limit=400) by exact UTC open and close left 301 common rounds. The other 24 had no match between 08:00 and 10:00 UTC on December 31.

Five of 301 winners differed. Keeping Polymarket quantities and prices fixed, substituting only Kalshi outcomes increased trading P&L by $470.01 from $3,453.97. Applying the [general taker formula](https://kalshi.com/docs/kalshi-fee-schedule.pdf) of 0.07 × shares × price × (1 − price) under the [standard schedule](https://kalshi.com/fee-schedule) at the [series multiplier](https://external-api.kalshi.com/trade-api/v2/series/KXBTC5M) of one instead of actual Polymarket fees cost another $1,525.79, leaving **$2,398.18**, or about 0.54¢ per share before [rounding](https://docs.kalshi.com/getting_started/fee_rounding), slippage or rebates. This isolates sensitivities under hypothetical identical fills.

The wallet’s size was a median **21.4% of entire Kalshi round volume** and exceeded 100% in six rounds. Even total volume includes trades at other times and prices. A transfer test must use Kalshi’s own book, complementary bids, tick sizes, latency, depth, partial fills, inventory netting and fee rounding. Assume no portable rebates. Replay unmatched inventory through settlement and include missed second legs. No executable Kalshi return follows from this comparison.
