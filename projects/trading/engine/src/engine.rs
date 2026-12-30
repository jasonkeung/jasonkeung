use crate::fees::{FeeScheduleConfig, FillFeeInput, compute_fill_fee};
use crate::portfolio::{OrderState, WorkingOrder};
use crate::types::{LiquidityRole, MarketStatus, PRICE_SCALE, RejectReason, SettlementOutcome};
use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::analytics::{StrategyAnalyticsReport, StrategyAnalyticsTracker};
use crate::orderbook::{DepthOverlay, L2OrderBook};
use crate::portfolio::{PortfolioSnapshot, VirtualPortfolio};
use crate::simulator::{ExecutionSimulator, SimulatorConfig};
use crate::types::{
    ExecutionEvent, MarketEvent, MarketEventSource, MarketMetadata, OrderCommand, OrderSide,
    PriceMicros, TimestampMs, to_qty_micros, to_usd_micros,
};

#[derive(Debug, Clone, Copy)]
pub struct RiskLimits {
    pub max_abs_position_contracts: f64,
    pub max_drawdown_pct: f64,
    pub max_book_age_ms: i64,
}

impl Default for RiskLimits {
    fn default() -> Self {
        Self {
            max_abs_position_contracts: 200.0,
            max_drawdown_pct: 20.0,
            max_book_age_ms: 10_000,
        }
    }
}

pub struct StrategyContext<'a> {
    pub now_ms: TimestampMs,
    pub strategy_id: &'a str,
    pub books: &'a HashMap<String, L2OrderBook>,
    pub markets: &'a HashMap<String, MarketMetadata>,
    pub portfolio: PortfolioSnapshot,
    pub fee_config: &'a FeeScheduleConfig,
    pub max_book_age_ms: i64,
    pub(crate) consumed: &'a DepthOverlay,
    pub positions: &'a VirtualPortfolio,
}

impl<'a> StrategyContext<'a> {
    pub fn position_qty_micros(&self, market_id: &str) -> i64 {
        self.positions.position_qty_micros(market_id)
    }

    pub fn working_orders_for_market<'b>(
        &'b self,
        market_id: &'b str,
    ) -> impl Iterator<Item = &'b WorkingOrder> {
        self.positions
            .working_orders()
            .filter(move |o| o.market_id == market_id)
    }
}

