//! One deterministic paper-only transition. No credentials, IO feeds or wall clock.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use trading_engine::fees::{FeeScheduleConfig, FillFeeInput, OrderFeeState, compute_fill_fee};
use trading_engine::types::{
    Exchange, LiquidityRole, MarketMetadata, OrderSide, PolymarketIntlCategory,
};

pub(crate) const NAMES: [&str; 4] = ["elimination", "lag", "revision", "nowcast"];
const CASH: i64 = 100_000; // cents
type Map<T> = BTreeMap<String, T>;

#[derive(Deserialize, Default)]
struct Input {
    now: i64,
    state: Map<Account>,
    books: Vec<Book>,
    results: Map<String>,
}

#[derive(Deserialize, Default, Clone)]
struct Book {
    ticker: String,
    series: String,
    day: String,
    upper_f: f64,
    at: i64,
    close: i64,
    bid: i64,
    ask: i64,
    bid_qty: i64,
    ask_qty: i64,
    temp: Option<f64>,
    prior: Option<f64>,
    forecast: Option<f64>,
    revision: Option<f64>,
    new_reading: bool,
}

impl Book {
    fn valid(&self, now: i64) -> bool {
        (0..=30).contains(&(now - self.at))
            && now < self.close
            && self.bid >= 0
            && self.bid < self.ask
            && self.ask <= 100
            && self.ticker.starts_with(&format!("{}-", self.series))
    }
    fn group(&self) -> String {
        format!("{}:{}", self.series, self.day)
    }
    fn signal(&self, name: &str) -> bool {
        let Some(t) = self.temp else { return false };
        let u = self.upper_f;
        match name {
            "elimination" => t >= u + 2.0 && self.ask <= 97,
            "lag" => {
                self.new_reading
                    && t >= u + 2.0
                    && self.prior.is_some_and(|p| p < u + 2.0)
                    && self.ask <= 92
            }
            "revision" => {
                self.revision.is_some_and(|d| d >= 2.0)
                    && self.forecast.is_some_and(|f| f >= u + 4.0)
                    && t < u + 2.0
                    && self.ask <= 80
            }
            "nowcast" => {
                self.prior.is_some_and(|p| t >= p + 1.0)
                    && t >= u - 2.0
                    && t < u + 2.0
                    && self.forecast.is_some_and(|f| f >= u + 3.0)
                    && self.ask <= 75
            }
            _ => false,
        }
    }
}

fn fee(price: i64, buy: bool) -> i64 {
    let contract = MarketMetadata {
        market_id: String::new(),
        symbol: String::new(),
        exchange: Exchange::Kalshi,
        event_group_id: String::new(),
        category: PolymarketIntlCategory::Weather,
        tick_size_micros: 10_000,
        min_order_size_micros: 1_000_000,
        is_combo: false,
        kalshi_fee_multiplier: 1.,
        kalshi_maker_fee_series: false,
    };
    let config = FeeScheduleConfig {
        kalshi_direct_member: false,
        ..Default::default()
    };
    compute_fill_fee(
        &FillFeeInput {
            market: &contract,
            side: if buy { OrderSide::Buy } else { OrderSide::Sell },
            role: LiquidityRole::Taker,
            price_micros: price * 10_000,
            qty_micros: 1_000_000,
            ts_ms: 0,
            config: &config,
        },
        &mut OrderFeeState::default(),
    )
    .net_fee_micros
        / 10_000
}

#[derive(Serialize, Deserialize, Clone)]
struct Pending {
    at: i64,
    limit: i64,
    buy: bool,
    group: String,
}
#[derive(Serialize, Deserialize)]
struct Holding {
    cost: i64,
    at: i64,
    close: i64,
}
#[derive(Default, Serialize, Deserialize)]
struct Account {
    pending: Map<Pending>,
    holdings: Map<Holding>,
    entered: BTreeSet<String>,
    fees: i64,
    realized: i64,
    bought: i64,
    sold: i64,
    settled: i64,
    peak: i64,
    drawdown: i64,
}

fn usd(c: i64) -> f64 {
    c as f64 / 100.0
}

