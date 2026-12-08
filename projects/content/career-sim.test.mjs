import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ARCHETYPES,
  ARCHETYPE_IDS,
  COHORT_SIZE,
  INDEX_RETURN,
  BIG_TECH_SAVINGS_RATE,
  STARTUP_SAVINGS_RATE,
  UNICORN_YEAR,
  YEARS,
  runCareerSim,
} from './career-sim.mjs'

const DEFAULT_SEED = 42

const cohort = (trace, archetype) => trace.engineers.filter(engineer => engineer.archetype === archetype)

test('same seed produces an identical trace', () => {
  assert.deepEqual(runCareerSim(DEFAULT_SEED), runCareerSim(DEFAULT_SEED))
  assert.deepEqual(runCareerSim(7), runCareerSim(7))
})

test('different seeds produce different traces', () => {
  const first = runCareerSim(DEFAULT_SEED)
  const second = runCareerSim(999)

  assert.notDeepEqual(first.yearly, second.yearly)
  assert.notDeepEqual(
    first.engineers.map(engineer => engineer.finalWealth),
    second.engineers.map(engineer => engineer.finalWealth),
  )
  assert.notDeepEqual(first.summary.medianByArch, second.summary.medianByArch)
})

test('runCareerSim rejects invalid seeds', () => {
  for (const seed of [-1, 1.5, 0x1_0000_0000, Number.NaN, Number.POSITIVE_INFINITY, '42', null, false]) {
    assert.throws(() => runCareerSim(seed), /Invalid seed/)
  }

  assert.doesNotThrow(() => runCareerSim(0))
  assert.doesNotThrow(() => runCareerSim(0xffff_ffff))
  // Omitting the seed is the documented default (42), not an invalid seed.
  assert.deepEqual(runCareerSim(), runCareerSim(42))
})

test('trace header exposes exactly three human archetypes', () => {
  const trace = runCareerSim(DEFAULT_SEED)

  assert.equal(trace.version, 1)
  assert.equal(trace.seed, DEFAULT_SEED)
  assert.equal(trace.years, YEARS)
  assert.equal(YEARS, 8)
  assert.deepEqual(trace.archetypes, ARCHETYPES)
  assert.deepEqual(ARCHETYPE_IDS, ['loyal', 'hopper', 'startup'])
  assert.deepEqual(trace.archetypes.map(archetype => archetype.label), [
    'Loyal Lifer',
    'Job-Hopper',
    'Startup Gambler',
  ])
  assert.deepEqual(trace.archetypes.map(archetype => archetype.color), [
    '#5b8cff',
    '#52e58c',
    '#ff8a75',
  ])
  // No fourth "Serial" path survives anywhere in the trace surface.
  assert.ok(!trace.archetypes.some(archetype => /serial/i.test(archetype.id)))
  assert.equal(trace.yearly.length, YEARS + 1)
  assert.equal(trace.yearly[0].loyal.median, 0)
})

test('cohort is 300 engineers, with 100 per archetype and eight years of compensation', () => {
  const trace = runCareerSim(DEFAULT_SEED)

  assert.equal(COHORT_SIZE, 100)
  assert.equal(trace.engineers.length, ARCHETYPE_IDS.length * COHORT_SIZE)
  assert.equal(trace.engineers.length, 300)

  for (const id of ARCHETYPE_IDS) {
    assert.equal(cohort(trace, id).length, COHORT_SIZE)
  }

  const ids = new Set(trace.engineers.map(engineer => engineer.id))
  assert.equal(ids.size, trace.engineers.length)

  for (const engineer of trace.engineers) {
    assert.equal(engineer.yearlyWealth.length, YEARS + 1)
    assert.equal(engineer.yearlyCompensation.length, YEARS)
    assert.equal(engineer.yearlyWealth[0], 0)
    assert.equal(engineer.finalWealth, engineer.yearlyWealth[YEARS])
    assert.ok(Number.isInteger(engineer.finalWealth))
    assert.ok(engineer.finalWealth >= 0)
    assert.ok(Array.isArray(engineer.events))
    for (const event of engineer.events) {
      assert.ok(Number.isInteger(event.year) && event.year >= 1 && event.year <= YEARS)
      assert.ok(['hop', 'raise', 'promotion', 'fail', 'exit', 'unicorn'].includes(event.type))
      assert.equal(typeof event.label, 'string')
      assert.ok(event.label.length > 0)
    }
  }
})

test('per-year stats are integers with every archetype present', () => {
  const trace = runCareerSim(DEFAULT_SEED)

  for (const row of trace.yearly) {
    for (const id of ARCHETYPE_IDS) {
      const stats = row[id]
      for (const key of ['median', 'mean', 'p90', 'exits', 'failures', 'hops']) {
        assert.ok(Number.isInteger(stats[key]), `${id}.${key} must be an integer`)
        assert.ok(stats[key] >= 0)
      }
      assert.ok(stats.p90 >= stats.median)
    }
  }
})

