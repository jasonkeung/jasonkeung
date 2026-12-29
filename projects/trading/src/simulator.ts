import {
  DEFAULT_FEE_CONFIG,
  computeFillFee,
  createOrderFeeState,
  type FeeScheduleConfig,
  type OrderFeeState,
} from './fees.ts';
import { L2OrderBook, type BookDiff } from './orderbook.ts';
import {
  PRICE_SCALE,
  rawQtyMicros,
  toTimestampMs,
  type BookSide,
  type ExecutionEvent,
  type MarketEvent,
  type MarketId,
  type MarketMetadata,
  type OrderCommand,
  type OrderId,
  type OrderSide,
  type PriceMicros,
  type QtyMicros,
  type QueueModel,
  type RejectReason,
  type StrategyId,
  type TimestampMs,
} from './types.ts';

export interface SimulatorConfig {
  readonly queueModel: QueueModel;
  readonly probabilisticAlpha: number;
  readonly submitLatencyMs: number;
  readonly cancelLatencyMs: number;
  readonly maxBookAgeMs: number;
  readonly feeConfig: FeeScheduleConfig;
}

export const DEFAULT_SIMULATOR_CONFIG: SimulatorConfig = {
  queueModel: 'conservative',
  probabilisticAlpha: 1,
  submitLatencyMs: 120,
  cancelLatencyMs: 120,
  maxBookAgeMs: 10_000,
  feeConfig: DEFAULT_FEE_CONFIG,
};

export interface RestingOrder {
  readonly orderId: OrderId;
  readonly strategyId: StrategyId;
  readonly marketId: MarketId;
  readonly side: OrderSide;
  priceMicros: PriceMicros;
  remainingQtyMicros: QtyMicros;
  queueAheadMicros: QtyMicros;
  readonly acceptedTsMs: TimestampMs;
  readonly feeState: OrderFeeState;
}

interface ScheduledCommand {
  readonly effectiveTsMs: TimestampMs;
  readonly seq: number;
  readonly command: OrderCommand;
}

export class ExecutionSimulator {
  readonly config: SimulatorConfig;
  readonly markets: Map<MarketId, MarketMetadata>;
  readonly books: Map<MarketId, L2OrderBook>;
  readonly restingOrders: Map<OrderId, RestingOrder>;
  private readonly pendingCommands: ScheduledCommand[];
  private readonly tradeConsumedByLevel: Map<string, number>;
  private commandSeq: number;

  constructor(markets: readonly MarketMetadata[], config: Partial<SimulatorConfig> = {}) {
    this.config = { ...DEFAULT_SIMULATOR_CONFIG, ...config };
    this.markets = new Map();
    this.books = new Map();
    this.restingOrders = new Map();
    this.pendingCommands = [];
    this.tradeConsumedByLevel = new Map();
    this.commandSeq = 0;

    for (const meta of markets) {
      this.markets.set(meta.marketId, meta);
      this.books.set(meta.marketId, new L2OrderBook(meta.marketId, meta.exchange));
    }
  }

  enqueueCommand(command: OrderCommand): void {
    const latencyMs =
      command.kind === 'cancel' ? this.config.cancelLatencyMs : this.config.submitLatencyMs;
    const effectiveTsMs = toTimestampMs(command.createdTsMs + latencyMs);
    this.commandSeq += 1;
    this.pendingCommands.push({ effectiveTsMs, seq: this.commandSeq, command });
    this.pendingCommands.sort((a, b) =>
      a.effectiveTsMs !== b.effectiveTsMs ? a.effectiveTsMs - b.effectiveTsMs : a.seq - b.seq,
    );
  }

  flushPendingUpTo(tsMs: TimestampMs): ExecutionEvent[] {
    const out: ExecutionEvent[] = [];
    while (this.pendingCommands.length > 0) {
      const next = this.pendingCommands[0];
      if (next === undefined || next.effectiveTsMs > tsMs) {
        break;
      }
      this.pendingCommands.shift();
      this.processCommand(next.command, next.effectiveTsMs, out);
    }
    return out;
  }

