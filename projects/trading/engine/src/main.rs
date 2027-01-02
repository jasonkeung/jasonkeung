mod btc;
mod kalshi;
mod paper;
mod weather;
use std::env;
use std::fs::File;
use std::io::{self, BufReader};
use std::time::Instant;

use trading_engine::engine::{DashboardSource, ResearchEngine, StrategySlot};
use trading_engine::simulator::SimulatorConfig;
use trading_engine::sources::{
    NdjsonReplaySource, VecEventSource, synthetic_cross_exchange_events,
};
use trading_engine::strategies::{
    CrossExchangeLeadLagStrategy, InventoryAwareMarketMaker, VolumeBreakoutBaseline,
};
use trading_engine::types::{
    Exchange, MarketMetadata, PolymarketIntlCategory, QueueModel, to_price_micros, to_qty_micros,
};

fn default_demo_markets() -> (String, String, Vec<MarketMetadata>) {
    let leader_id = "kalshi:KXCPI-DEMO".to_string();
    let follower_id = "polymarket_us:cpi-demo".to_string();
    let markets = vec![
        MarketMetadata {
            market_id: leader_id.clone(),
            exchange: Exchange::Kalshi,
            symbol: "KXCPI-DEMO".to_string(),
            event_group_id: "demo-cpi-2027-01".to_string(),
            category: PolymarketIntlCategory::Economics,
            tick_size_micros: to_price_micros(0.01),
            min_order_size_micros: to_qty_micros(1.0),
            is_combo: false,
            kalshi_fee_multiplier: 1.0,
            kalshi_maker_fee_series: false,
        },
        MarketMetadata {
            market_id: follower_id.clone(),
            exchange: Exchange::PolymarketUs,
            symbol: "cpi-demo".to_string(),
            event_group_id: "demo-cpi-2027-01".to_string(),
            category: PolymarketIntlCategory::Economics,
            tick_size_micros: to_price_micros(0.001),
            min_order_size_micros: to_qty_micros(1.0),
            is_combo: false,
            kalshi_fee_multiplier: 1.0,
            kalshi_maker_fee_series: false,
        },
    ];
    (leader_id, follower_id, markets)
}

fn demo_strategies(leader_id: &str, follower_id: &str) -> Vec<StrategySlot> {
    vec![
        StrategySlot::new(Box::new(CrossExchangeLeadLagStrategy::new(
            "lead-lag-maker".to_string(),
            leader_id.to_string(),
            follower_id.to_string(),
            8_000,
            20.0,
            true,
            100.0,
        ))),
        StrategySlot::new(Box::new(CrossExchangeLeadLagStrategy::new(
            "lead-lag-taker".to_string(),
            leader_id.to_string(),
            follower_id.to_string(),
            15_000,
            20.0,
            false,
            100.0,
        ))),
        StrategySlot::new(Box::new(InventoryAwareMarketMaker::new(
            "inventory-mm".to_string(),
            follower_id.to_string(),
            10_000,
            200.0,
            15.0,
            80.0,
            5_000,
        ))),
        StrategySlot::new(Box::new(VolumeBreakoutBaseline::new(
            "breakout-baseline".to_string(),
            follower_id.to_string(),
            60_000,
            1.15,
            20.0,
            20_000,
            25_000,
        ))),
    ]
}

fn run_replay_demo(dashboard: bool) {
    let (leader_id, follower_id, markets) = default_demo_markets();
    let events = synthetic_cross_exchange_events(&leader_id, &follower_id, 120);

    for queue_model in [
        QueueModel::Conservative,
        QueueModel::Probabilistic,
        QueueModel::Optimistic,
    ] {
        let mut engine = ResearchEngine::new(
            markets.clone(),
            demo_strategies(&leader_id, &follower_id),
            SimulatorConfig {
                queue_model,
                submit_latency_ms: 120,
                cancel_latency_ms: 120,
                ..SimulatorConfig::default()
            },
        );
        let summary = engine.run_source(&mut VecEventSource::new(events.clone()));
        if dashboard {
            println!(
                "{}",
                serde_json::to_string_pretty(&engine.dashboard(DashboardSource::Synthetic))
                    .unwrap()
            );
            return;
        }
        println!("\n=== Queue Model: {queue_model:?} (2027 unrebated fees, 120ms latency) ===");
        for r in &summary.reports {
            let m30 = r
                .markouts
                .iter()
                .find(|m| m.horizon_ms == 30_000)
                .map_or(0.0, |m| m.net_markout_usd_per_contract);
            println!(
                "{:<20} net=${:>7.2} fees=${:>6.2} fills={:>3} fillRate={:>3.0}% dd={:>5.2}% markout30s={:.4}",
                r.strategy_id,
                r.net_pnl_usd,
                r.fees_paid_usd,
                r.fill_count,
                r.fill_rate * 100.0,
                r.max_drawdown_pct,
                m30
            );
        }
    }
}

