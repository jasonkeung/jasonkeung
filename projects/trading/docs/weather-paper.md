# Daily high temperature pilot

[Weather dashboard](https://jasonkeung.com/trading?venue=weather) · Started December 31, 2026 UTC

## Why test delayed execution?

A retrospective audit matched 5,535 of 5,537 temperature buys from the public HighTempTation wallet to [Polymarket taker records](https://docs.polymarket.com/api-reference/feeds/list-trades). Sells included both maker and taker orders. That supports testing whether a trader can take stale offers and exit after repricing. Transaction timestamps alone cannot establish what the trader knew.

A separate timing check covered 143 closed Celsius contracts across 21 airports from December 3–30. For 142 with a qualifying observation, 141 entries preceded [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) receipt of the retained crossing report. The median lead was 338 seconds. Earlier feeds, inference and report corrections remain possible. This selected international sample gives no estimate of attainable US returns.

For New York on Kalshi, October 1–December 29, hourly [Central Park observations](https://mesonet.agron.iastate.edu/request/download.phtml?network=NY_ASOS) exceeded the inclusive YES ceiling by at least 2°F for 63 contracts across 43 dates. All 63 settled NO. Using observation time plus 30 minutes left 62 signals before cutoff. None of 10,198 returned [minute candles](https://docs.kalshi.com/api-reference/market/get-market-candlesticks) showed a positive YES bid. Coverage was incomplete and publication times were unknown. A historical trade at a price does not establish that our order could fill. No backtest return is credited.

## Four independent $1,000 portfolios

Each buys one NO on at most one bounded contract per city and local day, cheapest qualifier first. All require a current same-day measurement. Thresholds are initial research assumptions.

| Strategy | Trigger | Maximum ask | Exit |
| --- | --- | --- | --- |
| Elimination | Measurement at least 2°F above the YES ceiling | 97¢ | Settlement |
| Price lag | Newly observed crossing of that margin, measurement at most 20 minutes old | 92¢ | Seek 2¢ net profit or try to exit after 15 minutes |
| Forecast revision | Remaining hourly high rises at least 2°F to at least 4°F above ceiling, before elimination | 80¢ | Settlement |
| Nowcast | Warming at least 1°F, within 2°F below to strictly under 2°F above ceiling, forecast at least 3°F above | 75¢ | Settlement |

A buy or sell requires a subsequent quote 5–120 seconds after submission at the limit or better with at least one displayed contract. The simulator crosses the spread and rounds each [Kalshi taker fee](https://kalshi.com/docs/kalshi-fee-schedule.pdf) up to a cent with no rebates. Only standard quadratic ×1 series qualify. Maximum 12 open or pending exposures per portfolio. A missing executable bid produces a zero liquidation mark, so apparent drawdown may include data outages. A lag exit can fail and leave inventory to settle. Binary settlements use Kalshi's finalized result. Scalar outcomes are modeled as a refund including fees, an approximation.

## Operation

The existing US daemon supervises a credential-free subprocess. Set PAPER_WEATHER=0 to stop collection. Once per minute it fetches [NWS observations and hourly forecasts](https://www.weather.gov/documentation/services-web-api), with aviation reports as a measurement fallback, and then public Kalshi REST snapshots. The regulated contracts name [The Weather Company](https://weather.com/kalshi). The six station proxies are KNYC, KMDW, KMIA, KDEN, KPHL and KAUS. The parser rejects unrecognized rule text. Current local day and close date must agree. Daylight saving boundaries and early hours can leave incomplete coverage. Observations expire after 75 minutes. Report time can differ substantially from public availability.

The Rust weather-step command reads one JSON input on stdin and returns portfolio state and diagnostics. The private weather.sqlite3 database commits checkpoints, actions, 15-minute equity and seven days of compressed inputs together. The public snapshot shows the latest 50 actions and 192 equity buckets per strategy. Research should measure distinct city-days, confirmations, cancellations, bid availability and net realized returns by model. Compare with slower confirmation and missing-bid stress before interpreting wins. Never pool repeated observations as independent trials.
