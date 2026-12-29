export const PRICE_SCALE = 1_000_000;
export const QTY_SCALE = 1_000_000;
export const USD_SCALE = 1_000_000;

export type Exchange = 'polymarket_us' | 'kalshi' | 'polymarket_intl';
export type BookSide = 'bid' | 'ask';
export type OrderSide = 'buy' | 'sell';
export type TimeInForce = 'gtc' | 'ioc';
export type LiquidityRole = 'maker' | 'taker';
export type MarketStatus = 'pre_open' | 'open' | 'suspended' | 'halted' | 'expired';
export type QueueModel = 'conservative' | 'probabilistic' | 'optimistic';

export type MarketId = string & { readonly __brand: 'MarketId' };
export type OrderId = string & { readonly __brand: 'OrderId' };
export type StrategyId = string & { readonly __brand: 'StrategyId' };
export type EventGroupId = string & { readonly __brand: 'EventGroupId' };

export type PriceMicros = number & { readonly __brand: 'PriceMicros' };
export type QtyMicros = number & { readonly __brand: 'QtyMicros' };
export type UsdMicros = number & { readonly __brand: 'UsdMicros' };
export type TimestampMs = number & { readonly __brand: 'TimestampMs' };

export function parseMarketId(value: string): MarketId {
  if (value.trim().length === 0) {
    throw new Error('MarketId must be non-empty');
  }
  return value as MarketId;
}

export function parseOrderId(value: string): OrderId {
  if (value.trim().length === 0) {
    throw new Error('OrderId must be non-empty');
  }
  return value as OrderId;
}

export function parseStrategyId(value: string): StrategyId {
  if (value.trim().length === 0) {
    throw new Error('StrategyId must be non-empty');
  }
  return value as StrategyId;
}

export function parseEventGroupId(value: string): EventGroupId {
  if (value.trim().length === 0) {
    throw new Error('EventGroupId must be non-empty');
  }
  return value as EventGroupId;
}

export function toPriceMicros(dollars: number): PriceMicros {
  const micros = Math.round(dollars * PRICE_SCALE);
  if (!Number.isSafeInteger(micros) || micros < 0 || micros > PRICE_SCALE) {
    throw new Error(`Price out of [0, 1] bounds: ${dollars}`);
  }
  return micros as PriceMicros;
}

export function toQtyMicros(contracts: number): QtyMicros {
  const micros = Math.round(contracts * QTY_SCALE);
  if (!Number.isSafeInteger(micros) || micros < 0) {
    throw new Error(`Quantity must be non-negative: ${contracts}`);
  }
  return micros as QtyMicros;
}

export function toUsdMicros(dollars: number): UsdMicros {
  const micros = Math.round(dollars * USD_SCALE);
  if (!Number.isSafeInteger(micros)) {
    throw new Error(`USD amount must be a safe integer in micros: ${dollars}`);
  }
  return micros as UsdMicros;
}

export function toTimestampMs(epochMs: number): TimestampMs {
  if (!Number.isSafeInteger(epochMs) || epochMs < 0) {
    throw new Error(`Timestamp must be a non-negative integer: ${epochMs}`);
  }
  return epochMs as TimestampMs;
}

export function rawPriceMicros(micros: number): PriceMicros {
  if (!Number.isSafeInteger(micros) || micros < 0 || micros > PRICE_SCALE) {
    throw new Error(`PriceMicros out of bounds: ${micros}`);
  }
  return micros as PriceMicros;
}

export function rawQtyMicros(micros: number): QtyMicros {
  if (!Number.isSafeInteger(micros) || micros < 0) {
    throw new Error(`QtyMicros out of bounds: ${micros}`);
  }
  return micros as QtyMicros;
}

export function rawUsdMicros(micros: number): UsdMicros {
  if (!Number.isSafeInteger(micros)) {
    throw new Error(`UsdMicros out of bounds: ${micros}`);
  }
  return micros as UsdMicros;
}

export function fromPriceMicros(price: PriceMicros): number {
  return price / PRICE_SCALE;
}

export function fromQtyMicros(qty: QtyMicros): number {
  return qty / QTY_SCALE;
}

export function fromUsdMicros(usd: UsdMicros): number {
  return usd / USD_SCALE;
}

export interface PriceLevel {
  readonly priceMicros: PriceMicros;
  readonly sizeMicros: QtyMicros;
}

export type PolymarketIntlCategory =
  | 'crypto_btc_short'
  | 'crypto_other'
  | 'sports'
  | 'finance'
  | 'tech'
  | 'politics_elections'
  | 'politics_other'
  | 'economics'
  | 'culture'
  | 'weather'
  | 'mentions'
  | 'geopolitics'
  | 'combos'
  | 'other';

