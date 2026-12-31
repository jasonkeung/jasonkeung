use trading_engine::fees::{FeeScheduleConfig, FillFeeInput, OrderFeeState, compute_fill_fee};
use trading_engine::types::{
    Exchange, LiquidityRole, MarketMetadata, OrderSide, PolymarketIntlCategory,
};

pub(crate) fn single_taker_cents(price: i64, buy: bool, category: PolymarketIntlCategory) -> i64 {
    let contract = MarketMetadata {
        market_id: String::new(),
        symbol: String::new(),
        exchange: Exchange::Kalshi,
        event_group_id: String::new(),
        category,
        tick_size_micros: 10_000,
        min_order_size_micros: 1_000_000,
        is_combo: false,
        kalshi_fee_multiplier: 1.,
        kalshi_maker_fee_series: false,
    };
    let config = FeeScheduleConfig {
        kalshi_direct_member: false,
        ..Default::default()
    };
    compute_fill_fee(
        &FillFeeInput {
            market: &contract,
            side: if buy { OrderSide::Buy } else { OrderSide::Sell },
            role: LiquidityRole::Taker,
            price_micros: price * 10_000,
            qty_micros: 1_000_000,
            ts_ms: 0,
            config: &config,
        },
        &mut OrderFeeState::default(),
    )
    .net_fee_micros
        / 10_000
}
