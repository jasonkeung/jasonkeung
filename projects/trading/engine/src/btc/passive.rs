//! Offline KXBTC5M replay. Input contract and assumptions in research/btc/passive.md.
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::io::{self, BufRead, Write};
use trading_engine::fees::{FillFeeInput, OrderFeeState, compute_fill_fee};
use trading_engine::types::{
    Exchange, LiquidityRole, MarketMetadata, OrderSide, PolymarketIntlCategory,
};

const WINDOW_MS: i64 = 300_000;
const CENT: i64 = 10_000;
const HUNDREDTH: i64 = 10_000;
const MAX_QTY: i64 = 100_000_000;

#[derive(Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
struct Params {
    submit_ms: i64,
    cancel_ms: i64,
    max_age_ms: i64,
    clip_fp: i64,
    inventory_cap_fp: i64,
    side_cap_fp: i64,
    pair_cap_cents: i64,
    stress_maker_fee: bool,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            submit_ms: 120,
            cancel_ms: 120,
            max_age_ms: 1_000,
            clip_fp: 100,
            inventory_cap_fp: 200,
            side_cap_fp: 400,
            pair_cap_cents: 98,
            stress_maker_fee: false,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Header {
    ticker: String,
    open_ms: i64,
    #[serde(default)]
    params: Params,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Yes,
    No,
}

const SIDES: [Outcome; 2] = [Outcome::Yes, Outcome::No];

#[derive(Deserialize)]
struct Event {
    ticker: String,
    ts_ms: i64,
    #[serde(flatten)]
    data: Data,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Data {
    Quote {
        yes_bid: i64,
        yes_size_fp: i64,
        no_bid: i64,
        no_size_fp: i64,
    },
    Trade {
        trade_id: String,
        taker_outcome_side: Outcome,
        yes_price: i64,
        count_fp: i64,
        is_block_trade: bool,
    },
    Gap {},
    Settlement {
        winner: Outcome,
    },
}

#[derive(Clone, Copy)]
struct Quote {
    ts: i64,
    prices: [i64; 2],
    sizes: [i64; 2],
}

struct Order {
    price: i64,
    remaining: i64,
    arrive: i64,
    ahead: Option<i64>,
    cancel: Option<i64>,
    fee_state: OrderFeeState,
}

#[derive(Debug, Serialize)]
struct Fill {
    arrival_ms: i64,
    ts_ms: i64,
    ahead_before_fp: i64,
    print_qty_fp: i64,
    trade_id: String,
    side: Outcome,
    price_cents: i64,
    qty_fp: i64,
    fee_micros: i64,
    cancel_pending: bool,
}

#[derive(Debug, Default, Serialize)]
struct Report {
    quotes: usize,
    trades: usize,
    block_trades: usize,
    gaps: usize,
    stale_resets: usize,
    submitted: usize,
    accepted: usize,
    skipped_at_arrival: usize,
    canceled: usize,
    eligible_prints: usize,
    queue_consumed_fp: i64,
    fills: Vec<Fill>,
    yes_fp: i64,
    no_fp: i64,
    peak_unpaired_fp: i64,
    paired_fp: i64,
    paired_gross_pnl_micros: i64,
    unpaired_cost_micros: i64,
    premium_micros: i64,
    fees_micros: i64,
    pnl_if_yes_micros: i64,
    pnl_if_no_micros: i64,
    winner: Option<Outcome>,
    settled_pnl_micros: Option<i64>,
}

#[derive(Serialize, Debug)]
struct Output {
    config: Header,
    #[serde(flatten)]
    report: Report,
}

struct Replay {
    config: Header,
    market: MarketMetadata,
    quote: Option<Quote>,
    orders: [Option<Order>; 2],
    // Only the side with excess inventory has unmatched lots (price, quantity).
    lots: [VecDeque<(i64, i64)>; 2],
    seen: HashSet<String>,
    last_ts: i64,
    report: Report,
}

impl Replay {
    fn new(config: Header) -> Result<Self, String> {
        let p = &config.params;
        if !config.ticker.starts_with("KXBTC5M-")
            || config.ticker.len() <= "KXBTC5M-".len()
            || !(0..=i64::MAX - 3 * WINDOW_MS).contains(&config.open_ms)
            || !(0..=WINDOW_MS).contains(&p.submit_ms)
            || !(0..=WINDOW_MS).contains(&p.cancel_ms)
            || !(1..=5_000).contains(&p.max_age_ms)
            || !(2..=99).contains(&p.pair_cap_cents)
            || [p.clip_fp, p.inventory_cap_fp, p.side_cap_fp]
                .iter()
                .any(|q| !(1..=MAX_QTY).contains(q))
        {
            return Err("invalid KXBTC5M ticker, window or strategy parameters".into());
        }
        let market = MarketMetadata {
            market_id: config.ticker.clone(),
            symbol: config.ticker.clone(),
            event_group_id: config.ticker.clone(),
            exchange: Exchange::Kalshi,
            category: PolymarketIntlCategory::CryptoBtcShort,
            tick_size_micros: CENT,
            min_order_size_micros: HUNDREDTH,
            is_combo: false,
            kalshi_fee_multiplier: 1.0,
            kalshi_maker_fee_series: p.stress_maker_fee,
        };
        Ok(Self {
            last_ts: config.open_ms,
            config,
            market,
            quote: None,
            orders: [None, None],
            lots: Default::default(),
            seen: HashSet::new(),
            report: Report::default(),
        })
    }

