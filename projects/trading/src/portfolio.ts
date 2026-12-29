import {
  PRICE_SCALE,
  QTY_SCALE,
  rawUsdMicros,
  type MarketId,
  type OrderSide,
  type PriceMicros,
  type QtyMicros,
  type SimulatedFill,
  type StrategyId,
  type UsdMicros,
} from './types.ts';

export interface MarketPosition {
  readonly marketId: MarketId;
  signedQtyMicros: number;
  avgEntryPriceMicros: number;
  realizedPnlMicros: number;
  feesPaidMicros: number;
  rebatesEarnedMicros: number;
}

export interface PortfolioSnapshot {
  readonly strategyId: StrategyId;
  readonly initialCapitalMicros: UsdMicros;
  readonly cashMicros: UsdMicros;
  readonly lockedCollateralMicros: UsdMicros;
  readonly realizedPnlMicros: UsdMicros;
  readonly unrealizedPnlMicros: UsdMicros;
  readonly feesPaidMicros: UsdMicros;
  readonly rebatesEarnedMicros: UsdMicros;
  readonly equityMicros: UsdMicros;
}

function mulContractPriceMicros(qtyMicros: number, priceMicros: number): number {
  return Math.round((qtyMicros * priceMicros) / QTY_SCALE);
}

export class VirtualPortfolio {
  readonly strategyId: StrategyId;
  readonly initialCapitalMicros: UsdMicros;
  private cashMicros: number;
  private realizedPnlMicros: number;
  private feesPaidMicros: number;
  private rebatesEarnedMicros: number;
  private readonly positions: Map<MarketId, MarketPosition>;
  private readonly orderLocks: Map<string, number>;

  constructor(strategyId: StrategyId, initialCapitalMicros: UsdMicros) {
    this.strategyId = strategyId;
    this.initialCapitalMicros = initialCapitalMicros;
    this.cashMicros = initialCapitalMicros;
    this.realizedPnlMicros = 0;
    this.feesPaidMicros = 0;
    this.rebatesEarnedMicros = 0;
    this.positions = new Map();
    this.orderLocks = new Map();
  }

  get freeCashMicros(): UsdMicros {
    return rawUsdMicros(this.cashMicros - this.totalLockedCollateralMicros());
  }

  totalLockedCollateralMicros(): number {
    let sum = 0;
    for (const amount of this.orderLocks.values()) {
      sum += amount;
    }
    return sum;
  }

  getPosition(marketId: MarketId): MarketPosition {
    const existing = this.positions.get(marketId);
    if (existing !== undefined) {
      return existing;
    }
    const created: MarketPosition = {
      marketId,
      signedQtyMicros: 0,
      avgEntryPriceMicros: 0,
      realizedPnlMicros: 0,
      feesPaidMicros: 0,
      rebatesEarnedMicros: 0,
    };
    this.positions.set(marketId, created);
    return created;
  }

  requiredOrderCollateralMicros(
    marketId: MarketId,
    side: OrderSide,
    priceMicros: PriceMicros,
    qtyMicros: QtyMicros,
  ): number {
    const pos = this.getPosition(marketId);
    if (side === 'buy') {
      const closingQty = pos.signedQtyMicros < 0 ? Math.min(qtyMicros, -pos.signedQtyMicros) : 0;
      const openingQty = qtyMicros - closingQty;
      return mulContractPriceMicros(openingQty, priceMicros);
    }
    const closingQty = pos.signedQtyMicros > 0 ? Math.min(qtyMicros, pos.signedQtyMicros) : 0;
    const openingQty = qtyMicros - closingQty;
    return mulContractPriceMicros(openingQty, PRICE_SCALE - priceMicros);
  }

  tryLockForOrder(
    orderId: string,
    marketId: MarketId,
    side: OrderSide,
    priceMicros: PriceMicros,
    qtyMicros: QtyMicros,
  ): boolean {
    const needed = this.requiredOrderCollateralMicros(marketId, side, priceMicros, qtyMicros);
    if (needed > this.freeCashMicros) {
      return false;
    }
    this.orderLocks.set(orderId, needed);
    return true;
  }

  releaseOrderLock(orderId: string): void {
    this.orderLocks.delete(orderId);
  }

