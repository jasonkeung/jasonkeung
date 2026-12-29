use std::io::{self, BufRead};
use std::time::{Duration, Instant};
use trading_engine::engine::{DashboardSource, ResearchEngine, StrategySlot};
use trading_engine::simulator::SimulatorConfig;
use trading_engine::strategies::{InventoryAwareMarketMaker, VolumeBreakoutBaseline};
use trading_engine::types::{Exchange, MarketEvent, MarketMetadata, PolymarketIntlCategory};

use std::collections::HashMap;
use trading_engine::engine::{Strategy, StrategyContext};
use trading_engine::types::{ExecutionEvent, OrderCommand};

#[derive(Default)]
struct Forecaster {
    weights: [f64; 3],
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

struct Universe {
    id: String,
    horizon: i64,
    makers: HashMap<String, (InventoryAwareMarketMaker, Forecaster)>,
    breakouts: HashMap<String, VolumeBreakoutBaseline>,
}

impl Universe {
    fn slot(id: &str, horizon: i64, markets: &[MarketMetadata]) -> StrategySlot {
        let mut strategy = Self {
            id: id.into(),
            horizon,
            makers: HashMap::new(),
            breakouts: HashMap::new(),
        };
        for market in markets {
            let ticker = market.market_id.clone();
            if id == "breakout-baseline" {
                strategy.breakouts.insert(
                    ticker.clone(),
                    VolumeBreakoutBaseline::new(
                        id.into(),
                        ticker,
                        3_600_000,
                        1.5,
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
                            10_000,
                            200.0,
                            5.0,
                            30.0,
                            10_000,
                        ),
                        Forecaster::default(),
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
        if let Some(strategy) = self.breakouts.get_mut(id) {
            return strategy.on_market_event(event, ctx);
        }
        let (maker, model) = self.makers.get_mut(id).unwrap();
        if self.horizon > 0 {
            let book = &ctx.books[id];
            if matches!(event, MarketEvent::MarketStatus { .. }) {
                model.pending = None;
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
                maker.set_paper_width(model.observe(ctx.now_ms, self.horizon, mid, x));
            }
        }
        maker.on_market_event(event, ctx)
    }

    fn on_execution_event(&mut self, event: &ExecutionEvent, ctx: &StrategyContext<'_>) {
        if let ExecutionEvent::Fill(fill) = event
            && let Some(strategy) = self.breakouts.get_mut(&fill.market_id)
        {
            strategy.on_execution_event(event, ctx);
        }
    }

    fn training_samples(&self) -> u64 {
        self.makers.values().map(|(_, model)| model.samples).sum()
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

    let mut strategies = vec![
        Universe::slot("inventory-mm", 0, &markets),
        Universe::slot("breakout-baseline", 0, &markets),
    ];
    if learn {
        for (id, horizon) in [("adaptive-30s", 30_000), ("adaptive-2m", 120_000)] {
            strategies.push(Universe::slot(id, horizon, &markets));
        }
    }
    let count = markets.len();
    let mut last = HashMap::new();
    let mut engine = ResearchEngine::new(markets, strategies, SimulatorConfig::default());
    let mut next = Instant::now();
    for line in io::stdin().lock().lines() {
        let event: MarketEvent = serde_json::from_str(&line?)?;
        if !engine.simulator.markets.contains_key(event.market_id()) || event.exchange() != exchange
        {
            return Err(io::Error::other("unexpected paper ticker"));
        }
        engine.step(&event);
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
            println!("{snapshot}");
            next = Instant::now() + Duration::from_secs(5);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
