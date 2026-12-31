use std::io::{self, BufRead};
use std::time::{Duration, Instant};
use trading_engine::engine::{DashboardSource, ResearchEngine, StrategySlot};
use trading_engine::simulator::SimulatorConfig;
use trading_engine::strategies::{InventoryAwareMarketMaker, VolumeBreakoutBaseline};
use trading_engine::types::{Exchange, MarketEvent, MarketMetadata, PolymarketIntlCategory};

use std::collections::{HashMap, HashSet};
use trading_engine::engine::{Strategy, StrategyContext};
use trading_engine::types::{ExecutionEvent, OrderCommand};

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Forecaster {
    weights: [f64; 3],
    #[serde(skip)]
    pending: Option<(i64, i64, [f64; 3])>,
    samples: u64,
}

impl Forecaster {
    fn predict(&self, x: [f64; 3]) -> f64 {
        self.weights.iter().zip(x).map(|(w, v)| w * v).sum()
    }

    fn observe(&mut self, now: i64, horizon: i64, mid: i64, x: [f64; 3]) -> i64 {
        if let Some((due, origin, features)) = self.pending
            && now >= due
        {
            if now - due <= 5000 {
                let target = ((mid - origin).abs() as f64 / 10_000.0).min(5.0);
                let error = target - self.predict(features);
                for (w, v) in self.weights.iter_mut().zip(features) {
                    *w = (*w + 0.05 * error * v).clamp(-5.0, 5.0);
                }
                self.samples += 1;
            }
            self.pending = None;
        }
        self.pending.get_or_insert((now + horizon, mid, x));
        if self.samples < 30 {
            return 10_000;
        }
        (5000.0 + 10_000.0 * self.predict(x))
            .round()
            .clamp(5000.0, 30000.0) as i64
    }
}

const ROSTER: &str = include_str!("roster.json");
const MAX_ACTIVE: usize = 10 - crate::weather::NAMES.len();

#[derive(serde::Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Maker,
    Breakout,
    FastBreakout,
    Touch,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    kind: Kind,
    #[serde(default)]
    horizons_ms: Vec<i64>,
    retired_reason: Option<String>,
}

fn active_entries(raw: &str) -> io::Result<Vec<Entry>> {
    let entries: Vec<Entry> = serde_json::from_str(raw)?;
    let mut ids = HashSet::new();
    let mut active = Vec::new();
    for entry in entries {
        if entry.id.is_empty()
            || entry.id.len() > 64
            || !entry
                .id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            || !ids.insert(entry.id.clone())
            || entry
                .retired_reason
                .as_ref()
                .is_some_and(|s| s.trim().is_empty())
        {
            return Err(io::Error::other("invalid or duplicate strategy identity"));
        }
        if entry.retired_reason.is_some() {
            continue;
        }
        let horizons = &entry.horizons_ms;
        if horizons.len() > 4
            || (entry.kind != Kind::Maker && !horizons.is_empty())
            || horizons.iter().any(|h| !(5000..=900000).contains(h))
            || horizons.windows(2).any(|w| w[0] >= w[1])
        {
            return Err(io::Error::other("invalid strategy horizons"));
        }
        active.push(entry);
    }
    if !(1..=MAX_ACTIVE).contains(&active.len()) {
        return Err(io::Error::other(format!(
            "expected 1 to {MAX_ACTIVE} strategies alongside the weather pilots"
        )));
    }
    Ok(active)
}

#[derive(Default)]
struct Signals(Vec<(i64, Forecaster)>);

impl Signals {
    fn width(&mut self, now: i64, mid: i64, x: [f64; 3]) -> i64 {
        let sum: i64 = self
            .0
            .iter_mut()
            .map(|(h, m)| m.observe(now, *h, mid, x))
            .sum();
        if self.0.is_empty() || self.0.iter().any(|(_, m)| m.samples < 30) {
            10_000
        } else {
            sum / self.0.len() as i64
        }
    }
}

struct Rotation {
    active: HashSet<String>,
    counts: HashMap<String, (u64, u64)>,
    next: Option<i64>,
}

