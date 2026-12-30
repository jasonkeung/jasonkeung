use super::*;
use crate::strategies::{
    CrossExchangeLeadLagStrategy, InventoryAwareMarketMaker, VolumeBreakoutBaseline,
};
use crate::types::*;
use std::{cell::RefCell, rc::Rc};

const Q: i64 = QTY_SCALE;
#[derive(Default, Clone)]
struct Probe(Rc<RefCell<Vec<ExecutionEvent>>>);
impl Strategy for Probe {
    fn id(&self) -> &str {
        "s"
    }
    fn on_market_event(&mut self, _: &MarketEvent, _: &StrategyContext<'_>) -> Vec<OrderCommand> {
        vec![]
    }
    fn on_execution_event(&mut self, e: &ExecutionEvent, _: &StrategyContext<'_>) {
        self.0.borrow_mut().push(e.clone())
    }
}
fn market(id: &str) -> MarketMetadata {
    MarketMetadata {
        market_id: id.into(),
        exchange: Exchange::PolymarketUs,
        symbol: id.into(),
        event_group_id: "g".into(),
        category: PolymarketIntlCategory::Other,
        tick_size_micros: 1000,
        min_order_size_micros: Q,
        is_combo: false,
        kalshi_fee_multiplier: 1.0,
        kalshi_maker_fee_series: false,
    }
}
fn snapshot(t: i64, bid: i64, ask: i64) -> MarketEvent {
    let level = |p| PriceLevel {
        price_micros: p,
        size_micros: 5 * Q,
    };
    MarketEvent::BookSnapshot {
        market_id: "m".into(),
        exchange: Exchange::PolymarketUs,
        exchange_ts_ms: t,
        recv_ts_ms: t,
        seq: Some(t as u64 + 1),
        bids: vec![level(bid)],
        asks: vec![level(ask)],
    }
}
fn trade(t: i64, qty: i64) -> MarketEvent {
    MarketEvent::Trade {
        market_id: "m".into(),
        exchange: Exchange::PolymarketUs,
        exchange_ts_ms: t,
        recv_ts_ms: t,
        price_micros: 500_000,
        aggressor_side: OrderSide::Sell,
        size_micros: qty * Q,
    }
}
fn submit(id: &str, p: i64, q: i64, post: bool) -> OrderCommand {
    OrderCommand::Submit {
        order_id: id.into(),
        strategy_id: "s".into(),
        market_id: "m".into(),
        side: OrderSide::Buy,
        price_micros: p,
        qty_micros: q * Q,
        time_in_force: TimeInForce::Gtc,
        post_only: post,
        created_ts_ms: -1000,
    }
}
fn replace(id: &str, p: i64, q: i64) -> OrderCommand {
    OrderCommand::Replace {
        order_id: id.into(),
        strategy_id: "s".into(),
        market_id: "m".into(),
        new_price_micros: p,
        new_qty_micros: q * Q,
        created_ts_ms: -1000,
    }
}
fn engine(strategy: impl Strategy + 'static) -> ResearchEngine {
    ResearchEngine::new(
        vec![market("m"), market("l")],
        vec![StrategySlot::new(Box::new(strategy))],
        SimulatorConfig {
            submit_latency_ms: 100,
            cancel_latency_ms: 20,
            ..Default::default()
        },
    )
}
fn setup() -> ResearchEngine {
    let mut e = engine(Probe::default());
    e.step(&snapshot(0, 490_000, 510_000));
    e
}
#[test]
fn delayed_receipt_and_pending_quotes_are_causal() {
    let mut e = engine(InventoryAwareMarketMaker::new(
        "s".into(),
        "m".into(),
        5000,
        0.,
        1.,
        10.,
        1000,
    ));
    let mut s = snapshot(0, 490_000, 510_000);
    if let MarketEvent::BookSnapshot { recv_ts_ms, .. } = &mut s {
        *recv_ts_ms = 500;
    }
    e.step(&s);
    e.step(&trade(300, 10));
    assert!(e.simulator.books["m"].valid);
    assert!(!e.observed["m"].valid);
    assert!(e.simulator.next_due().is_none());
    e.step(&snapshot(510, 490_000, 510_000));
    assert_eq!(e.simulator.next_due(), Some(600));
    assert_eq!(e.runtimes[0].portfolio.working_orders().count(), 2);
    assert!(
        e.runtimes[0]
            .portfolio
            .working_orders()
            .all(|o| o.state == OrderState::PendingSubmit)
    );
    assert_eq!(e.finish().reports[0].total_submitted_orders, 2);
    assert!(
        e.simulator
            .resting_orders
            .values()
            .all(|o| o.accepted_ts_ms == 600)
    );
}
#[test]
fn directional_limits_include_live_inflight_and_cancel_pending() {
    let mut e = setup();
    e.runtimes[0].risk_limits.max_abs_position_contracts = 5.;
    e.submit_with_risk_checks(0, submit("a", 500_000, 3, true), 0);
    e.submit_with_risk_checks(0, submit("b", 500_000, 3, true), 1);
    e.advance(100);
    e.submit_with_risk_checks(
        0,
        OrderCommand::Cancel {
            strategy_id: "s".into(),
            market_id: "m".into(),
            order_id: "a".into(),
            created_ts_ms: 0,
        },
        100,
    );
    e.submit_with_risk_checks(0, submit("c", 500_000, 3, true), 101);
    for id in ["d", "e"] {
        let mut sell = submit(id, 520_000, 4, true);
        if let OrderCommand::Submit { side, .. } = &mut sell {
            *side = OrderSide::Sell
        }
        e.submit_with_risk_checks(0, sell, 101);
    }
    assert_eq!(
        e.runtimes[0]
            .portfolio
            .working_orders()
            .map(|o| o.order_id.as_str())
            .collect::<Vec<_>>(),
        ["a", "d"]
    );
    e.advance(120);
    assert_eq!(
        e.runtimes[0].portfolio.last_terminal_order().unwrap().state,
        OrderState::Terminal
    );
}
#[test]
fn replace_rejection_keeps_original_lock_and_checks_incremental_cash() {
    let probe = Probe::default();
    let mut e = engine(probe.clone());
    e.step(&snapshot(0, 490_000, 510_000));
    e.runtimes[0].portfolio = VirtualPortfolio::new("s".into(), 3 * Q);
    e.runtimes[0].peak_equity_micros = 3 * Q;
    e.submit_with_risk_checks(0, submit("a", 500_000, 4, true), 0);
    e.advance(100);
    let lock = e.runtimes[0].portfolio.total_locked_collateral_micros();
    assert_eq!(lock, 2_070_000);
    e.submit_with_risk_checks(0, replace("a", 500_000, 6), 100);
    assert!(matches!(
        probe.0.borrow().last(),
        Some(ExecutionEvent::ReplaceRejected {
            reason: RejectReason::InsufficientCollateral,
            ..
        })
    ));
    e.submit_with_risk_checks(0, replace("a", 510_000, 5), 101);
    assert!(e.runtimes[0].portfolio.total_locked_collateral_micros() > lock);
    e.advance(201);
    assert!(matches!(
        probe.0.borrow().last(),
        Some(ExecutionEvent::ReplaceRejected {
            reason: RejectReason::PostOnlyWouldCross,
            ..
        })
    ));
    assert_eq!(
        e.runtimes[0].portfolio.total_locked_collateral_micros(),
        lock
    );
    assert_eq!(e.runtimes[0].portfolio.working["a"].state, OrderState::Live);
    e.submit_with_risk_checks(0, replace("a", 500_000, 5), 202);
    e.step(&trade(250, 2));
    e.advance(302);
    assert_eq!(
        e.runtimes[0].portfolio.total_locked_collateral_micros(),
        1_030_000
    );
    assert_eq!(
        e.runtimes[0].portfolio.working["a"].remaining_qty_micros,
        2 * Q
    );
}
#[test]
fn crossing_replace_walks_and_closing_inventory_is_credited_once() {
    let mut e = setup();
    e.submit_with_risk_checks(0, submit("a", 500_000, 3, false), 0);
    e.advance(100);
    e.submit_with_risk_checks(0, replace("a", 510_000, 4), 100);
    e.advance(200);
    assert_eq!(e.runtimes[0].portfolio.position_qty_micros("m"), 4 * Q);
    for id in ["b", "c"] {
        let mut sell = submit(id, 520_000, 3, true);
        if let OrderCommand::Submit { side, .. } = &mut sell {
            *side = OrderSide::Sell
        }
        e.submit_with_risk_checks(0, sell, 200);
    }
    assert_eq!(
        e.runtimes[0].portfolio.total_locked_collateral_micros(),
        1_060_000
    );
}
#[test]
fn halt_cancels_live_and_pending_even_during_terminal_flush() {
    let mut e = setup();
    e.runtimes[0].risk_limits.max_drawdown_pct = 0.001;
    for (id, p) in [("live", 480_000), ("loss", 510_000), ("pending", 510_000)] {
        e.submit_with_risk_checks(0, submit(id, p, 2, false), 0);
    }
    let r = e.finish();
    assert!(e.runtimes[0].halted);
    assert!(r.reports[0].max_drawdown_pct > 0.);
    assert_eq!(r.reports[0].fill_count, 1);
    assert!(e.simulator.resting_orders.is_empty());
    assert_eq!(r.portfolios[0].locked_collateral_micros, 0);
}
#[test]
fn quote_touch_and_trade_through_without_print_cannot_fill() {
    let mut e = setup();
    e.submit_with_risk_checks(0, submit("a", 500_000, 1, true), 0);
    e.step(&snapshot(150, 490_000, 500_000));
    e.step(&snapshot(200, 440_000, 460_000));
    assert_eq!(e.finish().reports[0].fill_count, 0);
}
#[test]
fn pre_cross_mark_and_last_valid_mark_survive_bad_books() {
    let probe = Probe::default();
    let mut e = engine(probe.clone());
    e.step(&snapshot(0, 490_000, 510_000));
    e.submit_with_risk_checks(0, submit("a", 500_000, 1, true), 0);
    e.step(&trade(150, 1));
    e.step(&snapshot(200, 440_000, 460_000));
    assert!(
        matches!(probe.0.borrow().last(),Some(ExecutionEvent::Fill(f)) if f.mid_at_fill_micros==Some(500_000))
    );
    e.step(&snapshot(300, 500_000, 450_000));
    assert_eq!(e.finish().portfolios[0].unrealized_pnl_micros, -50_000);
}
#[test]
fn lead_lag_uses_executable_fee_adjusted_depth_and_retracts_lost_fair() {
    let leader = |t, p: i64| {
        let mut s = snapshot(t, p - 10000, p + 10000);
        if let MarketEvent::BookSnapshot { market_id, .. } = &mut s {
            *market_id = "l".into()
        }
        s
    };
    for (fair, size, expected) in [
        (515_000, 4., 0),
        (530_000, 4., 0),
        (550_000, 6., 0),
        (550_000, 4., 1),
    ] {
        let mut e = engine(CrossExchangeLeadLagStrategy::new(
            "s".into(),
            "l".into(),
            "m".into(),
            10_000,
            size,
            false,
            10.,
        ));
        e.step(&snapshot(0, 490_000, 510_000));
        e.step(&leader(1, fair));
        assert_eq!(e.finish().reports[0].fill_count, expected);
    }
    let mut e = engine(CrossExchangeLeadLagStrategy::new(
        "s".into(),
        "l".into(),
        "m".into(),
        10_000,
        2.,
        true,
        10.,
    ));
    e.step(&snapshot(0, 490_000, 510_000));
    e.step(&leader(1, 550_000));
    let mut bad = leader(200, 550_000);
    if let MarketEvent::BookSnapshot { asks, .. } = &mut bad {
        asks.clear();
    }
    e.step(&bad);
    e.finish();
    assert!(e.simulator.resting_orders.is_empty());
}
#[test]
fn breakout_retries_partial_exit_on_volume_decay() {
    let mut e = engine(VolumeBreakoutBaseline::new(
        "s".into(),
        "m".into(),
        10_000,
        2.,
        8.,
        0,
        100_000,
    ));
    e.step(&snapshot(0, 490_000, 510_000));
    e.step(&trade(50, 1));
    let mut burst = trade(1000, 10);
    if let MarketEvent::Trade { price_micros, .. } = &mut burst {
        *price_micros = 510_000;
    }
    e.step(&burst);
    e.advance(1100);
    assert_eq!(e.runtimes[0].portfolio.position_qty_micros("m"), 5 * Q);
    let mut thin = snapshot(2000, 490_000, 510_000);
    if let MarketEvent::BookSnapshot { bids, .. } = &mut thin {
        bids[0].size_micros = 2 * Q;
    }
    e.step(&thin);
    e.advance(2100);
    assert_eq!(e.runtimes[0].portfolio.position_qty_micros("m"), 3 * Q);
    e.step(&snapshot(2200, 490_000, 510_000));
    let r = e.finish();
    assert_eq!(e.runtimes[0].portfolio.position_qty_micros("m"), 0);
    assert_eq!(r.reports[0].completed_episodes, 1);
}
#[test]
fn fifo_trade_conserves_volume_and_isolates_shared_ids() {
    let mut sim = setup().simulator;
    for (owner, id, p) in [
        ("s", "z", 501000),
        ("s", "a", 501000),
        ("s", "low", 500000),
        ("other", "z", 501000),
    ] {
        let mut cmd = submit(id, p, 3, true);
        if let OrderCommand::Submit {
            strategy_id,
            created_ts_ms,
            ..
        } = &mut cmd
        {
            *strategy_id = owner.into();
            *created_ts_ms = 0
        }
        sim.enqueue_command(cmd);
    }
    sim.flush_pending_up_to(100);
    let fills = sim.process_market_event(&trade(200, 4));
    let result: Vec<_> = fills
        .iter()
        .filter_map(|ev| {
            if let ExecutionEvent::Fill(f) = ev {
                Some((f.strategy_id.as_str(), f.order_id.as_str(), f.qty_micros))
            } else {
                None
            }
        })
        .collect();
    assert_eq!(
        result,
        [("s", "z", 3 * Q), ("s", "a", Q), ("other", "z", 3 * Q)]
    );
    sim.enqueue_command(OrderCommand::Cancel {
        strategy_id: "other".into(),
        order_id: "a".into(),
        market_id: "m".into(),
        created_ts_ms: 200,
    });
    sim.flush_pending_up_to(220);
    assert_eq!(
        sim.resting_orders[&("s".into(), "a".into())].remaining_qty_micros,
        2 * Q
    );
}
#[test]
fn ioc_consumption_is_private_and_reconciles_deltas() {
    let mut sim = setup().simulator;
    let walk = |sim: &mut ExecutionSimulator, owner: &str, t| {
        let mut cmd = submit("take", 510000, 4, false);
        if let OrderCommand::Submit {
            strategy_id,
            time_in_force,
            created_ts_ms,
            ..
        } = &mut cmd
        {
            *strategy_id = owner.into();
            *time_in_force = TimeInForce::Ioc;
            *created_ts_ms = t
        }
        sim.enqueue_command(cmd);
        sim.flush_pending_up_to(t + 100)
            .iter()
            .map(|ev| {
                if let ExecutionEvent::Fill(f) = ev {
                    f.qty_micros
                } else {
                    0
                }
            })
            .sum::<i64>()
    };
    assert_eq!(walk(&mut sim, "s", 0), 4 * Q);
    assert_eq!(walk(&mut sim, "s", 100), Q);
    assert_eq!(walk(&mut sim, "s", 200), 0);
    assert_eq!(walk(&mut sim, "other", 300), 4 * Q);
    sim.process_market_event(&MarketEvent::BookDelta {
        market_id: "m".into(),
        exchange: Exchange::PolymarketUs,
        exchange_ts_ms: 410,
        recv_ts_ms: 410,
        seq: 2,
        side: BookSide::Ask,
        price_micros: 510000,
        size_micros: 7 * Q,
    });
    assert_eq!(walk(&mut sim, "s", 420), 2 * Q);
}
#[test]
fn invalid_sequence_and_suspended_books_block_fills_until_recovery() {
    let mut e = setup();
    assert!(e.observed["m"].is_stale(-1, 100));
    e.submit_with_risk_checks(0, submit("a", 500000, 2, true), 0);
    e.advance(100);
    let delta = |seq| MarketEvent::BookDelta {
        market_id: "m".into(),
        exchange: Exchange::PolymarketUs,
        exchange_ts_ms: 110,
        recv_ts_ms: 110,
        seq,
        side: BookSide::Ask,
        price_micros: 510000,
        size_micros: 0,
    };
    e.step(&delta(1));
    assert!(e.observed["m"].best_ask().is_some());
    e.step(&delta(3));
    e.step(&delta(4));
    e.step(&trade(120, 4));
    assert!(!e.simulator.books["m"].valid);
    e.simulator.enqueue_command(OrderCommand::Submit {
        strategy_id: "other".into(),
        order_id: "t".into(),
        market_id: "m".into(),
        side: OrderSide::Sell,
        price_micros: 490000,
        qty_micros: Q,
        post_only: false,
        time_in_force: TimeInForce::Ioc,
        created_ts_ms: 120,
    });
    assert!(matches!(
        e.simulator.flush_pending_up_to(220).as_slice(),
        [ExecutionEvent::Rejected {
            reason: RejectReason::BookStale,
            ..
        }]
    ));
    e.step(&snapshot(230, 490000, 510000));
    for (t, status) in [(240, MarketStatus::Suspended), (260, MarketStatus::Open)] {
        e.step(&MarketEvent::MarketStatus {
            market_id: "m".into(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t,
            recv_ts_ms: t,
            status,
        });
        assert_eq!(e.runtimes[0].portfolio.position_qty_micros("m"), 0);
        e.step(&trade(t + 1, 3));
    }
    assert_eq!(e.runtimes[0].portfolio.position_qty_micros("m"), 2 * Q);
}

#[test]
fn executable_depth_and_horizon_marks_do_not_use_future_snapshots() {
    let mut e = engine(CrossExchangeLeadLagStrategy::new(
        "s".into(),
        "l".into(),
        "m".into(),
        10_000,
        4.,
        false,
        20.,
    ));
    e.step(&snapshot(0, 490_000, 510_000));
    let mut leader = snapshot(10, 540_000, 560_000);
    if let MarketEvent::BookSnapshot { market_id, .. } = &mut leader {
        *market_id = "l".into();
    }
    e.step(&leader);
    e.step(&trade(120, 2));
    assert!(e.simulator.next_due().is_none());
    e.step(&snapshot(1500, 690_000, 710_000));
    let r = e.finish();
    let mark = &r.reports[0].markouts[0];
    assert_eq!(mark.sample_count, 1);
    assert_eq!(mark.adverse_selection_usd_per_contract, 0.);
}