  processMarketEvent(event: MarketEvent): ExecutionEvent[] {
    const out = this.flushPendingUpTo(event.exchangeTsMs);
    const book = this.books.get(event.marketId);
    const meta = this.markets.get(event.marketId);
    if (book === undefined || meta === undefined) {
      return out;
    }

    switch (event.kind) {
      case 'market_status': {
        book.status = event.status;
        if (event.status === 'expired' || event.status === 'halted') {
          this.cancelAllForMarket(event.marketId, event.exchangeTsMs, out);
        }
        return out;
      }
      case 'settlement': {
        book.status = 'expired';
        this.cancelAllForMarket(event.marketId, event.exchangeTsMs, out);
        return out;
      }
      case 'book_snapshot': {
        const diffs = book.applySnapshot({
          bids: event.bids,
          asks: event.asks,
          exchangeTsMs: event.exchangeTsMs,
          recvTsMs: event.recvTsMs,
          seq: event.seq,
        });
        this.reconcileBookDiffs(meta, book, diffs, event.exchangeTsMs, out);
        return out;
      }
      case 'book_delta': {
        const { diff } = book.applyDelta({
          side: event.side,
          priceMicros: event.priceMicros,
          sizeMicros: event.sizeMicros,
          exchangeTsMs: event.exchangeTsMs,
          recvTsMs: event.recvTsMs,
          seq: event.seq,
        });
        this.reconcileBookDiffs(meta, book, [diff], event.exchangeTsMs, out);
        return out;
      }
      case 'trade': {
        this.reconcileTrade(meta, book, event, out);
        return out;
      }
      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  }

  getBook(marketId: MarketId): L2OrderBook | undefined {
    return this.books.get(marketId);
  }

  getRestingOrdersForStrategy(strategyId: StrategyId): readonly RestingOrder[] {
    const out: RestingOrder[] = [];
    for (const order of this.restingOrders.values()) {
      if (order.strategyId === strategyId) {
        out.push(order);
      }
    }
    return out;
  }

  private processCommand(command: OrderCommand, tsMs: TimestampMs, out: ExecutionEvent[]): void {
    switch (command.kind) {
      case 'cancel': {
        const existing = this.restingOrders.get(command.orderId);
        if (existing === undefined) {
          return;
        }
        this.restingOrders.delete(command.orderId);
        out.push({
          kind: 'canceled',
          orderId: existing.orderId,
          strategyId: existing.strategyId,
          marketId: existing.marketId,
          tsMs,
          remainingQtyMicros: existing.remainingQtyMicros,
        });
        return;
      }
      case 'replace': {
        const existing = this.restingOrders.get(command.orderId);
        const meta = this.markets.get(command.marketId);
        const book = this.books.get(command.marketId);
        if (existing === undefined || meta === undefined || book === undefined) {
          out.push({
            kind: 'rejected',
            orderId: command.orderId,
            strategyId: command.strategyId,
            marketId: command.marketId,
            tsMs,
            reason: 'unknown_order',
          });
          return;
        }
        const validationError = this.validateOrderParams(
          meta,
          book,
          command.newPriceMicros,
          command.newQtyMicros,
          tsMs,
        );
        if (validationError !== null) {
          out.push({
            kind: 'rejected',
            orderId: command.orderId,
            strategyId: command.strategyId,
            marketId: command.marketId,
            tsMs,
            reason: validationError,
          });
          return;
        }
        const samePrice = command.newPriceMicros === existing.priceMicros;
        const preservesPriority = samePrice && command.newQtyMicros <= existing.remainingQtyMicros;
        const bookSide = orderSideToBookSide(existing.side);
        const nextQueueAhead = preservesPriority
          ? existing.queueAheadMicros
          : book.sizeAt(bookSide, command.newPriceMicros);

        existing.priceMicros = command.newPriceMicros;
        existing.remainingQtyMicros = command.newQtyMicros;
        existing.queueAheadMicros = nextQueueAhead;
        out.push({
          kind: 'replaced',
          orderId: existing.orderId,
          strategyId: existing.strategyId,
          marketId: existing.marketId,
          tsMs,
          newPriceMicros: existing.priceMicros,
          newQtyMicros: existing.remainingQtyMicros,
          queueAheadMicros: existing.queueAheadMicros,
        });
        return;
      }
      case 'submit': {
        const meta = this.markets.get(command.marketId);
        const book = this.books.get(command.marketId);
        if (meta === undefined || book === undefined) {
          out.push({
            kind: 'rejected',
            orderId: command.orderId,
            strategyId: command.strategyId,
            marketId: command.marketId,
            tsMs,
            reason: 'market_not_open',
          });
          return;
        }
        const validationError = this.validateOrderParams(
          meta,
          book,
          command.priceMicros,
          command.qtyMicros,
          tsMs,
        );
        if (validationError !== null) {
          out.push({
            kind: 'rejected',
            orderId: command.orderId,
            strategyId: command.strategyId,
            marketId: command.marketId,
            tsMs,
            reason: validationError,
          });
          return;
        }

        const crosses = this.wouldCross(book, command.side, command.priceMicros);
        if (crosses && command.postOnly) {
          out.push({
            kind: 'rejected',
            orderId: command.orderId,
            strategyId: command.strategyId,
            marketId: command.marketId,
            tsMs,
            reason: 'post_only_would_cross',
          });
          return;
        }

        const feeState = createOrderFeeState();
        let remainingMicros = command.qtyMicros as number;

        if (crosses) {
          remainingMicros = this.executeTakerWalk(
            meta,
            book,
            command,
            feeState,
            tsMs,
            out,
          );
        }

        if (remainingMicros <= 0) {
          return;
        }

        if (command.timeInForce === 'ioc') {
          out.push({
            kind: 'canceled',
            orderId: command.orderId,
            strategyId: command.strategyId,
            marketId: command.marketId,
            tsMs,
            remainingQtyMicros: rawQtyMicros(remainingMicros),
          });
          return;
        }

        const bookSide = orderSideToBookSide(command.side);
        const queueAheadMicros = book.sizeAt(bookSide, command.priceMicros);
        this.restingOrders.set(command.orderId, {
          orderId: command.orderId,
          strategyId: command.strategyId,
          marketId: command.marketId,
          side: command.side,
          priceMicros: command.priceMicros,
          remainingQtyMicros: rawQtyMicros(remainingMicros),
          queueAheadMicros,
          acceptedTsMs: tsMs,
          feeState,
        });
        out.push({
          kind: 'accepted',
          orderId: command.orderId,
          strategyId: command.strategyId,
          marketId: command.marketId,
          tsMs,
          queueAheadMicros,
        });
        return;
      }
      default: {
        const _exhaustive: never = command;
        return _exhaustive;
      }
    }
  }

  private validateOrderParams(
    meta: MarketMetadata,
    book: L2OrderBook,
    priceMicros: PriceMicros,
    qtyMicros: QtyMicros,
    tsMs: TimestampMs,
  ): RejectReason | null {
    if (book.status !== 'open') {
      return 'market_not_open';
    }
    if (book.isStale(tsMs, this.config.maxBookAgeMs)) {
      return 'book_stale';
    }
    if (book.isCrossed()) {
      return 'book_crossed';
    }
    if (priceMicros <= 0 || priceMicros >= PRICE_SCALE) {
      return 'invalid_price';
    }
    if (priceMicros % meta.tickSizeMicros !== 0) {
      return 'invalid_tick';
    }
    if (qtyMicros < meta.minOrderSizeMicros) {
      return 'below_min_size';
    }
    return null;
  }

  private wouldCross(book: L2OrderBook, side: OrderSide, priceMicros: PriceMicros): boolean {
    if (side === 'buy') {
      const bestAsk = book.bestAsk();
      return bestAsk !== null && priceMicros >= bestAsk.priceMicros;
    }
    const bestBid = book.bestBid();
    return bestBid !== null && priceMicros <= bestBid.priceMicros;
  }

  private executeTakerWalk(
    meta: MarketMetadata,
    book: L2OrderBook,
    command: Extract<OrderCommand, { kind: 'submit' }>,
    feeState: OrderFeeState,
    tsMs: TimestampMs,
    out: ExecutionEvent[],
  ): number {
    const oppSide: BookSide = command.side === 'buy' ? 'ask' : 'bid';
    const levels = book.sortedLevels(oppSide);
    let remaining = command.qtyMicros as number;
    const midAtFillMicros = book.midPriceMicros();

    for (const level of levels) {
      if (remaining <= 0) break;
      const marketable =
        command.side === 'buy'
          ? level.priceMicros <= command.priceMicros
          : level.priceMicros >= command.priceMicros;
      if (!marketable) break;

      const fillQty = Math.min(remaining, level.sizeMicros);
      if (fillQty <= 0) continue;

      const fee = computeFillFee({
        market: meta,
        side: command.side,
        role: 'taker',
        priceMicros: level.priceMicros,
        qtyMicros: rawQtyMicros(fillQty),
        tsMs,
        config: this.config.feeConfig,
        orderState: feeState,
      });

      out.push({
        kind: 'fill',
        fill: {
          orderId: command.orderId,
          strategyId: command.strategyId,
          marketId: command.marketId,
          exchange: meta.exchange,
          side: command.side,
          role: 'taker',
          priceMicros: level.priceMicros,
          qtyMicros: rawQtyMicros(fillQty),
          feeMicros: fee.grossFeeMicros,
          rebateMicros: fee.rebateMicros,
          fillTsMs: tsMs,
          midAtFillMicros,
        },
      });
      remaining -= fillQty;
    }

    return remaining;
  }

  private reconcileTrade(
    meta: MarketMetadata,
    book: L2OrderBook,
    trade: Extract<MarketEvent, { kind: 'trade' }>,
    out: ExecutionEvent[],
  ): void {
    const passiveBookSide: BookSide = trade.aggressorSide === 'sell' ? 'bid' : 'ask';
    const levelKey = makeLevelKey(meta.marketId, passiveBookSide, trade.priceMicros);
    this.tradeConsumedByLevel.set(
      levelKey,
      (this.tradeConsumedByLevel.get(levelKey) ?? 0) + trade.sizeMicros,
    );

    const midAtFillMicros = book.midPriceMicros();
    for (const order of this.restingOrders.values()) {
      if (order.marketId !== meta.marketId) continue;
      const orderBookSide = orderSideToBookSide(order.side);
      if (orderBookSide !== passiveBookSide) continue;

      const tradedThrough =
        order.side === 'buy'
          ? trade.priceMicros < order.priceMicros
          : trade.priceMicros > order.priceMicros;

      if (tradedThrough) {
        this.emitMakerFill(meta, order, order.remainingQtyMicros, trade.exchangeTsMs, midAtFillMicros, out);
        continue;
      }

      if (trade.priceMicros !== order.priceMicros) continue;

      const aheadConsumed = Math.min(order.queueAheadMicros, trade.sizeMicros);
      order.queueAheadMicros = rawQtyMicros(order.queueAheadMicros - aheadConsumed);
      const overflow = trade.sizeMicros - aheadConsumed;
      if (overflow > 0) {
        const fillQty = Math.min(order.remainingQtyMicros, overflow);
        this.emitMakerFill(meta, order, rawQtyMicros(fillQty), trade.exchangeTsMs, midAtFillMicros, out);
      }
    }
  }

  private reconcileBookDiffs(
    meta: MarketMetadata,
    book: L2OrderBook,
    diffs: readonly BookDiff[],
    tsMs: TimestampMs,
    out: ExecutionEvent[],
  ): void {
    const bestBid = book.bestBid();
    const bestAsk = book.bestAsk();
    const midAtFillMicros = book.midPriceMicros();

    for (const order of this.restingOrders.values()) {
      if (order.marketId !== meta.marketId) continue;
      const crossedThrough =
        (order.side === 'buy' && bestAsk !== null && bestAsk.priceMicros <= order.priceMicros) ||
        (order.side === 'sell' && bestBid !== null && bestBid.priceMicros >= order.priceMicros);
      if (crossedThrough && !book.isCrossed()) {
        this.emitMakerFill(meta, order, order.remainingQtyMicros, tsMs, midAtFillMicros, out);
      }
    }

    for (const diff of diffs) {
      const levelKey = makeLevelKey(meta.marketId, diff.side, diff.priceMicros);
      const tradeConsumed = this.tradeConsumedByLevel.get(levelKey) ?? 0;
      this.tradeConsumedByLevel.set(levelKey, 0);

      const rawDrop = Math.max(0, diff.prevSizeMicros - diff.newSizeMicros);
      const netCancelMicros = Math.max(0, rawDrop - tradeConsumed);

      for (const order of this.restingOrders.values()) {
        if (order.marketId !== meta.marketId) continue;
        if (orderSideToBookSide(order.side) !== diff.side) continue;
        if (order.priceMicros !== diff.priceMicros) continue;

        if (netCancelMicros > 0) {
          const prevAhead = order.queueAheadMicros as number;
          const sizeAfterTrades = Math.max(0, diff.prevSizeMicros - tradeConsumed);
          const prevBehind = Math.max(0, sizeAfterTrades - prevAhead);
          const aheadCancel = attributeCancelAhead(
            this.config.queueModel,
            this.config.probabilisticAlpha,
            prevAhead,
            prevBehind,
            netCancelMicros,
          );
          order.queueAheadMicros = rawQtyMicros(Math.max(0, prevAhead - aheadCancel));
        }

        if (order.queueAheadMicros > diff.newSizeMicros) {
          order.queueAheadMicros = diff.newSizeMicros;
        }
      }
    }
  }

  private emitMakerFill(
    meta: MarketMetadata,
    order: RestingOrder,
    fillQtyMicros: QtyMicros,
    tsMs: TimestampMs,
    midAtFillMicros: PriceMicros | null,
    out: ExecutionEvent[],
  ): void {
    if (fillQtyMicros <= 0) return;

    const fee = computeFillFee({
      market: meta,
      side: order.side,
      role: 'maker',
      priceMicros: order.priceMicros,
      qtyMicros: fillQtyMicros,
      tsMs,
      config: this.config.feeConfig,
      orderState: order.feeState,
    });

    order.remainingQtyMicros = rawQtyMicros(order.remainingQtyMicros - fillQtyMicros);
    if (order.remainingQtyMicros === 0) {
      this.restingOrders.delete(order.orderId);
    }

    out.push({
      kind: 'fill',
      fill: {
        orderId: order.orderId,
        strategyId: order.strategyId,
        marketId: order.marketId,
        exchange: meta.exchange,
        side: order.side,
        role: 'maker',
        priceMicros: order.priceMicros,
        qtyMicros: fillQtyMicros,
        feeMicros: fee.grossFeeMicros,
        rebateMicros: fee.rebateMicros,
        fillTsMs: tsMs,
        midAtFillMicros,
      },
    });
  }

  private cancelAllForMarket(marketId: MarketId, tsMs: TimestampMs, out: ExecutionEvent[]): void {
    for (const order of this.restingOrders.values()) {
      if (order.marketId !== marketId) continue;
      this.restingOrders.delete(order.orderId);
      out.push({
        kind: 'canceled',
        orderId: order.orderId,
        strategyId: order.strategyId,
        marketId: order.marketId,
        tsMs,
        remainingQtyMicros: order.remainingQtyMicros,
      });
    }
  }
}

export function attributeCancelAhead(
  model: QueueModel,
  alpha: number,
  queueAhead: number,
  queueBehind: number,
  netCancel: number,
): number {
  if (queueAhead <= 0 || netCancel <= 0) {
    return 0;
  }
  switch (model) {
    case 'conservative':
      return Math.min(queueAhead, Math.max(0, netCancel - queueBehind));
    case 'optimistic':
      return Math.min(queueAhead, netCancel);
    case 'probabilistic': {
      const a = Math.pow(queueAhead, alpha);
      const b = Math.pow(queueBehind, alpha);
      const denom = a + b;
      const frac = denom > 0 ? a / denom : 1;
      return Math.min(queueAhead, Math.round(netCancel * frac));
    }
    default: {
      const _exhaustive: never = model;
      return _exhaustive;
    }
  }
}

function orderSideToBookSide(side: OrderSide): BookSide {
  return side === 'buy' ? 'bid' : 'ask';
}

function makeLevelKey(marketId: MarketId, side: BookSide, priceMicros: PriceMicros): string {
  return `${marketId}|${side}|${priceMicros}`;
}