export interface MarketMetadata {
  readonly marketId: MarketId;
  readonly exchange: Exchange;
  readonly symbol: string;
  readonly eventGroupId: EventGroupId;
  readonly category: PolymarketIntlCategory;
  readonly tickSizeMicros: PriceMicros;
  readonly minOrderSizeMicros: QtyMicros;
  readonly isCombo: boolean;
  readonly kalshiFeeMultiplier: number;
  readonly kalshiMakerFeeSeries: boolean;
}

export type MarketEvent =
  | {
      readonly kind: 'book_snapshot';
      readonly marketId: MarketId;
      readonly exchange: Exchange;
      readonly exchangeTsMs: TimestampMs;
      readonly recvTsMs: TimestampMs;
      readonly seq: number | null;
      readonly bids: readonly PriceLevel[];
      readonly asks: readonly PriceLevel[];
    }
  | {
      readonly kind: 'book_delta';
      readonly marketId: MarketId;
      readonly exchange: Exchange;
      readonly exchangeTsMs: TimestampMs;
      readonly recvTsMs: TimestampMs;
      readonly seq: number;
      readonly side: BookSide;
      readonly priceMicros: PriceMicros;
      readonly sizeMicros: QtyMicros;
    }
  | {
      readonly kind: 'trade';
      readonly marketId: MarketId;
      readonly exchange: Exchange;
      readonly exchangeTsMs: TimestampMs;
      readonly recvTsMs: TimestampMs;
      readonly aggressorSide: OrderSide;
      readonly priceMicros: PriceMicros;
      readonly sizeMicros: QtyMicros;
    }
  | {
      readonly kind: 'market_status';
      readonly marketId: MarketId;
      readonly exchange: Exchange;
      readonly exchangeTsMs: TimestampMs;
      readonly recvTsMs: TimestampMs;
      readonly status: MarketStatus;
    }
  | {
      readonly kind: 'settlement';
      readonly marketId: MarketId;
      readonly exchange: Exchange;
      readonly exchangeTsMs: TimestampMs;
      readonly recvTsMs: TimestampMs;
      readonly outcome: 'yes' | 'no' | 'void_50_50';
    };

export type OrderCommand =
  | {
      readonly kind: 'submit';
      readonly orderId: OrderId;
      readonly strategyId: StrategyId;
      readonly marketId: MarketId;
      readonly side: OrderSide;
      readonly priceMicros: PriceMicros;
      readonly qtyMicros: QtyMicros;
      readonly timeInForce: TimeInForce;
      readonly postOnly: boolean;
      readonly createdTsMs: TimestampMs;
    }
  | {
      readonly kind: 'cancel';
      readonly orderId: OrderId;
      readonly strategyId: StrategyId;
      readonly marketId: MarketId;
      readonly createdTsMs: TimestampMs;
    }
  | {
      readonly kind: 'replace';
      readonly orderId: OrderId;
      readonly strategyId: StrategyId;
      readonly marketId: MarketId;
      readonly newPriceMicros: PriceMicros;
      readonly newQtyMicros: QtyMicros;
      readonly createdTsMs: TimestampMs;
    };

export type RejectReason =
  | 'market_not_open'
  | 'book_stale'
  | 'book_crossed'
  | 'invalid_price'
  | 'invalid_tick'
  | 'below_min_size'
  | 'post_only_would_cross'
  | 'unknown_order'
  | 'insufficient_collateral'
  | 'risk_limit_breached';

export interface SimulatedFill {
  readonly orderId: OrderId;
  readonly strategyId: StrategyId;
  readonly marketId: MarketId;
  readonly exchange: Exchange;
  readonly side: OrderSide;
  readonly role: LiquidityRole;
  readonly priceMicros: PriceMicros;
  readonly qtyMicros: QtyMicros;
  readonly feeMicros: UsdMicros;
  readonly rebateMicros: UsdMicros;
  readonly fillTsMs: TimestampMs;
  readonly midAtFillMicros: PriceMicros | null;
}

export type ExecutionEvent =
  | { readonly kind: 'accepted'; readonly orderId: OrderId; readonly strategyId: StrategyId; readonly marketId: MarketId; readonly tsMs: TimestampMs; readonly queueAheadMicros: QtyMicros }
  | { readonly kind: 'rejected'; readonly orderId: OrderId; readonly strategyId: StrategyId; readonly marketId: MarketId; readonly tsMs: TimestampMs; readonly reason: RejectReason }
  | { readonly kind: 'canceled'; readonly orderId: OrderId; readonly strategyId: StrategyId; readonly marketId: MarketId; readonly tsMs: TimestampMs; readonly remainingQtyMicros: QtyMicros }
  | { readonly kind: 'replaced'; readonly orderId: OrderId; readonly strategyId: StrategyId; readonly marketId: MarketId; readonly tsMs: TimestampMs; readonly newPriceMicros: PriceMicros; readonly newQtyMicros: QtyMicros; readonly queueAheadMicros: QtyMicros }
  | { readonly kind: 'fill'; readonly fill: SimulatedFill };
