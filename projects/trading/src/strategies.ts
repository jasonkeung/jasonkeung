import type { Strategy, StrategyContext } from './engine.ts';
import {
  PRICE_SCALE,
  QTY_SCALE,
  parseOrderId,
  rawPriceMicros,
  toQtyMicros,
  type MarketEvent,
  type MarketId,
  type OrderCommand,
  type PriceMicros,
  type StrategyId,
} from './types.ts';

function alignToTick(priceMicros: number, tickSizeMicros: number, mode: 'floor' | 'ceil'): PriceMicros | null {
  const aligned =
    mode === 'floor'
      ? Math.floor(priceMicros / tickSizeMicros) * tickSizeMicros
      : Math.ceil(priceMicros / tickSizeMicros) * tickSizeMicros;
  if (aligned <= 0 || aligned >= PRICE_SCALE) {
    return null;
  }
  return rawPriceMicros(aligned);
}

export interface LeadLagParams {
  readonly id: StrategyId;
  readonly leaderMarketId: MarketId;
  readonly followerMarketId: MarketId;
  readonly minEdgeMicros: number;
  readonly orderSizeContracts: number;
  readonly postOnly: boolean;
  readonly maxInventoryContracts: number;
}

export class CrossExchangeLeadLagStrategy implements Strategy {
  readonly id: StrategyId;
  private readonly params: LeadLagParams;
  private orderCounter: number;

  constructor(params: LeadLagParams) {
    this.id = params.id;
    this.params = params;
    this.orderCounter = 0;
  }

  onMarketEvent(event: MarketEvent, ctx: StrategyContext): readonly OrderCommand[] {
    if (event.marketId !== this.params.leaderMarketId && event.marketId !== this.params.followerMarketId) {
      return [];
    }
    const leaderBook = ctx.books.get(this.params.leaderMarketId);
    const followerBook = ctx.books.get(this.params.followerMarketId);
    const followerMeta = ctx.markets.get(this.params.followerMarketId);
    if (leaderBook === undefined || followerBook === undefined || followerMeta === undefined) {
      return [];
    }

    const fairMicros = leaderBook.micropriceMicros();
    const followerBid = followerBook.bestBid();
    const followerAsk = followerBook.bestAsk();
    if (fairMicros === null || followerBid === null || followerAsk === null) {
      return [];
    }

    const commands: OrderCommand[] = [];
    const posContracts = ctx.getPositionQtyMicros(this.params.followerMarketId) / QTY_SCALE;
    const resting = ctx.restingOrders.filter((o) => o.marketId === this.params.followerMarketId);

    for (const order of resting) {
      const stale =
        (order.side === 'buy' && order.priceMicros > fairMicros - this.params.minEdgeMicros) ||
        (order.side === 'sell' && order.priceMicros < fairMicros + this.params.minEdgeMicros);
      if (stale) {
        commands.push({
          kind: 'cancel',
          orderId: order.orderId,
          strategyId: this.id,
          marketId: this.params.followerMarketId,
          createdTsMs: ctx.nowMs,
        });
      }
    }

    const hasRestingBuy = resting.some((o) => o.side === 'buy');
    const hasRestingSell = resting.some((o) => o.side === 'sell');

    if (
      !hasRestingBuy &&
      posContracts < this.params.maxInventoryContracts &&
      fairMicros - followerBid.priceMicros >= this.params.minEdgeMicros
    ) {
      const targetPrice = this.params.postOnly
        ? Math.min(fairMicros - this.params.minEdgeMicros, followerAsk.priceMicros - followerMeta.tickSizeMicros)
        : followerAsk.priceMicros;
      const tickPrice = alignToTick(targetPrice, followerMeta.tickSizeMicros, 'floor');
      if (tickPrice !== null && tickPrice < fairMicros) {
        this.orderCounter += 1;
        commands.push({
          kind: 'submit',
          orderId: parseOrderId(`${this.id}-ll-${this.orderCounter}`),
          strategyId: this.id,
          marketId: this.params.followerMarketId,
          side: 'buy',
          priceMicros: tickPrice,
          qtyMicros: toQtyMicros(this.params.orderSizeContracts),
          timeInForce: this.params.postOnly ? 'gtc' : 'ioc',
          postOnly: this.params.postOnly,
          createdTsMs: ctx.nowMs,
        });
      }
    }

    if (
      !hasRestingSell &&
      posContracts > -this.params.maxInventoryContracts &&
      followerAsk.priceMicros - fairMicros >= this.params.minEdgeMicros
    ) {
      const targetPrice = this.params.postOnly
        ? Math.max(fairMicros + this.params.minEdgeMicros, followerBid.priceMicros + followerMeta.tickSizeMicros)
        : followerBid.priceMicros;
      const tickPrice = alignToTick(targetPrice, followerMeta.tickSizeMicros, 'ceil');
      if (tickPrice !== null && tickPrice > fairMicros) {
        this.orderCounter += 1;
        commands.push({
          kind: 'submit',
          orderId: parseOrderId(`${this.id}-ll-${this.orderCounter}`),
          strategyId: this.id,
          marketId: this.params.followerMarketId,
          side: 'sell',
          priceMicros: tickPrice,
          qtyMicros: toQtyMicros(this.params.orderSizeContracts),
          timeInForce: this.params.postOnly ? 'gtc' : 'ioc',
          postOnly: this.params.postOnly,
          createdTsMs: ctx.nowMs,
        });
      }
    }

    return commands;
  }
}

