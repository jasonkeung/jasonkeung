import {
  PRICE_SCALE,
  QTY_SCALE,
  USD_SCALE,
  type MarketId,
  type PriceMicros,
  type SimulatedFill,
  type StrategyId,
  type TimestampMs,
} from './types.ts';

export const MARKOUT_HORIZONS_MS = [
  1_000,
  5_000,
  30_000,
  60_000,
  300_000,
  900_000,
] as const;

export type MarkoutHorizonMs = (typeof MARKOUT_HORIZONS_MS)[number];

export interface MarkoutStats {
  readonly horizonMs: MarkoutHorizonMs;
  readonly sampleCount: number;
  readonly meanMarkoutUsdPerContract: number;
  readonly meanAdverseSelectionUsdPerContract: number;
}

export interface StrategyAnalyticsReport {
  readonly strategyId: StrategyId;
  readonly initialCapitalUsd: number;
  readonly finalEquityUsd: number;
  readonly netPnlUsd: number;
  readonly grossPnlUsd: number;
  readonly feesPaidUsd: number;
  readonly rebatesEarnedUsd: number;
  readonly returnOnCapitalPct: number;
  readonly maxDrawdownPct: number;
  readonly sharpeRatio: number;
  readonly sortinoRatio: number;
  readonly totalSubmittedOrders: number;
  readonly filledOrders: number;
  readonly partialFillOrders: number;
  readonly fillRate: number;
  readonly partialFillRate: number;
  readonly makerVolumeUsd: number;
  readonly takerVolumeUsd: number;
  readonly fillCount: number;
  readonly markouts: readonly MarkoutStats[];
}

interface PendingMarkout {
  readonly fill: SimulatedFill;
  readonly targetTsMs: TimestampMs;
  readonly horizonMs: MarkoutHorizonMs;
}

export class StrategyAnalyticsTracker {
  readonly strategyId: StrategyId;
  readonly initialCapitalMicros: number;
  private submittedOrderIds: Set<string>;
  private orderSubmittedQty: Map<string, number>;
  private orderFilledQty: Map<string, number>;
  private makerVolumeUsd: number;
  private takerVolumeUsd: number;
  private fillCount: number;
  private peakEquityMicros: number;
  private maxDrawdownFrac: number;
  private equitySeries: number[];
  private pendingMarkouts: PendingMarkout[];
  private completedMarkouts: Map<MarkoutHorizonMs, number[]>;
  private completedAdverseSelection: Map<MarkoutHorizonMs, number[]>;

  constructor(strategyId: StrategyId, initialCapitalMicros: number) {
    this.strategyId = strategyId;
    this.initialCapitalMicros = initialCapitalMicros;
    this.submittedOrderIds = new Set();
    this.orderSubmittedQty = new Map();
    this.orderFilledQty = new Map();
    this.makerVolumeUsd = 0;
    this.takerVolumeUsd = 0;
    this.fillCount = 0;
    this.peakEquityMicros = initialCapitalMicros;
    this.maxDrawdownFrac = 0;
    this.equitySeries = [initialCapitalMicros];
    this.pendingMarkouts = [];
    this.completedMarkouts = new Map();
    this.completedAdverseSelection = new Map();
    for (const h of MARKOUT_HORIZONS_MS) {
      this.completedMarkouts.set(h, []);
      this.completedAdverseSelection.set(h, []);
    }
  }

  recordOrderSubmitted(orderId: string, qtyMicros: number): void {
    this.submittedOrderIds.add(orderId);
    this.orderSubmittedQty.set(orderId, qtyMicros);
  }

  recordFill(fill: SimulatedFill): void {
    this.fillCount += 1;
    const prev = this.orderFilledQty.get(fill.orderId) ?? 0;
    this.orderFilledQty.set(fill.orderId, prev + fill.qtyMicros);

    const contracts = fill.qtyMicros / QTY_SCALE;
    const price = fill.priceMicros / PRICE_SCALE;
    const premiumUsd = contracts * (fill.side === 'buy' ? price : 1 - price);
    if (fill.role === 'maker') {
      this.makerVolumeUsd += premiumUsd;
    } else {
      this.takerVolumeUsd += premiumUsd;
    }

    for (const horizonMs of MARKOUT_HORIZONS_MS) {
      this.pendingMarkouts.push({
        fill,
        targetTsMs: (fill.fillTsMs + horizonMs) as TimestampMs,
        horizonMs,
      });
    }
  }