  applyFill(fill: SimulatedFill): void {
    const pos = this.getPosition(fill.marketId);
    const fillQty = fill.qtyMicros as number;
    const fillPrice = fill.priceMicros as number;
    const netFee = fill.feeMicros - fill.rebateMicros;

    this.cashMicros -= netFee;
    this.feesPaidMicros += fill.feeMicros;
    this.rebatesEarnedMicros += fill.rebateMicros;
    pos.feesPaidMicros += fill.feeMicros;
    pos.rebatesEarnedMicros += fill.rebateMicros;

    const existingQty = pos.signedQtyMicros;
    const signedDelta = fill.side === 'buy' ? fillQty : -fillQty;

    if (existingQty === 0 || Math.sign(existingQty) === Math.sign(signedDelta)) {
      const unitCost = fill.side === 'buy' ? fillPrice : PRICE_SCALE - fillPrice;
      this.cashMicros -= mulContractPriceMicros(fillQty, unitCost);
      const absOld = Math.abs(existingQty);
      const absNew = absOld + fillQty;
      pos.avgEntryPriceMicros =
        absNew === 0
          ? 0
          : Math.round((pos.avgEntryPriceMicros * absOld + fillPrice * fillQty) / absNew);
      pos.signedQtyMicros = existingQty + signedDelta;
      return;
    }

    const closingQty = Math.min(Math.abs(existingQty), fillQty);
    const openingQty = fillQty - closingQty;

    if (existingQty > 0) {
      this.cashMicros += mulContractPriceMicros(closingQty, fillPrice);
      const pnl = mulContractPriceMicros(closingQty, fillPrice - pos.avgEntryPriceMicros);
      pos.realizedPnlMicros += pnl;
      this.realizedPnlMicros += pnl;
    } else {
      const releasedCollateral = mulContractPriceMicros(
        closingQty,
        PRICE_SCALE - pos.avgEntryPriceMicros,
      );
      const pnl = mulContractPriceMicros(closingQty, pos.avgEntryPriceMicros - fillPrice);
      this.cashMicros += releasedCollateral + pnl;
      pos.realizedPnlMicros += pnl;
      this.realizedPnlMicros += pnl;
    }

    if (openingQty > 0) {
      const unitCost = fill.side === 'buy' ? fillPrice : PRICE_SCALE - fillPrice;
      this.cashMicros -= mulContractPriceMicros(openingQty, unitCost);
      pos.signedQtyMicros = fill.side === 'buy' ? openingQty : -openingQty;
      pos.avgEntryPriceMicros = fillPrice;
    } else {
      pos.signedQtyMicros = existingQty + signedDelta;
      if (pos.signedQtyMicros === 0) {
        pos.avgEntryPriceMicros = 0;
      }
    }
  }

  applySettlement(marketId: MarketId, outcome: 'yes' | 'no' | 'void_50_50'): void {
    const pos = this.positions.get(marketId);
    if (pos === undefined || pos.signedQtyMicros === 0) {
      return;
    }
    const yesPayout =
      outcome === 'yes' ? PRICE_SCALE : outcome === 'no' ? 0 : Math.round(PRICE_SCALE / 2);

    if (pos.signedQtyMicros > 0) {
      const qty = pos.signedQtyMicros;
      const payout = mulContractPriceMicros(qty, yesPayout);
      const cost = mulContractPriceMicros(qty, pos.avgEntryPriceMicros);
      this.cashMicros += payout;
      const pnl = payout - cost;
      pos.realizedPnlMicros += pnl;
      this.realizedPnlMicros += pnl;
    } else {
      const qty = -pos.signedQtyMicros;
      const noPayout = PRICE_SCALE - yesPayout;
      const payout = mulContractPriceMicros(qty, noPayout);
      const cost = mulContractPriceMicros(qty, PRICE_SCALE - pos.avgEntryPriceMicros);
      this.cashMicros += payout;
      const pnl = payout - cost;
      pos.realizedPnlMicros += pnl;
      this.realizedPnlMicros += pnl;
    }

    pos.signedQtyMicros = 0;
    pos.avgEntryPriceMicros = 0;
  }

  snapshot(markPricesByMarket: ReadonlyMap<MarketId, PriceMicros | null>): PortfolioSnapshot {
    let positionValueMicros = 0;
    let unrealizedPnlMicros = 0;

    for (const pos of this.positions.values()) {
      if (pos.signedQtyMicros === 0) continue;
      const mark = markPricesByMarket.get(pos.marketId) ?? pos.avgEntryPriceMicros;
      if (pos.signedQtyMicros > 0) {
        const value = mulContractPriceMicros(pos.signedQtyMicros, mark);
        const cost = mulContractPriceMicros(pos.signedQtyMicros, pos.avgEntryPriceMicros);
        positionValueMicros += value;
        unrealizedPnlMicros += value - cost;
      } else {
        const qty = -pos.signedQtyMicros;
        const value = mulContractPriceMicros(qty, PRICE_SCALE - mark);
        const cost = mulContractPriceMicros(qty, PRICE_SCALE - pos.avgEntryPriceMicros);
        positionValueMicros += value;
        unrealizedPnlMicros += value - cost;
      }
    }

    const equityMicros = this.cashMicros + positionValueMicros;
    return {
      strategyId: this.strategyId,
      initialCapitalMicros: this.initialCapitalMicros,
      cashMicros: rawUsdMicros(this.cashMicros),
      lockedCollateralMicros: rawUsdMicros(this.totalLockedCollateralMicros()),
      realizedPnlMicros: rawUsdMicros(this.realizedPnlMicros),
      unrealizedPnlMicros: rawUsdMicros(unrealizedPnlMicros),
      feesPaidMicros: rawUsdMicros(this.feesPaidMicros),
      rebatesEarnedMicros: rawUsdMicros(this.rebatesEarnedMicros),
      equityMicros: rawUsdMicros(equityMicros),
    };
  }
}
