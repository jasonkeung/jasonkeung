import { ResearchEngine } from './engine.ts';
import {
  fetchKalshiPublicMarkets,
  fetchPolymarketIntlPublicMarkets,
  fetchPolymarketUsPublicMarkets,
} from './feeds/public-snapshot.ts';
import {
  CrossExchangeLeadLagStrategy,
  InventoryAwareMarketMaker,
  VolumeBreakoutBaseline,
} from './strategies.ts';
import {
  parseEventGroupId,
  parseMarketId,
  parseStrategyId,
  toPriceMicros,
  toQtyMicros,
  toTimestampMs,
  type MarketEvent,
  type MarketMetadata,
  type QueueModel,
} from './types.ts';

function buildSyntheticCrossExchangeEvents(
  leaderId: ReturnType<typeof parseMarketId>,
  followerId: ReturnType<typeof parseMarketId>,
): readonly MarketEvent[] {
  const events: MarketEvent[] = [];
  const startMs = Date.parse('2027-01-15T15:00:00.000Z');
  let leaderMid = 0.50;
  let followerMid = 0.50;

  for (let step = 0; step < 120; step += 1) {
    const ts = toTimestampMs(startMs + step * 5_000);
    const shock = step % 15 === 3 ? 0.03 : step % 15 === 10 ? -0.025 : 0;
    leaderMid = Math.min(0.85, Math.max(0.15, Number((leaderMid + shock).toFixed(3))));
    const gap = leaderMid - followerMid;
    followerMid = Number((followerMid + gap * 0.35).toFixed(3));

    const lBid = toPriceMicros(Math.max(0.01, leaderMid - 0.01));
    const lAsk = toPriceMicros(Math.min(0.99, leaderMid + 0.01));
    const fBid = toPriceMicros(Math.max(0.01, followerMid - 0.01));
    const fAsk = toPriceMicros(Math.min(0.99, followerMid + 0.01));

    events.push({
      kind: 'book_snapshot',
      marketId: leaderId,
      exchange: 'kalshi',
      exchangeTsMs: ts,
      recvTsMs: ts,
      seq: step + 1,
      bids: [{ priceMicros: lBid, sizeMicros: toQtyMicros(400) }],
      asks: [{ priceMicros: lAsk, sizeMicros: toQtyMicros(400) }],
    });

    events.push({
      kind: 'book_snapshot',
      marketId: followerId,
      exchange: 'polymarket_us',
      exchangeTsMs: toTimestampMs(ts + 50),
      recvTsMs: toTimestampMs(ts + 50),
      seq: step + 1,
      bids: [
        { priceMicros: fBid, sizeMicros: toQtyMicros(120) },
        { priceMicros: toPriceMicros(Math.max(0.01, followerMid - 0.02)), sizeMicros: toQtyMicros(300) },
      ],
      asks: [
        { priceMicros: fAsk, sizeMicros: toQtyMicros(120) },
        { priceMicros: toPriceMicros(Math.min(0.99, followerMid + 0.02)), sizeMicros: toQtyMicros(300) },
      ],
    });

    const aggressorSide = step % 2 === 0 ? 'sell' : 'buy';
    const tradePrice = aggressorSide === 'sell' ? fBid : fAsk;
    const tradeQty = step % 15 === 4 ? 180 : 140;
    events.push({
      kind: 'trade',
      marketId: followerId,
      exchange: 'polymarket_us',
      exchangeTsMs: toTimestampMs(ts + 500),
      recvTsMs: toTimestampMs(ts + 500),
      aggressorSide,
      priceMicros: tradePrice,
      sizeMicros: toQtyMicros(tradeQty),
    });
  }

  return events;
}

