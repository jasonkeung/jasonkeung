export const DAYS = 7
export const START_CASH = 10000
export const CUP_COST = 2
export const DAILY_RENT = 70
export const MAX_THOUGHT_LENGTH = 120
export const shops = [
  { id: 'moss', name: 'Moss & Mug', color: '#416d53' },
  { id: 'peach', name: 'Peach Press', color: '#bc5342' },
  { id: 'blue', name: 'Blue Hour', color: '#4d60a3' },
]

export function newWorld(seed, agents = ['Volume', 'Adaptive', 'Premium']) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Invalid seed')
  return {
    version: 1, seed, agents, events: [],
    cash: shops.map(() => START_CASH),
  }
}

function customers(seed, day) {
  let state = (seed ^ Math.imul(day, 0x9e3779b9)) >>> 0
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  return Array.from({ length: 90 + Math.floor(random() * 51) }, () => ({
    budget: 3 + random() * 7,
    bonuses: shops.map(() => random() * 4),
  }))
}

export function validateDecision({ price, cups, thought }) {
  if (!Number.isInteger(price) || price < 3 || price > 10 ||
      !Number.isInteger(cups) || cups < 0 || cups > 150) {
    throw new Error('Use an integer price from 3–10 and prepare 0–150 cups')
  }
  if (thought !== undefined && typeof thought !== 'string') {
    throw new Error('Thought must be a string when provided')
  }
}

function normalizeDecision({ price, cups, thought }) {
  if (typeof thought !== 'string') return { price, cups }
  const cleaned = thought.replace(/\s+/g, ' ').trim().slice(0, MAX_THOUGHT_LENGTH)
  return cleaned ? { price, cups, thought: cleaned } : { price, cups }
}

export function runDay(world, decisions) {
  const day = world.events.filter(event => event.type === 'close').length + 1
  if (day > DAYS || decisions.length !== shops.length) throw new Error('Invalid day or decision count')
  decisions.forEach(validateDecision)
  const normalized = decisions.map(normalizeDecision)
  const { events, cash } = world
  const inventory = normalized.map(decision => decision.cups)
  const sales = shops.map(() => 0)
  const crowd = customers(world.seed, day)
  events.push({ type: 'open', day, decisions: normalized, visitors: crowd.length })
  for (const [customer, { budget, bonuses }] of crowd.entries()) {
    const ranked = normalized.map(({ price }, shop) => ({ shop, price, utility: bonuses[shop] - price }))
      .filter(({ price }) => price <= budget)
      .sort((a, b) => b.utility - a.utility)
    const choice = ranked.find(({ shop }) => inventory[shop] > 0)
    if (!choice) {
      events.push({ type: 'walk', day, customer })
      continue
    }
    const { shop, price } = choice
    inventory[shop]--
    sales[shop]++
    events.push({ type: 'sale', day, customer, shop, price, diverted: shop !== ranked[0].shop })
  }
  const results = normalized.map(({ price, cups }, shop) => {
    const revenue = sales[shop] * price
    const cost = cups * CUP_COST + DAILY_RENT
    cash[shop] += revenue - cost
    return { sold: sales[shop], leftover: inventory[shop], revenue, cost, cash: cash[shop] }
  })
  events.push({ type: 'close', day, results })
}

export function demo(seed) {
  const world = newWorld(seed)
  for (let day = 1; day <= DAYS; day++) {
    const previous = world.events.at(-1)?.results[1]
    const peachCups = previous ? Math.min(70, Math.max(24, previous.sold + 4)) : 32
    runDay(world, [
      {
        price: 3,
        cups: 55,
        thought: day === 1
          ? 'Undercut everyone at $3—pack the line and own the street.'
          : 'Sold out again! Keep $3 and stay the busiest shop.',
      },
      {
        price: 6,
        cups: peachCups,
        thought: day <= 2
          ? 'Let Moss sell out at $3, then catch the spillover at $6.'
          : `Matching demand at ${peachCups} cups—$4 margin beats rent.`,
      },
      {
        price: 7,
        cups: 16,
        thought: day <= 3
          ? 'Hold $7 for premium margin—quality beats a price war.'
          : 'Still slow at $7, but cutting price feels risky.',
      },
    ])
  }
  return world
}
