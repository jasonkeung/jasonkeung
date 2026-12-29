import { StrategyAnalyticsTracker, type StrategyAnalyticsReport } from './analytics.ts';
import type { L2OrderBook } from './orderbook.ts';
import { VirtualPortfolio, type PortfolioSnapshot } from './portfolio.ts';
import { ExecutionSimulator, type RestingOrder, type SimulatorConfig } from './simulator.ts';
import {
  toQtyMicros,
  toUsdMicros,
  type ExecutionEvent,
  type MarketEvent,
  type MarketId,
  type MarketMetadata,
  type OrderCommand,
  type PriceMicros,
  type StrategyId,
  type TimestampMs,
  type UsdMicros,
} from './types.ts';

export interface RiskLimits {
  readonly maxAbsPositionContracts: number;
  readonly maxDrawdownPct: number;
  readonly maxBookAgeMs: number;
}

export const DEFAULT_RISK_LIMITS: RiskLimits = {
  maxAbsPositionContracts: 200,
  maxDrawdownPct: 20,
  maxBookAgeMs: 10_000,
};

export interface StrategyContext {
  readonly nowMs: TimestampMs;
  readonly books: ReadonlyMap<MarketId, L2OrderBook>;
  readonly markets: ReadonlyMap<MarketId, MarketMetadata>;
  readonly portfolio: PortfolioSnapshot;
  readonly restingOrders: readonly RestingOrder[];
  getPositionQtyMicros(marketId: MarketId): number;
}

export interface Strategy {
  readonly id: StrategyId;
  onMarketEvent(event: MarketEvent, ctx: StrategyContext): readonly OrderCommand[];
  onExecutionEvent?(event: ExecutionEvent, ctx: StrategyContext): void;
}

export interface StrategySlotConfig {
  readonly strategy: Strategy;
  readonly initialCapitalUsd?: number;
  readonly riskLimits?: Partial<RiskLimits>;
}

interface StrategyRuntime {
  readonly strategy: Strategy;
  readonly portfolio: VirtualPortfolio;
  readonly analytics: StrategyAnalyticsTracker;
  readonly riskLimits: RiskLimits;
  halted: boolean;
  peakEquityMicros: number;
}

export interface ReplaySummary {
  readonly processedEvents: number;
  readonly reports: readonly StrategyAnalyticsReport[];
  readonly portfolios: readonly PortfolioSnapshot[];
}

export class ResearchEngine {
  readonly simulator: ExecutionSimulator;
  private readonly runtimes: Map<StrategyId, StrategyRuntime>;
  private readonly strategyOrderCounts: Map<string, number>;

  constructor(args: {
    readonly markets: readonly MarketMetadata[];
    readonly strategies: readonly StrategySlotConfig[];
    readonly simulatorConfig?: Partial<SimulatorConfig>;
  }) {
    this.simulator = new ExecutionSimulator(args.markets, args.simulatorConfig);
    this.runtimes = new Map();
    this.strategyOrderCounts = new Map();

    for (const slot of args.strategies) {
      if (this.runtimes.has(slot.strategy.id)) {
        throw new Error(`Duplicate strategy id: ${slot.strategy.id}`);
      }
      const initialMicros: UsdMicros = toUsdMicros(slot.initialCapitalUsd ?? 1000);
      this.runtimes.set(slot.strategy.id, {
        strategy: slot.strategy,
        portfolio: new VirtualPortfolio(slot.strategy.id, initialMicros),
        analytics: new StrategyAnalyticsTracker(slot.strategy.id, initialMicros),
        riskLimits: { ...DEFAULT_RISK_LIMITS, ...slot.riskLimits },
        halted: false,
        peakEquityMicros: initialMicros,
      });
    }
  }

