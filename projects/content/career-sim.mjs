/**
 * Career Equity runs three 100-engineer cohorts over eight years.
 * Seeded Mulberry32 drives merit raises, startup outcomes, and exit timing.
 * End-of-year savings and net exit proceeds compound at the index return.
 */
export const YEARS = 8
export const COHORT_SIZE = 100
export const INDEX_RETURN = 0.07

const BIG_TECH_START = { level: 3, base: 145_000, rsu: 50_000 }
export const BIG_TECH_START_TC = BIG_TECH_START.base + BIG_TECH_START.rsu
export const STARTUP_START_TC = 155_000
export const BIG_TECH_SAVINGS_RATE = 0.32
export const STARTUP_SAVINGS_RATE = 0.22
export const STARTUP_RAISE = 0.04

const PROMOTIONS = [
  { year: 3, level: 4, base: 175_000, rsu: 115_000 },
  { year: 6, level: 5, base: 210_000, rsu: 185_000 },
]
const HOPS = [
  { year: 2, level: 4, base: 185_000, rsu: 145_000, bonus: 40_000 },
  { year: 5, level: 5, base: 225_000, rsu: 240_000, bonus: 50_000 },
]
export const HOP_YEARS = HOPS.map(({ year }) => year)
export const LOYAL_RAISE_RANGE = [0.03, 0.04]
export const HOPPER_RAISE = 0.03
export const RSU_FORFEITURE_FRACTION = 0.25
export const LOYALTY_TAX_YEAR = 5
export const UNICORN_YEAR = 6

export const STARTUP_EQUITY = {
  grant: 0.005,
  dilution: 0.55,
  vestingYears: 4,
}
export const UNICORN_VALUATION_RANGE = [1_800_000_000, 2_500_000_000]

/** Fixed cohort quotas and after-tax, after-dilution payout ranges. */
export const STARTUP_TIERS = [
  { id: 'fail', quota: 65, min: 0, max: 0 },
  { id: 'modest', quota: 25, min: 140_000, max: 360_000 },
  { id: 'strong', quota: 9, min: 700_000, max: 1_500_000 },
  { id: 'unicorn', quota: 1, min: 3_600_000, max: 4_800_000 },
]

// Earlier failures are more common. Keep at least one five-year wipeout for the story.
const FAIL_RESOLUTION_YEARS = [28, 19, 12, 6].flatMap((count, i) =>
  Array(count).fill(STARTUP_EQUITY.vestingYears + i))

export const ARCHETYPES = [
  {
    id: 'loyal',
    label: 'Loyal Lifer',
    short: 'Loyal',
    color: '#5b8cff',
    blurb: 'One tower, eight steady years',
  },
  {
    id: 'hopper',
    label: 'Job-Hopper',
    short: 'Hopper',
    color: '#52e58c',
    blurb: 'Two strategic market-reset hops',
  },
  {
    id: 'startup',
    label: 'Startup Gambler',
    short: 'Startup',
    color: '#ff8a75',
    blurb: 'One equity bet, four-year vest',
  },
]

export const ARCHETYPE_IDS = ARCHETYPES.map((archetype) => archetype.id)

// ---------------------------------------------------------------------------
// Seeded PRNG
// ---------------------------------------------------------------------------

/** Mulberry32 — tiny, fast, deterministic. */
function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function assertSeed(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Invalid seed')
}

/** Per-engineer stream, keyed by the master seed plus a stable index. */
function engineerRandom(seed, index) {
  return mulberry32((seed ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0)
}

function shuffle(list, random) {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const swap = out[i]
    out[i] = out[j]
    out[j] = swap
  }
  return out
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function round(value) {
  return Math.round(value)
}

/** Compact label money used inside event text, e.g. `$210k`. */
export function formatCompact(amount) {
  const abs = Math.abs(amount)
  if (abs >= 1_000_000) {
    const millions = abs / 1_000_000
    return `$${millions >= 10 ? millions.toFixed(0) : millions.toFixed(1).replace(/\.0$/, '')}M`
  }
  if (abs >= 1_000) return `$${Math.round(abs / 1_000)}k`
  return `$${Math.round(abs)}`
}

function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

function mean(values) {
  if (values.length === 0) return 0
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

/** Nearest-rank p90. */
function p90(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)]
}

