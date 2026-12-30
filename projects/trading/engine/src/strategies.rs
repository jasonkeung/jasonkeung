use std::collections::VecDeque;

use crate::engine::{Strategy, StrategyContext};
use crate::fees::{FillFeeInput, compute_fill_fee};
use crate::types::{BookSide, ExecutionEvent, LiquidityRole};
use crate::types::{
    MarketEvent, OrderCommand, OrderSide, PRICE_SCALE, PriceMicros, QTY_SCALE, TimeInForce,
    to_qty_micros,
};

fn align_to_tick(price_micros: i64, tick_size_micros: i64, floor: bool) -> Option<PriceMicros> {
    let aligned = if floor {
        price_micros.div_euclid(tick_size_micros) * tick_size_micros
    } else {
        let rem = price_micros.rem_euclid(tick_size_micros);
        if rem == 0 {
            price_micros
        } else {
            price_micros + (tick_size_micros - rem)
        }
    };
    if aligned <= 0 || aligned >= PRICE_SCALE {
        None
    } else {
        Some(aligned)
    }
}

pub struct CrossExchangeLeadLagStrategy {
    id: String,
    leader_market_id: String,
    follower_market_id: String,
    min_edge_micros: i64,
    order_size_contracts: f64,
    post_only: bool,
    max_inventory_contracts: f64,
    order_counter: u64,
}

impl CrossExchangeLeadLagStrategy {
    pub fn new(
        id: String,
        leader_market_id: String,
        follower_market_id: String,
        min_edge_micros: i64,
        order_size_contracts: f64,
        post_only: bool,
        max_inventory_contracts: f64,
    ) -> Self {
        Self {
            id,
            leader_market_id,
            follower_market_id,
            min_edge_micros,
            order_size_contracts,
            post_only,
            max_inventory_contracts,
            order_counter: 0,
        }
    }
}

impl Strategy for CrossExchangeLeadLagStrategy {
    fn id(&self) -> &str {
        &self.id
    }

    fn on_market_event(
        &mut self,
        event: &MarketEvent,
        ctx: &StrategyContext<'_>,
    ) -> Vec<OrderCommand> {
        let mkt = event.market_id();
        if mkt != self.leader_market_id && mkt != self.follower_market_id {
            return Vec::new();
        }
        let (Some(leader_book), Some(follower_book), Some(follower_meta)) = (
            ctx.books.get(&self.leader_market_id),
            ctx.books.get(&self.follower_market_id),
            ctx.markets.get(&self.follower_market_id),
        ) else {
            return Vec::new();
        };

        let resting: Vec<_> = ctx
            .working_orders_for_market(&self.follower_market_id)
            .collect();
        let fair = leader_book.microprice_micros().filter(|_| {
            !leader_book.is_stale(ctx.now_ms, ctx.max_book_age_ms)
                && !follower_book.is_stale(ctx.now_ms, ctx.max_book_age_ms)
                && follower_book.tradable()
        });
        let (Some(fair), Some(f_bid), Some(f_ask)) =
            (fair, follower_book.best_bid(), follower_book.best_ask())
        else {
            return resting
                .iter()
                .map(|o| OrderCommand::Cancel {
                    order_id: o.order_id.clone(),
                    strategy_id: self.id.clone(),
                    market_id: self.follower_market_id.clone(),
                    created_ts_ms: ctx.now_ms,
                })
                .collect();
        };
        let mut commands = vec![];
        let pos = ctx.position_qty_micros(&self.follower_market_id);
        let qty = to_qty_micros(self.order_size_contracts);
        for order in &resting {
            let stale = match order.side {
                OrderSide::Buy => order.price_micros > fair - self.min_edge_micros,
                OrderSide::Sell => order.price_micros < fair + self.min_edge_micros,
            };
            if stale {
                commands.push(OrderCommand::Cancel {
                    order_id: order.order_id.clone(),
                    strategy_id: self.id.clone(),
                    market_id: self.follower_market_id.clone(),
                    created_ts_ms: ctx.now_ms,
                });
            }
        }

        for side in [OrderSide::Buy, OrderSide::Sell] {
            let buy = side == OrderSide::Buy;
            let sign = if buy { 1 } else { -1 };
            if resting.iter().any(|o| o.side == side)
                || pos * sign + qty > to_qty_micros(self.max_inventory_contracts)
            {
                continue;
            }
            let tick = follower_meta.tick_size_micros;
            let price = if self.post_only {
                let target = if buy {
                    (fair - self.min_edge_micros).min(f_ask.price_micros - tick)
                } else {
                    (fair + self.min_edge_micros).max(f_bid.price_micros + tick)
                };
                align_to_tick(target, tick, buy)
            } else {
                let mut state = Default::default();
                let mut remaining = qty;
                let mut value = 0i128;
                let mut fees = 0i128;
                let mut limit = None;
                let opposite = if buy { BookSide::Ask } else { BookSide::Bid };
                for level in follower_book.sorted_levels(opposite, None) {
                    let size = remaining.min(ctx.consumed.available(
                        &self.follower_market_id,
                        opposite,
                        level,
                    ));
                    if size == 0 {
                        continue;
                    }
                    let fee = compute_fill_fee(
                        &FillFeeInput {
                            market: follower_meta,
                            side,
                            role: LiquidityRole::Taker,
                            price_micros: level.price_micros,
                            qty_micros: size,
                            ts_ms: ctx.now_ms,
                            config: ctx.fee_config,
                        },
                        &mut state,
                    );
                    value += i128::from(level.price_micros) * i128::from(size);
                    fees += i128::from(fee.net_fee_micros);
                    remaining -= size;
                    if remaining == 0 {
                        let edge = i128::from(sign) * (i128::from(fair) * i128::from(qty) - value)
                            - fees * i128::from(QTY_SCALE);
                        if edge >= i128::from(self.min_edge_micros) * i128::from(qty) {
                            limit = Some(level.price_micros);
                        }
                        break;
                    }
                }
                limit
            };
            if let Some(price_micros) = price {
                self.order_counter += 1;
                commands.push(OrderCommand::Submit {
                    order_id: format!("{}-ll-{}", self.id, self.order_counter),
                    strategy_id: self.id.clone(),
                    market_id: self.follower_market_id.clone(),
                    side,
                    price_micros,
                    qty_micros: qty,
                    time_in_force: if self.post_only {
                        TimeInForce::Gtc
                    } else {
                        TimeInForce::Ioc
                    },
                    post_only: self.post_only,
                    created_ts_ms: ctx.now_ms,
                });
            }
        }
        commands
    }
}

