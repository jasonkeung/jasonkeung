import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeClusteredTStat,
  computeDeflatedSharpeProbability,
} from '../src/analytics.ts';
import { ResearchEngine, type StrategySlotConfig } from '../src/engine.ts';
import { VirtualPortfolio } from '../src/portfolio.ts';
import {
  CrossExchangeLeadLagStrategy,
  InventoryAwareMarketMaker,
} from '../src/strategies.ts';
import {
  fromUsdMicros,
  parseEventGroupId,
  parseMarketId,
  parseOrderId,
  parseStrategyId,
  toPriceMicros,
  toQtyMicros,
  toTimestampMs,
  toUsdMicros,
  type MarketEvent,
  type MarketMetadata,
} from '../src/types.ts';

test('VirtualPortfolio preserves cash, collateral, short YES / long NO P&L, and settlement invariants', () => {
  const strategyId = parseStrategyId('acct-test');
  const marketId = parseMarketId('polymarket_us:acct');
  const portfolio = new VirtualPortfolio(strategyId, toUsdMicros(1000));

  portfolio.applyFill({
    orderId: parseOrderId('f1'),
    strategyId,
    marketId,
    exchange: 'polymarket_us',
    side: 'buy',
    role: 'maker',
    priceMicros: toPriceMicros(0.49),
    qtyMicros: toQtyMicros(100),
    feeMicros: toUsdMicros(0),
    rebateMicros: toUsdMicros(0),
    fillTsMs: toTimestampMs(1000),
    midAtFillMicros: toPriceMicros(0.5),
  });

  const mids = new Map([[marketId, toPriceMicros(0.5)]]);
  let snap = portfolio.snapshot(mids);
  assert.equal(fromUsdMicros(snap.cashMicros), 951);
  assert.equal(fromUsdMicros(snap.equityMicros), 1001);

  portfolio.applyFill({
    orderId: parseOrderId('f2'),
    strategyId,
    marketId,
    exchange: 'polymarket_us',
    side: 'sell',
    role: 'maker',
    priceMicros: toPriceMicros(0.51),
    qtyMicros: toQtyMicros(100),
    feeMicros: toUsdMicros(0),
    rebateMicros: toUsdMicros(0),
    fillTsMs: toTimestampMs(2000),
    midAtFillMicros: toPriceMicros(0.5),
  });
  snap = portfolio.snapshot(mids);
  assert.equal(fromUsdMicros(snap.cashMicros), 1002);
  assert.equal(fromUsdMicros(snap.realizedPnlMicros), 2);
  assert.equal(fromUsdMicros(snap.equityMicros), 1002);

  portfolio.applyFill({
    orderId: parseOrderId('f3'),
    strategyId,
    marketId,
    exchange: 'polymarket_us',
    side: 'sell',
    role: 'maker',
    priceMicros: toPriceMicros(0.6),
    qtyMicros: toQtyMicros(100),
    feeMicros: toUsdMicros(0),
    rebateMicros: toUsdMicros(0),
    fillTsMs: toTimestampMs(3000),
    midAtFillMicros: toPriceMicros(0.59),
  });
  snap = portfolio.snapshot(new Map([[marketId, toPriceMicros(0.55)]]));
  assert.equal(fromUsdMicros(snap.cashMicros), 962);
  assert.equal(fromUsdMicros(snap.unrealizedPnlMicros), 5);
  assert.equal(fromUsdMicros(snap.equityMicros), 1007);

  portfolio.applySettlement(marketId, 'no');
  snap = portfolio.snapshot(new Map([[marketId, toPriceMicros(0)]]));
  assert.equal(fromUsdMicros(snap.cashMicros), 1062);
  assert.equal(fromUsdMicros(snap.realizedPnlMicros), 62);
  assert.equal(fromUsdMicros(snap.equityMicros), 1062);
});

