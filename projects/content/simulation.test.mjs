import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CUP_COST,
  DAILY_RENT,
  DAYS,
  MAX_THOUGHT_LENGTH,
  START_CASH,
  demo,
  newWorld,
  runDay,
  shops,
  validateDecision,
} from './simulation.mjs'

const opens = world => world.events.filter(event => event.type === 'open')
const closes = world => world.events.filter(event => event.type === 'close')
const sales = world => world.events.filter(event => event.type === 'sale')
const walks = world => world.events.filter(event => event.type === 'walk')

const FLAT_DECISIONS = shops.map(() => ({ price: 4, cups: 40 }))

function playDays(seed, days) {
  const world = newWorld(seed)
  for (let day = 0; day < days; day++) runDay(world, FLAT_DECISIONS)
  return world
}

test('same seed produces an identical trace', () => {
  assert.deepEqual(demo(42), demo(42))
  assert.deepEqual(playDays(7, DAYS).events, playDays(7, DAYS).events)
})

test('different seeds produce different customer crowds', () => {
  const first = demo(42)
  const second = demo(999)

  assert.notDeepEqual(first.events, second.events)
  assert.notDeepEqual(
    opens(first).map(event => event.visitors),
    opens(second).map(event => event.visitors),
  )
  assert.notDeepEqual(sales(first), sales(second))
})

test('newWorld rejects invalid seeds', () => {
  for (const seed of [-1, 1.5, 0x1_0000_0000, Number.NaN, Number.POSITIVE_INFINITY, '42', null, undefined]) {
    assert.throws(() => newWorld(seed), /Invalid seed/)
  }

  assert.doesNotThrow(() => newWorld(0))
  assert.doesNotThrow(() => newWorld(0xffff_ffff))
  assert.deepEqual(newWorld(5).agents, ['Volume', 'Adaptive', 'Premium'])
  assert.equal(newWorld(5).version, 1)
  assert.deepEqual(newWorld(5).cash, shops.map(() => START_CASH))
})

test('validateDecision accepts the inclusive boundaries', () => {
  assert.doesNotThrow(() => validateDecision({ price: 3, cups: 0 }))
  assert.doesNotThrow(() => validateDecision({ price: 10, cups: 150 }))
})

test('validateDecision rejects out-of-range or non-integer prices and cups', () => {
  const invalid = [
    { price: 2, cups: 10 },
    { price: 11, cups: 10 },
    { price: 3.5, cups: 10 },
    { price: '4', cups: 10 },
    { price: Number.NaN, cups: 10 },
    { price: 4, cups: -1 },
    { price: 4, cups: 151 },
    { price: 4, cups: 2.5 },
    { price: 4, cups: '5' },
  ]
  for (const decision of invalid) {
    assert.throws(() => validateDecision(decision), /Use an integer price from 3–10 and prepare 0–150 cups/)
  }
})

test('runDay rejects the wrong number of decisions', () => {
  const world = newWorld(1)
  assert.throws(() => runDay(world, []), /Invalid day or decision count/)
  assert.throws(() => runDay(world, FLAT_DECISIONS.slice(0, 2)), /Invalid day or decision count/)
  assert.throws(() => runDay(world, [...FLAT_DECISIONS, { price: 4, cups: 1 }]), /Invalid day or decision count/)
})

test('runDay rejects an invalid decision', () => {
  const world = newWorld(1)
  assert.throws(
    () => runDay(world, [{ price: 2, cups: 10 }, ...FLAT_DECISIONS.slice(1)]),
    /Use an integer price from 3–10 and prepare 0–150 cups/,
  )
  assert.equal(world.events.length, 0, 'a rejected day must not leave events behind')
})

test('runDay rejects an eighth day', () => {
  const world = playDays(3, DAYS)
  assert.equal(closes(world).length, DAYS)
  assert.throws(() => runDay(world, FLAT_DECISIONS), /Invalid day or decision count/)
})

test('demo accounting invariants hold for every shop and day', () => {
  for (const seed of [0, 42, 999]) {
    const world = demo(seed)
    const dayOpens = opens(world)
    const dayCloses = closes(world)

    assert.equal(dayOpens.length, DAYS, `seed ${seed}: one open per day`)
    assert.equal(dayCloses.length, DAYS, `seed ${seed}: one close per day`)

    const runningCash = shops.map(() => START_CASH)

    for (const close of dayCloses) {
      const open = dayOpens.find(event => event.day === close.day)
      assert.ok(open, `seed ${seed} day ${close.day}: matching open event`)
      assert.equal(open.decisions.length, shops.length)
      assert.equal(close.results.length, shops.length)
      assert.ok(open.visitors >= 90 && open.visitors <= 140)

      close.results.forEach((result, shop) => {
        const { price, cups } = open.decisions[shop]

        // sold + leftover === prepared cups
        assert.equal(result.sold + result.leftover, cups, `seed ${seed} day ${close.day} shop ${shop}: cups`)
        assert.ok(result.leftover >= 0)
        assert.ok(result.sold >= 0)

        // revenue === sold * price
        assert.equal(result.revenue, result.sold * price, `seed ${seed} day ${close.day} shop ${shop}: revenue`)

        // cost === cups * CUP_COST + DAILY_RENT
        assert.equal(result.cost, cups * CUP_COST + DAILY_RENT, `seed ${seed} day ${close.day} shop ${shop}: cost`)

        // cumulative cash === START_CASH + sum(revenue - cost)
        runningCash[shop] += result.revenue - result.cost
        assert.equal(result.cash, runningCash[shop], `seed ${seed} day ${close.day} shop ${shop}: cash`)
      })

      // sale event counts match results[shop].sold, and each sale uses that shop's price
      close.results.forEach((result, shop) => {
        const shopSales = sales(world).filter(event => event.day === close.day && event.shop === shop)
        assert.equal(shopSales.length, result.sold, `seed ${seed} day ${close.day} shop ${shop}: sale events`)
        for (const sale of shopSales) {
          assert.equal(sale.price, open.decisions[shop].price)
          assert.ok(Number.isInteger(sale.customer))
        }
      })

      // every visitor either bought something or walked away
      const daySales = sales(world).filter(event => event.day === close.day)
      const dayWalks = walks(world).filter(event => event.day === close.day)
      assert.equal(daySales.length + dayWalks.length, open.visitors, `seed ${seed} day ${close.day}: visitor accounting`)
    }

    assert.deepEqual(world.cash, runningCash, `seed ${seed}: final cash matches the ledger`)
  }
})

