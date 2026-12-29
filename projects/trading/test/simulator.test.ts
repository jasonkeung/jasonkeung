import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeBinaryYesNoBids } from '../src/orderbook.ts';
import { ExecutionSimulator } from '../src/simulator.ts';
import {
  fromQtyMicros,
  parseEventGroupId,
  parseMarketId,
  parseOrderId,
  parseStrategyId,
  toPriceMicros,
  toQtyMicros,
  toTimestampMs,
  type MarketMetadata,
  type QueueModel,
} from '../src/types.ts';

function makePmUsMarket(): MarketMetadata {
  return {
    marketId: parseMarketId('polymarket_us:test-49'),
    exchange: 'polymarket_us',
    symbol: 'test-49',
    eventGroupId: parseEventGroupId('grp-1'),
    category: 'economics',
    tickSizeMicros: toPriceMicros(0.001),
    minOrderSizeMicros: toQtyMicros(1),
    isCombo: false,
    kalshiFeeMultiplier: 1,
    kalshiMakerFeeSeries: false,
  };
}

test('FIFO queue progression matches exact 49c / 300-ahead specification without double counting', () => {
  const market = makePmUsMarket();
  const sim = new ExecutionSimulator([market], {
    queueModel: 'conservative',
    submitLatencyMs: 50,
    cancelLatencyMs: 50,
  });

  const t0 = toTimestampMs(1_799_000_000_000);
  sim.processMarketEvent({
    kind: 'book_snapshot',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: t0,
    recvTsMs: t0,
    seq: 1,
    bids: [
      { priceMicros: toPriceMicros(0.49), sizeMicros: toQtyMicros(300) },
      { priceMicros: toPriceMicros(0.48), sizeMicros: toQtyMicros(600) },
    ],
    asks: [
      { priceMicros: toPriceMicros(0.51), sizeMicros: toQtyMicros(500) },
      { priceMicros: toPriceMicros(0.52), sizeMicros: toQtyMicros(800) },
    ],
  });

  const orderId = parseOrderId('ord-1');
  sim.enqueueCommand({
    kind: 'submit',
    orderId,
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    side: 'buy',
    priceMicros: toPriceMicros(0.49),
    qtyMicros: toQtyMicros(100),
    timeInForce: 'gtc',
    postOnly: true,
    createdTsMs: t0,
  });

  const ackEvents = sim.flushPendingUpTo(toTimestampMs(t0 + 50));
  assert.equal(ackEvents.length, 1);
  assert.equal(ackEvents[0]?.kind, 'accepted');
  assert.equal(fromQtyMicros(sim.restingOrders.get(orderId)!.queueAheadMicros), 300);

  let cumulativeFills = 0;

  const step1Trade = sim.processMarketEvent({
    kind: 'trade',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 100),
    recvTsMs: toTimestampMs(t0 + 100),
    aggressorSide: 'sell',
    priceMicros: toPriceMicros(0.49),
    sizeMicros: toQtyMicros(150),
  });
  assert.equal(step1Trade.length, 0);
  assert.equal(fromQtyMicros(sim.restingOrders.get(orderId)!.queueAheadMicros), 150);

  sim.processMarketEvent({
    kind: 'book_delta',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 105),
    recvTsMs: toTimestampMs(t0 + 105),
    seq: 2,
    side: 'bid',
    priceMicros: toPriceMicros(0.49),
    sizeMicros: toQtyMicros(150),
  });
  assert.equal(fromQtyMicros(sim.restingOrders.get(orderId)!.queueAheadMicros), 150);

  const step2Trade = sim.processMarketEvent({
    kind: 'trade',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 200),
    recvTsMs: toTimestampMs(t0 + 200),
    aggressorSide: 'sell',
    priceMicros: toPriceMicros(0.49),
    sizeMicros: toQtyMicros(100),
  });
  assert.equal(step2Trade.length, 0);
  assert.equal(fromQtyMicros(sim.restingOrders.get(orderId)!.queueAheadMicros), 50);

  const step3Trade = sim.processMarketEvent({
    kind: 'trade',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 300),
    recvTsMs: toTimestampMs(t0 + 300),
    aggressorSide: 'sell',
    priceMicros: toPriceMicros(0.49),
    sizeMicros: toQtyMicros(80),
  });
  assert.equal(step3Trade.length, 1);
  assert.equal(step3Trade[0]?.kind, 'fill');
  if (step3Trade[0]?.kind === 'fill') {
    cumulativeFills += fromQtyMicros(step3Trade[0].fill.qtyMicros);
    assert.equal(step3Trade[0].fill.role, 'maker');
    assert.equal(step3Trade[0].fill.feeMicros, 0);
  }
  assert.equal(cumulativeFills, 30);
  assert.equal(fromQtyMicros(sim.restingOrders.get(orderId)!.queueAheadMicros), 0);

  const step4Trade = sim.processMarketEvent({
    kind: 'trade',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 400),
    recvTsMs: toTimestampMs(t0 + 400),
    aggressorSide: 'sell',
    priceMicros: toPriceMicros(0.49),
    sizeMicros: toQtyMicros(70),
  });
  assert.equal(step4Trade.length, 1);
  if (step4Trade[0]?.kind === 'fill') {
    cumulativeFills += fromQtyMicros(step4Trade[0].fill.qtyMicros);
  }
  assert.equal(cumulativeFills, 100);
  assert.equal(sim.restingOrders.has(orderId), false);
});