    fn reset(&mut self) {
        self.quote = None;
        self.orders = [None, None];
    }

    fn advance(&mut self, ts: i64) {
        let Some(q) = self.quote else { return };
        if ts - q.ts > self.config.params.max_age_ms {
            self.report.stale_resets += 1;
            self.reset();
            return;
        }
        for (i, slot) in self.orders.iter_mut().enumerate() {
            let Some(o) = slot else { continue };
            if o.cancel.is_some_and(|t| t <= ts) {
                self.report.canceled += 1;
                *slot = None;
            } else if o.ahead.is_none() && o.arrive < ts {
                // Top-of-book cannot establish priority at a now-hidden level.
                if o.price != q.prices[i] {
                    self.report.skipped_at_arrival += 1;
                    *slot = None;
                } else {
                    o.ahead = Some(q.sizes[i]);
                    self.report.accepted += 1;
                }
            }
        }
    }

    fn on_quote(&mut self, q: Quote) {
        self.report.quotes += 1;
        self.quote = Some(q);
        let p = &self.config.params;
        let qty = [self.report.yes_fp, self.report.no_fp];
        for i in 0..2 {
            let other = 1 - i;
            let price = q.prices[i];
            let qty_to_buy = p
                .clip_fp
                .min(p.side_cap_fp - qty[i])
                .min(p.inventory_cap_fp - (qty[i] - qty[other]));
            let allowed = qty_to_buy > 0
                && price + q.prices[other] <= p.pair_cap_cents
                && self.lots[other]
                    .iter()
                    .all(|&(cost, _)| cost + price <= p.pair_cap_cents);
            if let Some(o) = &mut self.orders[i] {
                if !allowed || o.price != price {
                    o.cancel.get_or_insert(o.arrive.max(q.ts) + p.cancel_ms);
                }
                continue;
            }
            if !allowed
                || self.orders[other]
                    .as_ref()
                    .is_some_and(|o| price + o.price > p.pair_cap_cents)
            {
                continue;
            }
            self.orders[i] = Some(Order {
                price,
                remaining: qty_to_buy,
                arrive: q.ts + p.submit_ms,
                ahead: None,
                cancel: None,
                fee_state: OrderFeeState::default(),
            });
            self.report.submitted += 1;
        }
    }