fn run_replay_ndjson(path: &str) {
    let (leader_id, follower_id, markets) = default_demo_markets();
    let mut engine = ResearchEngine::new(
        markets,
        demo_strategies(&leader_id, &follower_id),
        SimulatorConfig::default(),
    );
    let summary = if path == "-" {
        let stdin = io::stdin();
        let mut src = NdjsonReplaySource::new(stdin.lock());
        engine.run_source(&mut src)
    } else {
        let file = File::open(path).expect("failed to open NDJSON replay file");
        let mut src = NdjsonReplaySource::new(BufReader::new(file));
        engine.run_source(&mut src)
    };
    println!("{}", serde_json::to_string_pretty(&summary).unwrap());
}

fn run_bench() {
    let (leader_id, follower_id, markets) = default_demo_markets();
    let events = synthetic_cross_exchange_events(&leader_id, &follower_id, 50_000);
    let total_events = events.len();
    let mut slots = Vec::with_capacity(20);
    for k in 0..10 {
        slots.push(StrategySlot::new(Box::new(
            CrossExchangeLeadLagStrategy::new(
                format!("ll-{k}"),
                leader_id.clone(),
                follower_id.clone(),
                5_000 + k * 1_500,
                10.0,
                true,
                100.0,
            ),
        )));
        slots.push(StrategySlot::new(Box::new(InventoryAwareMarketMaker::new(
            format!("mm-{k}"),
            follower_id.clone(),
            8_000 + k * 1_000,
            150.0,
            10.0,
            100.0,
            5_000,
        ))));
    }

    let mut engine = ResearchEngine::new(markets, slots, SimulatorConfig::default());
    let mut source = VecEventSource::new(events);
    let start = Instant::now();
    let summary = engine.run_source(&mut source);
    let elapsed = start.elapsed();
    let eps = total_events as f64 / elapsed.as_secs_f64();
    println!(
        "Replayed {} events across {} concurrent strategies in {:.3}s ({:.0} events/sec)",
        summary.processed_events,
        summary.reports.len(),
        elapsed.as_secs_f64(),
        eps
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    match args.get(1).map(String::as_str).unwrap_or("replay-demo") {
        "replay-demo" => run_replay_demo(false),
        "dashboard-demo" => run_replay_demo(true),
        "weather-step" => weather::run().expect("invalid weather step"),
        "btc-replay" => btc::run().expect("invalid BTC replay"),
        "btc-live" => btc::live().expect("invalid open BTC round"),
        "btc-passive" => btc::passive::run().expect("invalid BTC passive replay"),
        "replay-ndjson" => {
            let path = args.get(2).map(String::as_str).unwrap_or("-");
            run_replay_ndjson(path);
        }
        "bench" => run_bench(),
        "replay-universe" => {
            paper::replay(serde_json::from_str(&args[2]).unwrap(), &args[3]).unwrap()
        }
        "paper-universe" => paper::run_markets(
            serde_json::from_str(&args[2]).unwrap(),
            Exchange::PolymarketUs,
            true,
        )
        .unwrap(),
        "paper-kalshi" => paper::run(args[2].clone(), Exchange::Kalshi, 10_000, 1_000_000).unwrap(),
        "paper-polymarket-us" => paper::run(
            args[2].clone(),
            Exchange::PolymarketUs,
            args[3].parse().unwrap(),
            args[4].parse().unwrap(),
        )
        .unwrap(),
        other => {
            eprintln!(
                "Unknown command: {other}. Use `replay-demo`, `dashboard-demo`, `replay-ndjson <path|->`, or `bench`."
            );
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dashboard_is_read_only_and_excludes_private_state() {
        let (leader, follower, markets) = default_demo_markets();
        let mut engine = ResearchEngine::new(
            markets,
            demo_strategies(&leader, &follower),
            SimulatorConfig::default(),
        );
        let events = synthetic_cross_exchange_events(&leader, &follower, 10);
        engine.step(&events[0]);
        let before = serde_json::to_value(engine.snapshot()).unwrap();
        let data = engine.dashboard(DashboardSource::Paper);
        assert_eq!(data["source"], "paper");
        assert_eq!(data["as_of_ms"], events[0].exchange_ts_ms());
        assert_eq!(data["strategies"].as_array().unwrap().len(), 4);
        assert!(data.get("portfolios").is_none());
        assert!(!data.to_string().contains(&follower));
        assert_eq!(before, serde_json::to_value(engine.snapshot()).unwrap());
    }
}
