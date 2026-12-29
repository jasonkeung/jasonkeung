use std::io::{self, BufRead};
use std::time::{Duration, Instant};
use trading_engine::engine::{DashboardSource, ResearchEngine, StrategySlot};
use trading_engine::simulator::SimulatorConfig;
use trading_engine::strategies::{InventoryAwareMarketMaker, VolumeBreakoutBaseline};
use trading_engine::types::{Exchange, MarketEvent, MarketMetadata, PolymarketIntlCategory};

pub fn run(
    ticker: String,
    exchange: Exchange,
    tick_size_micros: i64,
    min_order_size_micros: i64,
) -> io::Result<()> {
    let market = MarketMetadata {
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
    };
    let strategies = vec![
        StrategySlot::new(Box::new(InventoryAwareMarketMaker::new(
            "inventory-mm".into(),
            ticker.clone(),
            10_000,
            200.0,
            5.0,
            30.0,
            10_000,
        ))),
        StrategySlot::new(Box::new(VolumeBreakoutBaseline::new(
            "breakout-baseline".into(),
            ticker.clone(),
            3_600_000,
            1.5,
            5.0,
            20_000,
            30_000,
        ))),
    ];
    let mut engine = ResearchEngine::new(vec![market], strategies, SimulatorConfig::default());
    let mut next = Instant::now();
    for line in io::stdin().lock().lines() {
        let event: MarketEvent = serde_json::from_str(&line?)?;
        if event.market_id() != ticker || event.exchange() != exchange {
            return Err(io::Error::other("unexpected paper ticker"));
        }
        engine.step(&event);
        if Instant::now() >= next
            && matches!(
                event,
                MarketEvent::BookSnapshot { .. } | MarketEvent::BookDelta { .. }
            )
        {
            println!("{}", engine.dashboard(DashboardSource::Paper));
            next = Instant::now() + Duration::from_secs(5);
        }
    }
    Ok(())
}