    fn on_trade(&mut self, ts: i64, id: String, taker: Outcome, yes_price: i64, count: i64) {
        let (i, price) = match taker {
            Outcome::No => (0, yes_price),
            Outcome::Yes => (1, 100 - yes_price),
        };
        let Some(o) = &mut self.orders[i] else { return };
        let Some(ahead) = &mut o.ahead else { return };
        if price != o.price || !self.quote.is_some_and(|q| q.prices[i] == price) {
            return;
        }
        let r = &mut self.report;
        r.eligible_prints += 1;
        let ahead_before_fp = *ahead;
        let consumed = count.min(*ahead);
        r.queue_consumed_fp += consumed;
        *ahead -= consumed;
        let qty = (count - consumed).min(o.remaining);
        if qty == 0 {
            return;
        }
        let fee = compute_fill_fee(
            &FillFeeInput {
                market: &self.market,
                side: OrderSide::Buy,
                role: LiquidityRole::Maker,
                price_micros: price * CENT,
                qty_micros: qty * HUNDREDTH,
                ts_ms: ts,
                config: &Default::default(),
            },
            &mut o.fee_state,
        )
        .net_fee_micros;
        r.fills.push(Fill {
            arrival_ms: o.arrive,
            ts_ms: ts,
            ahead_before_fp,
            print_qty_fp: count,
            trade_id: id,
            side: SIDES[i],
            price_cents: price,
            qty_fp: qty,
            fee_micros: fee,
            cancel_pending: o.cancel.is_some(),
        });
        o.remaining -= qty;
        if o.remaining == 0 {
            self.orders[i] = None;
        }
        r.fees_micros += fee;
        r.premium_micros += qty * price * 100;
        if i == 0 {
            r.yes_fp += qty
        } else {
            r.no_fp += qty
        }
        r.peak_unpaired_fp = r.peak_unpaired_fp.max((r.yes_fp - r.no_fp).abs());
        let mut left = qty;
        while left > 0 {
            let Some((cost, size)) = self.lots[1 - i].front_mut() else {
                self.lots[i].push_back((price, left));
                break;
            };
            let matched = left.min(*size);
            r.paired_fp += matched;
            r.paired_gross_pnl_micros += matched * (100 - price - *cost) * 100;
            left -= matched;
            *size -= matched;
            if *size == 0 {
                self.lots[1 - i].pop_front();
            }
        }
    }

    fn process(&mut self, e: Event) -> Result<(), String> {
        let ts = e.ts_ms;
        let close = self.config.open_ms + WINDOW_MS;
        if e.ticker != self.config.ticker || ts < self.last_ts || self.report.winner.is_some() {
            return Err("wrong ticker, out of order or event after settlement".into());
        }
        self.last_ts = ts;
        if let Data::Settlement { winner } = e.data {
            if ts < close {
                return Err("settlement before close".into());
            }
            self.report.winner = Some(winner);
            return Ok(());
        }
        if ts >= close {
            return Err("market event outside five-minute window".into());
        }
        self.advance(ts);
        match e.data {
            Data::Quote {
                yes_bid,
                yes_size_fp,
                no_bid,
                no_size_fp,
            } => {
                if !(1..100).contains(&yes_bid)
                    || !(1..100).contains(&no_bid)
                    || yes_bid + no_bid >= 100
                    || !(1..=MAX_QTY).contains(&yes_size_fp)
                    || !(1..=MAX_QTY).contains(&no_size_fp)
                {
                    return Err("expected uncrossed, sized YES and NO bids".into());
                }
                self.on_quote(Quote {
                    ts,
                    prices: [yes_bid, no_bid],
                    sizes: [yes_size_fp, no_size_fp],
                });
            }
            Data::Trade {
                trade_id,
                taker_outcome_side,
                yes_price,
                count_fp,
                is_block_trade,
            } => {
                if trade_id.trim().is_empty()
                    || !self.seen.insert(trade_id.clone())
                    || !(1..100).contains(&yes_price)
                    || !(1..=MAX_QTY).contains(&count_fp)
                {
                    return Err("invalid or duplicate trade".into());
                }
                self.report.trades += 1;
                if is_block_trade {
                    self.report.block_trades += 1
                } else {
                    self.on_trade(ts, trade_id, taker_outcome_side, yes_price, count_fp)
                }
            }
            Data::Gap {} => {
                self.report.gaps += 1;
                self.reset();
            }
            Data::Settlement { .. } => unreachable!(),
        }
        Ok(())
    }

