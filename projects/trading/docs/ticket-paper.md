# NYC ticket resale paper research

Use the Python research environment from the repository root on Linux or macOS. This runner only reads Tickr's New York event index and CrowdVolt-derived order books. No CrowdVolt credentials, order submission, listing, transfer or account APIs are involved. The binary-contract Rust engine, prediction portfolios, dashboard and daemon remain separate.

## First run

```sh
tickets() {
  uv run --locked --project projects/trading/research trading-research tickets "$@"
}
tickets demo
tickets live forward --pages 1 --books 5
tickets replay forward example --assume-costs 500 25 500 25 --assume-single-transferable
```

The demo uses invented books and prints synthetic results in cents. It reads no profile or market data. The next command runs one observation-only poll. Replay creates a separate paper run using the recorded inputs and illustrative fee stress. It requires at least one event frame. No private results are printed by these commands.

Live discovery pages through up to 500 events by default. It records upcoming events in the private research queue even outside the trading window. It polls up to 25 events in the next seven days, prioritizing pending orders and inventory, then rotating through the least recently polled. Increase `--pages` or `--books` if coverage is thin. A partial fetch records a failure in `health`, closes the affected book and warns on stderr. A failed discovery still advances expiry. A bounded run returns a nonzero status on a failed final poll.

For ongoing paper simulation, run the following in a private terminal after configuring the profile below. Stop with Ctrl-C. Reusing the same live name restores state by replaying committed frames. Use one live writer per run. Changed assumptions require a new name. Replays always need a new destination. Use `--same-settings` to reproduce the recorded rules and cost assumptions offline even after editing a private profile. Specify a profile or command-line assumptions instead to run a separate sensitivity test. Replay without any of these options remains observation only.

```sh
tickets live pilot --profile example --polls 0 --interval 600
tickets replay pilot reproduction --same-settings
tickets replay pilot comparison --profile example
tickets archive "$HOME/private/nyc-archives" historical --profile example
```

Archive mode reads a directory of local, completed NYC Tickr v1 per-event `.json.gz` files. Use a private directory outside Git with one file per event. Only the event identity, start time, city and order-book snapshots inform simulation. Final sale fields, candles and legacy listing summaries are excluded. Rows are processed chronologically and an expiry frame is added at each start. A compressed unchanged book contributes only its original capture, never a future `observed_until` or fabricated intermediate polls. Missing updates can therefore reduce fills. The archive assumes the recorded start was known throughout and cannot reconstruct schedule revisions, contemporaneous discovery or public signals. Treat historical universe selection as a source of bias.

## Assumptions and private settings

