import {
  PRICE_SCALE,
  rawPriceMicros,
  rawQtyMicros,
  type BookSide,
  type Exchange,
  type MarketId,
  type MarketStatus,
  type PriceLevel,
  type PriceMicros,
  type QtyMicros,
  type TimestampMs,
} from './types.ts';

export interface BookDiff {
  readonly side: BookSide;
  readonly priceMicros: PriceMicros;
  readonly prevSizeMicros: QtyMicros;
  readonly newSizeMicros: QtyMicros;
}

export class L2OrderBook {
  readonly marketId: MarketId;
  readonly exchange: Exchange;
  readonly bids: Map<number, number>;
  readonly asks: Map<number, number>;
  status: MarketStatus;
  lastExchangeTsMs: TimestampMs | null;
  lastRecvTsMs: TimestampMs | null;
  lastSeq: number | null;
  gapCount: number;
  crossedCount: number;

  constructor(marketId: MarketId, exchange: Exchange) {
    this.marketId = marketId;
    this.exchange = exchange;
    this.bids = new Map();
    this.asks = new Map();
    this.status = 'open';
    this.lastExchangeTsMs = null;
    this.lastRecvTsMs = null;
    this.lastSeq = null;
    this.gapCount = 0;
    this.crossedCount = 0;
  }

  applySnapshot(args: {
    readonly bids: readonly PriceLevel[];
    readonly asks: readonly PriceLevel[];
    readonly exchangeTsMs: TimestampMs;
    readonly recvTsMs: TimestampMs;
    readonly seq: number | null;
  }): readonly BookDiff[] {
    const diffs: BookDiff[] = [];

    const nextBids = new Map<number, number>();
    for (const level of args.bids) {
      if (level.sizeMicros > 0) {
        nextBids.set(level.priceMicros, level.sizeMicros);
      }
    }
    const nextAsks = new Map<number, number>();
    for (const level of args.asks) {
      if (level.sizeMicros > 0) {
        nextAsks.set(level.priceMicros, level.sizeMicros);
      }
    }

    collectSideDiffs('bid', this.bids, nextBids, diffs);
    collectSideDiffs('ask', this.asks, nextAsks, diffs);

    this.bids.clear();
    for (const [price, size] of nextBids) {
      this.bids.set(price, size);
    }
    this.asks.clear();
    for (const [price, size] of nextAsks) {
      this.asks.set(price, size);
    }

    this.lastExchangeTsMs = args.exchangeTsMs;
    this.lastRecvTsMs = args.recvTsMs;
    this.lastSeq = args.seq;
    if (this.isCrossed()) {
      this.crossedCount += 1;
    }
    return diffs;
  }

  applyDelta(args: {
    readonly side: BookSide;
    readonly priceMicros: PriceMicros;
    readonly sizeMicros: QtyMicros;
    readonly exchangeTsMs: TimestampMs;
    readonly recvTsMs: TimestampMs;
    readonly seq: number;
  }): { readonly diff: BookDiff; readonly seqGapDetected: boolean } {
    const seqGapDetected = this.lastSeq !== null && args.seq > this.lastSeq + 1;
    if (seqGapDetected) {
      this.gapCount += 1;
    }

    const sideMap = args.side === 'bid' ? this.bids : this.asks;
    const prevSize = sideMap.get(args.priceMicros) ?? 0;
    if (args.sizeMicros === 0) {
      sideMap.delete(args.priceMicros);
    } else {
      sideMap.set(args.priceMicros, args.sizeMicros);
    }

    this.lastExchangeTsMs = args.exchangeTsMs;
    this.lastRecvTsMs = args.recvTsMs;
    this.lastSeq = args.seq;
    if (this.isCrossed()) {
      this.crossedCount += 1;
    }

    return {
      diff: {
        side: args.side,
        priceMicros: args.priceMicros,
        prevSizeMicros: rawQtyMicros(prevSize),
        newSizeMicros: args.sizeMicros,
      },
      seqGapDetected,
    };
  }

  sizeAt(side: BookSide, priceMicros: PriceMicros): QtyMicros {
    const sideMap = side === 'bid' ? this.bids : this.asks;
    return rawQtyMicros(sideMap.get(priceMicros) ?? 0);
  }

  bestBid(): PriceLevel | null {
    let bestPrice = -1;
    let bestSize = 0;
    for (const [price, size] of this.bids) {
      if (size > 0 && price > bestPrice) {
        bestPrice = price;
        bestSize = size;
      }
    }
    if (bestPrice < 0) {
      return null;
    }
    return { priceMicros: rawPriceMicros(bestPrice), sizeMicros: rawQtyMicros(bestSize) };
  }