    fn finish(mut self) -> Result<Output, String> {
        let r = &mut self.report;
        if r.quotes == 0 {
            return Err("no timestamped, sized quotes".into());
        }
        r.unpaired_cost_micros = self
            .lots
            .iter()
            .flatten()
            .map(|(price, size)| price * size * 100)
            .sum();
        let spent = r.premium_micros + r.fees_micros;
        r.pnl_if_yes_micros = r.yes_fp * HUNDREDTH - spent;
        r.pnl_if_no_micros = r.no_fp * HUNDREDTH - spent;
        r.settled_pnl_micros = r.winner.map(|w| match w {
            Outcome::Yes => r.pnl_if_yes_micros,
            Outcome::No => r.pnl_if_no_micros,
        });
        Ok(Output {
            config: self.config,
            report: self.report,
        })
    }
}

fn replay(input: impl BufRead) -> Result<Output, String> {
    let mut lines = input.lines();
    let first = lines
        .next()
        .ok_or("missing replay header")?
        .map_err(|e| e.to_string())?;
    let header = serde_json::from_str(&first).map_err(|e| format!("line 1: {e}"))?;
    let mut sim = Replay::new(header)?;
    for (n, line) in lines.enumerate() {
        let line = line.map_err(|e| e.to_string())?;
        serde_json::from_str(&line)
            .map_err(|e| e.to_string())
            .and_then(|event| sim.process(event))
            .map_err(|e| format!("line {}: {e}", n + 2))?;
    }
    sim.finish()
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let output = replay(io::stdin().lock())?;
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &output)?;
    writeln!(stdout)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn quote(ts: i64, yes: i64, no: i64, size: i64) -> Value {
        json!({"kind":"quote", "ts_ms":ts, "yes_bid":yes, "no_bid":no,
            "yes_size_fp":size, "no_size_fp":size})
    }

    fn trade(ts: i64, taker: &str, price: i64, count: i64) -> Value {
        json!({"kind":"trade","ts_ms":ts, "trade_id":ts.to_string(),
            "taker_outcome_side":taker,"yes_price":price, "count_fp":count, "is_block_trade":false})
    }

    fn play(params: Value, events: Vec<Value>) -> Result<Report, String> {
        let ticker = "KXBTC5M-TEST";
        let mut lines = vec![json!({"ticker":ticker,"open_ms":0,"params":params}).to_string()];
        for mut e in events {
            if e.get("ticker").is_none() {
                e["ticker"] = json!(ticker);
            }
            lines.push(e.to_string());
        }
        Ok(replay(lines.join("\n").as_bytes())?.report)
    }

    #[test]
    fn only_post_arrival_non_block_prints_consume_displayed_fifo() {
        let mut block = trade(130, "no", 48, 500);
        block["is_block_trade"] = json!(true);
        let r = play(
            json!({}),
            vec![
                quote(0, 48, 50, 100),
                trade(90, "no", 48, 400),
                quote(120, 48, 50, 275),
                trade(120, "no", 48, 400),
                block,
                trade(135, "yes", 48, 400),
                trade(140, "no", 47, 400),
                quote(150, 48, 50, 25),
                trade(160, "no", 48, 275),
                quote(170, 48, 50, 900),
                trade(180, "no", 48, 35),
                trade(190, "no", 48, 400),
            ],
        )
        .unwrap();
        assert_eq!((r.queue_consumed_fp, r.eligible_prints), (275, 3));
        assert_eq!(
            r.fills
                .iter()
                .map(|f| (f.ts_ms, f.qty_fp))
                .collect::<Vec<_>>(),
            [(180, 35), (190, 65)]
        );
        assert_eq!((r.yes_fp, r.no_fp, r.fees_micros), (100, 0, 0));
        assert_eq!(r.settled_pnl_micros, None);
    }

    #[test]
    fn cancel_race_keeps_priority_until_deadline_then_rejoins_behind_depth() {
        let r = play(
            json!({}),
            vec![
                quote(0, 48, 50, 100),
                quote(200, 48, 51, 100),
                trade(319, "no", 48, 125),
                trade(320, "no", 48, 300),
                quote(321, 48, 50, 250),
                trade(442, "no", 48, 250),
                trade(443, "no", 48, 10),
            ],
        )
        .unwrap();
        assert_eq!(r.canceled, 2);
        assert!(r.fills[0].cancel_pending);
        assert_eq!((r.yes_fp, r.queue_consumed_fp), (35, 350));
    }