test('queue models satisfy conservative <= probabilistic <= optimistic fill ordering on ambiguous cancellations', () => {
  const market = makePmUsMarket();
  const models: readonly QueueModel[] = ['conservative', 'probabilistic', 'optimistic'];
  const queueAheadAfterCancel: Record<QueueModel, number> = {
    conservative: 0,
    probabilistic: 0,
    optimistic: 0,
  };
  const fillsAfterTrade: Record<QueueModel, number> = {
    conservative: 0,
    probabilistic: 0,
    optimistic: 0,
  };

  const t0 = toTimestampMs(1_799_000_000_000);
  for (const model of models) {
    const sim = new ExecutionSimulator([market], {
      queueModel: model,
      submitLatencyMs: 0,
      cancelLatencyMs: 0,
    });
    const orderId = parseOrderId(`ord-${model}`);

    sim.processMarketEvent({
      kind: 'book_snapshot',
      marketId: market.marketId,
      exchange: 'polymarket_us',
      exchangeTsMs: t0,
      recvTsMs: t0,
      seq: 1,
      bids: [{ priceMicros: toPriceMicros(0.49), sizeMicros: toQtyMicros(300) }],
      asks: [{ priceMicros: toPriceMicros(0.51), sizeMicros: toQtyMicros(300) }],
    });

    sim.enqueueCommand({
      kind: 'submit',
      orderId,
      strategyId: parseStrategyId('s1'),
      marketId: market.marketId,
      side: 'buy',
      priceMicros: toPriceMicros(0.49),
      qtyMicros: toQtyMicros(100),
      timeInForce: 'gtc',
      postOnly: true,
      createdTsMs: t0,
    });
    sim.flushPendingUpTo(t0);

    sim.processMarketEvent({
      kind: 'book_delta',
      marketId: market.marketId,
      exchange: 'polymarket_us',
      exchangeTsMs: toTimestampMs(t0 + 10),
      recvTsMs: toTimestampMs(t0 + 10),
      seq: 2,
      side: 'bid',
      priceMicros: toPriceMicros(0.49),
      sizeMicros: toQtyMicros(500),
    });

    sim.processMarketEvent({
      kind: 'book_delta',
      marketId: market.marketId,
      exchange: 'polymarket_us',
      exchangeTsMs: toTimestampMs(t0 + 20),
      recvTsMs: toTimestampMs(t0 + 20),
      seq: 3,
      side: 'bid',
      priceMicros: toPriceMicros(0.49),
      sizeMicros: toQtyMicros(400),
    });

    queueAheadAfterCancel[model] = fromQtyMicros(sim.restingOrders.get(orderId)!.queueAheadMicros);

    const execs = sim.processMarketEvent({
      kind: 'trade',
      marketId: market.marketId,
      exchange: 'polymarket_us',
      exchangeTsMs: toTimestampMs(t0 + 30),
      recvTsMs: toTimestampMs(t0 + 30),
      aggressorSide: 'sell',
      priceMicros: toPriceMicros(0.49),
      sizeMicros: toQtyMicros(270),
    });
    fillsAfterTrade[model] = execs.reduce(
      (sum, ev) => (ev.kind === 'fill' ? sum + fromQtyMicros(ev.fill.qtyMicros) : sum),
      0,
    );
  }

  assert.equal(queueAheadAfterCancel.conservative, 300);
  assert.equal(queueAheadAfterCancel.probabilistic, 240);
  assert.equal(queueAheadAfterCancel.optimistic, 200);

  assert.equal(fillsAfterTrade.conservative, 0);
  assert.equal(fillsAfterTrade.probabilistic, 30);
  assert.equal(fillsAfterTrade.optimistic, 70);
});