impl Account {
    fn step(&mut self, name: &str, now: i64, books: &Map<Book>, results: &Map<String>) -> Value {
        let mut actions = vec![];
        let mut log = |symbol: &str,
                       action: &str,
                       price: i64,
                       cost: i64,
                       reason: &str,
                       pnl: Option<i64>| {
            let mut item = json!({"at":now*1000,"instrument":format!("{symbol} · NO"),"action":action,
                "quantity":1,"price_usd":usd(price),"fee":usd(cost),"reason":reason,
                "side":if action.ends_with("buy"){"buy"}else{"sell"}});
            if let Some(v) = pnl {
                item["trade_pnl"] = json!(usd(v));
            }
            actions.push(item);
        };
        for (symbol, result) in results {
            if let Some(pos) = self.holdings.get(symbol) {
                if now < pos.close {
                    continue;
                }
                let price = match result.as_str() {
                    "no" => 100,
                    "yes" => 0,
                    "void" => pos.cost,
                    _ => continue,
                };
                let delta = price - pos.cost;
                self.realized += delta;
                self.settled += 1;
                self.holdings.remove(symbol);
                self.pending.remove(symbol);
                log(symbol, "settle", price, 0, result, Some(delta));
            }
        }
        // Never credit the quote that prompted the decision. A missed poll or
        // worse price cancels the order. No retrospective fill on restart.
        for (symbol, order) in self.pending.clone() {
            if now < order.at + 5 {
                continue;
            }
            self.pending.remove(&symbol);
            let b = books.get(&symbol).filter(|b| {
                b.at >= order.at + 5 && b.group() == order.group && now - order.at <= 120
            });
            if order.buy {
                if let Some(b) = b.filter(|b| b.ask_qty > 0 && b.ask <= order.limit) {
                    let f = fee(b.ask, true);
                    self.holdings.insert(
                        symbol.clone(),
                        Holding {
                            cost: b.ask + f,
                            at: now,
                            close: b.close,
                        },
                    );
                    self.entered.insert(order.group);
                    self.fees += f;
                    self.bought += 1;
                    log(&symbol, "buy", b.ask, f, "confirmed", None);
                } else {
                    log(&symbol, "cancel_buy", order.limit, 0, "unconfirmed", None)
                }
            } else if let Some(b) = b.filter(|b| b.bid_qty > 0 && b.bid >= order.limit) {
                let pos = self
                    .holdings
                    .remove(&symbol)
                    .expect("sell without inventory");
                let f = fee(b.bid, false);
                let delta = b.bid - f - pos.cost;
                self.fees += f;
                self.realized += delta;
                self.sold += 1;
                log(&symbol, "sell", b.bid, f, "confirmed", Some(delta));
            } else {
                log(&symbol, "cancel_sell", order.limit, 0, "unconfirmed", None)
            }
        }
        let mut available = CASH + self.realized
            - self.holdings.values().map(|p| p.cost).sum::<i64>()
            - self
                .pending
                .values()
                .filter(|o| o.buy)
                .map(|o| o.limit + fee(o.limit, true))
                .sum::<i64>();
        let mut eligible = 0;
        let mut signals = 0;
        let mut candidates: Vec<_> = books.values().collect();
        candidates.sort_by_key(|b| b.ask);
        for b in candidates {
            let symbol = &b.ticker;
            if self.pending.contains_key(symbol) {
                continue;
            }
            if let Some(pos) = self.holdings.get(symbol) {
                if name == "lag"
                    && b.bid_qty > 0
                    && b.bid > 0
                    && (b.bid - fee(b.bid, false) >= pos.cost + 2 || now >= pos.at + 900)
                {
                    self.pending.insert(
                        symbol.clone(),
                        Pending {
                            at: now,
                            limit: b.bid,
                            buy: false,
                            group: b.group(),
                        },
                    );
                    log(symbol, "submit_sell", b.bid, 0, "target_or_timeout", None);
                }
                continue;
            }
            if b.temp.is_none() || b.ask_qty < 1 || b.ask >= 100 || b.close <= now + 120 {
                continue;
            }
            eligible += 1;
            if !b.signal(name) {
                continue;
            }
            signals += 1;
            let group = b.group();
            let cost = b.ask + fee(b.ask, true);
            if cost >= 100
                || cost > available
                || self.entered.contains(&group)
                || self.pending.values().any(|o| o.group == group)
                || self.pending.len() + self.holdings.len() >= 12
            {
                continue;
            }
            self.pending.insert(
                symbol.clone(),
                Pending {
                    at: now,
                    limit: b.ask,
                    buy: true,
                    group,
                },
            );
            available -= cost;
            log(symbol, "submit_buy", b.ask, 0, name, None);
        }
        let pnl = self.realized
            + self
                .holdings
                .iter()
                .map(|(ticker, pos)| {
                    let mark = books
                        .get(ticker)
                        .filter(|b| b.bid_qty > 0 && b.bid > 0)
                        .map_or(0, |b| b.bid - fee(b.bid, false));
                    mark - pos.cost
                })
                .sum::<i64>();
        self.peak = self.peak.max(pnl);
        self.drawdown = self.drawdown.max(self.peak - pnl);
        for a in &mut actions {
            a["pnl"] = json!(usd(pnl));
        }
        json!({"strategy_id":format!("weather-{name}"),"final_equity_usd":usd(CASH+pnl),
            "net_pnl_usd":usd(pnl),"fees_paid_usd":usd(self.fees),"return_on_capital_pct":usd(pnl)/10.,
            "max_drawdown_usd":usd(self.drawdown),"fill_count":self.bought+self.sold,"bought":self.bought,
            "sold":self.sold,"expired":self.settled,"inventory":self.holdings.len(),"realized_usd":usd(self.realized),
            "diagnostics":{"books":books.len(),"eligible":eligible,"signals":signals,"pending":self.pending.len(),
            "positions":self.holdings.len()},"activity":actions})
    }
}

fn advance(mut input: Input) -> Value {
    let mut books = Map::new();
    for b in input.books {
        if b.valid(input.now) {
            assert!(books.insert(b.ticker.clone(), b).is_none());
        }
    }
    let portfolios: Vec<_> = NAMES
        .iter()
        .map(|&name| {
            input.state.entry(name.to_string()).or_default().step(
                name,
                input.now,
                &books,
                &input.results,
            )
        })
        .collect();
    json!({"state":input.state,"strategies":portfolios})
}

pub fn run() -> serde_json::Result<()> {
    let input = serde_json::from_reader(std::io::stdin().lock())?;
    serde_json::to_writer(std::io::stdout().lock(), &advance(input))
}