function runReplayDemo(): void {
  const eventGroupId = parseEventGroupId('demo-cpi-2027-01');
  const leaderId = parseMarketId('kalshi:KXCPI-DEMO');
  const followerId = parseMarketId('polymarket_us:cpi-demo');

  const markets: readonly MarketMetadata[] = [
    {
      marketId: leaderId,
      exchange: 'kalshi',
      symbol: 'KXCPI-DEMO',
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
      symbol: 'cpi-demo',
      eventGroupId,
      category: 'economics',
      tickSizeMicros: toPriceMicros(0.001),
      minOrderSizeMicros: toQtyMicros(1),
      isCombo: false,
      kalshiFeeMultiplier: 1,
      kalshiMakerFeeSeries: false,
    },
  ];

  const events = buildSyntheticCrossExchangeEvents(leaderId, followerId);
  const models: readonly QueueModel[] = ['conservative', 'probabilistic', 'optimistic'];

  for (const queueModel of models) {
    const engine = new ResearchEngine({
      markets,
      simulatorConfig: {
        queueModel,
        submitLatencyMs: 120,
        cancelLatencyMs: 120,
      },
      strategies: [
        {
          strategy: new CrossExchangeLeadLagStrategy({
            id: parseStrategyId('lead-lag-maker'),
            leaderMarketId: leaderId,
            followerMarketId: followerId,
            minEdgeMicros: 8_000,
            orderSizeContracts: 20,
            postOnly: true,
            maxInventoryContracts: 100,
          }),
        },
        {
          strategy: new CrossExchangeLeadLagStrategy({
            id: parseStrategyId('lead-lag-taker'),
            leaderMarketId: leaderId,
            followerMarketId: followerId,
            minEdgeMicros: 15_000,
            orderSizeContracts: 20,
            postOnly: false,
            maxInventoryContracts: 100,
          }),
        },
        {
          strategy: new InventoryAwareMarketMaker({
            id: parseStrategyId('inventory-mm'),
            marketId: followerId,
            halfSpreadMicros: 10_000,
            inventorySkewPerContractMicros: 200,
            orderSizeContracts: 15,
            maxInventoryContracts: 80,
            requoteThresholdMicros: 5_000,
          }),
        },
        {
          strategy: new VolumeBreakoutBaseline({
            id: parseStrategyId('breakout-baseline'),
            marketId: followerId,
            lookbackMs: 60_000,
            minVolumeSpikeRatio: 1.15,
            orderSizeContracts: 20,
            maxSlippageMicros: 20_000,
            profitTargetMicros: 25_000,
          }),
        },
      ],
    });

    const summary = engine.replay(events);
    process.stdout.write(`\n=== Queue Model: ${queueModel} (2027 unrebated fees, 120ms latency) ===\n`);
    for (const r of summary.reports) {
      const m30 = r.markouts.find((m) => m.horizonMs === 30_000);
      process.stdout.write(
        `${r.strategyId.padEnd(20)} net=$${r.netPnlUsd.toFixed(2).padStart(7)} ` +
          `fees=$${r.feesPaidUsd.toFixed(2).padStart(6)} ` +
          `fills=${String(r.fillCount).padStart(3)} ` +
          `fillRate=${(r.fillRate * 100).toFixed(0).padStart(3)}% ` +
          `dd=${r.maxDrawdownPct.toFixed(2).padStart(5)}% ` +
          `markout30s=${(m30?.meanMarkoutUsdPerContract ?? 0).toFixed(4)}\n`,
      );
    }
  }
}

async function runSnapshotLive(): Promise<void> {
  const [pmUs, kalshi, pmIntl] = await Promise.allSettled([
    fetchPolymarketUsPublicMarkets(3),
    fetchKalshiPublicMarkets(3),
    fetchPolymarketIntlPublicMarkets(3),
  ]);

  const sections = [
    ['Polymarket US (gateway.polymarket.us)', pmUs],
    ['Kalshi (api.elections.kalshi.com)', kalshi],
    ['Polymarket Int\'l (gamma-api.polymarket.com)', pmIntl],
  ] as const;

  for (const [label, result] of sections) {
    process.stdout.write(`\n=== ${label} ===\n`);
    if (result.status === 'rejected') {
      process.stdout.write(`  error: ${String(result.reason)}\n`);
      continue;
    }
    for (const m of result.value) {
      process.stdout.write(
        `  ${m.symbol} | bid=${m.bestBid ?? '-'} ask=${m.bestAsk ?? '-'} tick=${m.tickSize ?? '-'} | ${m.question}\n`,
      );
    }
  }
}

const command = process.argv[2] ?? 'replay-demo';
if (command === 'replay-demo') {
  runReplayDemo();
} else if (command === 'snapshot-live') {
  await runSnapshotLive();
} else {
  process.stderr.write(`Unknown command: ${command}. Use "replay-demo" or "snapshot-live".\n`);
  process.exitCode = 1;
}