test('cancel latency race causes adverse fill before cancel reaches matching engine', () => {
  const market = makePmUsMarket();
  const sim = new ExecutionSimulator([market], {
    submitLatencyMs: 50,
    cancelLatencyMs: 150,
  });
  const t0 = toTimestampMs(1_799_000_000_000);
  sim.processMarketEvent({
    kind: 'book_snapshot',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: t0,
    recvTsMs: t0,
    seq: 1,
    bids: [{ priceMicros: toPriceMicros(0.49), sizeMicros: toQtyMicros(0) }],
    asks: [{ priceMicros: toPriceMicros(0.51), sizeMicros: toQtyMicros(100) }],
  });

  const orderId = parseOrderId('race-1');
  sim.enqueueCommand({
    kind: 'submit',
    orderId,
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    side: 'buy',
    priceMicros: toPriceMicros(0.49),
    qtyMicros: toQtyMicros(50),
    timeInForce: 'gtc',
    postOnly: true,
    createdTsMs: t0,
  });
  sim.flushPendingUpTo(toTimestampMs(t0 + 50));

  sim.enqueueCommand({
    kind: 'cancel',
    orderId,
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    createdTsMs: toTimestampMs(t0 + 100),
  });

  const sweep = sim.processMarketEvent({
    kind: 'trade',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 200),
    recvTsMs: toTimestampMs(t0 + 200),
    aggressorSide: 'sell',
    priceMicros: toPriceMicros(0.45),
    sizeMicros: toQtyMicros(50),
  });
  assert.equal(sweep.length, 1);
  assert.equal(sweep[0]?.kind, 'fill');

  const lateCancel = sim.flushPendingUpTo(toTimestampMs(t0 + 300));
  assert.equal(lateCancel.length, 0);
});