function countEvents(events, year, types) {
  return events.filter((event) => event.year <= year && types.includes(event.type)).length
}

function lerpRange([min, max], unit) {
  return min + unit * (max - min)
}

// ---------------------------------------------------------------------------
// Archetype simulations
// ---------------------------------------------------------------------------

function yearlyComp(year, base, rsu = 0, bonus = 0, forfeitedRsu = 0) {
  return { year, base, rsu, bonus, forfeitedRsu, total: round(base + rsu + bonus - forfeitedRsu) }
}

/** Merit raises apply to base. Promotions and hops reset base and annual vest value. */
function simulateBigTech(moves, growth, hopping = false) {
  const yearlyWealth = [0]
  const yearlyCompensation = []
  const events = []
  let { level, base, rsu } = BIG_TECH_START
  let wealth = 0

  for (let year = 1; year <= YEARS; year++) {
    const move = moves.find((entry) => entry.year === year)
    const forfeitedRsu = move && hopping ? round(rsu * RSU_FORFEITURE_FRACTION) : 0
    if (move) ({ level, base, rsu } = move)
    else if (year > 1) base = round(base * (1 + growth))

    const comp = { ...yearlyComp(year, base, rsu, move?.bonus, forfeitedRsu), level }
    yearlyCompensation.push(comp)
    wealth = wealth * (1 + INDEX_RETURN) + comp.total * BIG_TECH_SAVINGS_RATE
    yearlyWealth.push(round(wealth))

    if (move && hopping) {
      events.push({
        year, type: 'hop', amount: comp.total,
        label: `Year ${year}: hops to L${level}, ${formatCompact(comp.bonus)} signing less ${formatCompact(forfeitedRsu)} forfeited stock`,
      })
    } else {
      events.push({
        year, type: move ? 'promotion' : 'raise', amount: comp.total,
        label: `Year ${year}: L${level} at ${formatCompact(comp.total)} total comp`,
      })
    }
  }

  return { yearlyWealth, yearlyCompensation, events }
}

function startupTickets(seed) {
  const tierBag = []
  for (const tier of STARTUP_TIERS) {
    for (let i = 0; i < tier.quota; i++) tierBag.push(tier)
  }
  const random = engineerRandom(seed, 10_000)
  const failYears = shuffle(FAIL_RESOLUTION_YEARS, random)

  let failIndex = 0
  return shuffle(tierBag, random).map((tier) => ({
    tier,
    shutdownYear: tier.id === 'fail' ? failYears[failIndex++] : undefined,
  }))
}

/** Grant vests ratably over four years. Payout tiers already account for dilution and tax. */
function startupEquity(tier, resolutionYear, random) {
  const { grant, dilution, vestingYears } = STARTUP_EQUITY
  const vestedFraction = Math.min(1, resolutionYear / vestingYears)
  const effectiveStake = grant * vestedFraction * (1 - dilution)
  const unit = random()
  const payout = round(lerpRange([tier.min, tier.max], unit) / 1000) * 1000
  const equity = { tier: tier.id, resolutionYear, grant, vestedFraction, effectiveStake, payout }
  if (tier.id !== 'unicorn') return equity

  // Pair the valuation and net-payout percentiles. The implied effective tax
  // is a calibration of the requested net range, not a statutory tax rate.
  const exitValuation = round(lerpRange(UNICORN_VALUATION_RANGE, unit))
  const grossProceeds = round(exitValuation * effectiveStake)
  return { ...equity, exitValuation, grossProceeds, tax: grossProceeds - payout }
}

