use crate::types::{
    Exchange, LiquidityRole, MarketMetadata, OrderSide, PRICE_SCALE, PolymarketIntlCategory,
    PriceMicros, QTY_SCALE, QtyMicros, TimestampMs, USD_SCALE, UsdMicros,
};

pub const POLYMARKET_US_API_PROMO_START_MS: TimestampMs = 1_795_237_260_000;
pub const POLYMARKET_US_API_PROMO_END_MS: TimestampMs = 1_798_779_599_999;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PolymarketUsChannel {
    Api,
    WebTier1,
    WebTier2,
    WebTier3,
    WebTier4,
}

#[derive(Debug, Clone, Copy)]
pub struct FeeScheduleConfig {
    pub polymarket_us_channel: PolymarketUsChannel,
    pub polymarket_us_maker_tier: u8,
    pub polymarket_us_taker_rebate_tier: u8,
    pub polymarket_us_apply_api_promo: bool,
    pub kalshi_direct_member: bool,
}

impl Default for FeeScheduleConfig {
    fn default() -> Self {
        Self {
            polymarket_us_channel: PolymarketUsChannel::Api,
            polymarket_us_maker_tier: 1,
            polymarket_us_taker_rebate_tier: 1,
            polymarket_us_apply_api_promo: true,
            kalshi_direct_member: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeComputation {
    pub gross_fee_micros: UsdMicros,
    pub rebate_micros: UsdMicros,
    pub net_fee_micros: UsdMicros,
}

#[derive(Debug, Clone, Default)]
pub struct OrderFeeState {
    pub polymarket_us_cumulative_exact_usd: f64,
    pub polymarket_us_cumulative_charged_cents: i64,
    pub kalshi_rounding_accumulator_micros: i64,
}

pub fn bankers_round_to_cents(dollars: f64) -> i64 {
    let scaled = dollars * 100.0;
    let floor = scaled.floor();
    let diff = scaled - floor;
    if (diff - 0.5).abs() <= 1e-12 {
        let f = floor as i64;
        if f % 2 == 0 { f } else { f + 1 }
    } else {
        scaled.round() as i64
    }
}

fn polymarket_us_taker_theta(channel: PolymarketUsChannel) -> f64 {
    match channel {
        PolymarketUsChannel::Api | PolymarketUsChannel::WebTier4 => 0.0695,
        PolymarketUsChannel::WebTier1 => 0.11,
        PolymarketUsChannel::WebTier2 => 0.10,
        PolymarketUsChannel::WebTier3 => 0.09,
    }
}

fn polymarket_us_maker_rebate_theta(tier: u8) -> f64 {
    match tier {
        2 => 0.0035,
        3 => 0.007,
        4 => 0.0104,
        _ => 0.0,
    }
}

fn polymarket_us_taker_rebate_fraction(
    tier: u8,
    channel: PolymarketUsChannel,
    apply_api_promo: bool,
    ts_ms: TimestampMs,
) -> f64 {
    if channel == PolymarketUsChannel::Api
        && apply_api_promo
        && (POLYMARKET_US_API_PROMO_START_MS..=POLYMARKET_US_API_PROMO_END_MS).contains(&ts_ms)
    {
        return 0.7;
    }
    match tier {
        2 => 0.03,
        3 => 0.05,
        4 => 0.10,
        5 => 0.15,
        6 => 0.30,
        _ => 0.0,
    }
}

fn polymarket_intl_taker_rate(category: PolymarketIntlCategory) -> f64 {
    match category {
        PolymarketIntlCategory::Geopolitics => 0.0,
        PolymarketIntlCategory::CryptoOther
        | PolymarketIntlCategory::PoliticsOther
        | PolymarketIntlCategory::Economics
        | PolymarketIntlCategory::Culture
        | PolymarketIntlCategory::Weather
        | PolymarketIntlCategory::Mentions => 0.01,
        PolymarketIntlCategory::CryptoBtcShort
        | PolymarketIntlCategory::Sports
        | PolymarketIntlCategory::Finance
        | PolymarketIntlCategory::Tech
        | PolymarketIntlCategory::PoliticsElections
        | PolymarketIntlCategory::Combos
        | PolymarketIntlCategory::Other => 0.05,
    }
}

pub struct FillFeeInput<'a> {
    pub market: &'a MarketMetadata,
    pub side: OrderSide,
    pub role: LiquidityRole,
    pub price_micros: PriceMicros,
    pub qty_micros: QtyMicros,
    pub ts_ms: TimestampMs,
    pub config: &'a FeeScheduleConfig,
}

pub fn compute_fill_fee(
    input: &FillFeeInput<'_>,
    order_state: &mut OrderFeeState,
) -> FeeComputation {
    match input.market.exchange {
        Exchange::PolymarketUs => compute_polymarket_us_fee(input, order_state),
        Exchange::Kalshi => compute_kalshi_fee(input, order_state),
        Exchange::PolymarketIntl => compute_polymarket_intl_fee(input),
    }
}

fn compute_polymarket_us_fee(
    input: &FillFeeInput<'_>,
    order_state: &mut OrderFeeState,
) -> FeeComputation {
    let market = input.market;
    let side = input.side;
    let role = input.role;
    let price_micros = input.price_micros;
    let qty_micros = input.qty_micros;
    let ts_ms = input.ts_ms;
    let config = input.config;
    let contracts = qty_micros as f64 / QTY_SCALE as f64;
    let p = price_micros as f64 / PRICE_SCALE as f64;

    if market.is_combo && role == LiquidityRole::Maker {
        let exact = 0.03 * contracts * p * (1.0 - p);
        let fee_micros = bankers_round_to_cents(exact) * 10_000;
        return FeeComputation {
            gross_fee_micros: fee_micros,
            rebate_micros: 0,
            net_fee_micros: fee_micros,
        };
    }
    if role == LiquidityRole::Maker {
        let rebate_theta = polymarket_us_maker_rebate_theta(config.polymarket_us_maker_tier);
        let exact_rebate = rebate_theta * contracts * p * (1.0 - p);
        let rebate_micros = bankers_round_to_cents(exact_rebate) * 10_000;
        return FeeComputation {
            gross_fee_micros: 0,
            rebate_micros,
            net_fee_micros: -rebate_micros,
        };
    }

    let theta = polymarket_us_taker_theta(config.polymarket_us_channel);
    let exact_fill_usd = if market.is_combo {
        let x = if side == OrderSide::Buy { p } else { 1.0 - p };
        contracts * x * (theta * (1.0 - x) + 0.06 * (1.0 - x).powi(4))
            + 0.6 * p.powi(8) * contracts * p * (1.0 - p)
    } else {
        theta * contracts * p * (1.0 - p)
    };
    let uncapped_cents = bankers_round_to_cents(exact_fill_usd);
    order_state.polymarket_us_cumulative_exact_usd += exact_fill_usd;
    let max_cumulative_cents =
        bankers_round_to_cents(order_state.polymarket_us_cumulative_exact_usd);
    let remaining_cap =
        (max_cumulative_cents - order_state.polymarket_us_cumulative_charged_cents).max(0);
    let charged_cents = uncapped_cents.min(remaining_cap);
    order_state.polymarket_us_cumulative_charged_cents += charged_cents;

    let rebate_frac = polymarket_us_taker_rebate_fraction(
        config.polymarket_us_taker_rebate_tier,
        config.polymarket_us_channel,
        config.polymarket_us_apply_api_promo,
        ts_ms,
    );
    let rebate_cents = bankers_round_to_cents((charged_cents as f64 / 100.0) * rebate_frac);
    let gross_fee_micros = charged_cents * 10_000;
    let rebate_micros = rebate_cents * 10_000;
    FeeComputation {
        gross_fee_micros,
        rebate_micros,
        net_fee_micros: gross_fee_micros - rebate_micros,
    }
}

fn compute_kalshi_fee(input: &FillFeeInput<'_>, order_state: &mut OrderFeeState) -> FeeComputation {
    let market = input.market;
    let side = input.side;
    let role = input.role;
    let price_micros = input.price_micros;
    let qty_micros = input.qty_micros;
    let config = input.config;
    let contracts = qty_micros as f64 / QTY_SCALE as f64;
    let p = price_micros as f64 / PRICE_SCALE as f64;
    let coeff = match role {
        LiquidityRole::Taker => 0.07,
        LiquidityRole::Maker => {
            if market.kalshi_maker_fee_series {
                0.0175
            } else {
                0.0
            }
        }
    };
    let scaled_fee =
        market.kalshi_fee_multiplier * coeff * contracts * p * (1.0 - p) * USD_SCALE as f64;
    let nearest_int = scaled_fee.round();
    let trade_fee_micros = if (scaled_fee - nearest_int).abs() <= 1e-6 {
        nearest_int as i64
    } else {
        scaled_fee.ceil() as i64
    };

    let revenue_sign = if side == OrderSide::Buy { -1.0 } else { 1.0 };
    let revenue_micros = (revenue_sign * contracts * p * USD_SCALE as f64).round() as i64;
    let grid_micros: i64 = if config.kalshi_direct_member {
        100
    } else {
        10_000
    };
    let raw_change = revenue_micros - trade_fee_micros;
    let aligned_change = raw_change.div_euclid(grid_micros) * grid_micros;
    let rounding_fee_micros = raw_change - aligned_change;

    order_state.kalshi_rounding_accumulator_micros += rounding_fee_micros;
    let available_steps = order_state.kalshi_rounding_accumulator_micros / grid_micros;
    let max_steps = (trade_fee_micros + rounding_fee_micros) / grid_micros;
    let rebate_micros = available_steps.min(max_steps) * grid_micros;
    order_state.kalshi_rounding_accumulator_micros -= rebate_micros;

    let gross_fee_micros = trade_fee_micros + rounding_fee_micros;
    FeeComputation {
        gross_fee_micros,
        rebate_micros,
        net_fee_micros: gross_fee_micros - rebate_micros,
    }
}

fn compute_polymarket_intl_fee(input: &FillFeeInput<'_>) -> FeeComputation {
    let market = input.market;
    let role = input.role;
    let price_micros = input.price_micros;
    let qty_micros = input.qty_micros;
    if role == LiquidityRole::Maker {
        return FeeComputation {
            gross_fee_micros: 0,
            rebate_micros: 0,
            net_fee_micros: 0,
        };
    }
    let contracts = qty_micros as f64 / QTY_SCALE as f64;
    let p = price_micros as f64 / PRICE_SCALE as f64;
    let rate = polymarket_intl_taker_rate(market.category);
    let exact = contracts * rate * p * (1.0 - p);
    let fee_micros = if exact > 0.0 {
        ((exact * 100_000.0).round() as i64).max(1) * 10
    } else {
        0
    };
    FeeComputation {
        gross_fee_micros: fee_micros,
        rebate_micros: 0,
        net_fee_micros: fee_micros,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{from_micros, to_price_micros, to_qty_micros};

    fn test_market(exchange: Exchange) -> MarketMetadata {
        MarketMetadata {
            market_id: "test:mkt".to_string(),
            exchange,
            symbol: "TEST".to_string(),
            event_group_id: "evt-1".to_string(),
            category: PolymarketIntlCategory::Economics,
            tick_size_micros: to_price_micros(0.001),
            min_order_size_micros: to_qty_micros(1.0),
            is_combo: false,
            kalshi_fee_multiplier: 1.0,
            kalshi_maker_fee_series: false,
        }
    }

    #[test]
    fn bankers_rounding_half_to_even() {
        assert_eq!(bankers_round_to_cents(0.025), 2);
        assert_eq!(bankers_round_to_cents(0.035), 4);
        assert_eq!(bankers_round_to_cents(0.5625), 56);
    }

    #[test]
    fn polymarket_us_straight_official_examples() {
        let market = test_market(Exchange::PolymarketUs);
        let ts_2027 = POLYMARKET_US_API_PROMO_END_MS + 86_400_000;
        let cfg = FeeScheduleConfig::default();
        let tier4 = FeeScheduleConfig {
            polymarket_us_maker_tier: 4,
            ..cfg
        };

        let cases = [
            (OrderSide::Buy, 0.10, 0.63, 0.09),
            (OrderSide::Buy, 0.65, 1.58, 0.24),
            (OrderSide::Sell, 0.30, 1.46, 0.22),
            (OrderSide::Sell, 0.90, 0.63, 0.09),
            (OrderSide::Buy, 0.50, 1.74, 0.26),
        ];

        for (side, price, expected_taker, expected_rebate) in cases {
            let taker = compute_fill_fee(
                &FillFeeInput {
                    market: &market,
                    side,
                    role: LiquidityRole::Taker,
                    price_micros: to_price_micros(price),
                    qty_micros: to_qty_micros(100.0),
                    ts_ms: ts_2027,
                    config: &cfg,
                },
                &mut OrderFeeState::default(),
            );
            assert_eq!(from_micros(taker.gross_fee_micros), expected_taker);
            assert_eq!(taker.rebate_micros, 0);

            let maker_t1 = compute_fill_fee(
                &FillFeeInput {
                    market: &market,
                    side,
                    role: LiquidityRole::Maker,
                    price_micros: to_price_micros(price),
                    qty_micros: to_qty_micros(100.0),
                    ts_ms: ts_2027,
                    config: &cfg,
                },
                &mut OrderFeeState::default(),
            );
            assert_eq!(maker_t1.net_fee_micros, 0);

            let maker_t4 = compute_fill_fee(
                &FillFeeInput {
                    market: &market,
                    side,
                    role: LiquidityRole::Maker,
                    price_micros: to_price_micros(price),
                    qty_micros: to_qty_micros(100.0),
                    ts_ms: ts_2027,
                    config: &tier4,
                },
                &mut OrderFeeState::default(),
            );
            assert_eq!(from_micros(maker_t4.rebate_micros), expected_rebate);
            assert_eq!(from_micros(maker_t4.net_fee_micros), -expected_rebate);
        }
    }

    #[test]
    fn polymarket_us_promo_expiry_boundary() {
        let market = test_market(Exchange::PolymarketUs);
        let cfg = FeeScheduleConfig::default();

        let before = compute_fill_fee(
            &FillFeeInput {
                market: &market,
                side: OrderSide::Buy,
                role: LiquidityRole::Taker,
                price_micros: to_price_micros(0.50),
                qty_micros: to_qty_micros(100.0),
                ts_ms: POLYMARKET_US_API_PROMO_END_MS,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(from_micros(before.gross_fee_micros), 1.74);
        assert_eq!(from_micros(before.rebate_micros), 1.22);
        assert_eq!(from_micros(before.net_fee_micros), 0.52);

        let after = compute_fill_fee(
            &FillFeeInput {
                market: &market,
                side: OrderSide::Buy,
                role: LiquidityRole::Taker,
                price_micros: to_price_micros(0.50),
                qty_micros: to_qty_micros(100.0),
                ts_ms: POLYMARKET_US_API_PROMO_END_MS + 1,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(after.rebate_micros, 0);
        assert_eq!(from_micros(after.net_fee_micros), 1.74);
    }

    #[test]
    fn polymarket_us_combo_official_examples() {
        let mut combo = test_market(Exchange::PolymarketUs);
        combo.is_combo = true;
        let ts = POLYMARKET_US_API_PROMO_END_MS + 86_400_000;
        let cfg = FeeScheduleConfig::default();

        let ex1_t = compute_fill_fee(
            &FillFeeInput {
                market: &combo,
                side: OrderSide::Buy,
                role: LiquidityRole::Taker,
                price_micros: to_price_micros(0.10),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        let ex1_m = compute_fill_fee(
            &FillFeeInput {
                market: &combo,
                side: OrderSide::Sell,
                role: LiquidityRole::Maker,
                price_micros: to_price_micros(0.10),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(from_micros(ex1_t.net_fee_micros), 1.02);
        assert_eq!(from_micros(ex1_m.net_fee_micros), 0.27);

        let ex2_t = compute_fill_fee(
            &FillFeeInput {
                market: &combo,
                side: OrderSide::Buy,
                role: LiquidityRole::Taker,
                price_micros: to_price_micros(0.25),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        let ex2_m = compute_fill_fee(
            &FillFeeInput {
                market: &combo,
                side: OrderSide::Sell,
                role: LiquidityRole::Maker,
                price_micros: to_price_micros(0.25),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(from_micros(ex2_t.net_fee_micros), 1.78);
        assert_eq!(from_micros(ex2_m.net_fee_micros), 0.56);

        let ex3_t = compute_fill_fee(
            &FillFeeInput {
                market: &combo,
                side: OrderSide::Sell,
                role: LiquidityRole::Taker,
                price_micros: to_price_micros(0.75),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(from_micros(ex3_t.net_fee_micros), 2.90);
    }

    #[test]
    fn polymarket_us_multifill_cumulative_cap() {
        let market = test_market(Exchange::PolymarketUs);
        let ts = POLYMARKET_US_API_PROMO_END_MS + 86_400_000;
        let cfg = FeeScheduleConfig::default();
        let mut state = OrderFeeState::default();
        let mut total = 0;
        for _ in 0..10 {
            total += compute_fill_fee(
                &FillFeeInput {
                    market: &market,
                    side: OrderSide::Buy,
                    role: LiquidityRole::Taker,
                    price_micros: to_price_micros(0.50),
                    qty_micros: to_qty_micros(1.0),
                    ts_ms: ts,
                    config: &cfg,
                },
                &mut state,
            )
            .gross_fee_micros;
        }
        assert_eq!(total, 170_000);
    }

    #[test]
    fn kalshi_fees_and_rounding_accumulator() {
        let std_kalshi = test_market(Exchange::Kalshi);
        let mut exc_kalshi = test_market(Exchange::Kalshi);
        exc_kalshi.kalshi_maker_fee_series = true;
        let ts = POLYMARKET_US_API_PROMO_END_MS + 86_400_000;
        let cfg = FeeScheduleConfig::default();

        let taker = compute_fill_fee(
            &FillFeeInput {
                market: &std_kalshi,
                side: OrderSide::Buy,
                role: LiquidityRole::Taker,
                price_micros: to_price_micros(0.50),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(from_micros(taker.net_fee_micros), 1.75);

        let maker_std = compute_fill_fee(
            &FillFeeInput {
                market: &std_kalshi,
                side: OrderSide::Buy,
                role: LiquidityRole::Maker,
                price_micros: to_price_micros(0.50),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(maker_std.net_fee_micros, 0);

        let maker_exc = compute_fill_fee(
            &FillFeeInput {
                market: &exc_kalshi,
                side: OrderSide::Buy,
                role: LiquidityRole::Maker,
                price_micros: to_price_micros(0.50),
                qty_micros: to_qty_micros(100.0),
                ts_ms: ts,
                config: &cfg,
            },
            &mut OrderFeeState::default(),
        );
        assert_eq!(from_micros(maker_exc.net_fee_micros), 0.4375);

        let non_direct = FeeScheduleConfig {
            kalshi_direct_member: false,
            ..cfg
        };
        let mut state = OrderFeeState::default();
        let mut sum = 0;
        for _ in 0..4 {
            sum += compute_fill_fee(
                &FillFeeInput {
                    market: &std_kalshi,
                    side: OrderSide::Buy,
                    role: LiquidityRole::Taker,
                    price_micros: to_price_micros(0.50),
                    qty_micros: to_qty_micros(1.0),
                    ts_ms: ts,
                    config: &non_direct,
                },
                &mut state,
            )
            .net_fee_micros;
        }
        assert_eq!(from_micros(sum), 0.07);
    }

    #[test]
    fn polymarket_intl_categories() {
        let ts = POLYMARKET_US_API_PROMO_END_MS + 86_400_000;
        let cfg = FeeScheduleConfig::default();
        let mut sports = test_market(Exchange::PolymarketIntl);
        sports.category = PolymarketIntlCategory::Sports;
        let mut weather = test_market(Exchange::PolymarketIntl);
        weather.category = PolymarketIntlCategory::Weather;
        let mut geo = test_market(Exchange::PolymarketIntl);
        geo.category = PolymarketIntlCategory::Geopolitics;

        assert_eq!(
            from_micros(
                compute_fill_fee(
                    &FillFeeInput {
                        market: &sports,
                        side: OrderSide::Buy,
                        role: LiquidityRole::Taker,
                        price_micros: to_price_micros(0.50),
                        qty_micros: to_qty_micros(100.0),
                        ts_ms: ts,
                        config: &cfg,
                    },
                    &mut OrderFeeState::default(),
                )
                .net_fee_micros
            ),
            1.25
        );
        assert_eq!(
            from_micros(
                compute_fill_fee(
                    &FillFeeInput {
                        market: &weather,
                        side: OrderSide::Buy,
                        role: LiquidityRole::Taker,
                        price_micros: to_price_micros(0.50),
                        qty_micros: to_qty_micros(100.0),
                        ts_ms: ts,
                        config: &cfg,
                    },
                    &mut OrderFeeState::default(),
                )
                .net_fee_micros
            ),
            0.25
        );
        assert_eq!(
            compute_fill_fee(
                &FillFeeInput {
                    market: &geo,
                    side: OrderSide::Buy,
                    role: LiquidityRole::Taker,
                    price_micros: to_price_micros(0.50),
                    qty_micros: to_qty_micros(100.0),
                    ts_ms: ts,
                    config: &cfg,
                },
                &mut OrderFeeState::default(),
            )
            .net_fee_micros,
            0
        );
        assert_eq!(
            compute_fill_fee(
                &FillFeeInput {
                    market: &sports,
                    side: OrderSide::Buy,
                    role: LiquidityRole::Maker,
                    price_micros: to_price_micros(0.50),
                    qty_micros: to_qty_micros(100.0),
                    ts_ms: ts,
                    config: &cfg,
                },
                &mut OrderFeeState::default(),
            )
            .net_fee_micros,
            0
        );
    }

    #[test]
    fn promo_is_inclusive_and_combo_cap_and_intl_quantum_apply() {
        for (ts, expected) in [
            (POLYMARKET_US_API_PROMO_START_MS - 1, 0.),
            (POLYMARKET_US_API_PROMO_START_MS, 0.7),
            (POLYMARKET_US_API_PROMO_END_MS, 0.7),
            (POLYMARKET_US_API_PROMO_END_MS + 1, 0.),
        ] {
            assert_eq!(
                polymarket_us_taker_rebate_fraction(1, PolymarketUsChannel::Api, true, ts),
                expected
            );
        }
        let mut combo = test_market(Exchange::PolymarketUs);
        combo.is_combo = true;
        let intl = test_market(Exchange::PolymarketIntl);
        let mut state = OrderFeeState::default();
        let fee = |market: &MarketMetadata, qty_micros, state: &mut OrderFeeState| {
            compute_fill_fee(
                &FillFeeInput {
                    market,
                    side: OrderSide::Buy,
                    role: LiquidityRole::Taker,
                    price_micros: 500000,
                    qty_micros,
                    ts_ms: 0,
                    config: &Default::default(),
                },
                state,
            )
            .gross_fee_micros
        };
        let paid: i64 = (0..10).map(|_| fee(&combo, 300000, &mut state)).sum();
        assert_eq!(paid, 60000);
        assert_eq!(fee(&intl, 1, &mut state), 10);
        assert_eq!(fee(&intl, 1_003_000, &mut state), 2510);
    }
}