pub trait Strategy {
    fn diagnostics(&self) -> serde_json::Value {
        serde_json::Value::Null
    }
    fn checkpoint(&self) -> serde_json::Value {
        serde_json::Value::Null
    }
    fn restore(&mut self, _state: &serde_json::Value) {}
    fn training_samples(&self) -> u64 {
        0
    }
    fn id(&self) -> &str;
    fn on_market_event(
        &mut self,
        event: &MarketEvent,
        ctx: &StrategyContext<'_>,
    ) -> Vec<OrderCommand>;
    fn on_execution_event(&mut self, _event: &ExecutionEvent, _ctx: &StrategyContext<'_>) {}
}

pub struct StrategySlot {
    pub strategy: Box<dyn Strategy>,
    pub initial_capital_usd: f64,
    pub risk_limits: RiskLimits,
}

impl StrategySlot {
    pub fn new(strategy: Box<dyn Strategy>) -> Self {
        Self {
            strategy,
            initial_capital_usd: 1000.0,
            risk_limits: RiskLimits::default(),
        }
    }
}

struct StrategyRuntime {
    strategy: Box<dyn Strategy>,
    portfolio: VirtualPortfolio,
    analytics: StrategyAnalyticsTracker,
    risk_limits: RiskLimits,
    consumed: DepthOverlay,
    halted: bool,
    peak_equity_micros: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaySummary {
    pub processed_events: usize,
    pub reports: Vec<StrategyAnalyticsReport>,
    pub portfolios: Vec<PortfolioSnapshot>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DashboardSource {
    Historical,
    Paper,
    Synthetic,
}

pub struct ResearchEngine {
    pub simulator: ExecutionSimulator,
    runtimes: Vec<StrategyRuntime>,
    runtime_index: HashMap<String, usize>,
    observed: HashMap<String, L2OrderBook>,
    observable_marks: HashMap<String, Option<i64>>,
    receipts: BTreeMap<(i64, usize), MarketEvent>,
    current_mids: HashMap<String, Option<i64>>,
    last_valid_mid: HashMap<String, Option<PriceMicros>>,
    processed_events: usize,
    last_ts_ms: Option<TimestampMs>,
}

impl ResearchEngine {
    pub fn new(
        markets: Vec<MarketMetadata>,
        slots: Vec<StrategySlot>,
        simulator_config: SimulatorConfig,
    ) -> Self {
        let mut runtimes = Vec::with_capacity(slots.len());
        let mut runtime_index = HashMap::with_capacity(slots.len());
        let last_valid_mid: HashMap<String, Option<i64>> = markets
            .iter()
            .map(|m| (m.market_id.clone(), None))
            .collect();
        for (idx, slot) in slots.into_iter().enumerate() {
            let id = slot.strategy.id().to_string();
            assert!(
                !runtime_index.contains_key(&id),
                "duplicate strategy id: {id}"
            );
            let initial_micros = to_usd_micros(slot.initial_capital_usd);
            runtime_index.insert(id.clone(), idx);
            runtimes.push(StrategyRuntime {
                strategy: slot.strategy,
                portfolio: VirtualPortfolio::new(id.clone(), initial_micros),
                analytics: StrategyAnalyticsTracker::new(id, initial_micros),
                risk_limits: slot.risk_limits,
                consumed: Default::default(),
                halted: false,
                peak_equity_micros: initial_micros,
            });
        }
        Self {
            observed: markets
                .iter()
                .map(|m| {
                    (
                        m.market_id.clone(),
                        L2OrderBook::new(m.market_id.clone(), m.exchange),
                    )
                })
                .collect(),
            observable_marks: last_valid_mid.clone(),
            current_mids: last_valid_mid.clone(),
            receipts: Default::default(),
            simulator: ExecutionSimulator::new(markets, simulator_config),
            runtimes,
            runtime_index,
            last_valid_mid,
            processed_events: 0,
            last_ts_ms: None,
        }
    }

    pub fn run_source(&mut self, source: &mut impl MarketEventSource) -> ReplaySummary {
        while let Some(event) = source.next_event() {
            self.step(&event);
        }
        self.finish()
    }

    pub fn step(&mut self, event: &MarketEvent) {
        let ts = event.exchange_ts_ms();
        assert!(
            self.last_ts_ms.is_none_or(|last| ts >= last),
            "replay must be exchange-time ordered"
        );
        self.last_ts_ms = Some(ts);
        self.advance(ts);
        self.processed_events += 1;
        let id = event.market_id();
        // Resolve horizons strictly before this update against the prior book.
        for rt in &mut self.runtimes {
            rt.analytics
                .resolve_markouts(ts.saturating_sub(1), &self.current_mids);
        }
        let events = self.simulator.process_market_event(event);
        if let Some(book) = self.simulator.books.get(id) {
            let mid = book.mid_price_micros();
            *self.current_mids.get_mut(id).unwrap() = mid;
            if mid.is_some() {
                *self.last_valid_mid.get_mut(id).unwrap() = mid;
            }
        }
        self.handle_execution_events(&events, ts);
        if let MarketEvent::Settlement { outcome, .. } = event {
            let price = match outcome {
                SettlementOutcome::Yes => PRICE_SCALE,
                SettlementOutcome::No => 0,
                SettlementOutcome::Void5050 => PRICE_SCALE / 2,
            };
            for rt in &mut self.runtimes {
                rt.portfolio.apply_settlement(id, *outcome);
                rt.analytics.settlement(id, price);
            }
        }
        for idx in 0..self.runtimes.len() {
            self.runtimes[idx]
                .analytics
                .resolve_markouts(ts, &self.current_mids);
            self.risk(idx, ts);
        }
        let recv = event.recv_ts_ms().max(ts);
        if recv == ts {
            self.observe(event, ts)
        } else {
            self.receipts
                .insert((recv, self.processed_events), event.clone());
        }
    }
    fn advance(&mut self, limit: i64) -> Option<i64> {
        let mut latest = None;
        loop {
            let receipt = self.receipts.first_key_value().map(|(&(t, _), _)| t);
            let due = self.simulator.next_due();
            if let Some(t) = due
                && t <= limit
                && receipt.is_none_or(|r| t <= r)
            {
                latest = Some(t);
                let events = self.simulator.process_next();
                self.handle_execution_events(&events, t);
            } else if let Some(t) = receipt
                && t <= limit
            {
                latest = Some(t);
                let (_, event) = self.receipts.pop_first().unwrap();
                self.observe(&event, t);
            } else {
                break;
            }
        }
        latest
    }
    fn observe(&mut self, event: &MarketEvent, now: i64) {
        let id = event.market_id();
        let Some(book) = self.observed.get_mut(id) else {
            return;
        };
        let ts = event.exchange_ts_ms();
        match event {
            MarketEvent::BookSnapshot {
                bids, asks, seq, ..
            } => {
                if book.obsolete(*seq, ts) {
                    return;
                }
                book.apply_snapshot(bids, asks, ts, now, *seq);
                for rt in &mut self.runtimes {
                    rt.consumed.snapshot(id, ts);
                }
            }
            MarketEvent::BookDelta {
                side,
                price_micros,
                size_micros,
                seq,
                ..
            } => {
                if book.obsolete(Some(*seq), ts) {
                    return;
                }
                let (diff, _) = book.apply_delta(*side, *price_micros, *size_micros, ts, now, *seq);
                for rt in &mut self.runtimes {
                    rt.consumed.reconcile(id, diff, ts);
                }
            }
            MarketEvent::MarketStatus { status, .. } => book.status = *status,
            MarketEvent::Settlement { .. } => book.status = MarketStatus::Expired,
            MarketEvent::Trade { .. } => {}
        }
        if let Some(mid) = book.mid_price_micros() {
            *self.observable_marks.get_mut(id).unwrap() = Some(mid);
        }
        for idx in 0..self.runtimes.len() {
            if self.runtimes[idx].halted {
                continue;
            }
            let (strategy, ctx) = self.context(idx, now);
            let commands = strategy.on_market_event(event, &ctx);
            for cmd in commands {
                self.submit_with_risk_checks(idx, cmd, now);
            }
        }
    }
    fn context(
        &mut self,
        idx: usize,
        now_ms: i64,
    ) -> (&mut Box<dyn Strategy>, StrategyContext<'_>) {
        let rt = &mut self.runtimes[idx];
        (
            &mut rt.strategy,
            StrategyContext {
                now_ms,
                strategy_id: &rt.portfolio.strategy_id,
                books: &self.observed,
                markets: &self.simulator.markets,
                portfolio: rt.portfolio.snapshot(&self.observable_marks),
                consumed: &rt.consumed,
                positions: &rt.portfolio,
                fee_config: &self.simulator.config.fee_config,
                max_book_age_ms: rt.risk_limits.max_book_age_ms,
            },
        )
    }
    fn risk(&mut self, idx: usize, ts: i64) {
        let rt = &mut self.runtimes[idx];
        let equity = rt.portfolio.snapshot(&self.last_valid_mid).equity_micros;
        rt.analytics.record_equity_point(ts, equity);
        rt.peak_equity_micros = rt.peak_equity_micros.max(equity);
        if !rt.halted
            && rt.peak_equity_micros > 0
            && (rt.peak_equity_micros - equity) as f64 * 100.0
                >= rt.risk_limits.max_drawdown_pct * rt.peak_equity_micros as f64
        {
            rt.halted = true;
            let events = self.simulator.halt(&rt.portfolio.strategy_id, ts);
            self.handle_execution_events(&events, ts);
        }
    }
    pub fn finish(&mut self) -> ReplaySummary {
        if let Some(ts) = self.advance(i64::MAX) {
            for idx in 0..self.runtimes.len() {
                self.runtimes[idx]
                    .analytics
                    .resolve_markouts(ts, &self.current_mids);
                self.risk(idx, ts);
            }
        }
        self.snapshot()
    }

    pub fn snapshot(&self) -> ReplaySummary {
        let mut reports = Vec::with_capacity(self.runtimes.len());
        let mut portfolios = Vec::with_capacity(self.runtimes.len());
        for rt in &self.runtimes {
            let snap = rt.portfolio.snapshot(&self.last_valid_mid);
            reports.push(rt.analytics.build_report(
                snap.equity_micros,
                snap.fees_paid_micros,
                snap.rebates_earned_micros,
            ));
            portfolios.push(snap);
        }
        ReplaySummary {
            processed_events: self.processed_events,
            reports,
            portfolios,
        }
    }

    pub fn checkpoints(&self) -> serde_json::Value {
        serde_json::Value::Object(
            self.runtimes
                .iter()
                .map(|r| (r.strategy.id().to_owned(), r.strategy.checkpoint()))
                .collect(),
        )
    }

    pub fn restore(&mut self, state: &serde_json::Value) {
        for r in &mut self.runtimes {
            r.strategy.restore(&state[r.strategy.id()]);
        }
    }

    pub fn dashboard(&self, source: DashboardSource) -> serde_json::Value {
        let strategies: Vec<_> = self
            .snapshot()
            .reports
            .iter()
            .zip(&self.runtimes)
            .map(|(r, runtime)| {
                let mut row = serde_json::json!({
                    "strategy_id": r.strategy_id,
                    "halted": runtime.halted,
                    "training_samples": runtime.strategy.training_samples(),
                    "final_equity_usd": r.final_equity_usd,
                    "net_pnl_usd": r.net_pnl_usd,
                    "return_on_capital_pct": r.return_on_capital_pct,
                    "max_drawdown_pct": r.max_drawdown_pct,
                    "fees_paid_usd": r.fees_paid_usd,
                    "rebates_earned_usd": r.rebates_earned_usd,
                    "fill_count": r.fill_count,
                    "fill_rate": r.fill_rate,
                    "total_submitted_orders": r.total_submitted_orders,
                    "win_rate": r.win_rate,
                    "completed_episodes": r.completed_episodes,
                });
                if matches!(source, DashboardSource::Paper) {
                    let mut d = runtime.strategy.diagnostics();
                    if d.is_object() {
                        let orders = self.simulator.resting_orders_for_strategy(&r.strategy_id);
                        d["resting"] = orders.len().into();
                        d["front"] = orders
                            .iter()
                            .filter(|o| o.queue_ahead_micros == 0)
                            .count()
                            .into();
                        d["ahead"] = serde_json::json!(
                            orders
                                .iter()
                                .map(|o| o.queue_ahead_micros as f64 / 1e6)
                                .sum::<f64>()
                        );
                        d["eligible"] = self
                            .simulator
                            .eligible_prints
                            .get(&r.strategy_id)
                            .copied()
                            .unwrap_or_default()
                            .into();
                        row["diagnostics"] = d;
                    }
                }
                if matches!(source, DashboardSource::Historical) {
                    row["extra_cost_pnl_usd"] = serde_json::json!(
                        r.net_pnl_usd
                            - r.rebates_earned_usd
                            - 0.01 * (r.maker_volume_usd + r.taker_volume_usd)
                    );
                }
                row
            })
            .collect();
        serde_json::json!({"source": source, "as_of_ms": self.last_ts_ms, "strategies": strategies})
    }

    fn submit_with_risk_checks(&mut self, idx: usize, mut command: OrderCommand, now: i64) {
        let rt = &mut self.runtimes[idx];
        let pf = &mut rt.portfolio;
        let (id, owner, market, created) = match &mut command {
            OrderCommand::Submit {
                order_id,
                strategy_id,
                market_id,
                created_ts_ms,
                ..
            }
            | OrderCommand::Replace {
                order_id,
                strategy_id,
                market_id,
                created_ts_ms,
                ..
            }
            | OrderCommand::Cancel {
                order_id,
                strategy_id,
                market_id,
                created_ts_ms,
            } => (
                order_id.clone(),
                strategy_id.clone(),
                market_id.clone(),
                created_ts_ms,
            ),
        };
        if owner != pf.strategy_id || rt.halted {
            return;
        }
        *created = now;
        let existing = pf.working.get_mut(&id).filter(|o| o.market_id == market);
        let (mut order, p, q, replace) = match &command {
            OrderCommand::Cancel { .. } => {
                if let Some(o) = existing
                    && matches!(o.state, OrderState::Live | OrderState::PendingSubmit)
                {
                    if o.state == OrderState::PendingSubmit {
                        self.simulator.cancel_after_submit(&owner, &id, now);
                    } else {
                        self.simulator.enqueue_command(command);
                    }
                    o.state = OrderState::PendingCancel;
                }
                return;
            }
            OrderCommand::Submit {
                side,
                price_micros,
                qty_micros,
                post_only,
                ..
            } => {
                if pf.working.contains_key(&id) {
                    return;
                }
                (
                    WorkingOrder {
                        order_id: id.clone(),
                        market_id: market.clone(),
                        side: *side,
                        price_micros: *price_micros,
                        remaining_qty_micros: *qty_micros,
                        post_only: *post_only,
                        state: OrderState::PendingSubmit,
                        fee: 0,
                        replacement: None,
                    },
                    *price_micros,
                    *qty_micros,
                    false,
                )
            }
            OrderCommand::Replace {
                new_price_micros,
                new_qty_micros,
                ..
            } => {
                let Some(o) = existing.filter(|o| o.state == OrderState::Live) else {
                    let (strategy, ctx) = self.context(idx, now);
                    strategy.on_execution_event(
                        &ExecutionEvent::ReplaceRejected {
                            order_id: id,
                            strategy_id: owner,
                            market_id: market,
                            ts_ms: now,
                            reason: RejectReason::UnknownOrder,
                        },
                        &ctx,
                    );
                    return;
                };
                (o.clone(), *new_price_micros, *new_qty_micros, true)
            }
        };
        let Some(book) = self.observed.get(&market) else {
            return;
        };
        let meta = &self.simulator.markets[&market];
        let side = order.side;
        let direction = if side == OrderSide::Buy { 1i128 } else { -1 };
        let outstanding: i128 = pf
            .working_orders()
            .filter(|o| o.order_id != id && o.market_id == market && o.side == side)
            .map(|o| i128::from(o.exposure()))
            .sum();
        let projected =
            i128::from(pf.position_qty_micros(&market)) * direction + outstanding + i128::from(q);
        let reason = if !book.tradable() || book.is_stale(now, rt.risk_limits.max_book_age_ms) {
            Some(RejectReason::BookStale)
        } else if !(1..PRICE_SCALE).contains(&p) {
            Some(RejectReason::InvalidPrice)
        } else if p % meta.tick_size_micros != 0 {
            Some(RejectReason::InvalidTick)
        } else if q <= 0 || q < meta.min_order_size_micros {
            Some(RejectReason::BelowMinSize)
        } else if projected > i128::from(to_qty_micros(rt.risk_limits.max_abs_position_contracts)) {
            Some(RejectReason::RiskLimitBreached)
        } else {
            let fee = fee_budget(meta, side, p, q, now, &self.simulator.config.fee_config);
            if replace {
                order.state = OrderState::PendingReplace;
                order.replacement = Some((p, q, fee));
            } else {
                order.fee = fee;
            }
            (!pf.reserve(order)).then_some(RejectReason::InsufficientCollateral)
        };
        if let Some(reason) = reason {
            let ev = if replace {
                ExecutionEvent::ReplaceRejected {
                    order_id: id,
                    strategy_id: owner,
                    market_id: market,
                    ts_ms: now,
                    reason,
                }
            } else {
                ExecutionEvent::Rejected {
                    order_id: id,
                    strategy_id: owner,
                    market_id: market,
                    ts_ms: now,
                    reason,
                }
            };
            let (strategy, ctx) = self.context(idx, now);
            strategy.on_execution_event(&ev, &ctx);
            return;
        }
        if !replace {
            rt.analytics.record_order_submitted(&id, q);
        }
        self.simulator.enqueue_command(command);
    }
    fn handle_execution_events(&mut self, events: &[ExecutionEvent], now: i64) {
        for ev in events {
            let Some(&idx) = self.runtime_index.get(ev.strategy_id()) else {
                continue;
            };
            let rt = &mut self.runtimes[idx];
            let pf = &mut rt.portfolio;
            let mut stale_replace = None;
            match ev {
                ExecutionEvent::Fill(f) => {
                    if let Some(o) = pf.working.get(&f.order_id)
                        && o.state == OrderState::PendingReplace
                    {
                        self.simulator
                            .invalidate_amendments(&f.strategy_id, &f.order_id);
                        stale_replace = Some(ExecutionEvent::ReplaceRejected {
                            order_id: f.order_id.clone(),
                            market_id: f.market_id.clone(),
                            strategy_id: f.strategy_id.clone(),
                            ts_ms: now,
                            reason: RejectReason::OrderChanged,
                        });
                    } else if pf.working.get(&f.order_id).is_some_and(|o| {
                        o.state == OrderState::PendingCancel
                            && o.remaining_qty_micros <= f.qty_micros
                    }) {
                        self.simulator
                            .invalidate_amendments(&f.strategy_id, &f.order_id);
                    }
                    if f.role == LiquidityRole::Taker {
                        let side = if f.side == OrderSide::Buy {
                            crate::types::BookSide::Ask
                        } else {
                            crate::types::BookSide::Bid
                        };
                        rt.consumed.consume(
                            &f.market_id,
                            side,
                            f.price_micros,
                            f.qty_micros,
                            f.fill_ts_ms,
                        );
                    }
                    pf.apply_fill(f);
                    rt.analytics.record_fill(f);
                    if let Some(o) = pf.working.get_mut(&f.order_id) {
                        o.fee = fee_budget(
                            &self.simulator.markets[&o.market_id],
                            o.side,
                            o.price_micros,
                            o.remaining_qty_micros,
                            now,
                            &self.simulator.config.fee_config,
                        );
                        pf.refresh_locks();
                    }
                }
                ExecutionEvent::Rejected { order_id, .. }
                | ExecutionEvent::Canceled { order_id, .. } => {
                    if pf.working.get(order_id).is_some_and(|o| {
                        matches!(
                            o.state,
                            OrderState::PendingCancel | OrderState::PendingReplace
                        )
                    }) {
                        self.simulator
                            .invalidate_amendments(ev.strategy_id(), order_id);
                    }
                    pf.release_order_lock(order_id);
                    rt.analytics.terminal(order_id);
                }
                ExecutionEvent::Accepted { order_id, .. } => {
                    if let Some(o) = pf.working.get_mut(order_id)
                        && o.state == OrderState::PendingSubmit
                    {
                        o.state = OrderState::Live;
                    }
                }
                ExecutionEvent::Replaced { order_id, .. }
                | ExecutionEvent::ReplaceRejected { order_id, .. } => {
                    if let Some(o) = pf.working.get_mut(order_id)
                        && let Some((p, q, fee)) = o.replacement.take()
                    {
                        if matches!(ev, ExecutionEvent::Replaced { .. }) {
                            o.price_micros = p;
                            o.remaining_qty_micros = q;
                            o.fee = fee;
                            rt.analytics.replace_order(order_id, q);
                        }
                        o.state = OrderState::Live;
                        pf.refresh_locks();
                    }
                }
            }
            let (strategy, ctx) = self.context(idx, now);
            strategy.on_execution_event(ev, &ctx);
            if let Some(rejection) = stale_replace {
                self.handle_execution_events(&[rejection], now);
            }
            if matches!(ev, ExecutionEvent::Fill(_)) {
                self.risk(idx, now);
            }
        }
    }
}
fn fee_budget(
    market: &MarketMetadata,
    side: OrderSide,
    price_micros: i64,
    qty_micros: i64,
    ts_ms: i64,
    config: &FeeScheduleConfig,
) -> i64 {
    compute_fill_fee(
        &FillFeeInput {
            market,
            side,
            role: LiquidityRole::Taker,
            price_micros,
            qty_micros,
            ts_ms,
            config,
        },
        &mut Default::default(),
    )
    .gross_fee_micros
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::{VecEventSource, synthetic_cross_exchange_events};
    use crate::strategies::{CrossExchangeLeadLagStrategy, InventoryAwareMarketMaker};
    use crate::types::{Exchange, PolymarketIntlCategory, to_price_micros};

    #[test]
    fn replays_deterministically_across_24_concurrent_strategies_and_tracks_markouts() {
        let leader = "kalshi:KXTEST".to_string();
        let follower = "polymarket_us:test".to_string();
        let markets = vec![
            MarketMetadata {
                market_id: leader.clone(),
                exchange: Exchange::Kalshi,
                symbol: "KXTEST".to_string(),
                event_group_id: "grp".to_string(),
                category: PolymarketIntlCategory::Economics,
                tick_size_micros: to_price_micros(0.01),
                min_order_size_micros: to_qty_micros(1.0),
                is_combo: false,
                kalshi_fee_multiplier: 1.0,
                kalshi_maker_fee_series: false,
            },
            MarketMetadata {
                market_id: follower.clone(),
                exchange: Exchange::PolymarketUs,
                symbol: "test".to_string(),
                event_group_id: "grp".to_string(),
                category: PolymarketIntlCategory::Economics,
                tick_size_micros: to_price_micros(0.001),
                min_order_size_micros: to_qty_micros(1.0),
                is_combo: false,
                kalshi_fee_multiplier: 1.0,
                kalshi_maker_fee_series: false,
            },
        ];

        let events = synthetic_cross_exchange_events(&leader, &follower, 80);

        let build_slots = || {
            let mut slots = Vec::new();
            for k in 0..12 {
                slots.push(StrategySlot::new(Box::new(
                    CrossExchangeLeadLagStrategy::new(
                        format!("ll-{k}"),
                        leader.clone(),
                        follower.clone(),
                        5_000 + k * 2_000,
                        10.0,
                        k % 2 == 0,
                        50.0,
                    ),
                )));
                slots.push(StrategySlot::new(Box::new(InventoryAwareMarketMaker::new(
                    format!("mm-{k}"),
                    follower.clone(),
                    8_000 + k * 1_000,
                    150.0,
                    10.0,
                    50.0,
                    5_000,
                ))));
            }
            slots
        };

        let mut e1 =
            ResearchEngine::new(markets.clone(), build_slots(), SimulatorConfig::default());
        let mut e2 = ResearchEngine::new(markets, build_slots(), SimulatorConfig::default());
        let r1 = e1.run_source(&mut VecEventSource::new(events.clone()));
        let r2 = e2.run_source(&mut VecEventSource::new(events));

        assert_eq!(r1.reports.len(), 24);
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap()
        );
        assert!(r1.reports.iter().any(|r| r.fill_count > 0));
        let ll0 = r1.reports.iter().find(|r| r.strategy_id == "ll-0").unwrap();
        let m5s = ll0.markouts.iter().find(|m| m.horizon_ms == 5_000).unwrap();
        assert!(m5s.sample_count > 0);
    }
}

#[cfg(test)]
mod regression;
