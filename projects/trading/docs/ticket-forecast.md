# Offline ticket forecasts

Use this diagnostic to ask whether a signal predicts a later **executable quote**, including the risk of receiving nothing by showtime. It reads one local file and prints aggregate JSON. It never submits orders, fetches sources, trains the paper service or saves a model. Keep inputs and results private and outside the checkout.

From `projects/trading/research` with its Python environment active, run

```sh
python -m trading_research.tickets.forecast PATH_TO_JSONL
python -m trading_research.tickets.forecast PATH_TO_JSONL \
  --split-at 2032-01-08T00:00:00Z --as-of 2032-01-15T00:00:00Z
python -m pytest -q tests/test_ticket_forecast.py
```

The example dates are invented. For a prespecified evaluation, supply a single time-ordered stream containing both cohorts, set the exact boundary and end capture before any reserved holdout. Never append separately ordered files with overlapping quote times.

## Input and observation clock

Each line is one complete update of one event and tier. An invented line follows.

```json
{"event":"show","title":"Winter Set","venue":"Hall","city":"Example","start":"2032-01-12T02:00:00Z","at":"2032-01-09T01:00:00Z","tier":"floor","bids":[{"price":80,"qty":2}],"asks":[{"price":89.50,"qty":1}]}
```

Use timezone-aware ISO timestamps in nondecreasing observation order. Scheduled starts must be stable. Duplicate event, tier and time combinations are ambiguous and stop the run. Use dollar prices on the cent grid and positive integer quantities. Depth at the best price is summed. Keep one-sided updates with an empty array. An invalid, locked or crossed book clears prior state and can cancel an order. No interpolation, last-sale data or later observation timestamps enter features.

The optional `primary` field carries a **direct first-party observation** for this event, for example

```json
{"status":"sold_out","observed_at":"2032-01-09T01:00:00Z","source":"https://example.org/box-office"}
```

Only attach it when a verified primary source explicitly says `sold_out` or `available` at that update's exact `at` time. The importer checks timestamp, status, HTTPS source format and consistency across tiers. The data provider must verify the source and preserve its contemporaneous observation. The status never enters the features. The ordinary quote schema supplies no primary evidence, so sellout scores will be null. Disappearing offers, falling depth, changes in price and missing updates establish neither sales nor sellouts.

## What is predicted

The first valid update per event, tier and UTC hour in the final seven days creates an independent forecast. All intervening updates still inform history and simulated execution. Each order is for one ticket at the current ask to buy or bid to sell. Use the first update **in the same event and tier** at least five minutes later. It must arrive within 60 minutes inclusive, before start, on a valid book at the limit or better. Use its actual price. A failed confirmation cancels the order. The liquidation rule can resubmit on that update if valid, or the next valid update, and stops on the first success. There is no search for the highest future bid.

| Target | Interpretation and maturity |
| --- | --- |
| `sale_opportunity_24h` | For an already transferable ticket, the probability of observing a confirmed sale opportunity by the earlier of 24 hours and showtime. Mature windows without confirmation count as zero, including quiet windows. |
| `executable_bid_24h_cents` | The first such confirmed bid, conditional on an opportunity. Missing if none. |
| `primary_sold_out_24h` | The first explicit primary status strictly after the decision in that same window, across tiers. Missing without evidence. All three window targets wait for the full window to mature. |
| `buy_fill` | Probability of confirming one buy attempt. Submission and fill require at least 48 hours to start. Use the same entry cohort across scenarios by capping the stressed all-in submission cost at $200. Wait 60 minutes to label. |
| `post_transfer_bid_cents` | After a confirmed purchase, wait 24 hours from fill before submitting the first sell. Use the first confirmed exit before start. Missing on expiry. |
| `net_gain_*_cents` | Net sale proceeds less all-in purchase cost, conditional on both fills. |
| `liquidation_*_cents` | Expected net sale proceeds per confirmed purchase, **including zero on expiry**. |
| `expiry_adjusted_gain_*_cents` | Liquidation less purchase cost, including a full loss on expiry. All post-purchase targets wait for showtime, even on early success. |