pub struct InventoryAwareMarketMaker {
    id: String,
    market_id: String,
    touch: bool,
    half_spread_micros: i64,
    inventory_skew_per_contract_micros: f64,
    order_size_contracts: f64,
    max_inventory_contracts: f64,
    requote_threshold_micros: i64,
    order_counter: u64,
}

impl InventoryAwareMarketMaker {
    pub fn join_touch(mut self, enabled: bool) -> Self {
        self.touch = enabled;
        self
    }

    pub fn set_paper_width(&mut self, half_width: i64) {
        self.half_spread_micros = half_width.clamp(5000, 30000);
    }

    pub fn new(
        id: String,
        market_id: String,
        half_spread_micros: i64,
        inventory_skew_per_contract_micros: f64,
        order_size_contracts: f64,
        max_inventory_contracts: f64,
        requote_threshold_micros: i64,
    ) -> Self {
        Self {
            id,
            market_id,
            touch: false,
            half_spread_micros,
            inventory_skew_per_contract_micros,
            order_size_contracts,
            max_inventory_contracts,
            requote_threshold_micros,
            order_counter: 0,
        }
    }
}

impl Strategy for InventoryAwareMarketMaker {
    fn id(&self) -> &str {
        &self.id
    }

    fn on_market_event(
        &mut self,
        event: &MarketEvent,
        ctx: &StrategyContext<'_>,
    ) -> Vec<OrderCommand> {
        if event.market_id() != self.market_id {
            return Vec::new();
        }
        if !matches!(
            event,
            MarketEvent::BookSnapshot { .. } | MarketEvent::BookDelta { .. }
        ) {
            return Vec::new();
        }
        let (Some(book), Some(meta)) = (
            ctx.books.get(&self.market_id),
            ctx.markets.get(&self.market_id),
        ) else {
            return Vec::new();
        };
        let (Some(microprice), Some(best_bid), Some(best_ask)) =
            (book.microprice_micros(), book.best_bid(), book.best_ask())
        else {
            return Vec::new();
        };

        let pos = ctx.position_qty_micros(&self.market_id) as f64 / QTY_SCALE as f64;
        let reservation =
            microprice - (pos * self.inventory_skew_per_contract_micros).round() as i64;
        let desired_bid = align_to_tick(
            (reservation - self.half_spread_micros)
                .min(best_ask.price_micros - meta.tick_size_micros),
            meta.tick_size_micros,
            true,
        );
        let desired_ask = align_to_tick(
            (reservation + self.half_spread_micros)
                .max(best_bid.price_micros + meta.tick_size_micros),
            meta.tick_size_micros,
            false,
        );

        let (desired_bid, desired_ask) =
            if self.touch && best_bid.price_micros < best_ask.price_micros {
                (Some(best_bid.price_micros), Some(best_ask.price_micros))
            } else {
                (desired_bid, desired_ask)
            };
        let mut commands = Vec::new();
        let resting: Vec<_> = ctx.working_orders_for_market(&self.market_id).collect();
        let current_bid = resting.iter().find(|o| o.side == OrderSide::Buy);
        let current_ask = resting.iter().find(|o| o.side == OrderSide::Sell);

        if pos + self.order_size_contracts <= self.max_inventory_contracts
            && let Some(bid_px) = desired_bid
        {
            match current_bid {
                None => {
                    self.order_counter += 1;
                    commands.push(OrderCommand::Submit {
                        order_id: format!(
                            "{}-{}-mm-{}",
                            self.id, self.market_id, self.order_counter
                        ),
                        strategy_id: self.id.clone(),
                        market_id: self.market_id.clone(),
                        side: OrderSide::Buy,
                        price_micros: bid_px,
                        qty_micros: to_qty_micros(self.order_size_contracts),
                        time_in_force: TimeInForce::Gtc,
                        post_only: true,
                        created_ts_ms: ctx.now_ms,
                    });
                }
                Some(existing)
                    if (existing.price_micros - bid_px).abs() >= self.requote_threshold_micros =>
                {
                    commands.push(OrderCommand::Cancel {
                        order_id: existing.order_id.clone(),
                        strategy_id: self.id.clone(),
                        market_id: self.market_id.clone(),
                        created_ts_ms: ctx.now_ms,
                    });
                }
                _ => {}
            }
        } else if let Some(existing) = current_bid {
            commands.push(OrderCommand::Cancel {
                order_id: existing.order_id.clone(),
                strategy_id: self.id.clone(),
                market_id: self.market_id.clone(),
                created_ts_ms: ctx.now_ms,
            });
        }

        if pos - self.order_size_contracts >= -self.max_inventory_contracts
            && let Some(ask_px) = desired_ask
        {
            match current_ask {
                None => {
                    self.order_counter += 1;
                    commands.push(OrderCommand::Submit {
                        order_id: format!(
                            "{}-{}-mm-{}",
                            self.id, self.market_id, self.order_counter
                        ),
                        strategy_id: self.id.clone(),
                        market_id: self.market_id.clone(),
                        side: OrderSide::Sell,
                        price_micros: ask_px,
                        qty_micros: to_qty_micros(self.order_size_contracts),
                        time_in_force: TimeInForce::Gtc,
                        post_only: true,
                        created_ts_ms: ctx.now_ms,
                    });
                }
                Some(existing)
                    if (existing.price_micros - ask_px).abs() >= self.requote_threshold_micros =>
                {
                    commands.push(OrderCommand::Cancel {
                        order_id: existing.order_id.clone(),
                        strategy_id: self.id.clone(),
                        market_id: self.market_id.clone(),
                        created_ts_ms: ctx.now_ms,
                    });
                }
                _ => {}
            }
        } else if let Some(existing) = current_ask {
            commands.push(OrderCommand::Cancel {
                order_id: existing.order_id.clone(),
                strategy_id: self.id.clone(),
                market_id: self.market_id.clone(),
                created_ts_ms: ctx.now_ms,
            });
        }

        commands
    }
}