  bestAsk(): PriceLevel | null {
    let bestPrice = PRICE_SCALE + 1;
    let bestSize = 0;
    for (const [price, size] of this.asks) {
      if (size > 0 && price < bestPrice) {
        bestPrice = price;
        bestSize = size;
      }
    }
    if (bestPrice > PRICE_SCALE) {
      return null;
    }
    return { priceMicros: rawPriceMicros(bestPrice), sizeMicros: rawQtyMicros(bestSize) };
  }

  sortedLevels(side: BookSide, maxLevels?: number): readonly PriceLevel[] {
    const sideMap = side === 'bid' ? this.bids : this.asks;
    const entries: PriceLevel[] = [];
    for (const [price, size] of sideMap) {
      if (size > 0) {
        entries.push({ priceMicros: rawPriceMicros(price), sizeMicros: rawQtyMicros(size) });
      }
    }
    entries.sort((a, b) =>
      side === 'bid' ? b.priceMicros - a.priceMicros : a.priceMicros - b.priceMicros,
    );
    return maxLevels === undefined ? entries : entries.slice(0, maxLevels);
  }

  isCrossed(): boolean {
    const bid = this.bestBid();
    const ask = this.bestAsk();
    return bid !== null && ask !== null && bid.priceMicros >= ask.priceMicros;
  }

  isStale(nowMs: TimestampMs, maxAgeMs: number): boolean {
    if (this.lastRecvTsMs === null) {
      return true;
    }
    return nowMs - this.lastRecvTsMs > maxAgeMs;
  }

  midPriceMicros(): PriceMicros | null {
    const bid = this.bestBid();
    const ask = this.bestAsk();
    if (bid === null || ask === null || bid.priceMicros >= ask.priceMicros) {
      return null;
    }
    return rawPriceMicros(Math.round((bid.priceMicros + ask.priceMicros) / 2));
  }

  spreadMicros(): number | null {
    const bid = this.bestBid();
    const ask = this.bestAsk();
    if (bid === null || ask === null) {
      return null;
    }
    return ask.priceMicros - bid.priceMicros;
  }

  micropriceMicros(): PriceMicros | null {
    const bid = this.bestBid();
    const ask = this.bestAsk();
    if (bid === null || ask === null || bid.priceMicros >= ask.priceMicros) {
      return null;
    }
    const denom = bid.sizeMicros + ask.sizeMicros;
    if (denom === 0) {
      return this.midPriceMicros();
    }
    const weighted = (bid.priceMicros * ask.sizeMicros + ask.priceMicros * bid.sizeMicros) / denom;
    return rawPriceMicros(Math.round(weighted));
  }

  topImbalance(depthLevels = 1): number | null {
    const topBids = this.sortedLevels('bid', depthLevels);
    const topAsks = this.sortedLevels('ask', depthLevels);
    let bidQty = 0;
    let askQty = 0;
    for (const l of topBids) bidQty += l.sizeMicros;
    for (const l of topAsks) askQty += l.sizeMicros;
    const total = bidQty + askQty;
    if (total === 0) {
      return null;
    }
    return (bidQty - askQty) / total;
  }
}

export function normalizeBinaryYesNoBids(args: {
  readonly yesBids: readonly PriceLevel[];
  readonly noBids: readonly PriceLevel[];
}): { readonly bids: readonly PriceLevel[]; readonly asks: readonly PriceLevel[] } {
  const asks: PriceLevel[] = args.noBids.map((level) => ({
    priceMicros: rawPriceMicros(PRICE_SCALE - level.priceMicros),
    sizeMicros: level.sizeMicros,
  }));
  return { bids: args.yesBids, asks };
}

function collectSideDiffs(
  side: BookSide,
  prev: Map<number, number>,
  next: Map<number, number>,
  out: BookDiff[],
): void {
  for (const [price, prevSize] of prev) {
    const newSize = next.get(price) ?? 0;
    if (prevSize !== newSize) {
      out.push({
        side,
        priceMicros: rawPriceMicros(price),
        prevSizeMicros: rawQtyMicros(prevSize),
        newSizeMicros: rawQtyMicros(newSize),
      });
    }
  }
  for (const [price, newSize] of next) {
    if (!prev.has(price) && newSize > 0) {
      out.push({
        side,
        priceMicros: rawPriceMicros(price),
        prevSizeMicros: rawQtyMicros(0),
        newSizeMicros: rawQtyMicros(newSize),
      });
    }
  }
}
