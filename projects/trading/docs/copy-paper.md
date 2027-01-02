# Public wallet forward test

[Wallet dashboard](https://jasonkeung.com/trading?venue=copy)

The question is whether a public fill predicts enough subsequent price movement for a delayed follower to profit. This isolated simulation reads international Polymarket public data. It has no wallet, keys, signing library, order endpoint or connection to the US execution models.

## Frozen January 2, 2027 cohort

We sampled the top 40 overall and 15 politics entries on the monthly [leaderboard](https://data-api.polymarket.com/v2/leaderboard?time_period=month&limit=40). The five selected wallets had positive changes in position P&L over 7, 30 and 60 complete UTC days ending January 2 at 00:00 UTC, more than $5,000 over 30 days, a trade in the last day and at least ten distinct markets among the latest 100 fills. We checked these criteria against the initial sample after exploring it. These are selection heuristics, not an independent backtest. The [public API](https://data-api.polymarket.com/v2/openapi.json) reports cumulative position P&L including unrealized marks and excluding separate rebate credits.

Run `python3 research/screen_wallets.py` from projects/trading to generate fresh candidates. The results change over time. Only an explicit roster revision can add wallets. Keep old portfolios for survivorship analysis. HighTempTation, ply-pm0 and Zzz1618 are deliberately selected case studies, separate from the screened sample.

## Follower mechanics

Each wallet gets its own $1,000. The initial fetch records the last observed trade for context and starts the clock. Later public trade reads use a rolling 120-second window, roughly every 20 seconds. A full page without overlap or a prolonged outage cancels pending signals. Late or same-second reports behind the watermark can be missed. Each distinct condition gets one attempt per day. The first buy fill worth at least $100 qualifies if no more than 60 seconds old and fewer than five positions or pending entries exist.

On the next pass use a matching token and condition, an active binary market and a recent two-sided CLOB book timestamped at least five seconds after observation. Skip negative-risk markets, insufficient depth, unsupported fees, spreads over 4¢, entries outside 10–90¢, a signal older than 90 seconds, or less than 90 seconds to expected end. Take ten shares only if the ask is no more than 2¢ or 5% above the original fill, whichever is tighter. Deduct each side’s market-specific quadratic taker fee rounded up to $0.00001. No rebates. A sale or opposing purchase cancels a pending entry or triggers full liquidation at a later bid. Otherwise seek an exit after 24 hours. An officially closed binary result with one winning token settles outstanding shares. Unavailable exit liquidity marks at zero and can inflate drawdowns.

The worker serializes one writer per private volume. Its SQLite file stores checkpoints, fills, settlements and 15-minute equity. The public feed shows up to 25 recent actions per wallet. PAPER_COPY=0 stops the worker. Watch signal coverage, entry delay, price drift, fee-adjusted returns, and correlated exposure. Hedge legs, merges and off-platform risk may be invisible. Do not extrapolate results to actual US execution.