impl Rotation {
    fn observe(&mut self, event: &MarketEvent, now: i64) -> Vec<String> {
        let mut removed = Vec::new();
        if now >= *self.next.get_or_insert(now + 60_000) {
            let mut ranked: Vec<_> = self
                .counts
                .iter()
                .map(|(slug, count)| (*count, self.active.contains(slug), slug.clone()))
                .collect();
            ranked.sort_unstable_by(|a, b| b.cmp(a));
            let selected: HashSet<_> = ranked.into_iter().take(16).map(|(_, _, s)| s).collect();
            removed.extend(self.active.difference(&selected).cloned());
            removed.sort();
            self.active = selected;
            self.next = Some(now + 60_000);
            for count in self.counts.values_mut() {
                *count = (0, 0);
            }
        }
        let count = self.counts.get_mut(event.market_id()).unwrap();
        match event {
            MarketEvent::Trade { .. } => count.0 += 1,
            MarketEvent::BookSnapshot { .. } | MarketEvent::BookDelta { .. } => count.1 += 1,
            _ => {}
        }
        removed
    }
}

struct Universe {
    rotation: Rotation,
    trades: u64,
    selected_trades: u64,
    accepted: u64,
    canceled: u64,
    rejected: u64,
    books: u64,
    id: String,
    archive: bool,
    scale_pct: i64,
    makers: HashMap<String, (InventoryAwareMarketMaker, Signals)>,
    breakouts: HashMap<String, VolumeBreakoutBaseline>,
}

impl Universe {
    fn slot(
        entry: &Entry,
        markets: &[MarketMetadata],
        archive: bool,
        scale_pct: i64,
    ) -> StrategySlot {
        let id = entry.id.as_str();
        let mut strategy = Self {
            rotation: Rotation {
                active: markets
                    .iter()
                    .take(16)
                    .map(|m| m.market_id.clone())
                    .collect(),
                counts: markets
                    .iter()
                    .map(|m| (m.market_id.clone(), (0, 0)))
                    .collect(),
                next: None,
            },
            trades: 0,
            selected_trades: 0,
            accepted: 0,
            canceled: 0,
            rejected: 0,
            books: 0,
            id: id.into(),
            archive,
            scale_pct,
            makers: HashMap::new(),
            breakouts: HashMap::new(),
        };
        for market in markets {
            let ticker = market.market_id.clone();
            let fast = entry.kind == Kind::FastBreakout;
            if fast || entry.kind == Kind::Breakout {
                strategy.breakouts.insert(
                    ticker.clone(),
                    VolumeBreakoutBaseline::new(
                        id.into(),
                        ticker,
                        if fast { 60_000 } else { 3_600_000 },
                        (if fast { 1.1 } else { 1.5 }) * scale_pct as f64 / 100.0,
                        5.0,
                        20_000,
                        30_000,
                    ),
                );
            } else {
                strategy.makers.insert(
                    ticker.clone(),
                    (
                        InventoryAwareMarketMaker::new(
                            id.into(),
                            ticker,
                            100 * scale_pct,
                            200.0,
                            5.0,
                            30.0,
                            if entry.kind == Kind::Touch {
                                market.tick_size_micros
                            } else {
                                10_000
                            },
                        )
                        .join_touch(entry.kind == Kind::Touch),
                        Signals(
                            entry
                                .horizons_ms
                                .iter()
                                .map(|h| (*h, Forecaster::default()))
                                .collect(),
                        ),
                    ),
                );
            }
        }
        StrategySlot::new(Box::new(strategy))
    }
}

impl Strategy for Universe {
    fn id(&self) -> &str {
        &self.id
    }