  recordEquityPoint(equityMicros: number): void {
    this.equitySeries.push(equityMicros);
    if (equityMicros > this.peakEquityMicros) {
      this.peakEquityMicros = equityMicros;
    }
    if (this.peakEquityMicros > 0) {
      const dd = (this.peakEquityMicros - equityMicros) / this.peakEquityMicros;
      if (dd > this.maxDrawdownFrac) {
        this.maxDrawdownFrac = dd;
      }
    }
  }

  resolveMarkouts(tsMs: TimestampMs, midsByMarket: ReadonlyMap<MarketId, PriceMicros | null>): void {
    if (this.pendingMarkouts.length === 0) return;
    const stillPending: PendingMarkout[] = [];
    for (const item of this.pendingMarkouts) {
      if (tsMs < item.targetTsMs) {
        stillPending.push(item);
        continue;
      }
      const futureMid = midsByMarket.get(item.fill.marketId) ?? null;
      if (futureMid === null) {
        continue;
      }
      const sign = item.fill.side === 'buy' ? 1 : -1;
      const markoutUsd = (sign * (futureMid - item.fill.priceMicros)) / PRICE_SCALE;
      this.completedMarkouts.get(item.horizonMs)?.push(markoutUsd);

      if (item.fill.midAtFillMicros !== null) {
        const adverseUsd = (sign * (item.fill.midAtFillMicros - futureMid)) / PRICE_SCALE;
        this.completedAdverseSelection.get(item.horizonMs)?.push(adverseUsd);
      }
    }
    this.pendingMarkouts = stillPending;
  }

  buildReport(args: {
    readonly finalEquityMicros: number;
    readonly feesPaidMicros: number;
    readonly rebatesEarnedMicros: number;
  }): StrategyAnalyticsReport {
    const initialCapitalUsd = this.initialCapitalMicros / USD_SCALE;
    const finalEquityUsd = args.finalEquityMicros / USD_SCALE;
    const feesPaidUsd = args.feesPaidMicros / USD_SCALE;
    const rebatesEarnedUsd = args.rebatesEarnedMicros / USD_SCALE;
    const netPnlUsd = finalEquityUsd - initialCapitalUsd;
    const grossPnlUsd = netPnlUsd + feesPaidUsd - rebatesEarnedUsd;
    const returnOnCapitalPct = initialCapitalUsd > 0 ? (netPnlUsd / initialCapitalUsd) * 100 : 0;

    let filledOrders = 0;
    let partialFillOrders = 0;
    for (const orderId of this.submittedOrderIds) {
      const filled = this.orderFilledQty.get(orderId) ?? 0;
      const submitted = this.orderSubmittedQty.get(orderId) ?? 0;
      if (filled > 0) {
        filledOrders += 1;
        if (filled < submitted) {
          partialFillOrders += 1;
        }
      }
    }

    const totalSubmittedOrders = this.submittedOrderIds.size;
    const fillRate = totalSubmittedOrders > 0 ? filledOrders / totalSubmittedOrders : 0;
    const partialFillRate = totalSubmittedOrders > 0 ? partialFillOrders / totalSubmittedOrders : 0;

    const returns: number[] = [];
    for (let i = 1; i < this.equitySeries.length; i += 1) {
      const prev = this.equitySeries[i - 1] ?? 0;
      const curr = this.equitySeries[i] ?? 0;
      if (prev > 0 && curr !== prev) {
        returns.push((curr - prev) / prev);
      }
    }

    const { sharpeRatio, sortinoRatio } = computeRiskRatios(returns);

    const markouts: MarkoutStats[] = MARKOUT_HORIZONS_MS.map((horizonMs) => {
      const vals = this.completedMarkouts.get(horizonMs) ?? [];
      const adv = this.completedAdverseSelection.get(horizonMs) ?? [];
      return {
        horizonMs,
        sampleCount: vals.length,
        meanMarkoutUsdPerContract: mean(vals),
        meanAdverseSelectionUsdPerContract: mean(adv),
      };
    });

    return {
      strategyId: this.strategyId,
      initialCapitalUsd,
      finalEquityUsd,
      netPnlUsd,
      grossPnlUsd,
      feesPaidUsd,
      rebatesEarnedUsd,
      returnOnCapitalPct,
      maxDrawdownPct: this.maxDrawdownFrac * 100,
      sharpeRatio,
      sortinoRatio,
      totalSubmittedOrders,
      filledOrders,
      partialFillOrders,
      fillRate,
      partialFillRate,
      makerVolumeUsd: this.makerVolumeUsd,
      takerVolumeUsd: this.takerVolumeUsd,
      fillCount: this.fillCount,
      markouts,
    };
  }
}