test('post-only rejects crossing orders, taker walks multi-level book, and replace preserves/resets queue', () => {
  const market = makePmUsMarket();
  const sim = new ExecutionSimulator([market], { submitLatencyMs: 0, cancelLatencyMs: 0 });
  const t0 = toTimestampMs(1_799_000_000_000);

  sim.processMarketEvent({
    kind: 'book_snapshot',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: t0,
    recvTsMs: t0,
    seq: 1,
    bids: [{ priceMicros: toPriceMicros(0.49), sizeMicros: toQtyMicros(100) }],
    asks: [
      { priceMicros: toPriceMicros(0.51), sizeMicros: toQtyMicros(40) },
      { priceMicros: toPriceMicros(0.52), sizeMicros: toQtyMicros(80) },
    ],
  });

  sim.enqueueCommand({
    kind: 'submit',
    orderId: parseOrderId('po-cross'),
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    side: 'buy',
    priceMicros: toPriceMicros(0.51),
    qtyMicros: toQtyMicros(20),
    timeInForce: 'gtc',
    postOnly: true,
    createdTsMs: t0,
  });
  const poRes = sim.flushPendingUpTo(t0);
  assert.equal(poRes[0]?.kind, 'rejected');
  if (poRes[0]?.kind === 'rejected') {
    assert.equal(poRes[0].reason, 'post_only_would_cross');
  }

  sim.enqueueCommand({
    kind: 'submit',
    orderId: parseOrderId('taker-walk'),
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    side: 'buy',
    priceMicros: toPriceMicros(0.52),
    qtyMicros: toQtyMicros(100),
    timeInForce: 'ioc',
    postOnly: false,
    createdTsMs: t0,
  });
  const walkRes = sim.flushPendingUpTo(t0);
  assert.equal(walkRes.length, 2);
  if (walkRes[0]?.kind === 'fill' && walkRes[1]?.kind === 'fill') {
    assert.equal(fromQtyMicros(walkRes[0].fill.qtyMicros), 40);
    assert.equal(walkRes[0].fill.priceMicros, toPriceMicros(0.51));
    assert.equal(fromQtyMicros(walkRes[1].fill.qtyMicros), 60);
    assert.equal(walkRes[1].fill.priceMicros, toPriceMicros(0.52));
  }

  const restingId = parseOrderId('rep-1');
  sim.enqueueCommand({
    kind: 'submit',
    orderId: restingId,
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    side: 'buy',
    priceMicros: toPriceMicros(0.49),
    qtyMicros: toQtyMicros(50),
    timeInForce: 'gtc',
    postOnly: true,
    createdTsMs: t0,
  });
  sim.flushPendingUpTo(t0);

  sim.processMarketEvent({
    kind: 'book_delta',
    marketId: market.marketId,
    exchange: 'polymarket_us',
    exchangeTsMs: toTimestampMs(t0 + 10),
    recvTsMs: toTimestampMs(t0 + 10),
    seq: 2,
    side: 'bid',
    priceMicros: toPriceMicros(0.49),
    sizeMicros: toQtyMicros(250),
  });

  sim.enqueueCommand({
    kind: 'replace',
    orderId: restingId,
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    newPriceMicros: toPriceMicros(0.49),
    newQtyMicros: toQtyMicros(30),
    createdTsMs: toTimestampMs(t0 + 20),
  });
  sim.flushPendingUpTo(toTimestampMs(t0 + 20));
  assert.equal(fromQtyMicros(sim.restingOrders.get(restingId)!.queueAheadMicros), 100);

  sim.enqueueCommand({
    kind: 'replace',
    orderId: restingId,
    strategyId: parseStrategyId('s1'),
    marketId: market.marketId,
    newPriceMicros: toPriceMicros(0.49),
    newQtyMicros: toQtyMicros(60),
    createdTsMs: toTimestampMs(t0 + 30),
  });
  sim.flushPendingUpTo(toTimestampMs(t0 + 30));
  assert.equal(fromQtyMicros(sim.restingOrders.get(restingId)!.queueAheadMicros), 250);
});

test('normalizeBinaryYesNoBids converts NO bids to YES asks at 1 - p', () => {
  const { bids, asks } = normalizeBinaryYesNoBids({
    yesBids: [{ priceMicros: toPriceMicros(0.42), sizeMicros: toQtyMicros(100) }],
    noBids: [{ priceMicros: toPriceMicros(0.55), sizeMicros: toQtyMicros(250) }],
  });
  assert.equal(bids[0]?.priceMicros, toPriceMicros(0.42));
  assert.equal(asks[0]?.priceMicros, toPriceMicros(0.45));
  assert.equal(asks[0]?.sizeMicros, toQtyMicros(250));
});