export interface MarketMakerParams {
  readonly id: StrategyId;
  readonly marketId: MarketId;
  readonly halfSpreadMicros: number;
  readonly inventorySkewPerContractMicros: number;
  readonly orderSizeContracts: number;
  readonly maxInventoryContracts: number;
  readonly requoteThresholdMicros: number;
}

export class InventoryAwareMarketMaker implements Strategy {
  readonly id: StrategyId;
  private readonly params: MarketMakerParams;
  private orderCounter: number;

  constructor(params: MarketMakerParams) {
    this.id = params.id;
    this.params = params;
    this.orderCounter = 0;
  }

  onMarketEvent(event: MarketEvent, ctx: StrategyContext): readonly OrderCommand[] {
    if (event.marketId !== this.params.marketId) {
      return [];
    }
    if (event.kind !== 'book_snapshot' && event.kind !== 'book_delta') {
      return [];
    }
    const book = ctx.books.get(this.params.marketId);
    const meta = ctx.markets.get(this.params.marketId);
    if (book === undefined || meta === undefined) {
      return [];
    }
    const microprice = book.micropriceMicros();
    const bestBid = book.bestBid();
    const bestAsk = book.bestAsk();
    if (microprice === null || bestBid === null || bestAsk === null) {
      return [];
    }

    const posContracts = ctx.getPositionQtyMicros(this.params.marketId) / QTY_SCALE;
    const reservationPrice =
      microprice - posContracts * this.params.inventorySkewPerContractMicros;

    const desiredBid = alignToTick(
      Math.min(reservationPrice - this.params.halfSpreadMicros, bestAsk.priceMicros - meta.tickSizeMicros),
      meta.tickSizeMicros,
      'floor',
    );
    const desiredAsk = alignToTick(
      Math.max(reservationPrice + this.params.halfSpreadMicros, bestBid.priceMicros + meta.tickSizeMicros),
      meta.tickSizeMicros,
      'ceil',
    );

    const commands: OrderCommand[] = [];
    const resting = ctx.restingOrders.filter((o) => o.marketId === this.params.marketId);
    const currentBid = resting.find((o) => o.side === 'buy');
    const currentAsk = resting.find((o) => o.side === 'sell');

    if (posContracts < this.params.maxInventoryContracts && desiredBid !== null) {
      if (currentBid === undefined) {
        this.orderCounter += 1;
        commands.push({
          kind: 'submit',
          orderId: parseOrderId(`${this.id}-mm-${this.orderCounter}`),
          strategyId: this.id,
          marketId: this.params.marketId,
          side: 'buy',
          priceMicros: desiredBid,
          qtyMicros: toQtyMicros(this.params.orderSizeContracts),
          timeInForce: 'gtc',
          postOnly: true,
          createdTsMs: ctx.nowMs,
        });
      } else if (Math.abs(currentBid.priceMicros - desiredBid) >= this.params.requoteThresholdMicros) {
        commands.push({
          kind: 'cancel',
          orderId: currentBid.orderId,
          strategyId: this.id,
          marketId: this.params.marketId,
          createdTsMs: ctx.nowMs,
        });
      }
    } else if (currentBid !== undefined) {
      commands.push({
        kind: 'cancel',
        orderId: currentBid.orderId,
        strategyId: this.id,
        marketId: this.params.marketId,
        createdTsMs: ctx.nowMs,
      });
    }

    if (posContracts > -this.params.maxInventoryContracts && desiredAsk !== null) {
      if (currentAsk === undefined) {
        this.orderCounter += 1;
        commands.push({
          kind: 'submit',
          orderId: parseOrderId(`${this.id}-mm-${this.orderCounter}`),
          strategyId: this.id,
          marketId: this.params.marketId,
          side: 'sell',
          priceMicros: desiredAsk,
          qtyMicros: toQtyMicros(this.params.orderSizeContracts),
          timeInForce: 'gtc',
          postOnly: true,
          createdTsMs: ctx.nowMs,
        });
      } else if (Math.abs(currentAsk.priceMicros - desiredAsk) >= this.params.requoteThresholdMicros) {
        commands.push({
          kind: 'cancel',
          orderId: currentAsk.orderId,
          strategyId: this.id,
          marketId: this.params.marketId,
          createdTsMs: ctx.nowMs,
        });
      }
    } else if (currentAsk !== undefined) {
      commands.push({
        kind: 'cancel',
        orderId: currentAsk.orderId,
        strategyId: this.id,
        marketId: this.params.marketId,
        createdTsMs: ctx.nowMs,
      });
    }

    return commands;
  }
}