export function computeRiskRatios(returns: readonly number[]): {
  readonly sharpeRatio: number;
  readonly sortinoRatio: number;
} {
  if (returns.length < 2) {
    return { sharpeRatio: 0, sortinoRatio: 0 };
  }
  const avg = mean(returns);
  let sumSq = 0;
  let downsideSq = 0;
  let downsideCount = 0;
  for (const r of returns) {
    const d = r - avg;
    sumSq += d * d;
    if (r < 0) {
      downsideSq += r * r;
      downsideCount += 1;
    }
  }
  const std = Math.sqrt(sumSq / (returns.length - 1));
  const downsideStd = downsideCount > 0 ? Math.sqrt(downsideSq / downsideCount) : 0;
  const scale = Math.sqrt(returns.length);
  return {
    sharpeRatio: std > 0 ? (avg / std) * scale : 0,
    sortinoRatio: downsideStd > 0 ? (avg / downsideStd) * scale : 0,
  };
}

export function computeClusteredTStat(eventReturns: readonly number[]): number {
  if (eventReturns.length < 2) {
    return 0;
  }
  const avg = mean(eventReturns);
  let sumSq = 0;
  for (const r of eventReturns) {
    const d = r - avg;
    sumSq += d * d;
  }
  const sd = Math.sqrt(sumSq / (eventReturns.length - 1));
  if (sd === 0) {
    return 0;
  }
  return avg / (sd / Math.sqrt(eventReturns.length));
}

export function computeDeflatedSharpeProbability(args: {
  readonly observedSharpe: number;
  readonly sampleCount: number;
  readonly trialCount: number;
  readonly skewness?: number;
  readonly kurtosis?: number;
}): number {
  const { observedSharpe, sampleCount, trialCount, skewness = 0, kurtosis = 3 } = args;
  if (sampleCount <= 2 || trialCount < 1) {
    return 0;
  }
  const eulerMascheroni = 0.5772156649;
  const expectedMaxSr =
    trialCount === 1
      ? 0
      : (1 - eulerMascheroni) * inverseNormalCdf(1 - 1 / trialCount) +
        eulerMascheroni * inverseNormalCdf(1 - 1 / (trialCount * Math.E));
  const srVarDenom =
    1 - skewness * observedSharpe + ((kurtosis - 1) / 4) * observedSharpe * observedSharpe;
  if (srVarDenom <= 0) {
    return 0;
  }
  const z = ((observedSharpe - expectedMaxSr) * Math.sqrt(sampleCount - 1)) / Math.sqrt(srVarDenom);
  return normalCdf(z);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

function inverseNormalCdf(p: number): number {
  const clamped = Math.min(1 - 1e-12, Math.max(1e-12, p));
  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239;
  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;
  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838;
  const c4 = -2.549732539343734;
  const c5 = 4.374664141464968;
  const c6 = 2.938163982698783;
  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996;
  const d4 = 3.754408661907416;
  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (clamped < pLow) {
    const q = Math.sqrt(-2 * Math.log(clamped));
    return (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  }
  if (clamped <= pHigh) {
    const q = clamped - 0.5;
    const r = q * q;
    return ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - clamped));
  return -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
    ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
}