function simulateStartup(random, ticket) {
  const yearlyWealth = [0]
  const yearlyCompensation = []
  const events = []
  const { tier } = ticket
  let base = STARTUP_START_TC
  let wealth = 0
  const resolutionYear = ticket.shutdownYear ?? (tier.id === 'unicorn'
    ? UNICORN_YEAR
    : STARTUP_EQUITY.vestingYears + Math.floor(random() ** 4 * (YEARS - STARTUP_EQUITY.vestingYears)))
  const equity = startupEquity(tier, resolutionYear, random)

  // Salary continues on the same trajectory after an exit or reemployment.
  for (let year = 1; year <= YEARS; year++) {
    if (year > 1) base = round(base * (1 + STARTUP_RAISE))
    const comp = yearlyComp(year, base)
    yearlyCompensation.push(comp)
    wealth = wealth * (1 + INDEX_RETURN) + comp.total * STARTUP_SAVINGS_RATE

    if (year === resolutionYear) {
      wealth += equity.payout
      events.push({
        year,
        type: tier.id === 'fail' || tier.id === 'unicorn' ? tier.id : 'exit',
        amount: equity.payout,
        label: `Year ${year}: ${tier.id === 'unicorn' ? 'unicorn IPO' : tier.id === 'fail' ? 'out of cash' : `${tier.id} exit`} — ${formatCompact(equity.payout)} net equity`,
      })
    }
    yearlyWealth.push(round(wealth))
  }

  return { yearlyWealth, yearlyCompensation, events, equity }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function buildEngineers(seed) {
  const engineers = []
  const tickets = startupTickets(seed)

  for (const archetype of ARCHETYPES) {
    for (let i = 0; i < COHORT_SIZE; i++) {
      const index = engineers.length
      const random = engineerRandom(seed, index)
      let simulation

      if (archetype.id === 'loyal') simulation = simulateBigTech(PROMOTIONS, lerpRange(LOYAL_RAISE_RANGE, random()))
      else if (archetype.id === 'hopper') simulation = simulateBigTech(HOPS, HOPPER_RAISE, true)
      else simulation = simulateStartup(random, tickets[i])

      const id = `${archetype.id}-${String(i + 1).padStart(2, '0')}`
      engineers.push({
        id,
        archetype: archetype.id,
        cohortIndex: i,
        ...simulation,
        finalWealth: simulation.yearlyWealth[YEARS],
      })
    }
  }

  return engineers
}

function yearlyBreakdown(engineers) {
  const series = []
  for (let year = 0; year <= YEARS; year++) {
    const row = {}
    for (const archetype of ARCHETYPES) {
      const cohort = engineers.filter((engineer) => engineer.archetype === archetype.id)
      const wealth = cohort.map((engineer) => engineer.yearlyWealth[year])
      row[archetype.id] = {
        median: median(wealth),
        mean: mean(wealth),
        p90: p90(wealth),
        exits: cohort.reduce((sum, engineer) => sum + countEvents(engineer.events, year, ['exit', 'unicorn']), 0),
        failures: cohort.reduce((sum, engineer) => sum + countEvents(engineer.events, year, ['fail']), 0),
        hops: cohort.reduce((sum, engineer) => sum + countEvents(engineer.events, year, ['hop']), 0),
      }
    }
    series.push(row)
  }
  return series
}

function pickHero(cohort) {
  const target = median(cohort.map((engineer) => engineer.finalWealth))
  let best = cohort[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (const engineer of cohort) {
    const distance = Math.abs(engineer.finalWealth - target)
    if (distance < bestDistance) {
      best = engineer
      bestDistance = distance
    }
  }
  return best
}

function compensationSummary(startupCount, unicornCount) {
  const money = (amount) => formatCompact(amount).toUpperCase()
  const years = (moves) => `YR ${moves.map(({ year }) => year).join(' & ')}`
  const signOn = HOPS.map(({ bonus }) => money(bonus).slice(1, -1)).join('–')
  return {
    loyal: [
      { label: 'BASE', value: money(BIG_TECH_START.base) },
      { label: 'STOCK', value: `${money(BIG_TECH_START.rsu)}/YR` },
      { label: 'PROMOS', value: years(PROMOTIONS) },
    ],
    hopper: [
      { label: 'START', value: money(BIG_TECH_START_TC) },
      { label: `${HOPS.length} HOPS`, value: years(HOPS) },
      { label: 'SIGN-ON', value: `+$${signOn}K` },
    ],
    startup: [
      { label: 'BASE', value: money(STARTUP_START_TC) },
      { label: 'EQUITY', value: `${STARTUP_EQUITY.grant * 100}% GRANT` },
      { label: 'UNICORN', value: `${unicornCount} IN ${startupCount}` },
    ],
  }
}

/**
 * Run the whole cohort.
 * @param {number} [seed=42]
 * @returns {object} CareerTrace
 */
export function runCareerSim(seed = 42) {
  assertSeed(seed)

  const engineers = buildEngineers(seed)
  const yearly = yearlyBreakdown(engineers)

  const byArchetype = (id) => engineers.filter((engineer) => engineer.archetype === id)
  const finalYear = yearly[YEARS]

  const medianByArch = {}
  const meanByArch = {}
  for (const archetype of ARCHETYPES) {
    medianByArch[archetype.id] = finalYear[archetype.id].median
    meanByArch[archetype.id] = finalYear[archetype.id].mean
  }

  const medianWinner = ARCHETYPE_IDS.reduce((best, id) =>
    medianByArch[id] > medianByArch[best] ? id : best, ARCHETYPE_IDS[0])
  const meanWinner = ARCHETYPE_IDS.reduce((best, id) =>
    meanByArch[id] > meanByArch[best] ? id : best, ARCHETYPE_IDS[0])

  const startupCohort = byArchetype('startup')
  const unicorns = startupCohort
    .map((engineer) => ({
      engineer,
      event: engineer.events.find((event) => event.type === 'unicorn'),
    }))
    .filter(({ event }) => event !== undefined)
    .sort((a, b) => (b.event.amount ?? 0) - (a.event.amount ?? 0))

  const top = unicorns[0]
  const startupFailures = startupCohort.filter((engineer) =>
    engineer.events.some((event) => event.type === 'fail'))

  // The scene spotlights one gambler who got wiped out in year five: pick the
  // first year-five casualty (engineers are ordered, so this is deterministic).
  const brokeInYearFive = startupCohort.find((engineer) =>
    engineer.events.some((event) => event.type === 'fail' && event.year === LOYALTY_TAX_YEAR))
    ?? startupFailures[0]

  return {
    version: 1,
    seed,
    years: YEARS,
    archetypes: ARCHETYPES,
    yearly,
    engineers,
    summary: {
      engineerCount: engineers.length,
      startupCount: startupCohort.length,
      startupVestingYears: STARTUP_EQUITY.vestingYears,
      startupGrant: STARTUP_EQUITY.grant,
      startLevel: BIG_TECH_START.level,
      finalLoyalLevel: PROMOTIONS.at(-1).level,
      startBase: BIG_TECH_START.base,
      startRsu: BIG_TECH_START.rsu,
      hops: HOPS,
      compBreakdown: compensationSummary(startupCohort.length, unicorns.length),
      medianByArch,
      meanByArch,
      medianWinner,
      meanWinner,
      unicornCount: unicorns.length,
      failureRateStartup: startupFailures.length / startupCohort.length,
      topUnicorn: top
        ? {
            engineerId: top.engineer.id,
            year: top.event.year,
            payout: top.event.amount,
            finalWealth: top.engineer.finalWealth,
            exitValuation: top.engineer.equity.exitValuation,
          }
        : null,
      heroHopperId: pickHero(byArchetype('hopper')).id,
      heroLoyalId: pickHero(byArchetype('loyal')).id,
      heroUnicornId: top ? top.engineer.id : null,
      heroBrokeStartupId: brokeInYearFive ? brokeInYearFive.id : null,
    },
  }
}

export function demo(seed = 42) {
  return runCareerSim(seed)
}