    fn on_market_event(
        &mut self,
        event: &MarketEvent,
        ctx: &StrategyContext<'_>,
    ) -> Vec<OrderCommand> {
        let id = event.market_id();
        let removed = self.rotation.observe(event, ctx.now_ms);
        let mut commands = Vec::new();
        for slug in removed {
            if self.makers.contains_key(&slug) {
                for o in ctx.working_orders_for_market(&slug) {
                    commands.push(OrderCommand::Cancel {
                        strategy_id: self.id.clone(),
                        market_id: slug.clone(),
                        order_id: o.order_id.clone(),
                        created_ts_ms: ctx.now_ms,
                    });
                }
            }
        }
        let selected = self.rotation.active.contains(id);
        if matches!(event, MarketEvent::Trade { .. }) {
            self.trades += 1;
            self.selected_trades += u64::from(selected);
        }
        if selected
            && matches!(
                event,
                MarketEvent::BookSnapshot { .. } | MarketEvent::BookDelta { .. }
            )
            && ctx.books[id].mid_price_micros().is_some()
        {
            self.books += 1;
        }
        let position = ctx.position_qty_micros(id);
        let exposed = position != 0;
        if let Some(strategy) = self.breakouts.get_mut(id) {
            let orders = strategy.on_market_event(event, ctx);
            if selected || exposed {
                commands.extend(orders);
            }
            return commands;
        }
        let (maker, model) = self.makers.get_mut(id).unwrap();
        if !model.0.is_empty() {
            let book = &ctx.books[id];
            if matches!(event, MarketEvent::MarketStatus { .. }) {
                for (_, m) in &mut model.0 {
                    m.pending = None;
                }
            } else if matches!(
                event,
                MarketEvent::BookSnapshot { .. } | MarketEvent::BookDelta { .. }
            ) && let Some(mid) = book.mid_price_micros()
            {
                let x = [
                    1.0,
                    book.top_imbalance(3).unwrap_or_default().abs(),
                    (book.spread_micros().unwrap_or_default() as f64 / 50_000.0).min(1.0),
                ];
                maker.set_paper_width(model.width(ctx.now_ms, mid, x) * self.scale_pct / 100);
            }
        }
        if selected || exposed {
            for mut order in maker.on_market_event(event, ctx) {
                if !selected
                    && let OrderCommand::Submit {
                        side, qty_micros, ..
                    } = &mut order
                {
                    if (*side == trading_engine::types::OrderSide::Buy) == (position > 0) {
                        continue;
                    }
                    *qty_micros = (*qty_micros).min(position.abs());
                    if *qty_micros < ctx.markets[id].min_order_size_micros {
                        continue;
                    }
                }
                commands.push(order);
            }
        }
        commands
    }

    fn on_execution_event(&mut self, event: &ExecutionEvent, ctx: &StrategyContext<'_>) {
        match event {
            ExecutionEvent::Accepted { .. } => self.accepted += 1,
            ExecutionEvent::Canceled { .. } => self.canceled += 1,
            ExecutionEvent::Rejected { .. } => self.rejected += 1,
            _ => {}
        }
        if self.archive {
            let pnl = ctx.portfolio.equity_micros - ctx.portfolio.initial_capital_micros;
            let record = match event {
                ExecutionEvent::Fill(fill) => serde_json::json!({"fill":fill, "pnl_micros":pnl}),
                ExecutionEvent::Accepted {
                    order_id,
                    market_id,
                    ..
                }
                | ExecutionEvent::Replaced {
                    order_id,
                    market_id,
                    ..
                } => {
                    let quote = ctx
                        .working_orders_for_market(market_id)
                        .find(|o| &o.order_id == order_id)
                        .map(|o| {
                            serde_json::json!({
                                "side":o.side, "price_micros":o.price_micros,
                                "qty_micros":o.remaining_qty_micros
                            })
                        });
                    serde_json::json!({"action":event, "pnl_micros":pnl, "quote":quote})
                }
                _ => serde_json::json!({"action":event, "pnl_micros":pnl}),
            };
            println!("{record}");
        }
        if let ExecutionEvent::Fill(fill) = event
            && let Some(strategy) = self.breakouts.get_mut(&fill.market_id)
        {
            strategy.on_execution_event(event, ctx);
        }
    }

    fn diagnostics(&self) -> serde_json::Value {
        let samples: Vec<_> = self
            .makers
            .values()
            .filter_map(|(_, m)| m.0.iter().map(|(_, f)| f.samples).min())
            .collect();
        let mut checks = [0u64; 3];
        for b in self.breakouts.values() {
            for (sum, n) in checks.iter_mut().zip(b.checks) {
                *sum += n;
            }
        }
        serde_json::json!({
            "accepted":self.accepted, "canceled":self.canceled, "rejected":self.rejected,
            "trades":self.trades, "selected_trades":self.selected_trades, "books":self.books,
            "active":self.rotation.active.len(), "pool":self.rotation.counts.len(),
            "baseline":checks[0], "high":checks[1], "signal":checks[2],
            "ready":samples.iter().filter(|n|**n>=30).count(), "best":samples.iter().max()
        })
    }

    fn checkpoint(&self) -> serde_json::Value {
        serde_json::Value::Object(
            self.makers
                .iter()
                .filter(|(_, (_, m))| !m.0.is_empty())
                .map(|(id, (_, m))| (id.clone(), serde_json::json!(m.0)))
                .collect(),
        )
    }

