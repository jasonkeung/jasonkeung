import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_FEE_CONFIG,
  bankersRoundToCents,
  computeFillFee,
  createOrderFeeState,
} from '../src/fees.ts';
import {
  fromUsdMicros,
  parseEventGroupId,
  parseMarketId,
  toPriceMicros,
  toQtyMicros,
  toTimestampMs,
  type MarketMetadata,
} from '../src/types.ts';

function makeMarket(overrides: Partial<MarketMetadata> = {}): MarketMetadata {
  return {
    marketId: parseMarketId('test:mkt'),
    exchange: 'polymarket_us',
    symbol: 'TEST',
    eventGroupId: parseEventGroupId('evt-1'),
    category: 'economics',
    tickSizeMicros: toPriceMicros(0.001),
    minOrderSizeMicros: toQtyMicros(1),
    isCombo: false,
    kalshiFeeMultiplier: 1,
    kalshiMakerFeeSeries: false,
    ...overrides,
  };
}

test('bankers rounding uses round half to even', () => {
  assert.equal(bankersRoundToCents(0.025), 2);
  assert.equal(bankersRoundToCents(0.035), 4);
  assert.equal(bankersRoundToCents(0.5625), 56);
});

test('Polymarket US straight fees match official documentation worked examples', () => {
  const market = makeMarket({ exchange: 'polymarket_us' });
  const ts2027 = toTimestampMs(Date.parse('2027-01-02T12:00:00Z'));

  const cases: readonly [side: 'buy' | 'sell', price: number, expectedTaker: number, expectedTier4Rebate: number][] = [
    ['buy', 0.1, 0.63, 0.09],
    ['buy', 0.65, 1.58, 0.24],
    ['sell', 0.3, 1.46, 0.22],
    ['sell', 0.9, 0.63, 0.09],
    ['buy', 0.5, 1.74, 0.26],
  ];

  for (const [side, price, expectedTaker, expectedTier4Rebate] of cases) {
    const taker = computeFillFee({
      market,
      side,
      role: 'taker',
      priceMicros: toPriceMicros(price),
      qtyMicros: toQtyMicros(100),
      tsMs: ts2027,
      config: DEFAULT_FEE_CONFIG,
      orderState: createOrderFeeState(),
    });
    assert.equal(fromUsdMicros(taker.grossFeeMicros), expectedTaker);
    assert.equal(fromUsdMicros(taker.rebateMicros), 0);

    const tier1Maker = computeFillFee({
      market,
      side,
      role: 'maker',
      priceMicros: toPriceMicros(price),
      qtyMicros: toQtyMicros(100),
      tsMs: ts2027,
      config: DEFAULT_FEE_CONFIG,
      orderState: createOrderFeeState(),
    });
    assert.equal(fromUsdMicros(tier1Maker.netFeeMicros), 0);

    const tier4Maker = computeFillFee({
      market,
      side,
      role: 'maker',
      priceMicros: toPriceMicros(price),
      qtyMicros: toQtyMicros(100),
      tsMs: ts2027,
      config: { ...DEFAULT_FEE_CONFIG, polymarketUsMakerTier: 4 },
      orderState: createOrderFeeState(),
    });
    assert.equal(fromUsdMicros(tier4Maker.rebateMicros), expectedTier4Rebate);
    assert.equal(fromUsdMicros(tier4Maker.netFeeMicros), -expectedTier4Rebate);
  }
});