test('event counts match the three archetype mechanics', () => {
  const trace = runCareerSim(DEFAULT_SEED)

  const hopCount = id => cohort(trace, id)
    .reduce((sum, engineer) => sum + engineer.events.filter(event => event.type === 'hop').length, 0)

  // Only the Job-Hopper moves, in years 2 and 5.
  assert.equal(hopCount('loyal'), 0)
  assert.equal(hopCount('startup'), 0)
  assert.equal(hopCount('hopper'), COHORT_SIZE * 2)

  for (const engineer of cohort(trace, 'hopper')) {
    const hopYears = engineer.events.filter(event => event.type === 'hop').map(event => event.year)
    assert.deepEqual(hopYears, [2, 5])
  }

  // The Loyal Lifer promotes internally twice.
  for (const engineer of cohort(trace, 'loyal')) {
    assert.deepEqual(engineer.events.filter(event => event.type === 'promotion').map(event => event.year), [3, 6])
  }

  // Startup equity resolves exactly once per engineer, never before year 4.
  for (const engineer of cohort(trace, 'startup')) {
    const resolutions = engineer.events.filter(event => ['fail', 'exit', 'unicorn'].includes(event.type))
    assert.equal(resolutions.length, 1)
    assert.ok(resolutions[0].year >= 4 && resolutions[0].year <= 7)
  }
})

test('default seed: hopper beats loyal beats startup on median wealth', () => {
  const { summary } = runCareerSim(DEFAULT_SEED)

  assert.ok(
    summary.medianByArch.hopper > summary.medianByArch.loyal,
    `hopper median (${summary.medianByArch.hopper}) should beat loyal median (${summary.medianByArch.loyal})`,
  )
  assert.ok(
    summary.medianByArch.loyal > summary.medianByArch.startup,
    `loyal median (${summary.medianByArch.loyal}) should beat startup median (${summary.medianByArch.startup})`,
  )
  assert.equal(summary.medianWinner, 'hopper')
})

test('startup tickets have exact counts and net payouts within their tier bounds across seeds', () => {
  for (const seed of [0, DEFAULT_SEED, 999, 0xffff_ffff]) {
    const trace = runCareerSim(seed)
    const startup = cohort(trace, 'startup')

    assert.equal(trace.summary.failureRateStartup, 0.65)
    assert.equal(trace.summary.unicornCount, 1)
    assert.equal(trace.summary.unicornCount / startup.length, 0.01)
    assert.equal(trace.summary.heroUnicornId, trace.summary.topUnicorn.engineerId)
    assert.equal(UNICORN_YEAR, 6)

    for (const [tier, quota, min, max] of [
      ['fail', 65, 0, 0], ['modest', 25, 140_000, 360_000],
      ['strong', 9, 700_000, 1_500_000], ['unicorn', 1, 3_600_000, 4_800_000],
    ]) {
      const winners = startup.filter(engineer => engineer.equity.tier === tier)
      assert.equal(winners.length, quota)
      for (const engineer of winners) {
        const { equity } = engineer
        assert.ok(equity.payout >= min && equity.payout <= max)
        assert.equal(equity.payout, engineer.events[0].amount)
        assert.equal(equity.grant, 0.005)
        assert.equal(equity.vestedFraction, 1)
        assert.ok(Math.abs(equity.effectiveStake - 0.00225) < 1e-12)
        if (tier === 'unicorn') {
          assert.equal(equity.resolutionYear, 6)
          assert.ok(equity.exitValuation >= 1.8e9 && equity.exitValuation <= 2.5e9)
          assert.equal(equity.grossProceeds, Math.round(equity.exitValuation * equity.effectiveStake))
          assert.ok(equity.tax > 0)
          assert.equal(equity.grossProceeds - equity.tax, equity.payout)
        }
      }
    }
  }
})

test('the scene has a real year-five wipeout to spotlight', () => {
  const trace = runCareerSim(DEFAULT_SEED)
  const broke = trace.engineers.find(engineer => engineer.id === trace.summary.heroBrokeStartupId)

  assert.ok(broke, 'heroBrokeStartupId must resolve to a real engineer')
  assert.equal(broke.archetype, 'startup')
  assert.ok(
    broke.events.some(event => event.type === 'fail' && event.year === 5),
    'broke hero should be wiped out to $0 in year five',
  )
  assert.equal(broke.events.find(event => event.type === 'fail').year, 5)
})