    fn restore(&mut self, state: &serde_json::Value) {
        for (id, (_, signals)) in &mut self.makers {
            if let Ok(saved) = serde_json::from_value::<Vec<(i64, Forecaster)>>(state[id].clone())
                && saved.iter().map(|v| v.0).eq(signals.0.iter().map(|v| v.0))
                && saved.iter().all(|(_, f)| {
                    f.weights.iter().all(|w| w.abs() <= 5.) && f.samples < 1_000_000_000
                })
            {
                signals.0 = saved;
            }
        }
    }

    fn training_samples(&self) -> u64 {
        self.makers
            .values()
            .map(|(_, model)| {
                model
                    .0
                    .iter()
                    .map(|(_, m)| m.samples)
                    .min()
                    .unwrap_or_default()
            })
            .sum()
    }
}

pub fn run(
    ticker: String,
    exchange: Exchange,
    tick_size_micros: i64,
    min_order_size_micros: i64,
) -> io::Result<()> {
    run_markets(
        vec![(ticker, tick_size_micros, min_order_size_micros)],
        exchange,
        false,
    )
}

pub fn run_markets(
    specs: Vec<(String, i64, i64)>,
    exchange: Exchange,
    learn: bool,
) -> io::Result<()> {
    run_config(specs, exchange, learn, None, 100)
}

pub fn replay(specs: Vec<(String, i64, i64)>, scenario: &str) -> io::Result<()> {
    use trading_engine::types::QueueModel;
    let (queue_model, latency) = match scenario {
        "base" | "param_minus" | "param_plus" => (QueueModel::Conservative, 120),
        "slow" => (QueueModel::Conservative, 500),
        "probabilistic" => (QueueModel::Probabilistic, 120),
        "optimistic" => (QueueModel::Optimistic, 120),
        _ => return Err(io::Error::other("unknown scenario")),
    };
    run_config(
        specs,
        Exchange::PolymarketUs,
        true,
        Some(SimulatorConfig {
            queue_model,
            submit_latency_ms: latency,
            cancel_latency_ms: latency,
            ..Default::default()
        }),
        match scenario {
            "param_minus" => 90,
            "param_plus" => 110,
            _ => 100,
        },
    )
}

