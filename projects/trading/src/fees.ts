import {
  PRICE_SCALE,
  QTY_SCALE,
  USD_SCALE,
  rawUsdMicros,
  type LiquidityRole,
  type MarketMetadata,
  type OrderSide,
  type PolymarketIntlCategory,
  type PriceMicros,
  type QtyMicros,
  type TimestampMs,
  type UsdMicros,
} from './types.ts';

export const POLYMARKET_US_API_PROMO_END_MS = Date.parse('2027-01-01T04:59:59.999Z');

export interface FeeScheduleConfig {
  readonly polymarketUsChannel: 'api' | 'web_tier1' | 'web_tier2' | 'web_tier3' | 'web_tier4';
  readonly polymarketUsMakerTier: 1 | 2 | 3 | 4;
  readonly polymarketUsTakerRebateTier: 1 | 2 | 3 | 4 | 5 | 6;
  readonly polymarketUsApplyApiPromo: boolean;
  readonly kalshiDirectMember: boolean;
}

export const DEFAULT_FEE_CONFIG: FeeScheduleConfig = {
  polymarketUsChannel: 'api',
  polymarketUsMakerTier: 1,
  polymarketUsTakerRebateTier: 1,
  polymarketUsApplyApiPromo: true,
  kalshiDirectMember: true,
};

export interface FeeComputation {
  readonly grossFeeMicros: UsdMicros;
  readonly rebateMicros: UsdMicros;
  readonly netFeeMicros: UsdMicros;
}

export interface OrderFeeState {
  polymarketUsCumulativeExactUsd: number;
  polymarketUsCumulativeChargedCents: number;
  kalshiRoundingAccumulatorMicros: number;
}

export function createOrderFeeState(): OrderFeeState {
  return {
    polymarketUsCumulativeExactUsd: 0,
    polymarketUsCumulativeChargedCents: 0,
    kalshiRoundingAccumulatorMicros: 0,
  };
}

export function bankersRoundToCents(dollars: number): number {
  const scaled = dollars * 100;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  const epsilon = 1e-12;
  if (Math.abs(diff - 0.5) <= epsilon) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(scaled);
}