test('Polymarket US 70% API taker rebate expires after December 31, 2026 ET', () => {
  const market = makeMarket({ exchange: 'polymarket_us' });
  const beforeExpiry = toTimestampMs(Date.parse('2026-12-31T23:59:59-05:00'));
  const afterExpiry = toTimestampMs(Date.parse('2027-01-01T00:00:01-05:00'));

  const promoFill = computeFillFee({
    market,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: beforeExpiry,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(promoFill.grossFeeMicros), 1.74);
  assert.equal(fromUsdMicros(promoFill.rebateMicros), 1.22);
  assert.equal(fromUsdMicros(promoFill.netFeeMicros), 0.52);

  const postPromoFill = computeFillFee({
    market,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: afterExpiry,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(postPromoFill.rebateMicros), 0);
  assert.equal(fromUsdMicros(postPromoFill.netFeeMicros), 1.74);
});

test('Polymarket US combo fees match official documentation worked examples', () => {
  const combo = makeMarket({ exchange: 'polymarket_us', isCombo: true });
  const ts2027 = toTimestampMs(Date.parse('2027-01-10T12:00:00Z'));

  const ex1Taker = computeFillFee({
    market: combo,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.1),
    qtyMicros: toQtyMicros(100),
    tsMs: ts2027,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  const ex1Maker = computeFillFee({
    market: combo,
    side: 'sell',
    role: 'maker',
    priceMicros: toPriceMicros(0.1),
    qtyMicros: toQtyMicros(100),
    tsMs: ts2027,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(ex1Taker.netFeeMicros), 1.02);
  assert.equal(fromUsdMicros(ex1Maker.netFeeMicros), 0.27);

  const ex2Taker = computeFillFee({
    market: combo,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.25),
    qtyMicros: toQtyMicros(100),
    tsMs: ts2027,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  const ex2Maker = computeFillFee({
    market: combo,
    side: 'sell',
    role: 'maker',
    priceMicros: toPriceMicros(0.25),
    qtyMicros: toQtyMicros(100),
    tsMs: ts2027,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(ex2Taker.netFeeMicros), 1.78);
  assert.equal(fromUsdMicros(ex2Maker.netFeeMicros), 0.56);

  const ex3Taker = computeFillFee({
    market: combo,
    side: 'sell',
    role: 'taker',
    priceMicros: toPriceMicros(0.75),
    qtyMicros: toQtyMicros(100),
    tsMs: ts2027,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(ex3Taker.netFeeMicros), 2.9);
});

test('Polymarket US multi-fill aggressive order caps total commission at cumulative exact rounding', () => {
  const market = makeMarket({ exchange: 'polymarket_us' });
  const ts2027 = toTimestampMs(Date.parse('2027-01-10T12:00:00Z'));
  const orderState = createOrderFeeState();
  let sumGrossMicros = 0;

  for (let i = 0; i < 10; i += 1) {
    const fee = computeFillFee({
      market,
      side: 'buy',
      role: 'taker',
      priceMicros: toPriceMicros(0.5),
      qtyMicros: toQtyMicros(1),
      tsMs: ts2027,
      config: DEFAULT_FEE_CONFIG,
      orderState,
    });
    sumGrossMicros += fee.grossFeeMicros;
  }

  assert.equal(sumGrossMicros, 170_000);
});

test('Kalshi fee model handles taker, maker exception series, and per-order rounding accumulator', () => {
  const ts = toTimestampMs(Date.parse('2027-01-10T12:00:00Z'));
  const standardKalshi = makeMarket({
    exchange: 'kalshi',
    tickSizeMicros: toPriceMicros(0.01),
    kalshiMakerFeeSeries: false,
  });
  const exceptionKalshi = makeMarket({
    exchange: 'kalshi',
    tickSizeMicros: toPriceMicros(0.01),
    kalshiMakerFeeSeries: true,
  });

  const taker100 = computeFillFee({
    market: standardKalshi,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(taker100.netFeeMicros), 1.75);

  const stdMaker = computeFillFee({
    market: standardKalshi,
    side: 'buy',
    role: 'maker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(stdMaker.netFeeMicros), 0);

  const excMaker = computeFillFee({
    market: exceptionKalshi,
    side: 'buy',
    role: 'maker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  assert.equal(fromUsdMicros(excMaker.netFeeMicros), 0.4375);

  const accumState = createOrderFeeState();
  let totalNetMicros = 0;
  for (let i = 0; i < 4; i += 1) {
    const f = computeFillFee({
      market: standardKalshi,
      side: 'buy',
      role: 'taker',
      priceMicros: toPriceMicros(0.5),
      qtyMicros: toQtyMicros(1),
      tsMs: ts,
      config: { ...DEFAULT_FEE_CONFIG, kalshiDirectMember: false },
      orderState: accumState,
    });
    totalNetMicros += f.netFeeMicros;
  }
  assert.equal(fromUsdMicros(totalNetMicros as typeof taker100.netFeeMicros), 0.07);
});

test('Polymarket International fee categories match verified schedule', () => {
  const ts = toTimestampMs(Date.parse('2027-01-10T12:00:00Z'));
  const sports = makeMarket({ exchange: 'polymarket_intl', category: 'sports' });
  const weather = makeMarket({ exchange: 'polymarket_intl', category: 'weather' });
  const geo = makeMarket({ exchange: 'polymarket_intl', category: 'geopolitics' });

  const fSports = computeFillFee({
    market: sports,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  const fWeather = computeFillFee({
    market: weather,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  const fGeo = computeFillFee({
    market: geo,
    side: 'buy',
    role: 'taker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });
  const fSportsMaker = computeFillFee({
    market: sports,
    side: 'buy',
    role: 'maker',
    priceMicros: toPriceMicros(0.5),
    qtyMicros: toQtyMicros(100),
    tsMs: ts,
    config: DEFAULT_FEE_CONFIG,
    orderState: createOrderFeeState(),
  });

  assert.equal(fromUsdMicros(fSports.netFeeMicros), 1.25);
  assert.equal(fromUsdMicros(fWeather.netFeeMicros), 0.25);
  assert.equal(fromUsdMicros(fGeo.netFeeMicros), 0);
  assert.equal(fromUsdMicros(fSportsMaker.netFeeMicros), 0);
});