test('summary heroes belong to their archetypes and sit near the median', () => {
  const trace = runCareerSim(DEFAULT_SEED)
  const { summary } = trace
  const byId = new Map(trace.engineers.map(engineer => [engineer.id, engineer]))

  assert.equal(byId.get(summary.heroHopperId).archetype, 'hopper')
  assert.equal(byId.get(summary.heroLoyalId).archetype, 'loyal')
  assert.equal(byId.get(summary.heroUnicornId).archetype, 'startup')

  for (const [arch, heroId] of [['hopper', summary.heroHopperId], ['loyal', summary.heroLoyalId]]) {
    const distance = Math.abs(byId.get(heroId).finalWealth - summary.medianByArch[arch])
    const closest = Math.min(...cohort(trace, arch).map(engineer => Math.abs(engineer.finalWealth - summary.medianByArch[arch])))
    assert.equal(distance, closest)
  }
})

test('annual compensation tracks offers, salary growth, and RSU forfeitures', () => {
  const trace = runCareerSim(DEFAULT_SEED)
  for (const {archetype, yearlyCompensation} of trace.engineers) {
    const compAt = (year) => {
      const {base, rsu, bonus, forfeitedRsu, total, level} = yearlyCompensation[year - 1]
      return [base, rsu, bonus, forfeitedRsu, total, level]
    }

    if (archetype === 'startup') {
      assert.deepEqual(compAt(1), [155_000, 0, 0, 0, 155_000, undefined])
      for (const year of [2, 3, 4, 5, 6, 7, 8]) {
        assert.equal(compAt(year)[0], Math.round(compAt(year - 1)[0] * 1.04))
      }
      continue
    }

    assert.deepEqual(compAt(1), [145_000, 50_000, 0, 0, 195_000, 3])
    if (archetype === 'loyal') {
      assert.deepEqual(compAt(3), [175_000, 115_000, 0, 0, 290_000, 4])
      assert.deepEqual(compAt(6), [210_000, 185_000, 0, 0, 395_000, 5])
      for (const year of [2, 4, 5, 7, 8]) {
        const previousBase = compAt(year - 1)[0]
        assert.ok(compAt(year)[0] >= Math.round(previousBase * 1.03))
        assert.ok(compAt(year)[0] <= Math.round(previousBase * 1.04))
        assert.equal(compAt(year)[1], compAt(year - 1)[1])
      }
    } else {
      assert.deepEqual(compAt(2), [185_000, 145_000, 40_000, 12_500, 357_500, 4])
      assert.deepEqual(compAt(5), [225_000, 240_000, 50_000, 36_250, 478_750, 5])
      for (const year of [3, 4, 6, 7, 8]) {
        assert.equal(compAt(year)[0], Math.round(compAt(year - 1)[0] * 1.03))
        assert.equal(compAt(year)[1], compAt(year - 1)[1])
      }
    }
  }
})

test('wealth compounds prior savings, current compensation and the one net equity payout', () => {
  assert.equal(INDEX_RETURN, 0.07)
  assert.equal(BIG_TECH_SAVINGS_RATE, 0.32)
  assert.equal(STARTUP_SAVINGS_RATE, 0.22)
  for (const engineer of runCareerSim(DEFAULT_SEED).engineers) {
    const { archetype, yearlyCompensation, yearlyWealth, equity } = engineer
    const savings = archetype === 'startup' ? STARTUP_SAVINGS_RATE : BIG_TECH_SAVINGS_RATE
    let wealth = 0
    for (const {year, base, rsu, bonus, forfeitedRsu, total} of yearlyCompensation) {
      assert.equal(total, base + rsu + bonus - forfeitedRsu)
      wealth = wealth * 1.07 + savings * total
      if (equity?.resolutionYear === year) wealth += equity.payout
      assert.equal(yearlyWealth[year], Math.round(wealth))
    }
  }
})

test('intro stat rows match the compensation and equity assumptions', () => {
  assert.deepEqual(runCareerSim(DEFAULT_SEED).summary.compBreakdown, {
    loyal: [
      {label: 'BASE', value: '$145K'},
      {label: 'STOCK', value: '$50K/YR'},
      {label: 'PROMOS', value: 'YR 3 & 6'},
    ],
    hopper: [
      {label: 'START', value: '$195K'},
      {label: '2 HOPS', value: 'YR 2 & 5'},
      {label: 'SIGN-ON', value: '+$40–50K'},
    ],
    startup: [
      {label: 'BASE', value: '$155K'},
      {label: 'EQUITY', value: '0.5% GRANT'},
      {label: 'UNICORN', value: '1 IN 100'},
    ],
  })
})

test('seed 42 numbers are stable (regression guard for the episode)', () => {
  const { summary } = runCareerSim(DEFAULT_SEED)
  assert.deepEqual(summary.medianByArch, {loyal: 982_975, hopper: 1_245_526, startup: 397_398})
  assert.deepEqual(summary.meanByArch, {loyal: 982_913, hopper: 1_245_526, startup: 660_345})
  assert.deepEqual(summary.topUnicorn, {
    engineerId: 'startup-89',
    year: 6,
    payout: 3_762_000,
    finalWealth: 4_704_512,
    exitValuation: 1_894_683_225,
  })
  assert.equal(summary.heroBrokeStartupId, 'startup-15')
})
