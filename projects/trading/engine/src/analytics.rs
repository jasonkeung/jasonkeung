use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::types::{
    LiquidityRole, OrderSide, PRICE_SCALE, PriceMicros, QTY_SCALE, SimulatedFill, TimestampMs,
    USD_SCALE, UsdMicros,
};

pub const MARKOUT_HORIZONS_MS: [i64; 6] = [1_000, 5_000, 30_000, 60_000, 300_000, 900_000];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarkoutStats {
    pub horizon_ms: i64,
    pub sample_count: usize,
    pub filled_qty_contracts: f64,
    pub missing_mark_count: usize,
    pub spread_capture_usd_per_contract: f64,
    pub adverse_selection_usd_per_contract: f64,
    pub net_cost_usd_per_contract: f64,
    pub gross_markout_usd_per_contract: f64,
    pub net_markout_usd_per_contract: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrategyAnalyticsReport {
    pub strategy_id: String,
    pub initial_capital_usd: f64,
    pub final_equity_usd: f64,
    pub net_pnl_usd: f64,
    pub gross_pnl_usd: f64,
    pub fees_paid_usd: f64,
    pub rebates_earned_usd: f64,
    pub return_on_capital_pct: f64,
    pub max_drawdown_pct: f64,
    pub return_interval_ms: i64,
    pub return_count: u64,
    pub sharpe_per_period: Option<f64>,
    pub sharpe_annualized: Option<f64>,
    pub sortino_annualized: Option<f64>,
    pub completed_episodes: usize,
    pub win_rate: Option<f64>,
    pub profit_factor: Option<f64>,
    pub expectancy_usd: Option<f64>,
    pub total_submitted_orders: usize,
    pub filled_orders: usize,
    pub partial_fill_orders: usize,
    pub fill_rate: f64,
    pub partial_fill_rate: f64,
    pub maker_volume_usd: f64,
    pub taker_volume_usd: f64,
    pub fill_count: usize,
    pub markouts: Vec<MarkoutStats>,
}

#[derive(Default, Clone, Copy)]
struct Moments {
    n: u64,
    mean: f64,
    m2: f64,
    down: f64,
}
impl Moments {
    fn add(&mut self, previous: i64, current: i64) {
        if previous <= 0 {
            return;
        }
        let r = (current - previous) as f64 / previous as f64;
        self.n += 1;
        let delta = r - self.mean;
        self.mean += delta / self.n as f64;
        self.m2 += delta * (r - self.mean);
        self.down += r.min(0.0).powi(2);
    }
}
#[derive(Default)]
struct MarkTotals {
    samples: usize,
    missing: usize,
    qty: f64,
    spread: f64,
    adverse: f64,
    cost: f64,
}
#[derive(Default)]
struct Episodes {
    open: HashMap<String, (i64, f64)>,
    completed: usize,
    wins: usize,
    profits: f64,
    losses: f64,
}
impl Episodes {
    fn trade(&mut self, id: &str, delta: i64, price: i64, cost: i64) {
        let (position, pnl) = self.open.entry(id.into()).or_default();
        let closing = if position.signum() == -delta.signum() {
            position.abs().min(delta.abs())
        } else {
            0
        };
        let signed_close = closing * delta.signum();
        let close_cost = cost as f64 * closing as f64 / delta.abs() as f64;
        *pnl -= signed_close as f64 * price as f64 / 1e12 + close_cost / 1e6;
        *position += signed_close;
        if closing > 0 && *position == 0 {
            self.completed += 1;
            self.wins += usize::from(*pnl > 0.0);
            self.profits += pnl.max(0.0);
            self.losses += (-*pnl).max(0.0);
            *pnl = 0.0;
        }
        *position += delta - signed_close;
        *pnl -=
            (delta - signed_close) as f64 * price as f64 / 1e12 + (cost as f64 - close_cost) / 1e6;
    }
}
struct PendingMarkout {
    qty: f64,
    cost: f64,
    market_id: String,
    side: OrderSide,
    fill_price_micros: PriceMicros,
    mid_at_fill_micros: Option<PriceMicros>,
    target_ts_ms: TimestampMs,
}

pub struct StrategyAnalyticsTracker {
    pub strategy_id: String,
    initial_capital_micros: UsdMicros,
    active: HashMap<String, (i64, i64)>,
    submitted: usize,
    filled: usize,
    partial: usize,
    episodes: Episodes,
    maker_volume_usd: f64,
    taker_volume_usd: f64,
    fill_count: usize,
    peak_equity_micros: UsdMicros,
    max_drawdown_frac: f64,
    moments: Moments,
    interval: i64,
    next_boundary: Option<i64>,
    last_ts: i64,
    previous: i64,
    latest: i64,
    pending_markouts: [VecDeque<PendingMarkout>; 6],
    totals: [MarkTotals; 6],
}

impl StrategyAnalyticsTracker {
    pub fn new(strategy_id: String, initial_capital_micros: UsdMicros) -> Self {
        Self::with_return_interval(strategy_id, initial_capital_micros, 60_000)
    }
    pub fn with_return_interval(
        strategy_id: String,
        initial_capital_micros: i64,
        interval: i64,
    ) -> Self {
        assert!(interval > 0);
        Self {
            strategy_id,
            initial_capital_micros,
            active: Default::default(),
            submitted: 0,
            filled: 0,
            partial: 0,
            episodes: Default::default(),
            maker_volume_usd: 0.0,
            taker_volume_usd: 0.0,
            fill_count: 0,
            peak_equity_micros: initial_capital_micros,
            max_drawdown_frac: 0.0,
            moments: Default::default(),
            interval,
            next_boundary: None,
            last_ts: 0,
            previous: initial_capital_micros,
            latest: initial_capital_micros,
            pending_markouts: Default::default(),
            totals: Default::default(),
        }
    }
    pub fn record_order_submitted(&mut self, id: &str, qty: i64) {
        self.submitted += 1;
        self.active.insert(id.into(), (qty, 0));
    }
    pub fn replace_order(&mut self, id: &str, qty: i64) {
        if let Some((total, filled)) = self.active.get_mut(id) {
            *total = *filled + qty;
        }
    }
    pub fn terminal(&mut self, id: &str) {
        self.active.remove(id);
    }
    pub fn settlement(&mut self, id: &str, price: i64) {
        if let Some(&(q, _)) = self.episodes.open.get(id)
            && q != 0
        {
            self.episodes.trade(id, -q, price, 0)
        }
    }
    pub fn record_fill(&mut self, fill: &SimulatedFill) {
        self.fill_count += 1;
        if let Some((qty, filled)) = self.active.get_mut(&fill.order_id) {
            if *filled == 0 {
                self.filled += 1;
                self.partial += 1;
            }
            *filled += fill.qty_micros;
            if *filled >= *qty {
                self.partial -= 1;
                self.active.remove(&fill.order_id);
            }
        }
        let cost = fill.fee_micros - fill.rebate_micros;
        self.episodes.trade(
            &fill.market_id,
            if fill.side == OrderSide::Buy {
                fill.qty_micros
            } else {
                -fill.qty_micros
            },
            fill.price_micros,
            cost,
        );
        let contracts = fill.qty_micros as f64 / QTY_SCALE as f64;
        let price = fill.price_micros as f64 / PRICE_SCALE as f64;
        let premium = contracts
            * match fill.side {
                OrderSide::Buy => price,
                OrderSide::Sell => 1.0 - price,
            };
        match fill.role {
            LiquidityRole::Maker => self.maker_volume_usd += premium,
            LiquidityRole::Taker => self.taker_volume_usd += premium,
        }

        for (horizon_idx, &horizon_ms) in MARKOUT_HORIZONS_MS.iter().enumerate() {
            self.pending_markouts[horizon_idx].push_back(PendingMarkout {
                qty: contracts,
                cost: cost as f64 / 1e6,
                market_id: fill.market_id.clone(),
                side: fill.side,
                fill_price_micros: fill.price_micros,
                mid_at_fill_micros: fill.mid_at_fill_micros,
                target_ts_ms: fill.fill_ts_ms + horizon_ms,
            });
        }
    }

    pub fn record_equity_point(&mut self, ts: i64, equity_micros: i64) {
        let next = self
            .next_boundary
            .get_or_insert_with(|| ts.saturating_add(self.interval));
        while *next < ts {
            self.moments.add(self.previous, self.latest);
            self.previous = self.latest;
            *next = next.saturating_add(self.interval);
        }
        self.last_ts = ts;
        self.latest = equity_micros;
        if equity_micros > self.peak_equity_micros {
            self.peak_equity_micros = equity_micros;
        }
        if self.peak_equity_micros > 0 {
            let dd =
                (self.peak_equity_micros - equity_micros) as f64 / self.peak_equity_micros as f64;
            if dd > self.max_drawdown_frac {
                self.max_drawdown_frac = dd;
            }
        }
    }

    pub fn resolve_markouts(
        &mut self,
        ts_ms: TimestampMs,
        mids: &HashMap<String, Option<PriceMicros>>,
    ) {
        for horizon_idx in 0..MARKOUT_HORIZONS_MS.len() {
            while let Some(front) = self.pending_markouts[horizon_idx].front() {
                if ts_ms < front.target_ts_ms {
                    break;
                }
                let item = self.pending_markouts[horizon_idx]
                    .pop_front()
                    .expect("front checked");
                let t = &mut self.totals[horizon_idx];
                let (Some(future), Some(mid)) = (
                    mids.get(&item.market_id).copied().flatten(),
                    item.mid_at_fill_micros,
                ) else {
                    t.missing += 1;
                    continue;
                };
                let weight = if item.side == OrderSide::Buy {
                    item.qty
                } else {
                    -item.qty
                } / 1e6;
                t.samples += 1;
                t.qty += item.qty;
                t.cost += item.cost;
                t.spread += weight * (mid - item.fill_price_micros) as f64;
                t.adverse += weight * (mid - future) as f64;
            }
        }
    }
    pub fn build_report(
        &self,
        final_equity_micros: UsdMicros,
        fees_paid_micros: UsdMicros,
        rebates_earned_micros: UsdMicros,
    ) -> StrategyAnalyticsReport {
        let initial_capital_usd = self.initial_capital_micros as f64 / USD_SCALE as f64;
        let final_equity_usd = final_equity_micros as f64 / USD_SCALE as f64;
        let fees_paid_usd = fees_paid_micros as f64 / USD_SCALE as f64;
        let rebates_earned_usd = rebates_earned_micros as f64 / USD_SCALE as f64;
        let net_pnl_usd = final_equity_usd - initial_capital_usd;
        let gross_pnl_usd = net_pnl_usd + fees_paid_usd - rebates_earned_usd;
        let return_on_capital_pct = if initial_capital_usd > 0.0 {
            (net_pnl_usd / initial_capital_usd) * 100.0
        } else {
            0.0
        };

        let (filled_orders, partial_fill_orders, total_submitted_orders) =
            (self.filled, self.partial, self.submitted);
        let fill_rate = if total_submitted_orders > 0 {
            filled_orders as f64 / total_submitted_orders as f64
        } else {
            0.0
        };
        let partial_fill_rate = if total_submitted_orders > 0 {
            partial_fill_orders as f64 / total_submitted_orders as f64
        } else {
            0.0
        };

        let mut m = self.moments;
        if self.next_boundary == Some(self.last_ts) {
            m.add(self.previous, self.latest);
        }
        let scale = (31_536_000_000.0 / self.interval as f64).sqrt();
        let enough = m.n >= 2 && m.m2 > 0.0;
        let sharpe_per_period = enough.then(|| m.mean / (m.m2 / (m.n - 1) as f64).sqrt());
        let sortino_annualized =
            (enough && m.down > 0.0).then(|| scale * m.mean / (m.down / m.n as f64).sqrt());
        let ep = &self.episodes;
        let markouts = self
            .totals
            .iter()
            .enumerate()
            .map(|(i, t)| {
                let divisor = if t.qty > 0.0 { t.qty } else { 1.0 };
                let spread = t.spread / divisor;
                let adverse = t.adverse / divisor;
                let cost = t.cost / divisor;
                MarkoutStats {
                    horizon_ms: MARKOUT_HORIZONS_MS[i],
                    sample_count: t.samples,
                    missing_mark_count: t.missing + self.pending_markouts[i].len(),
                    filled_qty_contracts: t.qty,
                    spread_capture_usd_per_contract: spread,
                    adverse_selection_usd_per_contract: adverse,
                    net_cost_usd_per_contract: cost,
                    gross_markout_usd_per_contract: spread - adverse,
                    net_markout_usd_per_contract: spread - adverse - cost,
                }
            })
            .collect();
        StrategyAnalyticsReport {
            strategy_id: self.strategy_id.clone(),
            initial_capital_usd,
            final_equity_usd,
            net_pnl_usd,
            gross_pnl_usd,
            fees_paid_usd,
            rebates_earned_usd,
            return_on_capital_pct,
            max_drawdown_pct: self.max_drawdown_frac * 100.0,
            return_interval_ms: self.interval,
            return_count: m.n,
            sharpe_per_period,
            sharpe_annualized: sharpe_per_period.map(|v| v * scale),
            sortino_annualized,
            completed_episodes: ep.completed,
            win_rate: (ep.completed > 0).then(|| ep.wins as f64 / ep.completed as f64),
            profit_factor: (ep.losses > 0.0).then(|| ep.profits / ep.losses),
            expectancy_usd: (ep.completed > 0)
                .then(|| (ep.profits - ep.losses) / ep.completed as f64),
            total_submitted_orders,
            filled_orders,
            partial_fill_orders,
            fill_rate,
            partial_fill_rate,
            maker_volume_usd: self.maker_volume_usd,
            taker_volume_usd: self.taker_volume_usd,
            fill_count: self.fill_count,
            markouts,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Exchange;
    #[test]
    fn bucket_ratios_include_flat_periods_and_full_downside_denominator() {
        let mut a = StrategyAnalyticsTracker::new("s".into(), 100);
        a.record_equity_point(0, 100);
        a.record_equity_point(10, 110);
        assert!(a.build_report(110, 0, 0).sharpe_per_period.is_none());
        a.record_equity_point(60000, 120);
        a.record_equity_point(180000, 108);
        let r = a.build_report(108, 0, 0);
        assert_eq!(r.return_count, 3);
        let mean = 0.1 / 3.;
        let variance = ((0.2_f64 - mean).powi(2) + mean * mean + (-0.1 - mean).powi(2)) / 2.;
        let scale = 525600_f64.sqrt();
        assert!((r.sharpe_per_period.unwrap() - mean / variance.sqrt()).abs() < 1e-12);
        assert!((r.sharpe_annualized.unwrap() - scale * mean / variance.sqrt()).abs() < 1e-10);
        assert!(
            (r.sortino_annualized.unwrap() - scale * mean / (0.01_f64 / 3.).sqrt()).abs() < 1e-10
        );
        let mut flat = StrategyAnalyticsTracker::new("s".into(), 100);
        flat.record_equity_point(0, 100);
        flat.record_equity_point(120000, 100);
        let r = flat.build_report(100, 0, 0);
        assert_eq!((r.sharpe_annualized, r.sortino_annualized), (None, None));
    }
    #[test]
    fn weighted_net_markouts_missing_marks_and_episode_costs() {
        let mut a = StrategyAnalyticsTracker::new("s".into(), 100_000_000);
        let mut fill = SimulatedFill {
            market_id: "m".into(),
            strategy_id: "s".into(),
            order_id: "a".into(),
            exchange: Exchange::PolymarketUs,
            side: OrderSide::Buy,
            role: LiquidityRole::Maker,
            price_micros: 490000,
            qty_micros: 1_000_000,
            fee_micros: 10000,
            rebate_micros: 0,
            mid_at_fill_micros: Some(500000),
            fill_ts_ms: 0,
        };
        a.record_fill(&fill);
        fill.qty_micros = 3_000_000;
        fill.price_micros = 470000;
        a.record_fill(&fill);
        a.resolve_markouts(1000, &HashMap::from([("m".into(), Some(480000))]));
        a.resolve_markouts(5000, &HashMap::new());
        fill.side = OrderSide::Sell;
        fill.qty_micros = 4_000_000;
        fill.price_micros = 510000;
        fill.fill_ts_ms = 6000;
        a.record_fill(&fill);
        let r = a.build_report(100110000, 30000, 0);
        let m = &r.markouts[0];
        assert_eq!((m.sample_count, m.filled_qty_contracts), (2, 4.));
        assert_eq!(
            m.net_markout_usd_per_contract,
            m.spread_capture_usd_per_contract
                - m.adverse_selection_usd_per_contract
                - m.net_cost_usd_per_contract
        );
        assert!((m.spread_capture_usd_per_contract - 0.025).abs() < 1e-12);
        assert!(m.net_markout_usd_per_contract.abs() < 1e-12);
        assert_eq!(r.markouts[1].missing_mark_count, 3);
        assert_eq!((r.completed_episodes, r.win_rate), (1, Some(1.)));
        assert!((r.expectancy_usd.unwrap() - 0.11).abs() < 1e-12);
    }
}