test('ResearchEngine replays deterministically across 24 simultaneous independent strategies and tracks markouts', () => {
  const eventGroupId = parseEventGroupId('grp-multi');
  const leaderId = parseMarketId('kalshi:KXTEST');
  const followerId = parseMarketId('polymarket_us:test');

  const markets: readonly MarketMetadata[] = [
    {
      marketId: leaderId,
      exchange: 'kalshi',
      symbol: 'KXTEST',
      eventGroupId,
      category: 'economics',
      tickSizeMicros: toPriceMicros(0.01),
      minOrderSizeMicros: toQtyMicros(1),
      isCombo: false,
      kalshiFeeMultiplier: 1,
      kalshiMakerFeeSeries: false,
    },
    {
      marketId: followerId,
      exchange: 'polymarket_us',
      symbol: 'test',
      eventGroupId,
      category: 'economics',
      tickSizeMicros: toPriceMicros(0.001),
      minOrderSizeMicros: toQtyMicros(1),
      isCombo: false,
      kalshiFeeMultiplier: 1,
      kalshiMakerFeeSeries: false,
    },
  ];

  const baseTs = Date.parse('2027-02-01T12:00:00Z');
  const events: MarketEvent[] = [];
  for (let i = 0; i < 40; i += 1) {
    const ts = toTimestampMs(baseTs + i * 2_000);
    const leaderMid = 0.5 + (i >= 5 ? 0.04 : 0);
    const followerMid = 0.5 + (i >= 10 ? 0.035 : 0);
    events.push(
      {
        kind: 'book_snapshot',
        marketId: leaderId,
        exchange: 'kalshi',
        exchangeTsMs: ts,
        recvTsMs: ts,
        seq: i + 1,
        bids: [{ priceMicros: toPriceMicros(leaderMid - 0.01), sizeMicros: toQtyMicros(200) }],
        asks: [{ priceMicros: toPriceMicros(leaderMid + 0.01), sizeMicros: toQtyMicros(200) }],
      },
      {
        kind: 'book_snapshot',
        marketId: followerId,
        exchange: 'polymarket_us',
        exchangeTsMs: toTimestampMs(ts + 50),
        recvTsMs: toTimestampMs(ts + 50),
        seq: i + 1,
        bids: [{ priceMicros: toPriceMicros(followerMid - 0.01), sizeMicros: toQtyMicros(50) }],
        asks: [{ priceMicros: toPriceMicros(followerMid + 0.01), sizeMicros: toQtyMicros(50) }],
      },
      {
        kind: 'trade',
        marketId: followerId,
        exchange: 'polymarket_us',
        exchangeTsMs: toTimestampMs(ts + 250),
        recvTsMs: toTimestampMs(ts + 250),
        aggressorSide: i % 2 === 0 ? 'sell' : 'buy',
        priceMicros: toPriceMicros(i % 2 === 0 ? followerMid - 0.01 : followerMid + 0.01),
        sizeMicros: toQtyMicros(90),
      },
    );
  }

  const buildSlots = (): StrategySlotConfig[] => {
    const slots: StrategySlotConfig[] = [];
    for (let k = 0; k < 12; k += 1) {
      slots.push({
        initialCapitalUsd: 1000,
        strategy: new CrossExchangeLeadLagStrategy({
          id: parseStrategyId(`ll-${k}`),
          leaderMarketId: leaderId,
          followerMarketId: followerId,
          minEdgeMicros: 5_000 + k * 2_000,
          orderSizeContracts: 10,
          postOnly: k % 2 === 0,
          maxInventoryContracts: 50,
        }),
      });
      slots.push({
        initialCapitalUsd: 1000,
        strategy: new InventoryAwareMarketMaker({
          id: parseStrategyId(`mm-${k}`),
          marketId: followerId,
          halfSpreadMicros: 8_000 + k * 1_000,
          inventorySkewPerContractMicros: 150,
          orderSizeContracts: 10,
          maxInventoryContracts: 50,
          requoteThresholdMicros: 5_000,
        }),
      });
    }
    return slots;
  };

  const run1 = new ResearchEngine({ markets, strategies: buildSlots() }).replay(events);
  const run2 = new ResearchEngine({ markets, strategies: buildSlots() }).replay(events);

  assert.equal(run1.reports.length, 24);
  assert.deepEqual(run1, run2);

  const anyFilled = run1.reports.some((r) => r.fillCount > 0);
  assert.equal(anyFilled, true);

  const llMaker = run1.reports.find((r) => r.strategyId === 'll-0');
  assert.ok(llMaker);
  const markout5s = llMaker.markouts.find((m) => m.horizonMs === 5_000);
  assert.ok(markout5s);
  assert.ok(markout5s.sampleCount > 0);
});

test('statistical significance helpers penalize multiple testing via Deflated Sharpe', () => {
  const tStat = computeClusteredTStat([0.02, 0.015, 0.03, 0.01, 0.025, 0.018, 0.022, 0.019]);
  assert.ok(tStat > 5);

  const dsrSingle = computeDeflatedSharpeProbability({
    observedSharpe: 1.5,
    sampleCount: 50,
    trialCount: 1,
  });
  const dsrManyTrials = computeDeflatedSharpeProbability({
    observedSharpe: 1.5,
    sampleCount: 50,
    trialCount: 500,
  });
  assert.ok(dsrSingle > 0.99);
  assert.ok(dsrManyTrials < dsrSingle);
});