    #[test]
    fn no_priority_from_hidden_stale_or_interrupted_books() {
        let r = play(
            json!({}),
            vec![
                quote(0, 48, 50, 100),
                quote(50, 47, 50, 100),
                trade(125, "no", 48, 300),
                trade(1051, "yes", 50, 300),
                quote(1060, 48, 50, 200),
                trade(1181, "yes", 50, 200),
                json!({"kind":"gap","ts_ms":1190}),
                trade(1191, "yes", 50, 100),
                quote(1192, 48, 50, 200),
                trade(1313, "yes", 50, 200),
            ],
        )
        .unwrap();
        assert_eq!((r.stale_resets, r.gaps, r.skipped_at_arrival), (1, 1, 1));
        assert_eq!(r.queue_consumed_fp, 400);
        assert!(r.fills.is_empty());
    }

    #[test]
    fn fifo_pairs_leave_residual_cost_and_settlement_exposure() {
        let r = play(
            json!({"inventory_cap_fp":150,"side_cap_fp":175}),
            vec![
                quote(0, 48, 50, 100),
                trade(121, "no", 48, 300),
                quote(130, 45, 50, 100),
                trade(251, "no", 45, 300),
                quote(260, 45, 50, 100),
                trade(381, "no", 45, 300),
                trade(382, "yes", 50, 300),
                quote(390, 45, 50, 100),
                trade(511, "no", 45, 300),
                trade(512, "yes", 50, 120),
                json!({"kind":"settlement","ts_ms":300001,"winner":"no"}),
            ],
        )
        .unwrap();
        assert_eq!((r.peak_unpaired_fp, r.yes_fp, r.no_fp), (150, 175, 120));
        assert_eq!((r.paired_fp, r.paired_gross_pnl_micros), (120, 30_000));
        assert_eq!(r.unpaired_cost_micros, 247_500);
        assert_eq!(
            (r.pnl_if_yes_micros, r.pnl_if_no_micros),
            (332_500, -217_500)
        );
        assert_eq!(r.settled_pnl_micros, Some(-217_500));
    }

    #[test]
    fn no_over_budget_completion_after_repricing() {
        let r = play(
            json!({}),
            vec![
                quote(0, 48, 50, 100),
                trade(121, "no", 48, 200),
                quote(150, 45, 53, 100),
                quote(280, 45, 53, 100),
                trade(410, "yes", 47, 200),
            ],
        )
        .unwrap();
        assert_eq!((r.yes_fp, r.no_fp), (100, 0));
    }

    #[test]
    fn maker_fee_stress_keeps_rounding_state_across_partial_fills() {
        let r = play(
            json!({"stress_maker_fee":true}),
            vec![
                quote(0, 48, 50, 100),
                trade(121, "yes", 50, 105),
                trade(122, "yes", 50, 95),
            ],
        )
        .unwrap();
        assert_eq!((r.fills[0].fee_micros, r.fills[1].fee_micros), (300, 4100));
        assert_eq!(r.fees_micros, 4400);
        assert_eq!(r.pnl_if_no_micros, 495600);
    }

    #[test]
    fn quotes_alone_never_fill_and_invalid_tapes_fail_closed() {
        let q = quote(0, 48, 50, 100);
        let t = trade(200, "no", 48, 200);
        assert!(
            play(json!({}), vec![q.clone(), quote(200, 48, 50, 1)])
                .unwrap()
                .fills
                .is_empty()
        );
        for e in [
            json!({"kind":"candle","ts_ms":300,"volume":200}),
            json!({"kind":"trade","ts_ms":300,"yes_price":48,"count_fp":300}),
            json!({"kind":"gap","ts_ms":300,"ticker":"KXBTC5M-OTHER"}),
            json!({"kind":"settlement","ts_ms":300,"winner":"yes"}),
            quote(300, 50, 50, 1),
            quote(300, 48, 50, 0),
            quote(199, 48, 50, 1),
            trade(300000, "yes", 50, 200),
            t.clone(),
        ] {
            assert!(
                play(json!({}), vec![q.clone(), t.clone(), e.clone()]).is_err(),
                "{e}"
            );
        }
        assert!(play(json!({"submit_ms":-1}), vec![q]).is_err());
    }
}