export interface BreakoutBaselineParams {
  readonly id: StrategyId;
  readonly marketId: MarketId;
  readonly lookbackMs: number;
  readonly minVolumeSpikeRatio: number;
  readonly orderSizeContracts: number;
  readonly maxSlippageMicros: number;
  readonly profitTargetMicros: number;
}

interface TradeSample {
  readonly tsMs: number;
  readonly priceMicros: number;
  readonly qtyMicros: number;
}

export class VolumeBreakoutBaseline implements Strategy {
  readonly id: StrategyId;
  private readonly params: BreakoutBaselineParams;
  private readonly history: TradeSample[];
  private entryPriceMicros: number | null;
  private orderCounter: number;

  constructor(params: BreakoutBaselineParams) {
    this.id = params.id;
    this.params = params;
    this.history = [];
    this.entryPriceMicros = null;
    this.orderCounter = 0;
  }

  onMarketEvent(event: MarketEvent, ctx: StrategyContext): readonly OrderCommand[] {
    if (event.marketId !== this.params.marketId || event.kind !== 'trade') {
      return [];
    }

    const cutoff = event.exchangeTsMs - this.params.lookbackMs;
    while (this.history.length > 0 && (this.history[0]?.tsMs ?? 0) < cutoff) {
      this.history.shift();
    }

    const priorHigh = this.history.reduce((max, s) => Math.max(max, s.priceMicros), 0);
    const avgTradeSize =
      this.history.length > 0
        ? this.history.reduce((sum, s) => sum + s.qtyMicros, 0) / this.history.length
        : 0;

    this.history.push({
      tsMs: event.exchangeTsMs,
      priceMicros: event.priceMicros,
      qtyMicros: event.sizeMicros,
    });

    const book = ctx.books.get(this.params.marketId);
    const meta = ctx.markets.get(this.params.marketId);
    if (book === undefined || meta === undefined) return [];

    const posMicros = ctx.getPositionQtyMicros(this.params.marketId);
    const bestBid = book.bestBid();
    const bestAsk = book.bestAsk();
    if (bestBid === null || bestAsk === null) return [];

    if (posMicros > 0 && this.entryPriceMicros !== null) {
      if (bestBid.priceMicros >= this.entryPriceMicros + this.params.profitTargetMicros) {
        this.orderCounter += 1;
        this.entryPriceMicros = null;
        return [
          {
            kind: 'submit',
            orderId: parseOrderId(`${this.id}-brk-${this.orderCounter}`),
            strategyId: this.id,
            marketId: this.params.marketId,
            side: 'sell',
            priceMicros: bestBid.priceMicros,
            qtyMicros: toQtyMicros(posMicros / QTY_SCALE),
            timeInForce: 'ioc',
            postOnly: false,
            createdTsMs: ctx.nowMs,
          },
        ];
      }
      return [];
    }

    if (
      posMicros === 0 &&
      priorHigh > 0 &&
      avgTradeSize > 0 &&
      event.priceMicros > priorHigh &&
      event.sizeMicros >= avgTradeSize * this.params.minVolumeSpikeRatio
    ) {
      const limitPrice = alignToTick(
        bestAsk.priceMicros + this.params.maxSlippageMicros,
        meta.tickSizeMicros,
        'floor',
      );
      if (limitPrice === null) return [];
      this.orderCounter += 1;
      this.entryPriceMicros = bestAsk.priceMicros;
      return [
        {
          kind: 'submit',
          orderId: parseOrderId(`${this.id}-brk-${this.orderCounter}`),
          strategyId: this.id,
          marketId: this.params.marketId,
          side: 'buy',
          priceMicros: limitPrice,
          qtyMicros: toQtyMicros(this.params.orderSizeContracts),
          timeInForce: 'ioc',
          postOnly: false,
          createdTsMs: ctx.nowMs,
        },
      ];
    }

    return [];
  }
}