struct TradeSample {
    ts_ms: i64,
    price_micros: PriceMicros,
    qty_micros: i64,
}

pub struct VolumeBreakoutBaseline {
    id: String,
    market_id: String,
    lookback_ms: i64,
    min_volume_spike_ratio: f64,
    order_size_contracts: f64,
    max_slippage_micros: i64,
    profit_target_micros: i64,
    pub checks: [u64; 3],
    history: VecDeque<TradeSample>,
    entry_qty: i64,
    entry_value: i128,
    order_counter: u64,
}

impl VolumeBreakoutBaseline {
    pub fn new(
        id: String,
        market_id: String,
        lookback_ms: i64,
        min_volume_spike_ratio: f64,
        order_size_contracts: f64,
        max_slippage_micros: i64,
        profit_target_micros: i64,
    ) -> Self {
        Self {
            id,
            market_id,
            lookback_ms,
            min_volume_spike_ratio,
            order_size_contracts,
            max_slippage_micros,
            profit_target_micros,
            checks: [0; 3],
            history: VecDeque::new(),
            entry_qty: 0,
            entry_value: 0,
            order_counter: 0,
        }
    }
}

impl Strategy for VolumeBreakoutBaseline {
    fn id(&self) -> &str {
        &self.id
    }

    fn on_market_event(
        &mut self,
        event: &MarketEvent,
        ctx: &StrategyContext<'_>,
    ) -> Vec<OrderCommand> {
        if event.market_id() != self.market_id {
            return vec![];
        }
        let width = (self.lookback_ms / 10).max(1);
        let bucket = ctx.now_ms.div_euclid(width) * width;
        self.history
            .retain(|s| s.ts_ms >= bucket - self.lookback_ms);
        let prior_high = self
            .history
            .iter()
            .map(|s| s.price_micros)
            .max()
            .unwrap_or(0);
        let baseline = self
            .history
            .iter()
            .filter(|s| s.ts_ms < bucket)
            .map(|s| s.qty_micros as f64)
            .sum::<f64>()
            / (self.lookback_ms / width).max(1) as f64;
        let mut breakout = false;
        if let MarketEvent::Trade {
            price_micros,
            size_micros,
            ..
        } = event
        {
            breakout = *price_micros > prior_high && prior_high > 0;
            if let Some(last) = self.history.back_mut().filter(|s| s.ts_ms == bucket) {
                last.qty_micros += size_micros;
                last.price_micros = last.price_micros.max(*price_micros);
            } else {
                self.history.push_back(TradeSample {
                    ts_ms: bucket,
                    price_micros: *price_micros,
                    qty_micros: *size_micros,
                });
            }
        }
        let volume = self
            .history
            .back()
            .filter(|s| s.ts_ms == bucket)
            .map_or(0.0, |s| s.qty_micros as f64);
        if matches!(event, MarketEvent::Trade { .. }) && baseline > 0. {
            self.checks[0] += 1;
            if breakout {
                self.checks[1] += 1;
                if volume >= baseline * self.min_volume_spike_ratio {
                    self.checks[2] += 1;
                }
            }
        }
        if ctx
            .working_orders_for_market(&self.market_id)
            .next()
            .is_some()
        {
            return vec![];
        }
        let (Some(book), Some(meta)) = (
            ctx.books.get(&self.market_id),
            ctx.markets.get(&self.market_id),
        ) else {
            return Vec::new();
        };
        let (Some(best_bid), Some(best_ask)) = (book.best_bid(), book.best_ask()) else {
            return Vec::new();
        };

        let pos = ctx.position_qty_micros(&self.market_id);
        if pos > 0
            && self.entry_qty > 0
            && (volume <= baseline
                || i128::from(best_bid.price_micros - self.profit_target_micros)
                    * i128::from(self.entry_qty)
                    >= self.entry_value)
        {
            self.order_counter += 1;
            return vec![OrderCommand::Submit {
                order_id: format!("{}-{}-brk-{}", self.id, self.market_id, self.order_counter),
                strategy_id: self.id.clone(),
                market_id: self.market_id.clone(),
                side: OrderSide::Sell,
                price_micros: best_bid.price_micros,
                qty_micros: pos,
                time_in_force: TimeInForce::Ioc,
                post_only: false,
                created_ts_ms: ctx.now_ms,
            }];
        }

        if pos == 0
            && breakout
            && baseline > 0.0
            && volume >= baseline * self.min_volume_spike_ratio
            && let Some(limit_px) = align_to_tick(
                best_ask.price_micros + self.max_slippage_micros,
                meta.tick_size_micros,
                true,
            )
        {
            self.order_counter += 1;

            return vec![OrderCommand::Submit {
                order_id: format!("{}-{}-brk-{}", self.id, self.market_id, self.order_counter),
                strategy_id: self.id.clone(),
                market_id: self.market_id.clone(),
                side: OrderSide::Buy,
                price_micros: limit_px,
                qty_micros: to_qty_micros(self.order_size_contracts),
                time_in_force: TimeInForce::Ioc,
                post_only: false,
                created_ts_ms: ctx.now_ms,
            }];
        }

        Vec::new()
    }
    fn on_execution_event(&mut self, event: &ExecutionEvent, _ctx: &StrategyContext<'_>) {
        if let ExecutionEvent::Fill(f) = event
            && f.market_id == self.market_id
        {
            match f.side {
                OrderSide::Buy => {
                    self.entry_value += i128::from(f.price_micros) * i128::from(f.qty_micros);
                    self.entry_qty += f.qty_micros;
                }
                OrderSide::Sell if self.entry_qty > 0 => {
                    let remaining = (self.entry_qty - f.qty_micros).max(0);
                    self.entry_value =
                        self.entry_value * i128::from(remaining) / i128::from(self.entry_qty);
                    self.entry_qty = remaining;
                }
                _ => {}
            }
        }
    }
}
