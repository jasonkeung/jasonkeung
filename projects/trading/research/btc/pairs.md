# BTC five-minute paper policies

These three hypotheses use only quotes and fills from the current round. The thresholds are round-number research choices, with no calibration to replay outcomes.

## Shared rules

- Supply frames in chronological order through the decision second, and filled units in chronological order for each side. Reset both at the start of each round. The current frame must have `0 <= elapsed < 300` and `0 < bid < ask < 100`. A missing, locked or crossed book gives no signal. Volume must be nonnegative. Its magnitude does not establish available size at the ask, so zero is allowed.
- A YES purchase costs the YES ask plus the engine's single-unit fee. A NO purchase costs `100 - YES bid` plus the fee on that price. Existing fills already include fees. All amounts are cents.
- With equal counts, open the cheaper side only at an all-in cost of 45 or less. This leaves room for a later opposite purchase near parity. Stop opening or adding at second 240. A hedge may still be requested through second 299.
- Match the first YES with the first NO, and so on. With uneven counts, first try to buy the missing side for the oldest unmatched fill. The normal combined cost ceiling is 98. Under the assumed binary settlement of 100 per pair, this targets at least 2 cents per completed pair at the decision quote.
- Each call requests zero or one purchase, up to four filled units per side over the whole round. Completed pairs still count toward the cap. The replay engine must account for pending requests, enforce limits at fill time, and handle latency, liquidity, risk and settlement. A signal has no price guarantee.

## How the policies differ

| Name | Rule | Research question |
| --- | --- | --- |
| `paired` | If a hedge is unavailable, add to the unmatched side only at 45 or less and at least 5 below its most recent fill, all-in. | Can accumulating on progressively cheaper quotes improve pair completion enough to cover larger losses in one-way moves? |
| `inventory` | Keep at most one unmatched unit. From second 240, raise the combined hedge ceiling to 103. | Does accepting up to a 3-cent loss at the quoted price reduce exposure to a much larger settlement loss? |
| `reversal` | Keep at most one unmatched unit. Require the price pattern below to open. Keep the 98 hedge ceiling throughout. | Does waiting for a rebound filter out persistent declines? |

For `reversal`, measure the candidate side's midpoint, using 100 minus the YES midpoint for NO. Within the last 120 seconds inclusive, require an earlier midpoint at least 10 above the current midpoint, followed by a midpoint at least 3 below the current one. All three observations must have distinct, increasing seconds and valid books. For example, YES midpoints of 45, 32 and 35 at seconds 0, 60 and 120 qualify if YES is cheap enough. This tests a swing of at least 13 cents followed by a partial recovery. It uses elapsed time so minute samples can qualify, though denser quotes can reveal swings that minute samples miss.

With four pre-close minute observations the earliest reversal decision uses the third. A one-observation delay leaves the fourth for entry and no subsequent frame to confirm a hedge. At a two-observation delay even the earliest entry cannot fill. Treat sparse reversal results as a test of residual exposure.

Evaluate realized results over all rounds, including unmatched units and delayed fills. A high success rate on completed pairs alone can hide losses when the cheaper side keeps falling. Compare fill counts, unmatched exposure at expiry and net settlement P&L across policies and sampling frequencies.