For each side independently, `zero` uses displayed prices, `base` charges 5% plus 25 cents and `stress` charges 7.5% plus 25 cents. Round each percentage up to a cent and floor sale proceeds at zero. These are assumptions. Conditional gains exclude failed exits and can look attractive alongside severe expiry losses. Read them alongside liquidation and buy-fill coverage.

## How to read the comparison

By default, the split is midnight UTC at index `floor(2 * N / 3)` of the sorted distinct start dates, counting from zero. This exploratory boundary depends on the file's event calendar. Use `--split-at` to freeze it in advance. Training events start strictly before the boundary, so their labels mature before any scored test decision. Later events can warm up before the split but only decisions at or after it are evaluated. The cutoff defaults to the final update. Supply `--as-of` only for a known capture boundary. Later rows are excluded. Extending it beyond the last quote asserts that the remaining interval was observed, which could turn missing coverage into apparent expiries.

Each event gets one vote per target, divided across its labeled observations in both fitting and evaluation. Compare lower Brier scores for probabilities and lower MAE and RMSE in cents for monetary outcomes. `event_mean` uses training labels only. `current_book` carries today's bid and, when needed, ask through the corresponding cost model. `book_clock` adjusts the training mean in sequence by days remaining, $25 ask bands and ten-percentage-point relative spread bands. Each category's weighted residual sum is divided by its weight plus one to reduce the influence of sparse categories.

Each signal separately adjusts the same book-and-clock forecast using training residuals. Probabilities are clipped to [0, 1] and price and proceeds forecasts are floored at zero.

- `competing_shows` counts up to three distinct other shows in the same city starting within four hours, still upcoming with a valid book seen in the preceding 40 minutes. Zero means none observed in this stream. Missing city gives no adjustment.
- `supply_demand` compares best-bid quantity with best-ask quantity.
- `cheap_ticket` distinguishes no discount, a markdown under 10% and a markdown of at least 10% versus the prior same-tier ask.
- `late_liquidation` tests whether the bid fell while ask depth held steady or rose in the last day. It is unavailable at earlier entry decisions. Both change signals require a valid previous update within 24 hours. Updates at the same instant cannot inform one another.

Check `train` and `test` coverage, especially `mature_24h_with_update`, before interpreting errors. Each target reports labeled events and rows separately. `signal_support` counts labeled test observations whose feature category occurred in training. Missing or unseen categories fall back to the control to keep comparisons paired. A signal with no support or a target lacking either cohort has null scores.

A changes-only feed misses real liquidity, and coverage gaps can depress observed opportunities. The completed-event universe can bias competition counts. Overlapping forecasts are hypothetical alternatives, with no shared cash, re-entry restrictions across samples or payout accounting. Results cannot be summed into portfolio returns. Use independent events and a separately frozen execution simulation before drawing trading conclusions.

## Venue evidence

The ticket daemon reads the [Elsewhere calendar](https://www.elsewhere.club/events) on a six-hour cadence after a successful collection. The parser reads the first public page only. A single fixed request has a size limit and redirects disabled. The private SQLite table `primary_calendar` retains receipt time, venue event ID, event-level sold-out flag, separate indicative price and exact ticket tier amounts in cents when the published face value plus fees equals the total. Offsite presentations are excluded. A price currently advertised by the venue does not identify a resale seller's acquisition cost or prove a ticket remains available.

Pass `--primary-db /private/path/to/copy.sqlite3` to forecast using a consistent private copy of that database. Only a single matching venue, artist/title and exact UTC start at collection can link to an event. Unmatched observations remain private and unlinked. Changed schedules invalidate the link. The below_face signal compares the current resale ask with the advertised pre-fee face value for an identical ticket name observed within the preceding six hours. No indicative prices, predicted availability, tier substitutions or future records enter this signal. The sellout target uses the first subsequent explicit event status within 24 hours. An unchanged false flag does not guarantee availability for a particular tier. Neither feature triggers live orders.