  replay(events: readonly MarketEvent[]): ReplaySummary {
    const sorted = [...events].sort((a, b) => a.exchangeTsMs - b.exchangeTsMs);
    let lastTsMs: TimestampMs | null = null;

    for (const event of sorted) {
      lastTsMs = event.exchangeTsMs;
      const execEvents = this.simulator.processMarketEvent(event);
      this.handleExecutionEvents(execEvents, event.exchangeTsMs);

      if (event.kind === 'settlement') {
        for (const rt of this.runtimes.values()) {
          rt.portfolio.applySettlement(event.marketId, event.outcome);
        }
      }

      const mids = this.collectMidPrices();
      for (const rt of this.runtimes.values()) {
        rt.analytics.resolveMarkouts(event.exchangeTsMs, mids);
        const snap = rt.portfolio.snapshot(mids);
        rt.analytics.recordEquityPoint(snap.equityMicros);
        if (snap.equityMicros > rt.peakEquityMicros) {
          rt.peakEquityMicros = snap.equityMicros;
        }
        const ddPct =
          rt.peakEquityMicros > 0
            ? ((rt.peakEquityMicros - snap.equityMicros) / rt.peakEquityMicros) * 100
            : 0;
        if (ddPct >= rt.riskLimits.maxDrawdownPct) {
          rt.halted = true;
        }

        if (rt.halted) continue;

        const ctx = this.buildContext(rt, event.exchangeTsMs, snap);
        const commands = rt.strategy.onMarketEvent(event, ctx);
        for (const cmd of commands) {
          this.submitWithRiskChecks(rt, cmd);
        }
      }
    }

    if (lastTsMs !== null) {
      const finalExec = this.simulator.flushPendingUpTo(
        (lastTsMs + Math.max(this.simulator.config.submitLatencyMs, this.simulator.config.cancelLatencyMs)) as TimestampMs,
      );
      this.handleExecutionEvents(finalExec, lastTsMs);
    }

    const finalMids = this.collectMidPrices();
    const reports: StrategyAnalyticsReport[] = [];
    const portfolios: PortfolioSnapshot[] = [];
    for (const rt of this.runtimes.values()) {
      const snap = rt.portfolio.snapshot(finalMids);
      portfolios.push(snap);
      reports.push(
        rt.analytics.buildReport({
          finalEquityMicros: snap.equityMicros,
          feesPaidMicros: snap.feesPaidMicros,
          rebatesEarnedMicros: snap.rebatesEarnedMicros,
        }),
      );
    }

    return {
      processedEvents: sorted.length,
      reports,
      portfolios,
    };
  }

  private submitWithRiskChecks(rt: StrategyRuntime, command: OrderCommand): void {
    if (command.kind !== 'submit') {
      this.simulator.enqueueCommand(command);
      return;
    }

    const book = this.simulator.getBook(command.marketId);
    if (book === undefined || book.isStale(command.createdTsMs, rt.riskLimits.maxBookAgeMs)) {
      return;
    }

    const posMicros = rt.portfolio.getPosition(command.marketId).signedQtyMicros;
    const projectedPos =
      command.side === 'buy' ? posMicros + command.qtyMicros : posMicros - command.qtyMicros;
    const maxPosMicros = toQtyMicros(rt.riskLimits.maxAbsPositionContracts);
    if (Math.abs(projectedPos) > maxPosMicros) {
      return;
    }

    const locked = rt.portfolio.tryLockForOrder(
      command.orderId,
      command.marketId,
      command.side,
      command.priceMicros,
      command.qtyMicros,
    );
    if (!locked) {
      return;
    }

    rt.analytics.recordOrderSubmitted(command.orderId, command.qtyMicros);
    this.strategyOrderCounts.set(command.orderId, command.qtyMicros);
    this.simulator.enqueueCommand(command);
  }

  private handleExecutionEvents(events: readonly ExecutionEvent[], nowMs: TimestampMs): void {
    const mids = this.collectMidPrices();
    for (const ev of events) {
      const strategyId = ev.kind === 'fill' ? ev.fill.strategyId : ev.strategyId;
      const rt = this.runtimes.get(strategyId);
      if (rt === undefined) continue;

      switch (ev.kind) {
        case 'fill': {
          rt.portfolio.applyFill(ev.fill);
          rt.analytics.recordFill(ev.fill);
          const remaining = (this.strategyOrderCounts.get(ev.fill.orderId) ?? 0) - ev.fill.qtyMicros;
          if (remaining <= 0) {
            rt.portfolio.releaseOrderLock(ev.fill.orderId);
            this.strategyOrderCounts.delete(ev.fill.orderId);
          } else {
            this.strategyOrderCounts.set(ev.fill.orderId, remaining);
          }
          break;
        }
        case 'rejected':
        case 'canceled': {
          rt.portfolio.releaseOrderLock(ev.orderId);
          this.strategyOrderCounts.delete(ev.orderId);
          break;
        }
        case 'accepted':
        case 'replaced':
          break;
        default: {
          const _exhaustive: never = ev;
          return _exhaustive;
        }
      }

      if (rt.strategy.onExecutionEvent !== undefined) {
        const snap = rt.portfolio.snapshot(mids);
        rt.strategy.onExecutionEvent(ev, this.buildContext(rt, nowMs, snap));
      }
    }
  }

  private buildContext(
    rt: StrategyRuntime,
    nowMs: TimestampMs,
    portfolio: PortfolioSnapshot,
  ): StrategyContext {
    return {
      nowMs,
      books: this.simulator.books,
      markets: this.simulator.markets,
      portfolio,
      restingOrders: this.simulator.getRestingOrdersForStrategy(rt.strategy.id),
      getPositionQtyMicros: (marketId) => rt.portfolio.getPosition(marketId).signedQtyMicros,
    };
  }

  private collectMidPrices(): Map<MarketId, PriceMicros | null> {
    const mids = new Map<MarketId, PriceMicros | null>();
    for (const [marketId, book] of this.simulator.books) {
      mids.set(marketId, book.midPriceMicros());
    }
    return mids;
  }
}
