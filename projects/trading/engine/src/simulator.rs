use std::cmp::{Ordering, Reverse};
use std::collections::{BinaryHeap, HashMap};

use crate::fees::{FeeScheduleConfig, FillFeeInput, OrderFeeState, compute_fill_fee};
use crate::orderbook::{BookDiff, DepthOverlay, L2OrderBook};
use crate::types::{
    BookSide, ExecutionEvent, LiquidityRole, MarketEvent, MarketMetadata, MarketStatus,
    OrderCommand, OrderSide, PRICE_SCALE, PriceMicros, QtyMicros, QueueModel, RejectReason,
    SimulatedFill, TimeInForce, TimestampMs,
};

#[derive(Debug, Clone, Copy)]
pub struct SimulatorConfig {
    pub queue_model: QueueModel,
    pub probabilistic_alpha: f64,
    pub submit_latency_ms: i64,
    pub cancel_latency_ms: i64,
    pub max_book_age_ms: i64,
    pub fee_config: FeeScheduleConfig,
}

impl Default for SimulatorConfig {
    fn default() -> Self {
        Self {
            queue_model: QueueModel::Conservative,
            probabilistic_alpha: 1.0,
            submit_latency_ms: 120,
            cancel_latency_ms: 120,
            max_book_age_ms: 10_000,
            fee_config: FeeScheduleConfig::default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RestingOrder {
    pub order_id: String,
    pub strategy_id: String,
    pub market_id: String,
    pub side: OrderSide,
    pub price_micros: PriceMicros,
    pub remaining_qty_micros: QtyMicros,
    pub queue_ahead_micros: QtyMicros,
    pub accepted_seq: u64,
    pub post_only: bool,
    pub accepted_ts_ms: TimestampMs,
    pub fee_state: OrderFeeState,
}

#[derive(Debug, Clone)]
struct ScheduledCommand {
    effective_ts_ms: TimestampMs,
    seq: u64,
    command: OrderCommand,
}

impl PartialEq for ScheduledCommand {
    fn eq(&self, other: &Self) -> bool {
        self.effective_ts_ms == other.effective_ts_ms && self.seq == other.seq
    }
}

impl Eq for ScheduledCommand {}

impl PartialOrd for ScheduledCommand {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ScheduledCommand {
    fn cmp(&self, other: &Self) -> Ordering {
        self.effective_ts_ms
            .cmp(&other.effective_ts_ms)
            .then_with(|| self.seq.cmp(&other.seq))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct LevelKey {
    market_id: String,
    side: BookSide,
    price_micros: PriceMicros,
}

pub type OrderKey = (String, String);
pub struct ExecutionSimulator {
    pub config: SimulatorConfig,
    pub markets: HashMap<String, MarketMetadata>,
    pub books: HashMap<String, L2OrderBook>,
    pub resting_orders: HashMap<OrderKey, RestingOrder>,
    pending_commands: BinaryHeap<Reverse<ScheduledCommand>>,
    trade_consumed_by_level: HashMap<LevelKey, QtyMicros>,
    consumed: HashMap<String, DepthOverlay>,
    accepted_seq: u64,
    halted: std::collections::HashSet<String>,
    command_seq: u64,
}

impl ExecutionSimulator {
    pub fn new(markets: Vec<MarketMetadata>, config: SimulatorConfig) -> Self {
        let mut market_map = HashMap::with_capacity(markets.len());
        let mut book_map = HashMap::with_capacity(markets.len());
        for meta in markets {
            let book = L2OrderBook::new(meta.market_id.clone(), meta.exchange);
            book_map.insert(meta.market_id.clone(), book);
            market_map.insert(meta.market_id.clone(), meta);
        }
        Self {
            config,
            markets: market_map,
            books: book_map,
            resting_orders: HashMap::new(),
            pending_commands: BinaryHeap::new(),
            trade_consumed_by_level: HashMap::new(),
            consumed: HashMap::new(),
            accepted_seq: 0,
            halted: Default::default(),
            command_seq: 0,
        }
    }

    pub(crate) fn invalidate_amendments(&mut self, owner: &str, id: &str) {
        self.pending_commands.retain(|Reverse(c)|!matches!(&c.command,
OrderCommand::Replace{strategy_id,order_id,..}|OrderCommand::Cancel{strategy_id,order_id,..} if strategy_id==owner && order_id==id));
    }
    pub(crate) fn cancel_after_submit(&mut self, owner: &str, id: &str, now: i64) {
        let Some((market_id, submit)) =
            self.pending_commands
                .iter()
                .find_map(|Reverse(c)| match &c.command {
                    OrderCommand::Submit {
                        strategy_id,
                        order_id,
                        market_id,
                        ..
                    } if owner == strategy_id && order_id == id => {
                        Some((market_id.clone(), c.effective_ts_ms))
                    }
                    _ => None,
                })
        else {
            return;
        };
        self.enqueue_command(OrderCommand::Cancel {
            strategy_id: owner.into(),
            order_id: id.into(),
            market_id,
            created_ts_ms: now.max(submit - self.config.cancel_latency_ms.max(0)),
        });
    }
    pub fn enqueue_command(&mut self, command: OrderCommand) {
        let latency_ms = match command {
            OrderCommand::Cancel { .. } => self.config.cancel_latency_ms,
            OrderCommand::Submit { .. } | OrderCommand::Replace { .. } => {
                self.config.submit_latency_ms
            }
        };
        let effective_ts_ms = command.created_ts_ms().saturating_add(latency_ms.max(0));
        self.command_seq += 1;
        self.pending_commands.push(Reverse(ScheduledCommand {
            effective_ts_ms,
            seq: self.command_seq,
            command,
        }));
    }

    pub(crate) fn next_due(&self) -> Option<i64> {
        self.pending_commands.peek().map(|c| c.0.effective_ts_ms)
    }
    pub(crate) fn process_next(&mut self) -> Vec<ExecutionEvent> {
        let mut out = vec![];
        if let Some(Reverse(c)) = self.pending_commands.pop() {
            self.process_command(c.command, c.effective_ts_ms, &mut out)
        }
        out
    }
    pub(crate) fn halt(&mut self, id: &str, ts: i64) -> Vec<ExecutionEvent> {
        self.halted.insert(id.into());
        let mut orders = self.resting_orders_for_strategy(id);
        orders.sort_by_key(|o| o.accepted_seq);
        let mut events = vec![];
        for o in orders {
            self.process_command(
                OrderCommand::Cancel {
                    strategy_id: o.strategy_id,
                    order_id: o.order_id,
                    market_id: o.market_id,
                    created_ts_ms: ts,
                },
                ts,
                &mut events,
            )
        }
        events
    }
    pub fn flush_pending_up_to(&mut self, ts_ms: TimestampMs) -> Vec<ExecutionEvent> {
        let mut out = Vec::new();
        while let Some(Reverse(next)) = self.pending_commands.peek() {
            if next.effective_ts_ms > ts_ms {
                break;
            }
            if let Some(Reverse(scheduled)) = self.pending_commands.pop() {
                self.process_command(scheduled.command, scheduled.effective_ts_ms, &mut out);
            }
        }
        out
    }

    pub fn process_market_event(&mut self, event: &MarketEvent) -> Vec<ExecutionEvent> {
        let mut out = self.flush_pending_up_to(event.exchange_ts_ms());
        let market_id = event.market_id();
        if !self.markets.contains_key(market_id) || !self.books.contains_key(market_id) {
            return out;
        }

        let prior_mid = self.books[market_id].mid_price_micros();
        match event {
            MarketEvent::MarketStatus {
                market_id,
                exchange_ts_ms,
                status,
                ..
            } => {
                if let Some(book) = self.books.get_mut(market_id) {
                    book.status = *status;
                }
                if matches!(status, MarketStatus::Halted | MarketStatus::Expired) {
                    self.cancel_all_for_market(market_id, *exchange_ts_ms, &mut out);
                }
            }
            MarketEvent::Settlement {
                market_id,
                exchange_ts_ms,
                ..
            } => {
                if let Some(book) = self.books.get_mut(market_id) {
                    book.status = MarketStatus::Expired;
                }
                self.cancel_all_for_market(market_id, *exchange_ts_ms, &mut out);
            }
            MarketEvent::BookSnapshot {
                market_id,
                exchange_ts_ms,
                seq,
                bids,
                asks,
                ..
            } => {
                if self.books[market_id].obsolete(*seq, *exchange_ts_ms) {
                    return out;
                }
                let diffs = self
                    .books
                    .get_mut(market_id)
                    .expect("book checked")
                    .apply_snapshot(bids, asks, *exchange_ts_ms, *exchange_ts_ms, *seq);
                for overlay in self.consumed.values_mut() {
                    overlay.snapshot(market_id, *exchange_ts_ms);
                }
                self.reconcile_book_diffs(market_id, &diffs, *exchange_ts_ms, prior_mid, &mut out);
                self.trade_consumed_by_level
                    .retain(|k, _| k.market_id != *market_id);
            }
            MarketEvent::BookDelta {
                market_id,
                exchange_ts_ms,
                seq,
                side,
                price_micros,
                size_micros,
                ..
            } => {
                if self.books[market_id].obsolete(Some(*seq), *exchange_ts_ms) {
                    return out;
                }
                let (diff, _) = self
                    .books
                    .get_mut(market_id)
                    .expect("book checked")
                    .apply_delta(
                        *side,
                        *price_micros,
                        *size_micros,
                        *exchange_ts_ms,
                        *exchange_ts_ms,
                        *seq,
                    );
                for overlay in self.consumed.values_mut() {
                    overlay.reconcile(market_id, diff, *exchange_ts_ms);
                }
                self.reconcile_book_diffs(market_id, &[diff], *exchange_ts_ms, prior_mid, &mut out);
            }
            MarketEvent::Trade {
                market_id,
                exchange_ts_ms,
                aggressor_side,
                price_micros,
                size_micros,
                ..
            } => {
                self.reconcile_trade(
                    market_id,
                    *aggressor_side,
                    *price_micros,
                    *size_micros,
                    *exchange_ts_ms,
                    &mut out,
                );
            }
        }

        out
    }

    pub fn resting_orders_for_strategy(&self, strategy_id: &str) -> Vec<RestingOrder> {
        self.resting_orders
            .values()
            .filter(|o| o.strategy_id == strategy_id)
            .cloned()
            .collect()
    }

    fn process_command(
        &mut self,
        command: OrderCommand,
        ts_ms: TimestampMs,
        out: &mut Vec<ExecutionEvent>,
    ) {
        let (order_id, strategy_id, market_id, price, qty, tif, submit) = match command {
            OrderCommand::Cancel {
                order_id,
                strategy_id,
                market_id,
                ..
            } => {
                let key = (strategy_id, order_id);
                if self
                    .resting_orders
                    .get(&key)
                    .is_some_and(|o| o.market_id == market_id)
                {
                    let o = self.resting_orders.remove(&key).unwrap();
                    out.push(ExecutionEvent::Canceled {
                        order_id: o.order_id,
                        strategy_id: o.strategy_id,
                        market_id,
                        ts_ms,
                        remaining_qty_micros: o.remaining_qty_micros,
                    });
                }
                return;
            }
            OrderCommand::Replace {
                order_id,
                strategy_id,
                market_id,
                new_price_micros,
                new_qty_micros,
                ..
            } => (
                order_id,
                strategy_id,
                market_id,
                new_price_micros,
                new_qty_micros,
                TimeInForce::Gtc,
                None,
            ),
            OrderCommand::Submit {
                order_id,
                strategy_id,
                market_id,
                price_micros,
                qty_micros,
                time_in_force,
                post_only,
                side,
                ..
            } => (
                order_id,
                strategy_id,
                market_id,
                price_micros,
                qty_micros,
                time_in_force,
                Some((side, post_only)),
            ),
        };
        let key = (strategy_id.clone(), order_id.clone());
        let replace = submit.is_none();
        let reject = |reason| {
            if replace {
                ExecutionEvent::ReplaceRejected {
                    order_id: order_id.clone(),
                    strategy_id: strategy_id.clone(),
                    market_id: market_id.clone(),
                    ts_ms,
                    reason,
                }
            } else {
                ExecutionEvent::Rejected {
                    order_id: order_id.clone(),
                    strategy_id: strategy_id.clone(),
                    market_id: market_id.clone(),
                    ts_ms,
                    reason,
                }
            }
        };
        let old = self.resting_orders.get(&key);
        if !replace && old.is_some() {
            out.push(reject(RejectReason::DuplicateOrder));
            return;
        }
        let Some((side, post_only)) = submit.or_else(|| {
            old.filter(|o| o.market_id == market_id)
                .map(|o| (o.side, o.post_only))
        }) else {
            out.push(reject(RejectReason::UnknownOrder));
            return;
        };
        if self.halted.contains(&strategy_id) {
            out.push(ExecutionEvent::Canceled {
                order_id,
                strategy_id,
                market_id,
                ts_ms,
                remaining_qty_micros: qty,
            });
            return;
        }
        let (Some(meta), Some(book)) = (self.markets.get(&market_id), self.books.get(&market_id))
        else {
            out.push(reject(RejectReason::MarketNotOpen));
            return;
        };
        if let Some(reason) = self.validate_order_params(meta, book, price, qty, ts_ms) {
            out.push(reject(reason));
            return;
        }
        let crosses = would_cross(book, side, price);
        if crosses && post_only {
            out.push(reject(RejectReason::PostOnlyWouldCross));
            return;
        }
        let keep = old.is_some_and(|o| o.price_micros == price && qty <= o.remaining_qty_micros);
        let mut order = self
            .resting_orders
            .remove(&key)
            .unwrap_or_else(|| RestingOrder {
                order_id: order_id.clone(),
                strategy_id: strategy_id.clone(),
                market_id: market_id.clone(),
                side,
                post_only,
                price_micros: price,
                remaining_qty_micros: qty,
                accepted_seq: 0,
                accepted_ts_ms: ts_ms,
                queue_ahead_micros: 0,
                fee_state: Default::default(),
            });
        order.price_micros = price;
        order.remaining_qty_micros = qty;
        if !keep {
            self.accepted_seq += 1;
            order.accepted_seq = self.accepted_seq;
            order.accepted_ts_ms = ts_ms;
            order.queue_ahead_micros = book.size_at(side.to_book_side(), price);
        }
        let queue_ahead_micros = order.queue_ahead_micros;
        if replace {
            out.push(ExecutionEvent::Replaced {
                order_id: order_id.clone(),
                strategy_id: strategy_id.clone(),
                market_id: market_id.clone(),
                ts_ms,
                new_price_micros: price,
                new_qty_micros: qty,
                queue_ahead_micros,
            });
        }
        if crosses {
            Self::execute_taker_walk(
                &mut self.consumed,
                &self.config.fee_config,
                meta,
                book,
                &mut order,
                ts_ms,
                out,
            );
        }
        if order.remaining_qty_micros == 0 {
            return;
        }
        if tif == TimeInForce::Ioc {
            out.push(ExecutionEvent::Canceled {
                order_id,
                strategy_id,
                market_id,
                ts_ms,
                remaining_qty_micros: order.remaining_qty_micros,
            });
            return;
        }
        self.resting_orders.insert(key, order);
        if !replace {
            out.push(ExecutionEvent::Accepted {
                order_id,
                strategy_id,
                market_id,
                ts_ms,
                queue_ahead_micros,
            });
        }
    }
    fn validate_order_params(
        &self,
        meta: &MarketMetadata,
        book: &L2OrderBook,
        price_micros: PriceMicros,
        qty_micros: QtyMicros,
        ts_ms: TimestampMs,
    ) -> Option<RejectReason> {
        if book.status != MarketStatus::Open {
            return Some(RejectReason::MarketNotOpen);
        }
        if book.is_stale(ts_ms, self.config.max_book_age_ms) {
            return Some(RejectReason::BookStale);
        }
        if book.is_crossed() {
            return Some(RejectReason::BookCrossed);
        }
        if price_micros <= 0 || price_micros >= PRICE_SCALE {
            return Some(RejectReason::InvalidPrice);
        }
        if price_micros % meta.tick_size_micros != 0 {
            return Some(RejectReason::InvalidTick);
        }
        if qty_micros <= 0 || qty_micros < meta.min_order_size_micros {
            return Some(RejectReason::BelowMinSize);
        }
        None
    }

    fn execute_taker_walk(
        consumed: &mut HashMap<String, DepthOverlay>,
        config: &FeeScheduleConfig,
        meta: &MarketMetadata,
        book: &L2OrderBook,
        order: &mut RestingOrder,
        ts_ms: i64,
        out: &mut Vec<ExecutionEvent>,
    ) {
        let side = order.side;
        let limit_price_micros = order.price_micros;
        let qty_micros = order.remaining_qty_micros;
        let strategy_id = &order.strategy_id;
        let order_id = &order.order_id;
        let fee_state = &mut order.fee_state;
        let opp_side = match side {
            OrderSide::Buy => BookSide::Ask,
            OrderSide::Sell => BookSide::Bid,
        };
        let levels = book.sorted_levels(opp_side, None);
        let mid = book.mid_price_micros();
        let mut remaining = qty_micros;

        for level in levels {
            if remaining <= 0 {
                break;
            }
            let marketable = match side {
                OrderSide::Buy => level.price_micros <= limit_price_micros,
                OrderSide::Sell => level.price_micros >= limit_price_micros,
            };
            if !marketable {
                break;
            }
            let overlay = consumed.entry(strategy_id.clone()).or_default();
            let fill_qty = remaining.min(overlay.available(&meta.market_id, opp_side, level));
            if fill_qty <= 0 {
                continue;
            }
            overlay.consume(
                &meta.market_id,
                opp_side,
                level.price_micros,
                fill_qty,
                ts_ms,
            );
            let fee = compute_fill_fee(
                &FillFeeInput {
                    market: meta,
                    side,
                    role: LiquidityRole::Taker,
                    price_micros: level.price_micros,
                    qty_micros: fill_qty,
                    ts_ms,
                    config,
                },
                fee_state,
            );
            out.push(ExecutionEvent::Fill(SimulatedFill {
                order_id: order_id.to_string(),
                strategy_id: strategy_id.to_string(),
                market_id: meta.market_id.clone(),
                exchange: meta.exchange,
                side,
                role: LiquidityRole::Taker,
                price_micros: level.price_micros,
                qty_micros: fill_qty,
                fee_micros: fee.gross_fee_micros,
                rebate_micros: fee.rebate_micros,
                fill_ts_ms: ts_ms,
                mid_at_fill_micros: mid,
            }));
            remaining -= fill_qty;
        }
        order.remaining_qty_micros = remaining;
    }

    fn reconcile_trade(
        &mut self,
        market_id: &str,
        aggressor_side: OrderSide,
        trade_price_micros: PriceMicros,
        trade_size_micros: QtyMicros,
        ts_ms: TimestampMs,
        out: &mut Vec<ExecutionEvent>,
    ) {
        if !self.books[market_id].tradable() || trade_size_micros <= 0 {
            return;
        }
        let passive_side = match aggressor_side {
            OrderSide::Sell => BookSide::Bid,
            OrderSide::Buy => BookSide::Ask,
        };
        let key = LevelKey {
            market_id: market_id.to_string(),
            side: passive_side,
            price_micros: trade_price_micros,
        };
        *self.trade_consumed_by_level.entry(key).or_insert(0) += trade_size_micros;

        let meta = self
            .markets
            .get(market_id)
            .cloned()
            .expect("market checked");
        let mid = self
            .books
            .get(market_id)
            .and_then(L2OrderBook::mid_price_micros);

        let mut order_ids: Vec<OrderKey> = self
            .resting_orders
            .iter()
            .filter(|(_, o)| o.market_id == market_id && o.side.to_book_side() == passive_side)
            .map(|(id, _)| id.clone())
            .collect();
        order_ids.sort_by_key(|key| {
            let o = &self.resting_orders[key];
            (
                if o.side == OrderSide::Buy {
                    -o.price_micros
                } else {
                    o.price_micros
                },
                o.accepted_seq,
            )
        });
        let mut allocations = HashMap::new();

        for order_id in order_ids {
            let Some(order) = self.resting_orders.get_mut(&order_id) else {
                continue;
            };
            let traded_through = match order.side {
                OrderSide::Buy => trade_price_micros < order.price_micros,
                OrderSide::Sell => trade_price_micros > order.price_micros,
            };

            if !traded_through && trade_price_micros != order.price_micros {
                continue;
            }
            let (filled, external) = allocations
                .entry(order.strategy_id.clone())
                .or_insert((0, 0));
            if traded_through {
                order.queue_ahead_micros = 0;
            } else {
                let ahead = order.queue_ahead_micros.min(trade_size_micros - *filled);
                order.queue_ahead_micros -= ahead;
                *external = (*external).max(ahead);
            }
            let fill_qty = order
                .remaining_qty_micros
                .min((trade_size_micros - *filled - *external).max(0));
            *filled += fill_qty;
            if fill_qty > 0 {
                let fee = compute_fill_fee(
                    &FillFeeInput {
                        market: &meta,
                        side: order.side,
                        role: LiquidityRole::Maker,
                        price_micros: order.price_micros,
                        qty_micros: fill_qty,
                        ts_ms,
                        config: &self.config.fee_config,
                    },
                    &mut order.fee_state,
                );
                order.remaining_qty_micros -= fill_qty;
                let finished = order.remaining_qty_micros == 0;
                out.push(ExecutionEvent::Fill(SimulatedFill {
                    order_id: order.order_id.clone(),
                    strategy_id: order.strategy_id.clone(),
                    market_id: meta.market_id.clone(),
                    exchange: meta.exchange,
                    side: order.side,
                    role: LiquidityRole::Maker,
                    price_micros: order.price_micros,
                    qty_micros: fill_qty,
                    fee_micros: fee.gross_fee_micros,
                    rebate_micros: fee.rebate_micros,
                    fill_ts_ms: ts_ms,
                    mid_at_fill_micros: mid,
                }));
                if finished {
                    self.resting_orders.remove(&order_id);
                }
            }
        }
    }

    fn reconcile_book_diffs(
        &mut self,
        market_id: &str,
        diffs: &[BookDiff],
        ts_ms: TimestampMs,
        mid: Option<i64>,
        out: &mut Vec<ExecutionEvent>,
    ) {
        let meta = self
            .markets
            .get(market_id)
            .cloned()
            .expect("market checked");
        let (best_bid, best_ask, tradable) = {
            let book = self.books.get(market_id).expect("book checked");
            (book.best_bid(), book.best_ask(), book.tradable())
        };

        if tradable {
            let mut crossed_ids: Vec<OrderKey> = self
                .resting_orders
                .iter()
                .filter(|(_, o)| {
                    o.market_id == market_id
                        && match o.side {
                            OrderSide::Buy => {
                                best_ask.is_some_and(|a| a.price_micros <= o.price_micros)
                            }
                            OrderSide::Sell => {
                                best_bid.is_some_and(|b| b.price_micros >= o.price_micros)
                            }
                        }
                })
                .map(|(id, _)| id.clone())
                .collect();
            crossed_ids.sort();

            for order_id in crossed_ids {
                if let Some(mut order) = self.resting_orders.remove(&order_id) {
                    let fill_qty = order.remaining_qty_micros;
                    let fee = compute_fill_fee(
                        &FillFeeInput {
                            market: &meta,
                            side: order.side,
                            role: LiquidityRole::Maker,
                            price_micros: order.price_micros,
                            qty_micros: fill_qty,
                            ts_ms,
                            config: &self.config.fee_config,
                        },
                        &mut order.fee_state,
                    );
                    out.push(ExecutionEvent::Fill(SimulatedFill {
                        order_id: order.order_id,
                        strategy_id: order.strategy_id,
                        market_id: meta.market_id.clone(),
                        exchange: meta.exchange,
                        side: order.side,
                        role: LiquidityRole::Maker,
                        price_micros: order.price_micros,
                        qty_micros: fill_qty,
                        fee_micros: fee.gross_fee_micros,
                        rebate_micros: fee.rebate_micros,
                        fill_ts_ms: ts_ms,
                        mid_at_fill_micros: mid,
                    }));
                }
            }
        }

        for diff in diffs {
            let key = LevelKey {
                market_id: market_id.to_string(),
                side: diff.side,
                price_micros: diff.price_micros,
            };
            let trade_consumed = self.trade_consumed_by_level.remove(&key).unwrap_or(0);
            let raw_drop = (diff.prev_size_micros - diff.new_size_micros).max(0);
            let net_cancel = (raw_drop - trade_consumed).max(0);
            let size_after_trades = (diff.prev_size_micros - trade_consumed).max(0);

            for order in self.resting_orders.values_mut() {
                if order.market_id != market_id
                    || order.side.to_book_side() != diff.side
                    || order.price_micros != diff.price_micros
                {
                    continue;
                }
                if net_cancel > 0 {
                    let prev_ahead = order.queue_ahead_micros;
                    let prev_behind = (size_after_trades - prev_ahead).max(0);
                    let ahead_cancel = attribute_cancel_ahead(
                        self.config.queue_model,
                        self.config.probabilistic_alpha,
                        prev_ahead,
                        prev_behind,
                        net_cancel,
                    );
                    order.queue_ahead_micros = (prev_ahead - ahead_cancel).max(0);
                }
                if order.queue_ahead_micros > diff.new_size_micros {
                    order.queue_ahead_micros = diff.new_size_micros;
                }
            }
        }
    }

    fn cancel_all_for_market(
        &mut self,
        market_id: &str,
        ts_ms: TimestampMs,
        out: &mut Vec<ExecutionEvent>,
    ) {
        let mut ids: Vec<OrderKey> = self
            .resting_orders
            .iter()
            .filter(|(_, o)| o.market_id == market_id)
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        for id in ids {
            if let Some(order) = self.resting_orders.remove(&id) {
                out.push(ExecutionEvent::Canceled {
                    order_id: order.order_id,
                    strategy_id: order.strategy_id,
                    market_id: order.market_id,
                    ts_ms,
                    remaining_qty_micros: order.remaining_qty_micros,
                });
            }
        }
    }
}

fn would_cross(book: &L2OrderBook, side: OrderSide, price_micros: PriceMicros) -> bool {
    match side {
        OrderSide::Buy => book
            .best_ask()
            .is_some_and(|ask| price_micros >= ask.price_micros),
        OrderSide::Sell => book
            .best_bid()
            .is_some_and(|bid| price_micros <= bid.price_micros),
    }
}

pub fn attribute_cancel_ahead(
    model: QueueModel,
    alpha: f64,
    queue_ahead: QtyMicros,
    queue_behind: QtyMicros,
    net_cancel: QtyMicros,
) -> QtyMicros {
    if queue_ahead <= 0 || net_cancel <= 0 {
        return 0;
    }
    match model {
        QueueModel::Conservative => queue_ahead.min((net_cancel - queue_behind).max(0)),
        QueueModel::Optimistic => queue_ahead.min(net_cancel),
        QueueModel::Probabilistic => {
            let a = (queue_ahead as f64).powf(alpha);
            let b = (queue_behind as f64).powf(alpha);
            let denom = a + b;
            let frac = if denom > 0.0 { a / denom } else { 1.0 };
            queue_ahead.min((net_cancel as f64 * frac).round() as i64)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{
        Exchange, PolymarketIntlCategory, PriceLevel, from_micros, to_price_micros, to_qty_micros,
    };

    fn test_market() -> MarketMetadata {
        MarketMetadata {
            market_id: "polymarket_us:test-49".to_string(),
            exchange: Exchange::PolymarketUs,
            symbol: "test-49".to_string(),
            event_group_id: "grp-1".to_string(),
            category: PolymarketIntlCategory::Economics,
            tick_size_micros: to_price_micros(0.001),
            min_order_size_micros: to_qty_micros(1.0),
            is_combo: false,
            kalshi_fee_multiplier: 1.0,
            kalshi_maker_fee_series: false,
        }
    }

    #[test]
    fn fifo_49c_300_ahead_without_double_counting() {
        let market = test_market();
        let mut sim = ExecutionSimulator::new(
            vec![market.clone()],
            SimulatorConfig {
                queue_model: QueueModel::Conservative,
                submit_latency_ms: 50,
                cancel_latency_ms: 50,
                ..SimulatorConfig::default()
            },
        );
        let t0 = 1_799_000_000_000;
        sim.process_market_event(&MarketEvent::BookSnapshot {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0,
            recv_ts_ms: t0,
            seq: Some(1),
            bids: vec![
                PriceLevel {
                    price_micros: to_price_micros(0.49),
                    size_micros: to_qty_micros(300.0),
                },
                PriceLevel {
                    price_micros: to_price_micros(0.48),
                    size_micros: to_qty_micros(600.0),
                },
            ],
            asks: vec![
                PriceLevel {
                    price_micros: to_price_micros(0.51),
                    size_micros: to_qty_micros(500.0),
                },
                PriceLevel {
                    price_micros: to_price_micros(0.52),
                    size_micros: to_qty_micros(800.0),
                },
            ],
        });

        sim.enqueue_command(OrderCommand::Submit {
            order_id: "ord-1".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            side: OrderSide::Buy,
            price_micros: to_price_micros(0.49),
            qty_micros: to_qty_micros(100.0),
            time_in_force: TimeInForce::Gtc,
            post_only: true,
            created_ts_ms: t0,
        });
        let ack = sim.flush_pending_up_to(t0 + 50);
        assert!(matches!(ack.as_slice(), [ExecutionEvent::Accepted { .. }]));
        assert_eq!(
            from_micros(sim.resting_orders[&("s1".into(), "ord-1".into())].queue_ahead_micros),
            300.0
        );

        let e1 = sim.process_market_event(&MarketEvent::Trade {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 100,
            recv_ts_ms: t0 + 100,
            aggressor_side: OrderSide::Sell,
            price_micros: to_price_micros(0.49),
            size_micros: to_qty_micros(150.0),
        });
        assert!(e1.is_empty());
        assert_eq!(
            from_micros(sim.resting_orders[&("s1".into(), "ord-1".into())].queue_ahead_micros),
            150.0
        );

        sim.process_market_event(&MarketEvent::BookDelta {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 105,
            recv_ts_ms: t0 + 105,
            seq: 2,
            side: BookSide::Bid,
            price_micros: to_price_micros(0.49),
            size_micros: to_qty_micros(150.0),
        });
        assert_eq!(
            from_micros(sim.resting_orders[&("s1".into(), "ord-1".into())].queue_ahead_micros),
            150.0
        );

        let e2 = sim.process_market_event(&MarketEvent::Trade {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 200,
            recv_ts_ms: t0 + 200,
            aggressor_side: OrderSide::Sell,
            price_micros: to_price_micros(0.49),
            size_micros: to_qty_micros(100.0),
        });
        assert!(e2.is_empty());
        assert_eq!(
            from_micros(sim.resting_orders[&("s1".into(), "ord-1".into())].queue_ahead_micros),
            50.0
        );

        let e3 = sim.process_market_event(&MarketEvent::Trade {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 300,
            recv_ts_ms: t0 + 300,
            aggressor_side: OrderSide::Sell,
            price_micros: to_price_micros(0.49),
            size_micros: to_qty_micros(80.0),
        });
        assert_eq!(e3.len(), 1);
        let ExecutionEvent::Fill(ref f3) = e3[0] else {
            panic!("expected fill");
        };
        assert_eq!(from_micros(f3.qty_micros), 30.0);
        assert_eq!(f3.role, LiquidityRole::Maker);
        assert_eq!(f3.fee_micros, 0);

        let e4 = sim.process_market_event(&MarketEvent::Trade {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 400,
            recv_ts_ms: t0 + 400,
            aggressor_side: OrderSide::Sell,
            price_micros: to_price_micros(0.49),
            size_micros: to_qty_micros(70.0),
        });
        let ExecutionEvent::Fill(ref f4) = e4[0] else {
            panic!("expected fill");
        };
        assert_eq!(from_micros(f4.qty_micros), 70.0);
        assert!(
            !sim.resting_orders
                .contains_key(&("s1".into(), "ord-1".into()))
        );
    }

    #[test]
    fn queue_model_monotonicity_on_ambiguous_cancellations() {
        let market = test_market();
        let t0 = 1_799_000_000_000;
        let mut ahead = HashMap::new();
        let mut fills = HashMap::new();

        for model in [
            QueueModel::Conservative,
            QueueModel::Probabilistic,
            QueueModel::Optimistic,
        ] {
            let mut sim = ExecutionSimulator::new(
                vec![market.clone()],
                SimulatorConfig {
                    queue_model: model,
                    submit_latency_ms: 0,
                    cancel_latency_ms: 0,
                    ..SimulatorConfig::default()
                },
            );
            sim.process_market_event(&MarketEvent::BookSnapshot {
                market_id: market.market_id.clone(),
                exchange: Exchange::PolymarketUs,
                exchange_ts_ms: t0,
                recv_ts_ms: t0,
                seq: Some(1),
                bids: vec![PriceLevel {
                    price_micros: to_price_micros(0.49),
                    size_micros: to_qty_micros(300.0),
                }],
                asks: vec![PriceLevel {
                    price_micros: to_price_micros(0.51),
                    size_micros: to_qty_micros(300.0),
                }],
            });
            sim.enqueue_command(OrderCommand::Submit {
                order_id: "o1".to_string(),
                strategy_id: "s1".to_string(),
                market_id: market.market_id.clone(),
                side: OrderSide::Buy,
                price_micros: to_price_micros(0.49),
                qty_micros: to_qty_micros(100.0),
                time_in_force: TimeInForce::Gtc,
                post_only: true,
                created_ts_ms: t0,
            });
            sim.flush_pending_up_to(t0);

            sim.process_market_event(&MarketEvent::BookDelta {
                market_id: market.market_id.clone(),
                exchange: Exchange::PolymarketUs,
                exchange_ts_ms: t0 + 10,
                recv_ts_ms: t0 + 10,
                seq: 2,
                side: BookSide::Bid,
                price_micros: to_price_micros(0.49),
                size_micros: to_qty_micros(500.0),
            });
            sim.process_market_event(&MarketEvent::BookDelta {
                market_id: market.market_id.clone(),
                exchange: Exchange::PolymarketUs,
                exchange_ts_ms: t0 + 20,
                recv_ts_ms: t0 + 20,
                seq: 3,
                side: BookSide::Bid,
                price_micros: to_price_micros(0.49),
                size_micros: to_qty_micros(400.0),
            });
            ahead.insert(
                model,
                from_micros(sim.resting_orders[&("s1".into(), "o1".into())].queue_ahead_micros),
            );

            let evs = sim.process_market_event(&MarketEvent::Trade {
                market_id: market.market_id.clone(),
                exchange: Exchange::PolymarketUs,
                exchange_ts_ms: t0 + 30,
                recv_ts_ms: t0 + 30,
                aggressor_side: OrderSide::Sell,
                price_micros: to_price_micros(0.49),
                size_micros: to_qty_micros(270.0),
            });
            let filled: f64 = evs
                .iter()
                .filter_map(|e| match e {
                    ExecutionEvent::Fill(f) => Some(from_micros(f.qty_micros)),
                    _ => None,
                })
                .sum();
            fills.insert(model, filled);
        }

        assert_eq!(ahead[&QueueModel::Conservative], 300.0);
        assert_eq!(ahead[&QueueModel::Probabilistic], 240.0);
        assert_eq!(ahead[&QueueModel::Optimistic], 200.0);

        assert_eq!(fills[&QueueModel::Conservative], 0.0);
        assert_eq!(fills[&QueueModel::Probabilistic], 30.0);
        assert_eq!(fills[&QueueModel::Optimistic], 70.0);
    }

    #[test]
    fn cancel_latency_race_causes_adverse_fill() {
        let market = test_market();
        let mut sim = ExecutionSimulator::new(
            vec![market.clone()],
            SimulatorConfig {
                submit_latency_ms: 50,
                cancel_latency_ms: 150,
                ..SimulatorConfig::default()
            },
        );
        let t0 = 1_799_000_000_000;
        sim.process_market_event(&MarketEvent::BookSnapshot {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0,
            recv_ts_ms: t0,
            seq: Some(1),
            bids: vec![],
            asks: vec![PriceLevel {
                price_micros: to_price_micros(0.51),
                size_micros: to_qty_micros(100.0),
            }],
        });
        sim.enqueue_command(OrderCommand::Submit {
            order_id: "r1".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            side: OrderSide::Buy,
            price_micros: to_price_micros(0.49),
            qty_micros: to_qty_micros(50.0),
            time_in_force: TimeInForce::Gtc,
            post_only: true,
            created_ts_ms: t0,
        });
        sim.flush_pending_up_to(t0 + 50);

        sim.enqueue_command(OrderCommand::Cancel {
            order_id: "r1".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            created_ts_ms: t0 + 100,
        });

        let sweep = sim.process_market_event(&MarketEvent::Trade {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 200,
            recv_ts_ms: t0 + 200,
            aggressor_side: OrderSide::Sell,
            price_micros: to_price_micros(0.45),
            size_micros: to_qty_micros(50.0),
        });
        assert!(matches!(sweep.as_slice(), [ExecutionEvent::Fill(_)]));
        assert!(sim.flush_pending_up_to(t0 + 300).is_empty());
    }

    #[test]
    fn post_only_taker_walk_and_replace_priority() {
        let market = test_market();
        let mut sim = ExecutionSimulator::new(
            vec![market.clone()],
            SimulatorConfig {
                submit_latency_ms: 0,
                cancel_latency_ms: 0,
                ..SimulatorConfig::default()
            },
        );
        let t0 = 1_799_000_000_000;
        sim.process_market_event(&MarketEvent::BookSnapshot {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0,
            recv_ts_ms: t0,
            seq: Some(1),
            bids: vec![PriceLevel {
                price_micros: to_price_micros(0.49),
                size_micros: to_qty_micros(100.0),
            }],
            asks: vec![
                PriceLevel {
                    price_micros: to_price_micros(0.51),
                    size_micros: to_qty_micros(40.0),
                },
                PriceLevel {
                    price_micros: to_price_micros(0.52),
                    size_micros: to_qty_micros(80.0),
                },
            ],
        });

        sim.enqueue_command(OrderCommand::Submit {
            order_id: "po".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            side: OrderSide::Buy,
            price_micros: to_price_micros(0.51),
            qty_micros: to_qty_micros(20.0),
            time_in_force: TimeInForce::Gtc,
            post_only: true,
            created_ts_ms: t0,
        });
        let po = sim.flush_pending_up_to(t0);
        assert!(matches!(
            po.as_slice(),
            [ExecutionEvent::Rejected {
                reason: RejectReason::PostOnlyWouldCross,
                ..
            }]
        ));

        sim.enqueue_command(OrderCommand::Submit {
            order_id: "walk".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            side: OrderSide::Buy,
            price_micros: to_price_micros(0.52),
            qty_micros: to_qty_micros(100.0),
            time_in_force: TimeInForce::Ioc,
            post_only: false,
            created_ts_ms: t0,
        });
        let walk = sim.flush_pending_up_to(t0);
        assert_eq!(walk.len(), 2);
        let (ExecutionEvent::Fill(f1), ExecutionEvent::Fill(f2)) = (&walk[0], &walk[1]) else {
            panic!("expected 2 taker fills");
        };
        assert_eq!(from_micros(f1.qty_micros), 40.0);
        assert_eq!(f1.price_micros, to_price_micros(0.51));
        assert_eq!(from_micros(f2.qty_micros), 60.0);
        assert_eq!(f2.price_micros, to_price_micros(0.52));

        sim.enqueue_command(OrderCommand::Submit {
            order_id: "rep".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            side: OrderSide::Buy,
            price_micros: to_price_micros(0.49),
            qty_micros: to_qty_micros(50.0),
            time_in_force: TimeInForce::Gtc,
            post_only: true,
            created_ts_ms: t0,
        });
        sim.flush_pending_up_to(t0);

        sim.process_market_event(&MarketEvent::BookDelta {
            market_id: market.market_id.clone(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t0 + 10,
            recv_ts_ms: t0 + 10,
            seq: 2,
            side: BookSide::Bid,
            price_micros: to_price_micros(0.49),
            size_micros: to_qty_micros(250.0),
        });

        sim.enqueue_command(OrderCommand::Replace {
            order_id: "rep".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            new_price_micros: to_price_micros(0.49),
            new_qty_micros: to_qty_micros(30.0),
            created_ts_ms: t0 + 20,
        });
        sim.flush_pending_up_to(t0 + 20);
        assert_eq!(
            from_micros(sim.resting_orders[&("s1".into(), "rep".into())].queue_ahead_micros),
            100.0
        );

        sim.enqueue_command(OrderCommand::Replace {
            order_id: "rep".to_string(),
            strategy_id: "s1".to_string(),
            market_id: market.market_id.clone(),
            new_price_micros: to_price_micros(0.49),
            new_qty_micros: to_qty_micros(60.0),
            created_ts_ms: t0 + 30,
        });
        sim.flush_pending_up_to(t0 + 30);
        assert_eq!(
            from_micros(sim.resting_orders[&("s1".into(), "rep".into())].queue_ahead_micros),
            250.0
        );
    }

    #[test]
    fn snapshot_clears_trade_ledger_even_at_unchanged_levels() {
        let m = test_market();
        let mut sim = ExecutionSimulator::new(vec![m.clone()], Default::default());
        let snapshot = |t: i64| MarketEvent::BookSnapshot {
            market_id: m.market_id.clone(),
            exchange: m.exchange,
            exchange_ts_ms: t,
            recv_ts_ms: t,
            seq: Some(t as u64),
            bids: vec![PriceLevel {
                price_micros: 490000,
                size_micros: 10000000,
            }],
            asks: vec![],
        };
        sim.process_market_event(&snapshot(1));
        sim.process_market_event(&MarketEvent::Trade {
            market_id: m.market_id.clone(),
            exchange: m.exchange,
            exchange_ts_ms: 2,
            recv_ts_ms: 2,
            price_micros: 490000,
            size_micros: 1000000,
            aggressor_side: OrderSide::Sell,
        });
        assert_eq!(sim.trade_consumed_by_level.len(), 1);
        sim.process_market_event(&snapshot(3));
        assert!(sim.trade_consumed_by_level.is_empty());
    }
}
