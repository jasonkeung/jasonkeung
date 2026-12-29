use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::types::{
    OrderSide, PRICE_SCALE, PriceMicros, QTY_SCALE, SettlementOutcome, SimulatedFill, UsdMicros,
};

#[derive(Debug, Clone, Default)]
pub struct MarketPosition {
    pub signed_qty_micros: i64,
    pub avg_entry_price_micros: PriceMicros,
    pub realized_pnl_micros: UsdMicros,
    pub fees_paid_micros: UsdMicros,
    pub rebates_earned_micros: UsdMicros,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortfolioSnapshot {
    pub strategy_id: String,
    pub initial_capital_micros: UsdMicros,
    pub cash_micros: UsdMicros,
    pub locked_collateral_micros: UsdMicros,
    pub realized_pnl_micros: UsdMicros,
    pub unrealized_pnl_micros: UsdMicros,
    pub fees_paid_micros: UsdMicros,
    pub rebates_earned_micros: UsdMicros,
    pub equity_micros: UsdMicros,
}

fn mul_contract_price(qty_micros: i64, price_micros: i64) -> i64 {
    let prod = qty_micros as i128 * price_micros as i128;
    let scale = QTY_SCALE as i128;
    let half = scale / 2;
    let rounded = if prod >= 0 {
        (prod + half) / scale
    } else {
        (prod - half) / scale
    };
    rounded as i64
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrderState {
    PendingSubmit,
    Live,
    PendingCancel,
    PendingReplace,
    Terminal,
}
#[derive(Clone, Debug)]
pub struct WorkingOrder {
    pub order_id: String,
    pub market_id: String,
    pub side: OrderSide,
    pub price_micros: i64,
    pub remaining_qty_micros: i64,
    pub post_only: bool,
    pub state: OrderState,
    pub(crate) fee: i64,
    pub(crate) replacement: Option<(i64, i64, i64)>,
}
impl WorkingOrder {
    pub fn exposure(&self) -> i64 {
        self.replacement
            .map_or(self.remaining_qty_micros, |(_, q, _)| {
                q.max(self.remaining_qty_micros)
            })
    }
    fn cost(&self, price: i64) -> i64 {
        if self.side == OrderSide::Buy {
            price
        } else {
            PRICE_SCALE - price
        }
    }
}
pub struct VirtualPortfolio {
    pub strategy_id: String,
    pub initial_capital_micros: UsdMicros,
    cash_micros: UsdMicros,
    realized_pnl_micros: UsdMicros,
    fees_paid_micros: UsdMicros,
    rebates_earned_micros: UsdMicros,
    positions: HashMap<String, MarketPosition>,
    pub(crate) working: BTreeMap<String, WorkingOrder>,
    locked: i64,
    last_terminal: Option<WorkingOrder>,
}

impl VirtualPortfolio {
    pub fn new(strategy_id: String, initial_capital_micros: UsdMicros) -> Self {
        Self {
            strategy_id,
            initial_capital_micros,
            cash_micros: initial_capital_micros,
            realized_pnl_micros: 0,
            fees_paid_micros: 0,
            rebates_earned_micros: 0,
            positions: HashMap::new(),
            working: BTreeMap::new(),
            locked: 0,
            last_terminal: None,
        }
    }

    pub fn total_locked_collateral_micros(&self) -> UsdMicros {
        self.locked
    }

    pub fn free_cash_micros(&self) -> UsdMicros {
        self.cash_micros - self.total_locked_collateral_micros()
    }

    pub fn position_qty_micros(&self, market_id: &str) -> i64 {
        self.positions
            .get(market_id)
            .map_or(0, |p| p.signed_qty_micros)
    }

    pub fn last_terminal_order(&self) -> Option<&WorkingOrder> {
        self.last_terminal.as_ref()
    }
    pub fn working_orders(&self) -> impl Iterator<Item = &WorkingOrder> {
        self.working.values()
    }
    pub(crate) fn reserve(&mut self, order: WorkingOrder) -> bool {
        let id = order.order_id.clone();
        let old = self.working.insert(id.clone(), order);
        let required = self.required();
        if required <= self.cash_micros {
            self.locked = required;
            return true;
        }
        if let Some(prev) = old {
            self.working.insert(id, prev);
        } else {
            self.working.remove(&id);
        }
        false
    }
    fn required(&self) -> i64 {
        let mut total = 0i64;
        for (id, o) in &self.working {
            let pos = self.position_qty_micros(&o.market_id);
            let closing = match o.side {
                OrderSide::Buy => (-pos).max(0),
                OrderSide::Sell => pos.max(0),
            };
            let charge = |price, qty: i64, fee| {
                let cost = o.cost(price);
                let mut available = closing;
                if available > 0 {
                    // Credit closing inventory to the least expensive orders first.
                    for (key, other) in &self.working {
                        if key == id || other.market_id != o.market_id || other.side != o.side {
                            continue;
                        }
                        let mut other_cost = other.cost(other.price_micros);
                        if let Some((p, _, _)) = other.replacement {
                            other_cost = other_cost.min(other.cost(p));
                        }
                        if (other_cost, key) < (cost, id) {
                            available = available.saturating_sub(other.exposure()).max(0);
                        }
                    }
                }
                mul_contract_price((qty - available).max(0), cost) + fee
            };
            let mut needed = charge(o.price_micros, o.remaining_qty_micros, o.fee);
            if let Some((p, q, f)) = o.replacement {
                needed = needed.max(charge(p, q, f));
            }
            total = total.saturating_add(needed);
        }
        total
    }
    pub(crate) fn refresh_locks(&mut self) {
        self.locked = self.required();
    }
    pub fn release_order_lock(&mut self, id: &str) {
        if let Some(mut order) = self.working.remove(id) {
            order.state = OrderState::Terminal;
            self.last_terminal = Some(order);
            self.refresh_locks();
        }
    }
    pub fn apply_fill(&mut self, fill: &SimulatedFill) {
        if fill.strategy_id != self.strategy_id {
            return;
        }
        if let Some(o) = self.working.get_mut(&fill.order_id) {
            o.remaining_qty_micros -= fill.qty_micros;
            if o.remaining_qty_micros <= 0 {
                self.release_order_lock(&fill.order_id);
            }
        }
        self.book_fill(fill);
        self.refresh_locks();
    }
    fn book_fill(&mut self, fill: &SimulatedFill) {
        let pos = self.positions.entry(fill.market_id.clone()).or_default();
        let fill_qty = fill.qty_micros;
        let fill_price = fill.price_micros;
        let net_fee = fill.fee_micros - fill.rebate_micros;

        self.cash_micros -= net_fee;
        self.fees_paid_micros += fill.fee_micros;
        self.rebates_earned_micros += fill.rebate_micros;
        pos.fees_paid_micros += fill.fee_micros;
        pos.rebates_earned_micros += fill.rebate_micros;

        let existing = pos.signed_qty_micros;
        let signed_delta = match fill.side {
            OrderSide::Buy => fill_qty,
            OrderSide::Sell => -fill_qty,
        };

        if existing == 0 || existing.signum() == signed_delta.signum() {
            let unit_cost = match fill.side {
                OrderSide::Buy => fill_price,
                OrderSide::Sell => PRICE_SCALE - fill_price,
            };
            self.cash_micros -= mul_contract_price(fill_qty, unit_cost);
            let abs_old = existing.abs() as i128;
            let abs_new = abs_old + fill_qty as i128;
            pos.avg_entry_price_micros = if abs_new == 0 {
                0
            } else {
                let weighted = pos.avg_entry_price_micros as i128 * abs_old
                    + fill_price as i128 * fill_qty as i128;
                ((weighted + abs_new / 2) / abs_new) as i64
            };
            pos.signed_qty_micros = existing + signed_delta;
            return;
        }

        let closing_qty = existing.abs().min(fill_qty);
        let opening_qty = fill_qty - closing_qty;

        if existing > 0 {
            self.cash_micros += mul_contract_price(closing_qty, fill_price);
            let pnl = mul_contract_price(closing_qty, fill_price - pos.avg_entry_price_micros);
            pos.realized_pnl_micros += pnl;
            self.realized_pnl_micros += pnl;
        } else {
            let released =
                mul_contract_price(closing_qty, PRICE_SCALE - pos.avg_entry_price_micros);
            let pnl = mul_contract_price(closing_qty, pos.avg_entry_price_micros - fill_price);
            self.cash_micros += released + pnl;
            pos.realized_pnl_micros += pnl;
            self.realized_pnl_micros += pnl;
        }

        if opening_qty > 0 {
            let unit_cost = match fill.side {
                OrderSide::Buy => fill_price,
                OrderSide::Sell => PRICE_SCALE - fill_price,
            };
            self.cash_micros -= mul_contract_price(opening_qty, unit_cost);
            pos.signed_qty_micros = match fill.side {
                OrderSide::Buy => opening_qty,
                OrderSide::Sell => -opening_qty,
            };
            pos.avg_entry_price_micros = fill_price;
        } else {
            pos.signed_qty_micros = existing + signed_delta;
            if pos.signed_qty_micros == 0 {
                pos.avg_entry_price_micros = 0;
            }
        }
    }

    pub fn apply_settlement(&mut self, market_id: &str, outcome: SettlementOutcome) {
        let Some(pos) = self.positions.get_mut(market_id) else {
            return;
        };
        if pos.signed_qty_micros == 0 {
            return;
        }
        let yes_payout = match outcome {
            SettlementOutcome::Yes => PRICE_SCALE,
            SettlementOutcome::No => 0,
            SettlementOutcome::Void5050 => PRICE_SCALE / 2,
        };
        if pos.signed_qty_micros > 0 {
            let qty = pos.signed_qty_micros;
            let payout = mul_contract_price(qty, yes_payout);
            let cost = mul_contract_price(qty, pos.avg_entry_price_micros);
            self.cash_micros += payout;
            let pnl = payout - cost;
            pos.realized_pnl_micros += pnl;
            self.realized_pnl_micros += pnl;
        } else {
            let qty = -pos.signed_qty_micros;
            let no_payout = PRICE_SCALE - yes_payout;
            let payout = mul_contract_price(qty, no_payout);
            let cost = mul_contract_price(qty, PRICE_SCALE - pos.avg_entry_price_micros);
            self.cash_micros += payout;
            let pnl = payout - cost;
            pos.realized_pnl_micros += pnl;
            self.realized_pnl_micros += pnl;
        }
        pos.signed_qty_micros = 0;
        pos.avg_entry_price_micros = 0;
    }

    pub fn snapshot(&self, mids: &HashMap<String, Option<PriceMicros>>) -> PortfolioSnapshot {
        let mut position_value = 0_i64;
        let mut unrealized_pnl = 0_i64;

        for (market_id, pos) in &self.positions {
            if pos.signed_qty_micros == 0 {
                continue;
            }
            let mark = mids
                .get(market_id)
                .copied()
                .flatten()
                .unwrap_or(pos.avg_entry_price_micros);
            if pos.signed_qty_micros > 0 {
                let val = mul_contract_price(pos.signed_qty_micros, mark);
                let cost = mul_contract_price(pos.signed_qty_micros, pos.avg_entry_price_micros);
                position_value += val;
                unrealized_pnl += val - cost;
            } else {
                let qty = -pos.signed_qty_micros;
                let val = mul_contract_price(qty, PRICE_SCALE - mark);
                let cost = mul_contract_price(qty, PRICE_SCALE - pos.avg_entry_price_micros);
                position_value += val;
                unrealized_pnl += val - cost;
            }
        }

        PortfolioSnapshot {
            strategy_id: self.strategy_id.clone(),
            initial_capital_micros: self.initial_capital_micros,
            cash_micros: self.cash_micros,
            locked_collateral_micros: self.total_locked_collateral_micros(),
            realized_pnl_micros: self.realized_pnl_micros,
            unrealized_pnl_micros: unrealized_pnl,
            fees_paid_micros: self.fees_paid_micros,
            rebates_earned_micros: self.rebates_earned_micros,
            equity_micros: self.cash_micros + position_value,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{
        Exchange, LiquidityRole, from_micros, to_price_micros, to_qty_micros, to_usd_micros,
    };

    #[test]
    fn portfolio_preserves_long_short_and_settlement_invariants() {
        let mkt = "polymarket_us:acct".to_string();
        let mut pf = VirtualPortfolio::new("s1".to_string(), to_usd_micros(1000.0));

        pf.apply_fill(&SimulatedFill {
            order_id: "f1".to_string(),
            strategy_id: "s1".to_string(),
            market_id: mkt.clone(),
            exchange: Exchange::PolymarketUs,
            side: OrderSide::Buy,
            role: LiquidityRole::Maker,
            price_micros: to_price_micros(0.49),
            qty_micros: to_qty_micros(100.0),
            fee_micros: 0,
            rebate_micros: 0,
            fill_ts_ms: 1000,
            mid_at_fill_micros: Some(to_price_micros(0.50)),
        });
        let mids = HashMap::from([(mkt.clone(), Some(to_price_micros(0.50)))]);
        let s1 = pf.snapshot(&mids);
        assert_eq!(from_micros(s1.cash_micros), 951.0);
        assert_eq!(from_micros(s1.equity_micros), 1001.0);

        pf.apply_fill(&SimulatedFill {
            order_id: "f2".to_string(),
            strategy_id: "s1".to_string(),
            market_id: mkt.clone(),
            exchange: Exchange::PolymarketUs,
            side: OrderSide::Sell,
            role: LiquidityRole::Maker,
            price_micros: to_price_micros(0.51),
            qty_micros: to_qty_micros(100.0),
            fee_micros: 0,
            rebate_micros: 0,
            fill_ts_ms: 2000,
            mid_at_fill_micros: Some(to_price_micros(0.50)),
        });
        let s2 = pf.snapshot(&mids);
        assert_eq!(from_micros(s2.cash_micros), 1002.0);
        assert_eq!(from_micros(s2.realized_pnl_micros), 2.0);
        assert_eq!(from_micros(s2.equity_micros), 1002.0);

        pf.apply_fill(&SimulatedFill {
            order_id: "f3".to_string(),
            strategy_id: "s1".to_string(),
            market_id: mkt.clone(),
            exchange: Exchange::PolymarketUs,
            side: OrderSide::Sell,
            role: LiquidityRole::Maker,
            price_micros: to_price_micros(0.60),
            qty_micros: to_qty_micros(100.0),
            fee_micros: 0,
            rebate_micros: 0,
            fill_ts_ms: 3000,
            mid_at_fill_micros: Some(to_price_micros(0.59)),
        });
        let mids2 = HashMap::from([(mkt.clone(), Some(to_price_micros(0.55)))]);
        let s3 = pf.snapshot(&mids2);
        assert_eq!(from_micros(s3.cash_micros), 962.0);
        assert_eq!(from_micros(s3.unrealized_pnl_micros), 5.0);
        assert_eq!(from_micros(s3.equity_micros), 1007.0);

        pf.apply_settlement(&mkt, SettlementOutcome::No);
        let mids3 = HashMap::from([(mkt, Some(0))]);
        let s4 = pf.snapshot(&mids3);
        assert_eq!(from_micros(s4.cash_micros), 1062.0);
        assert_eq!(from_micros(s4.realized_pnl_micros), 62.0);
        assert_eq!(from_micros(s4.equity_micros), 1062.0);
    }
}