test('a sold-out cheapest shop diverts customers to the next shop', () => {
  // Moss & Mug (index 0) is always the top-ranked affordable shop at $3, so it
  // sells exactly 2 cups, then spills buyers to Peach Press / Blue Hour at $9.
  const decisions = [
    { price: 3, cups: 2 },
    { price: 9, cups: 150 },
    { price: 9, cups: 150 },
  ]

  for (const seed of [0, 42]) {
    const world = newWorld(seed)
    runDay(world, decisions)

    const daySales = sales(world)
    const dayWalks = walks(world)
    const open = opens(world)[0]

    const cheapestSales = daySales.filter(event => event.shop === 0)
    assert.equal(cheapestSales.length, 2, `seed ${seed}: cheapest shop sells its 2 cups`)
    assert.ok(cheapestSales.every(event => event.diverted === false))

    const diverted = daySales.filter(event => event.diverted)
    assert.ok(diverted.length > 0, `seed ${seed}: spillover sales are marked diverted`)
    assert.ok(diverted.every(event => event.shop !== 0), `seed ${seed}: diverted sales go to another shop`)

    assert.ok(dayWalks.length > 0, `seed ${seed}: some customers cannot afford the remaining shops`)
    assert.equal(daySales.length + dayWalks.length, open.visitors)
  }
})

test('all shops sold out means every customer walks', () => {
  const world = newWorld(11)
  runDay(world, shops.map(() => ({ price: 4, cups: 0 })))

  const open = opens(world)[0]
  assert.equal(sales(world).length, 0)
  assert.equal(walks(world).length, open.visitors)

  const close = closes(world)[0]
  for (const result of close.results) {
    assert.equal(result.sold, 0)
    assert.equal(result.leftover, 0)
    assert.equal(result.revenue, 0)
    assert.equal(result.cost, DAILY_RENT)
  }
})

test('unaffordable shops mean every customer walks', () => {
  // Budgets are always below $10, so a $10 price is out of reach for everyone.
  const world = newWorld(11)
  runDay(world, shops.map(() => ({ price: 10, cups: 150 })))

  const open = opens(world)[0]
  assert.equal(sales(world).length, 0)
  assert.equal(walks(world).length, open.visitors)
  assert.equal(closes(world)[0].results.reduce((total, result) => total + result.sold, 0), 0)
})

test('validateDecision and runDay validate and normalize optional thoughts', () => {
  assert.throws(() => validateDecision({ price: 5, cups: 20, thought: 123 }), /Thought must be a string/)
  assert.throws(() => validateDecision({ price: 5, cups: 20, thought: null }), /Thought must be a string/)

  const world = newWorld(42)
  const longThought = '  keep   prices   steady  ' + 'x'.repeat(MAX_THOUGHT_LENGTH + 20)
  runDay(world, [
    { price: 5, cups: 30, thought: longThought },
    { price: 6, cups: 30, thought: '   ' },
    { price: 7, cups: 20 },
  ])

  const open = opens(world)[0]
  assert.equal(open.decisions[0].thought.length, MAX_THOUGHT_LENGTH)
  assert.ok(open.decisions[0].thought.startsWith('keep prices steady '))
  assert.equal('thought' in open.decisions[1], false)
  assert.equal('thought' in open.decisions[2], false)
})

test('tuned demo economics create a real profit vs volume-loss contrast', () => {
  const world = demo(42)
  const dayCloses = closes(world)
  const totalSold = shops.map((_, shop) =>
    dayCloses.reduce((sum, close) => sum + close.results[shop].sold, 0),
  )

  // Moss & Mug is the busiest shop by far, yet loses money on thin $1 margins.
  assert.ok(totalSold[0] > totalSold[1] * 2)
  assert.ok(world.cash[0] < START_CASH)

  // Peach Press sells fewer cups at $6 and actually turns a profit above $10k.
  assert.ok(world.cash[1] > START_CASH)
  assert.ok(opens(world).every(open => open.decisions.every(d => typeof d.thought === 'string' && d.thought.length > 0)))
})