fn run_config(
    specs: Vec<(String, i64, i64)>,
    exchange: Exchange,
    learn: bool,
    replay: Option<SimulatorConfig>,
    scale_pct: i64,
) -> io::Result<()> {
    let markets: Vec<_> = specs
        .into_iter()
        .map(
            |(ticker, tick_size_micros, min_order_size_micros)| MarketMetadata {
                market_id: ticker.clone(),
                exchange,
                symbol: ticker.clone(),
                event_group_id: ticker.clone(),
                category: PolymarketIntlCategory::Other,
                tick_size_micros,
                min_order_size_micros,
                is_combo: false,
                kalshi_fee_multiplier: 1.0,
                kalshi_maker_fee_series: false,
            },
        )
        .collect();

    let archive = replay.is_none() && std::env::var_os("PAPER_ARCHIVE").is_some();
    let raw = if learn {
        ROSTER
    } else {
        r#"[{"id":"inventory-mm","kind":"maker"},{"id":"breakout-baseline","kind":"breakout"}]"#
    };
    let strategies = active_entries(raw)?
        .iter()
        .map(|entry| Universe::slot(entry, &markets, archive, scale_pct))
        .collect();
    if archive {
        println!(
            "{}",
            serde_json::json!({"roster":serde_json::from_str::<serde_json::Value>(raw)?, "markets":markets})
        );
    }
    let count = markets.len();
    let mut last = HashMap::new();
    let mut engine = ResearchEngine::new(markets, strategies, replay.unwrap_or_default());
    let mut next = Instant::now();
    let mut save = next + Duration::from_secs(30);
    if archive
        && let Ok(path) = std::env::var("PAPER_MODELS")
        && let Ok(bytes) = std::fs::read(path)
        && let Ok(state) = serde_json::from_slice::<serde_json::Value>(&bytes)
    {
        engine.restore(&state);
    }
    for line in io::stdin().lock().lines() {
        let event: MarketEvent = serde_json::from_str(&line?)?;
        if !engine.simulator.markets.contains_key(event.market_id()) || event.exchange() != exchange
        {
            return Err(io::Error::other("unexpected paper ticker"));
        }
        engine.step(&event);
        if replay.is_some() {
            continue;
        }
        let now = event.recv_ts_ms();
        match &event {
            MarketEvent::BookSnapshot { market_id, .. }
            | MarketEvent::BookDelta { market_id, .. } => {
                last.insert(market_id.clone(), now);
            }
            MarketEvent::MarketStatus { market_id, .. } => {
                last.remove(market_id);
            }
            _ => {}
        }
        if Instant::now() >= next
            && matches!(
                event,
                MarketEvent::BookSnapshot { .. } | MarketEvent::BookDelta { .. }
            )
        {
            let mut snapshot = engine.dashboard(DashboardSource::Paper);
            snapshot["market_count"] = count.into();
            snapshot["fresh_markets"] = last
                .values()
                .filter(|&&ts| now - ts <= 10_000)
                .count()
                .into();
            if archive && Instant::now() >= save {
                println!("{}", serde_json::json!({"models":engine.checkpoints()}));
                save = Instant::now() + Duration::from_secs(30);
            }
            println!("{snapshot}");
            next = Instant::now() + Duration::from_secs(5);
        }
    }
    if replay.is_some() {
        let result = engine.dashboard(DashboardSource::Historical);
        if result["as_of_ms"].is_null() {
            return Err(io::Error::other("empty replay"));
        }
        println!("{result}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roster_enforces_capacity_retirement_and_unique_ids() {
        assert!(active_entries(ROSTER).is_ok());
        let mut rows: Vec<_> = (0..=MAX_ACTIVE)
            .map(|i| serde_json::json!({"id":format!("test-{i}"),"kind":"maker"}))
            .collect();
        assert!(active_entries(&serde_json::to_string(&rows).unwrap()).is_err());
        rows[0]["retired_reason"] = "redundant signal".into();
        assert_eq!(
            active_entries(&serde_json::to_string(&rows).unwrap())
                .unwrap()
                .len(),
            MAX_ACTIVE
        );
        rows[1]["id"] = "test-0".into();
        assert!(active_entries(&serde_json::to_string(&rows).unwrap()).is_err());
    }

    #[test]
    fn composite_uses_one_width_after_all_signals_are_ready() {
        let mut model = Signals(vec![
            (
                30000,
                Forecaster {
                    weights: [2., 0., 0.],
                    samples: 30,
                    ..Default::default()
                },
            ),
            (120000, Forecaster::default()),
        ]);
        assert_eq!(model.width(0, 500000, [1., 0., 0.]), 10000);
        model.0[1].1.samples = 30;
        assert_eq!(model.width(1, 500000, [1., 0., 0.]), 15000);
    }

    #[test]
    fn forecasts_only_learn_mature_labels_and_skip_gaps() {
        let mut model = Forecaster::default();
        let x = [1.0, 0.0, 0.0];
        model.observe(0, 30000, 500000, x);
        model.observe(29999, 30000, 800000, x);
        assert_eq!(model.samples, 0);
        model.observe(30000, 30000, 510000, x);
        assert_eq!(model.samples, 1);
        assert_eq!(model.weights[0], 0.05);
        model.observe(70000, 30000, 200000, x);
        assert_eq!(model.samples, 1);
    }

    #[test]
    fn rotation_prioritizes_prints_only_after_the_window_closes() {
        let mut r = Rotation {
            active: (0..16).map(|i| i.to_string()).collect(),
            counts: (0..17).map(|i| (i.to_string(), (0, 100))).collect(),
            next: Some(60000),
        };
        r.counts.insert("16".into(), (0, 0));
        let event = MarketEvent::Trade {
            market_id: "16".into(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: 1,
            recv_ts_ms: 1,
            price_micros: 500000,
            size_micros: 1000000,
            aggressor_side: trading_engine::types::OrderSide::Buy,
        };
        assert!(r.observe(&event, 59999).is_empty());
        assert!(!r.active.contains("16"));
        assert_eq!(r.observe(&event, 60000).len(), 1);
        assert!(r.active.contains("16"));
    }

    #[test]
    fn adaptive_width_is_bounded_after_warmup() {
        let mut model = Forecaster::default();
        for i in 0..30 {
            assert_eq!(model.observe(i * 30000, 30000, 500000, [1., 0., 0.]), 10000);
        }
        assert_eq!(model.observe(900000, 30000, 500000, [1., 0., 0.]), 5000);
        model.weights = [5.; 3];
        assert_eq!(model.observe(900001, 30000, 500000, [1.; 3]), 30000);
    }
}