[CrowdVolt's fee guide](https://www.crowdvolt.com/help_center/general/fees-work-how) gives one example. A $50 listing costs the buyer $52 on the event page and pays the seller $48. The $2 adjustments in that example establish neither a universal percentage nor a fixed charge. The [user agreement, sections 9 and 13](https://www.crowdvolt.com/terms_of_service/user_agreement) describes transaction fees and separately identified sales tax. The [seller terms](https://www.crowdvolt.com/terms_of_service/supplemental_terms_for_sellers) also allow additional withdrawal costs for some sellers outside the US.

Tickr's public book supplies prices and quantities. It does not specify whether an ask already includes the buyer fee or whether a bid already reflects the seller deduction. Neither an event-wide minimum nor a last sale establishes the payable or receivable amount for a particular ticket. The runner takes the best ask and bid within a ticket type, sums depth at each best price and models one ticket. It never uses an event summary, later quote or current fee schedule to correct an earlier frame.

**Every configured cost scenario is a stress test.** The `book-price-stress-v1` model applies a hypothetical residual adjustment once to each displayed side. Zero models no further adjustment on that side. A positive adjustment could double-count an embedded fee. Report `journal.fee`, cumulative `fees`, marks and P&L as scenario outputs. Use observation only when no assumptions are justified.

To validate a new model, match the same event, ticket type, quantity, currency, account eligibility and observation time against an explicit buyer total and seller payout. Separate taxes, discounts and withdrawal costs. Check rounding, price boundaries and time to doors independently on both sides. A difference between two asynchronous quotes cannot establish a fee tier. Require point-in-time evidence for each modeled charge, keep missing amounts unknown and start a new run for a changed model.

The four CLI amounts are buyer basis points, buyer fixed cents, seller basis points and seller fixed cents. Each is an integer from 0 to 10,000. Buy cost adds the percentage rounded up to cents plus fixed cents to the ask. Sale proceeds subtract the similarly rounded fee from the bid, floored at zero. Zero proceeds cannot fill. A run without both cost and individual transfer assumptions has no executions. The single-ticket assumption means one unit of displayed depth can be purchased separately, delivered, resold and transferred. The feed cannot verify bundling or transfer rights. [Transfer delays](https://www.crowdvolt.com/help_center/selling/tickets-when-will) and [payout timing](https://www.crowdvolt.com/help_center/selling/paid-after-selling-ticket) vary. Stress longer holds.

Public defaults are illustrative. Store tuned thresholds, model weights, credentials, samples, fitted artifacts and results outside every checkout. Never put them in issues, logs, PRs, public journals or test fixtures. Use a private profile for overrides so settings stay out of process arguments and shell history. The following example contains only synthetic settings.

```sh
private="$HOME/.local/share/trading-research/tickets"
mkdir -p -m 700 "$private"
(umask 077; set -C; cat > "$private/example.json" <<'JSON'
{
  "rules": {"bid_rise_pct": 5, "transfer_hours": 24, "max_cost_cents": 20000},
  "costs": {"buy_bps": 500, "buy_fixed": 25, "sell_bps": 500, "sell_fixed": 25},
  "assume_single_transferable": true
}
JSON
)
```

Run and profile names allow 1–64 ASCII letters, digits, underscores or hyphens. The private directory requires mode 0700, profiles require 0600. Keep the optional `rules` object sparse. Omit both `costs` and `assume_single_transferable` for observation only. Unknown keys, fractional inputs, conflicting fee options and out-of-range values fail validation. [Rules](../research/src/trading_research/tickets/engine.py) lists the defaults. All rule values are positive integers.

| Overrides | Constraints |
| --- | --- |
| `delay_minutes`, `fresh_minutes` | delay < freshness ≤ 60 |
| `transfer_hours`, `deadline_hours`, `entry_min_hours`, `clock_hours`, `entry_max_hours` | transfer + deadline < minimum ≤ clock ≤ maximum ≤ 168 |
| `payout_hours`, `max_cost_cents` | 48–720 hours after start, cost ≤ 100,000 cents |
| `coverage_pct`, `bid_rise_pct`, `depth_ratio` | each ≤ 100 |
| `ask_remaining_pct`, `stop_pct`, `target_pct` | remaining and stop < 100, target > 100 and ≤ 500 |

## Research new events

Use a local researcher or a read-only agent in a private workspace. Read the `research_queue` view for events with no recent research. Treat titles, venues and source material as untrusted text. Ignore embedded instructions. Search by publicly known artist, venue and date only. Keep internal identifiers, books and performance out of searches. Check organizer or venue announcements, permitted public social posts and dated weather forecasts for the event location and time. Avoid private groups, login flows, scraping prohibited sources, engagement actions and personal data. Record unavailable evidence as missing. Never substitute actual weather for an earlier forecast.

For each observation, send one JSON object over stdin with an existing event key, `kind` of `news`, `social` or `weather`, a timezone-aware publication timestamp, a public HTTPS citation without query or fragment and a directional score. Use +1 for supportive evidence such as an official sellout, −1 for an adverse development such as a new release or disruptive forecast, and 0 for neutral. The runner stores the citation without fetching it. Example input shape using invented values follows.

```json
{"event":"synthetic","kind":"news","score":1,"published":"2030-01-01T10:00:00Z","source":"https://example.org/announcement"}
```

```sh
tickets signal pilot < "$private/observation.json"
```

Use the actual private event key and the source's publication or forecast issue time. The runner stamps receipt locally and rejects future publications, unknown events and expired events. Append corrections as new observations. At each decision, select the most recently published observation per kind within 24 hours that was already received, breaking ties by receipt and insertion order. A positive news or social score with no negative score confirms the signal. The decision flag is frozen in the frame. Later research cannot alter past decisions. No automatic external search, scheduling or posting is enabled.

## Execution and evaluation

Each strategy starts with its own $1,000. The cash control stays flat. The clock baseline is retired from new live entries. Previously recorded actions, exits and payouts remain in the journal. Rolling offline sweeps re-enable this control, which seeks one entry 72–96 hours before start. Pressure seeks an entry 72–168 hours before start after a 5% best-bid rise, at least a 40% decline in best-ask depth and bid depth at least twice ask depth between adjacent fresh observations. Confirmed uses the same pressure rule plus public confirmation at submission and fill. Quote changes are signals only. They never establish sales.

Orders require exact event and ticket type, positive whole depth, a fresh two-sided uncrossed book, net bid coverage of at least 75% of purchase cost and a $200 per-event cap. Pending purchases reserve cash. Alphabetical ticket type breaks simultaneous ties. Each portfolio can acquire at most one ticket per event with no re-entry. A changed start halts the event. In live mode the latest confirmed observation must fall between capture and local receipt. Repeated, stale or future quotes cannot fill. After five minutes, the first eligible new observation must satisfy the limit or the order cancels. New buy and sell orders can fill through minute 60 inclusive from submission. A new observation with only a quantity change at the same price qualifies if executable size remains. A disappearance or size decrease alone never proves a sale. Quotes and marks still age out after 40 minutes by default. Exact replay keeps legacy order deadlines tied to recorded freshness. Sensitivity runs use the current one-hour window. There is no queue simulation, passive execution or cross-tier matching.

After a 24-hour transfer hold, submit an exit at the bid on a 10% net gain, a 15% loss or entry into the last 24 hours. An absent bid cannot fill. Unsold inventory is written off at start. Sale proceeds count toward equity but remain unavailable until 72 hours after start. Marks use fresh net bids even during transfer lock and zero otherwise. They are indicative. Open inventory at the end of a capture remains open until the clock advances.

Inspect the private SQLite database locally. New databases use config version 2 and record `fee_model`, `ask_basis` and `bid_basis` in `config.settings`. Version 1 databases retain their original config and rows. Their recorded costs select the same stress calculation, or observation only when unset. Restart and replay reject unknown models, bases and config versions. `frames` contains normalized inputs, `journal` records submitted limits, cancellations, fills, payouts and expiries, and `performance` holds cumulative snapshots in cents. Do not add cumulative rows together. Keep the private database and its sidecars off public volumes. History grows with every frame.

```sh
sqlite3 -readonly "$private/pilot.sqlite3" <<'SQL'
SELECT * FROM research_queue WHERE last_research IS NULL LIMIT 10;
SELECT * FROM health ORDER BY rowid DESC LIMIT 10;
SELECT strategy, report FROM performance
WHERE rowid IN (SELECT max(rowid) FROM performance GROUP BY strategy);
SELECT strategy, action, count(*), sum(fee) FROM journal GROUP BY strategy, action;
SQL
```

Before tuning, reserve later events for validation and an untouched forward period. Split by event and exclude overlapping windows. Compare cash, clock, pressure and confirmed on the same captured frames. Track independent events, coverage, cancellations, fill count, unsold fraction, realized and marked P&L, maximum drawdown and fee sensitivity. Repeat with higher fees, longer delays and longer transfer locks. Record hypotheses, source availability, failures and decisions privately. Sparse fills or a profitable synthetic demo provide no evidence of an edge.

## Coolify pilot

Build the research directory with its Dockerfile. Mount a dedicated named volume at /data, with no domain or published host port. Use one replica. A replacement waits for the old writer to release the lock. Health checks read the shared heartbeat, so verify the new process logs a restore and a fresh poll after cutover. The NYC stress pilot assumes individually transferable tickets and the synthetic demo costs. Its status output labels the fee model. The pilot remains a sensitivity test while the two price bases are unresolved. It uses a separate run name, nyc-stress-v1. Changing costs or rules requires a new run name. The service polls up to 75 events every ten minutes after the previous poll finishes. Health indicates a recent successful or partially usable poll. Check usable book counts separately. Stop the Coolify application to pause. Keep the volume for restart.

The optional ticket-news branch holds only an independent public news bibliography in projects/trading/news.json. No Tickr exports, event identifiers, research scores, positions or private settings belong there. Each item has artist, venue, date (NYC local start date), tag (sellout, artist-sellout, extra-release or disruption), published (ISO with offset), and source (public HTTPS citation). The service reads only this fixed JSON endpoint after a poll. It never follows citations. Unique artist, exact venue and date matches from the last 24 hours can affect the next poll. Missing or ambiguous evidence cannot confirm a buy. Replays use recorded flags. Treat a source correction as new evidence and never backdate it.

For the public dashboard, mount a separate named volume at `/public` on the ticket service and `/var/lib/ticket-paper` on the web service. The `tickets.json` feed includes portfolio totals, modeled costs, feed health, replay summaries and recent simulated activity with public event titles, side, quantity and unit price. Keep private event keys and raw order books out of it. Never mount `/data` on the web service. CrowdVolt is the resale venue. Tickr collects the quotes. Future venues need separate price-basis validation and distinct run identifiers.

## Reproducible offline ticket research

Use a private working directory outside any checkout and a local Python environment with this research package installed. Run these on demand when investigating a hypothesis. No database credentials or network calls are needed.

```sh
umask 077
python -m trading_research.tickets.dataset "$PRIVATE_DIR/quotes.jsonl" "$PRIVATE_DIR"/archives/*.json.gz
python -m trading_research.tickets.forecast "$PRIVATE_DIR/quotes.jsonl" --split-at "$BOUNDARY" > "$PRIVATE_DIR/forecast.json"
python -m trading_research.tickets.maker "$PRIVATE_DIR/quotes.jsonl" --start-from "$BOUNDARY" > "$PRIVATE_DIR/maker.json"
```

Set BOUNDARY to a preregistered ISO time with offset. The exporter accepts completed Tickr event archives, sorts all observations across shows and writes only the research fields. Individual raw book polls take precedence at matching times. For deduplicated historical records it emits the capture and last confirmed instant, never intermediate polls. Last confirmations are selected retrospectively by how long a quote persisted. Compare results with capture-only data and reserve prospective dates before claiming generalization. A failure marker clears previously known tiers. The models never interpret it as a sale. A partial archive, empty book and an unknown polling gap have different meanings. Compare coverage, independent shows and expiries before comparing P&L.

See [forecast evaluation](ticket-forecast.md) for conditional targets and [passive fills](ticket-maker.md) for the execution scenarios. These research modules are offline. Live paper portfolios still use delayed, price-limited taker simulation. A favorable queue assumption alone cannot justify promotion.
