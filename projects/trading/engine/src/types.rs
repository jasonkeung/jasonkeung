use serde::{Deserialize, Serialize};

pub const PRICE_SCALE: i64 = 1_000_000;
pub const QTY_SCALE: i64 = 1_000_000;
pub const USD_SCALE: i64 = 1_000_000;

pub type PriceMicros = i64;
pub type QtyMicros = i64;
pub type UsdMicros = i64;
pub type TimestampMs = i64;

pub fn to_price_micros(dollars: f64) -> PriceMicros {
    let micros = (dollars * PRICE_SCALE as f64).round() as i64;
    assert!(
        (0..=PRICE_SCALE).contains(&micros),
        "price out of [0, 1] bounds: {dollars}"
    );
    micros
}

pub fn to_qty_micros(contracts: f64) -> QtyMicros {
    let micros = (contracts * QTY_SCALE as f64).round() as i64;
    assert!(micros >= 0, "quantity must be non-negative: {contracts}");
    micros
}

pub fn to_usd_micros(dollars: f64) -> UsdMicros {
    (dollars * USD_SCALE as f64).round() as i64
}

pub fn from_micros(micros: i64) -> f64 {
    micros as f64 / USD_SCALE as f64
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Exchange {
    PolymarketUs,
    Kalshi,
    PolymarketIntl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BookSide {
    Bid,
    Ask,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrderSide {
    Buy,
    Sell,
}

impl OrderSide {
    pub fn to_book_side(self) -> BookSide {
        match self {
            OrderSide::Buy => BookSide::Bid,
            OrderSide::Sell => BookSide::Ask,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeInForce {
    Gtc,
    Ioc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiquidityRole {
    Maker,
    Taker,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketStatus {
    PreOpen,
    Open,
    Suspended,
    Halted,
    Expired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueModel {
    Conservative,
    Probabilistic,
    Optimistic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettlementOutcome {
    Yes,
    No,
    Void5050,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PolymarketIntlCategory {
    CryptoBtcShort,
    CryptoOther,
    Sports,
    Finance,
    Tech,
    PoliticsElections,
    PoliticsOther,
    Economics,
    Culture,
    Weather,
    Mentions,
    Geopolitics,
    Combos,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PriceLevel {
    pub price_micros: PriceMicros,
    pub size_micros: QtyMicros,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketMetadata {
    pub market_id: String,
    pub exchange: Exchange,
    pub symbol: String,
    pub event_group_id: String,
    pub category: PolymarketIntlCategory,
    pub tick_size_micros: PriceMicros,
    pub min_order_size_micros: QtyMicros,
    pub is_combo: bool,
    pub kalshi_fee_multiplier: f64,
    pub kalshi_maker_fee_series: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MarketEvent {
    BookSnapshot {
        market_id: String,
        exchange: Exchange,
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        seq: Option<u64>,
        bids: Vec<PriceLevel>,
        asks: Vec<PriceLevel>,
    },
    BookDelta {
        market_id: String,
        exchange: Exchange,
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        seq: u64,
        side: BookSide,
        price_micros: PriceMicros,
        size_micros: QtyMicros,
    },
    Trade {
        market_id: String,
        exchange: Exchange,
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        aggressor_side: OrderSide,
        price_micros: PriceMicros,
        size_micros: QtyMicros,
    },
    MarketStatus {
        market_id: String,
        exchange: Exchange,
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        status: MarketStatus,
    },
    Settlement {
        market_id: String,
        exchange: Exchange,
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        outcome: SettlementOutcome,
    },
}

impl MarketEvent {
    pub fn market_id(&self) -> &str {
        match self {
            MarketEvent::BookSnapshot { market_id, .. }
            | MarketEvent::BookDelta { market_id, .. }
            | MarketEvent::Trade { market_id, .. }
            | MarketEvent::MarketStatus { market_id, .. }
            | MarketEvent::Settlement { market_id, .. } => market_id,
        }
    }

    pub fn exchange(&self) -> Exchange {
        match self {
            MarketEvent::BookSnapshot { exchange, .. }
            | MarketEvent::BookDelta { exchange, .. }
            | MarketEvent::Trade { exchange, .. }
            | MarketEvent::MarketStatus { exchange, .. }
            | MarketEvent::Settlement { exchange, .. } => *exchange,
        }
    }
    pub fn exchange_ts_ms(&self) -> TimestampMs {
        match self {
            MarketEvent::BookSnapshot { exchange_ts_ms, .. }
            | MarketEvent::BookDelta { exchange_ts_ms, .. }
            | MarketEvent::Trade { exchange_ts_ms, .. }
            | MarketEvent::MarketStatus { exchange_ts_ms, .. }
            | MarketEvent::Settlement { exchange_ts_ms, .. } => *exchange_ts_ms,
        }
    }
    pub fn recv_ts_ms(&self) -> TimestampMs {
        match self {
            MarketEvent::BookSnapshot { recv_ts_ms, .. }
            | MarketEvent::BookDelta { recv_ts_ms, .. }
            | MarketEvent::Trade { recv_ts_ms, .. }
            | MarketEvent::MarketStatus { recv_ts_ms, .. }
            | MarketEvent::Settlement { recv_ts_ms, .. } => *recv_ts_ms,
        }
    }
}

pub trait MarketEventSource {
    fn next_event(&mut self) -> Option<MarketEvent>;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OrderCommand {
    Submit {
        order_id: String,
        strategy_id: String,
        market_id: String,
        side: OrderSide,
        price_micros: PriceMicros,
        qty_micros: QtyMicros,
        time_in_force: TimeInForce,
        post_only: bool,
        created_ts_ms: TimestampMs,
    },
    Cancel {
        order_id: String,
        strategy_id: String,
        market_id: String,
        created_ts_ms: TimestampMs,
    },
    Replace {
        order_id: String,
        strategy_id: String,
        market_id: String,
        new_price_micros: PriceMicros,
        new_qty_micros: QtyMicros,
        created_ts_ms: TimestampMs,
    },
}

impl OrderCommand {
    pub fn created_ts_ms(&self) -> TimestampMs {
        match self {
            OrderCommand::Submit { created_ts_ms, .. }
            | OrderCommand::Cancel { created_ts_ms, .. }
            | OrderCommand::Replace { created_ts_ms, .. } => *created_ts_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RejectReason {
    MarketNotOpen,
    BookStale,
    BookCrossed,
    InvalidPrice,
    InvalidTick,
    BelowMinSize,
    PostOnlyWouldCross,
    UnknownOrder,
    DuplicateOrder,
    OrderChanged,
    InsufficientCollateral,
    RiskLimitBreached,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulatedFill {
    pub order_id: String,
    pub strategy_id: String,
    pub market_id: String,
    pub exchange: Exchange,
    pub side: OrderSide,
    pub role: LiquidityRole,
    pub price_micros: PriceMicros,
    pub qty_micros: QtyMicros,
    pub fee_micros: UsdMicros,
    pub rebate_micros: UsdMicros,
    pub fill_ts_ms: TimestampMs,
    pub mid_at_fill_micros: Option<PriceMicros>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExecutionEvent {
    Accepted {
        order_id: String,
        strategy_id: String,
        market_id: String,
        ts_ms: TimestampMs,
        queue_ahead_micros: QtyMicros,
    },
    Rejected {
        order_id: String,
        strategy_id: String,
        market_id: String,
        ts_ms: TimestampMs,
        reason: RejectReason,
    },
    ReplaceRejected {
        order_id: String,
        strategy_id: String,
        market_id: String,
        ts_ms: TimestampMs,
        reason: RejectReason,
    },
    Canceled {
        order_id: String,
        strategy_id: String,
        market_id: String,
        ts_ms: TimestampMs,
        remaining_qty_micros: QtyMicros,
    },
    Replaced {
        order_id: String,
        strategy_id: String,
        market_id: String,
        ts_ms: TimestampMs,
        new_price_micros: PriceMicros,
        new_qty_micros: QtyMicros,
        queue_ahead_micros: QtyMicros,
    },
    Fill(SimulatedFill),
}

impl ExecutionEvent {
    pub fn strategy_id(&self) -> &str {
        match self {
            ExecutionEvent::Accepted { strategy_id, .. }
            | ExecutionEvent::ReplaceRejected { strategy_id, .. }
            | ExecutionEvent::Rejected { strategy_id, .. }
            | ExecutionEvent::Canceled { strategy_id, .. }
            | ExecutionEvent::Replaced { strategy_id, .. } => strategy_id,
            ExecutionEvent::Fill(fill) => &fill.strategy_id,
        }
    }
}