function polymarketUsTakerTheta(channel: FeeScheduleConfig['polymarketUsChannel']): number {
  switch (channel) {
    case 'api':
    case 'web_tier4':
      return 0.0695;
    case 'web_tier1':
      return 0.11;
    case 'web_tier2':
      return 0.10;
    case 'web_tier3':
      return 0.09;
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}

function polymarketUsMakerRebateTheta(tier: FeeScheduleConfig['polymarketUsMakerTier']): number {
  switch (tier) {
    case 1:
      return 0;
    case 2:
      return 0.0035;
    case 3:
      return 0.007;
    case 4:
      return 0.0104;
    default: {
      const _exhaustive: never = tier;
      return _exhaustive;
    }
  }
}

function polymarketUsTakerRebateFraction(
  tier: FeeScheduleConfig['polymarketUsTakerRebateTier'],
  channel: FeeScheduleConfig['polymarketUsChannel'],
  applyApiPromo: boolean,
  tsMs: TimestampMs,
): number {
  if (channel === 'api' && applyApiPromo && tsMs <= POLYMARKET_US_API_PROMO_END_MS) {
    return 0.7;
  }
  switch (tier) {
    case 1:
      return 0;
    case 2:
      return 0.03;
    case 3:
      return 0.05;
    case 4:
      return 0.1;
    case 5:
      return 0.15;
    case 6:
      return 0.3;
    default: {
      const _exhaustive: never = tier;
      return _exhaustive;
    }
  }
}

function polymarketIntlTakerRate(category: PolymarketIntlCategory): number {
  switch (category) {
    case 'geopolitics':
      return 0;
    case 'crypto_other':
    case 'politics_other':
    case 'economics':
    case 'culture':
    case 'weather':
    case 'mentions':
      return 0.01;
    case 'crypto_btc_short':
    case 'sports':
    case 'finance':
    case 'tech':
    case 'politics_elections':
    case 'combos':
    case 'other':
      return 0.05;
    default: {
      const _exhaustive: never = category;
      return _exhaustive;
    }
  }
}

function computePolymarketUsFee(args: {
  readonly market: MarketMetadata;
  readonly side: OrderSide;
  readonly role: LiquidityRole;
  readonly priceMicros: PriceMicros;
  readonly qtyMicros: QtyMicros;
  readonly tsMs: TimestampMs;
  readonly config: FeeScheduleConfig;
  readonly orderState: OrderFeeState;
}): FeeComputation {
  const { market, side, role, priceMicros, qtyMicros, tsMs, config, orderState } = args;
  const contracts = qtyMicros / QTY_SCALE;
  const p = priceMicros / PRICE_SCALE;

  if (market.isCombo) {
    if (role === 'maker') {
      const exactFeeUsd = 0.03 * contracts * p * (1 - p);
      const feeCents = bankersRoundToCents(exactFeeUsd);
      const feeMicros = rawUsdMicros(feeCents * 10_000);
      return { grossFeeMicros: feeMicros, rebateMicros: rawUsdMicros(0), netFeeMicros: feeMicros };
    }
    const theta = polymarketUsTakerTheta(config.polymarketUsChannel);
    const x = side === 'buy' ? p : 1 - p;
    const exactFeeUsd =
      contracts * x * (theta * (1 - x) + 0.06 * Math.pow(1 - x, 4)) +
      0.6 * Math.pow(p, 8) * contracts * p * (1 - p);
    const feeCents = bankersRoundToCents(exactFeeUsd);
    const rebateFraction = polymarketUsTakerRebateFraction(
      config.polymarketUsTakerRebateTier,
      config.polymarketUsChannel,
      config.polymarketUsApplyApiPromo,
      tsMs,
    );
    const rebateCents = bankersRoundToCents((feeCents / 100) * rebateFraction);
    const grossFeeMicros = rawUsdMicros(feeCents * 10_000);
    const rebateMicros = rawUsdMicros(rebateCents * 10_000);
    return {
      grossFeeMicros,
      rebateMicros,
      netFeeMicros: rawUsdMicros(grossFeeMicros - rebateMicros),
    };
  }

  if (role === 'maker') {
    const makerRebateTheta = polymarketUsMakerRebateTheta(config.polymarketUsMakerTier);
    const exactRebateUsd = makerRebateTheta * contracts * p * (1 - p);
    const rebateCents = bankersRoundToCents(exactRebateUsd);
    const rebateMicros = rawUsdMicros(rebateCents * 10_000);
    return {
      grossFeeMicros: rawUsdMicros(0),
      rebateMicros,
      netFeeMicros: rawUsdMicros(rebateMicros === 0 ? 0 : -rebateMicros),
    };
  }

  const theta = polymarketUsTakerTheta(config.polymarketUsChannel);
  const exactFillFeeUsd = theta * contracts * p * (1 - p);
  const uncappedFillCents = bankersRoundToCents(exactFillFeeUsd);
  orderState.polymarketUsCumulativeExactUsd += exactFillFeeUsd;
  const maxCumulativeCents = bankersRoundToCents(orderState.polymarketUsCumulativeExactUsd);
  const remainingCapCents = Math.max(0, maxCumulativeCents - orderState.polymarketUsCumulativeChargedCents);
  const chargedCents = Math.min(uncappedFillCents, remainingCapCents);
  orderState.polymarketUsCumulativeChargedCents += chargedCents;

  const rebateFraction = polymarketUsTakerRebateFraction(
    config.polymarketUsTakerRebateTier,
    config.polymarketUsChannel,
    config.polymarketUsApplyApiPromo,
    tsMs,
  );
  const rebateCents = bankersRoundToCents((chargedCents / 100) * rebateFraction);
  const grossFeeMicros = rawUsdMicros(chargedCents * 10_000);
  const rebateMicros = rawUsdMicros(rebateCents * 10_000);
  return {
    grossFeeMicros,
    rebateMicros,
    netFeeMicros: rawUsdMicros(grossFeeMicros - rebateMicros),
  };
}

function computeKalshiFee(args: {
  readonly market: MarketMetadata;
  readonly side: OrderSide;
  readonly role: LiquidityRole;
  readonly priceMicros: PriceMicros;
  readonly qtyMicros: QtyMicros;
  readonly config: FeeScheduleConfig;
  readonly orderState: OrderFeeState;
}): FeeComputation {
  const { market, side, role, priceMicros, qtyMicros, config, orderState } = args;
  const contracts = qtyMicros / QTY_SCALE;
  const p = priceMicros / PRICE_SCALE;
  const coeff = role === 'taker' ? 0.07 : market.kalshiMakerFeeSeries ? 0.0175 : 0;
  const modelFeeUsd = market.kalshiFeeMultiplier * coeff * contracts * p * (1 - p);
  const scaledFee = modelFeeUsd * USD_SCALE;
  const nearestInt = Math.round(scaledFee);
  const tradeFeeMicros =
    Math.abs(scaledFee - nearestInt) <= 1e-6 ? nearestInt : Math.ceil(scaledFee);

  const revenueMicros = Math.round((side === 'buy' ? -1 : 1) * contracts * p * USD_SCALE);
  const gridMicros = config.kalshiDirectMember ? 100 : 10_000;
  const rawChange = revenueMicros - tradeFeeMicros;
  const alignedChange = Math.floor(rawChange / gridMicros) * gridMicros;
  const roundingFeeMicros = rawChange - alignedChange;

  orderState.kalshiRoundingAccumulatorMicros += roundingFeeMicros;
  const availableRebateSteps = Math.floor(orderState.kalshiRoundingAccumulatorMicros / gridMicros);
  const maxRebateSteps = Math.floor((tradeFeeMicros + roundingFeeMicros) / gridMicros);
  const rebateMicros = Math.min(availableRebateSteps, maxRebateSteps) * gridMicros;
  orderState.kalshiRoundingAccumulatorMicros -= rebateMicros;

  const grossFeeMicros = rawUsdMicros(tradeFeeMicros + roundingFeeMicros);
  const netFeeMicros = rawUsdMicros(grossFeeMicros - rebateMicros);
  return {
    grossFeeMicros,
    rebateMicros: rawUsdMicros(rebateMicros),
    netFeeMicros,
  };
}

function computePolymarketIntlFee(args: {
  readonly market: MarketMetadata;
  readonly role: LiquidityRole;
  readonly priceMicros: PriceMicros;
  readonly qtyMicros: QtyMicros;
}): FeeComputation {
  const { market, role, priceMicros, qtyMicros } = args;
  if (role === 'maker') {
    return {
      grossFeeMicros: rawUsdMicros(0),
      rebateMicros: rawUsdMicros(0),
      netFeeMicros: rawUsdMicros(0),
    };
  }
  const contracts = qtyMicros / QTY_SCALE;
  const p = priceMicros / PRICE_SCALE;
  const rate = polymarketIntlTakerRate(market.category);
  const feeMicros = rawUsdMicros(Math.round(contracts * rate * p * (1 - p) * USD_SCALE));
  return {
    grossFeeMicros: feeMicros,
    rebateMicros: rawUsdMicros(0),
    netFeeMicros: feeMicros,
  };
}

export function computeFillFee(args: {
  readonly market: MarketMetadata;
  readonly side: OrderSide;
  readonly role: LiquidityRole;
  readonly priceMicros: PriceMicros;
  readonly qtyMicros: QtyMicros;
  readonly tsMs: TimestampMs;
  readonly config: FeeScheduleConfig;
  readonly orderState: OrderFeeState;
}): FeeComputation {
  switch (args.market.exchange) {
    case 'polymarket_us':
      return computePolymarketUsFee(args);
    case 'kalshi':
      return computeKalshiFee(args);
    case 'polymarket_intl':
      return computePolymarketIntlFee(args);
    default: {
      const _exhaustive: never = args.market.exchange;
      return _exhaustive;
    }
  }
}
