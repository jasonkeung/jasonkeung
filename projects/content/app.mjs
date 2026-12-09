import { CUP_COST, DAILY_RENT, DAYS, START_CASH, demo, shops } from './simulation.mjs'

/* ------------------------------------------------------------------ *
 * Tiny World · Coffee Street — browser UI
 * Plain ES module, no dependencies. Simulation lives in simulation.mjs.
 * ------------------------------------------------------------------ */

const DAY_MS = 2600
const DAY_SECONDS = DAY_MS / 1000
const MAX_WALKERS_PER_DAY = 26
const MAX_SEED = 0xffffffff
const EPSILON = 1e-7

const isVideoMode = new URLSearchParams(window.location.search).get('mode') === 'video'
if (isVideoMode && document.body) document.body.classList.add('mode-video')

// Default storyboard: 1.6s intro + seven 2.4s days + 2.2s outro = 20.6s.
const DEFAULT_INTRO_MS = 1600
const DEFAULT_DAY_BEAT_MS = 2400
const DEFAULT_OUTRO_MS = 2200
const DEFAULT_INTRO_CAPTION = 'Can the busiest coffee shop actually lose money?'
const PULSE_WINDOW_PROGRESS = 0.02

const ui = {
  mode: document.querySelector('#mode'),
  day: document.querySelector('#day'),
  visitors: document.querySelector('#visitors'),
  shops: document.querySelector('#shops'),
  street: document.querySelector('#street'),
  event: document.querySelector('#event'),
  scale: document.querySelector('#scale'),
  chart: document.querySelector('#chart'),
  legend: document.querySelector('#legend'),
  play: document.querySelector('#play'),
  seek: document.querySelector('#seek'),
  rerun: document.querySelector('#rerun'),
  save: document.querySelector('#save'),
  load: document.querySelector('#load'),
  error: document.querySelector('#error'),
  rules: document.querySelector('#rules'),
  caption: document.getElementById('caption'),
}

const chartContext = ui.chart?.getContext('2d') ?? null

let world = null
let days = []
let cashSeries = []
let shopViews = []
let legendViews = []
let position = 0
let playing = false
let finished = false
let rafId = 0
let lastFrameTime = 0

let walkerPlans = []
let spawnCursors = []
let walkers = []

let activeStoryboard = null
let customStoryboard = null

const chartState = {
  width: 0,
  height: 0,
  dpr: 1,
  observer: null,
}

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

function createNode(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function plural(count, singular, pluralWord = `${singular}s`) {
  return count === 1 ? singular : pluralWord
}

function joinNames(names) {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`
}

function formatMoney(value) {
  const rounded = Math.round(value)
  const sign = rounded < 0 ? '−' : ''
  return `${sign}$${Math.abs(rounded).toLocaleString('en-US')}`
}

function formatSignedMoney(value) {
  const rounded = Math.round(value)
  if (rounded === 0) return '$0'
  return `${rounded > 0 ? '+' : '−'}$${Math.abs(rounded).toLocaleString('en-US')}`
}

function formatAxisMoney(value) {
  const sign = value < 0 ? '−' : ''
  const absolute = Math.abs(value)
  if (absolute >= 1000) {
    const thousands = absolute / 1000
    const digits = Number.isInteger(thousands) ? 0 : 1
    return `${sign}$${thousands.toFixed(digits)}k`
  }
  return `${sign}$${Math.round(absolute)}`
}

function hash32(value) {
  let state = value | 0
  state = Math.imul(state ^ (state >>> 16), 0x45d9f3b)
  state = Math.imul(state ^ (state >>> 16), 0x45d9f3b)
  state ^= state >>> 16
  return state >>> 0
}

function randomSeed() {
  const buffer = new Uint32Array(1)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(buffer)
    return buffer[0] >>> 0
  }
  return Math.floor(Math.random() * 0x100000000) >>> 0
}

function setError(message) {
  ui.error.textContent = message ?? ''
}

/* ------------------------------------------------------------------ *
 * Trace validation
 * ------------------------------------------------------------------ */

function invalid(message) {
  throw new Error(message)
}

function validateDecision(decision, day, shop) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) {
    invalid(`day ${day}, shop ${shop + 1}: decision must be an object`)
  }
  if (!Number.isInteger(decision.price) || decision.price < 3 || decision.price > 10) {
    invalid(`day ${day}, shop ${shop + 1}: price must be an integer from 3–10`)
  }
  if (!Number.isInteger(decision.cups) || decision.cups < 0 || decision.cups > 150) {
    invalid(`day ${day}, shop ${shop + 1}: cups must be an integer from 0–150`)
  }
}

function validateTrace(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    invalid('expected a JSON object')
  }
  if (input.version !== 1) {
    invalid('version must be 1')
  }
  if (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > MAX_SEED) {
    invalid('seed must be a 32-bit unsigned integer')
  }
  if (
    !Array.isArray(input.agents) ||
    input.agents.length !== shops.length ||
    input.agents.some(agent => typeof agent !== 'string' || agent.length === 0)
  ) {
    invalid(`agents must be ${shops.length} non-empty strings`)
  }
  if (!Array.isArray(input.events)) {
    invalid('events must be an array')
  }

  const events = input.events
  const ledger = shops.map(() => START_CASH)
  let cursor = 0

  for (let day = 1; day <= DAYS; day++) {
    const open = events[cursor]
    if (!open || open.type !== 'open') {
      invalid(`day ${day} must begin with an open event`)
    }
    if (open.day !== day) {
      invalid(`day ${day} open event has day ${String(open.day)}`)
    }
    if (!Number.isInteger(open.visitors) || open.visitors < 90 || open.visitors > 140) {
      invalid(`day ${day} visitors must be an integer from 90–140`)
    }
    if (!Array.isArray(open.decisions) || open.decisions.length !== shops.length) {
      invalid(`day ${day} must contain ${shops.length} decisions`)
    }
    open.decisions.forEach((decision, shop) => validateDecision(decision, day, shop))
    cursor++

    const saleCounts = shops.map(() => 0)
    let customerCursor = 0
    while (cursor < events.length && events[cursor].type !== 'close') {
      const event = events[cursor]
      if (event.type !== 'sale' && event.type !== 'walk') {
        invalid(`day ${day} has an unknown event type: ${String(event.type)}`)
      }
      if (event.day !== day) {
        invalid(`event on day ${day} is tagged day ${String(event.day)}`)
      }
      if (!Number.isInteger(event.customer) || event.customer < 0 || event.customer >= open.visitors) {
        invalid(`day ${day} has a customer index outside 0–${open.visitors - 1}`)
      }
      if (event.customer !== customerCursor) {
        invalid(`day ${day} customers must be recorded in order 0–${open.visitors - 1}`)
      }
      customerCursor++

      if (event.type === 'sale') {
        if (!Number.isInteger(event.shop) || event.shop < 0 || event.shop >= shops.length) {
          invalid(`day ${day} sale has an invalid shop index`)
        }
        if (!Number.isInteger(event.price) || event.price < 3 || event.price > 10) {
          invalid(`day ${day} sale has an invalid price`)
        }
        if (event.price !== open.decisions[event.shop].price) {
          invalid(`day ${day} sale price does not match shop ${event.shop + 1}'s decision`)
        }
        if (typeof event.diverted !== 'boolean') {
          invalid(`day ${day} sale must have a boolean diverted flag`)
        }
        saleCounts[event.shop]++
      }
      cursor++
    }

    if (customerCursor !== open.visitors) {
      invalid(`day ${day} records ${customerCursor} of ${open.visitors} visitors`)
    }

    const close = events[cursor]
    if (!close || close.type !== 'close') {
      invalid(`day ${day} must end with a close event`)
    }
    if (close.day !== day) {
      invalid(`day ${day} close event has day ${String(close.day)}`)
    }
    if (!Array.isArray(close.results) || close.results.length !== shops.length) {
      invalid(`day ${day} must contain ${shops.length} results`)
    }

    close.results.forEach((result, shop) => {
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        invalid(`day ${day}, shop ${shop + 1}: result must be an object`)
      }
      const numbers = ['sold', 'leftover', 'revenue', 'cost', 'cash']
      for (const key of numbers) {
        if (!Number.isInteger(result[key])) {
          invalid(`day ${day}, shop ${shop + 1}: ${key} must be an integer`)
        }
      }
      const decision = open.decisions[shop]
      if (result.sold !== saleCounts[shop]) {
        invalid(`day ${day}, shop ${shop + 1}: sold count does not match sale events`)
      }
      if (result.sold + result.leftover !== decision.cups) {
        invalid(`day ${day}, shop ${shop + 1}: sold + leftover must equal prepared cups`)
      }
      if (result.revenue !== result.sold * decision.price) {
        invalid(`day ${day}, shop ${shop + 1}: revenue does not match sold × price`)
      }
      if (result.cost !== decision.cups * CUP_COST + DAILY_RENT) {
        invalid(`day ${day}, shop ${shop + 1}: cost does not match cups × $${CUP_COST} + $${DAILY_RENT} rent`)
      }
      const expectedCash = ledger[shop] + result.revenue - result.cost
      if (result.cash !== expectedCash) {
        invalid(`day ${day}, shop ${shop + 1}: cash does not match the ledger`)
      }
      ledger[shop] = result.cash
    })
    cursor++
  }

  if (cursor !== events.length) {
    invalid(`trace has ${events.length - cursor} trailing event${events.length - cursor === 1 ? '' : 's'}`)
  }
  if (input.cash !== undefined) {
    if (!Array.isArray(input.cash) || input.cash.length !== shops.length) {
      invalid(`cash must be an array of ${shops.length} numbers`)
    }
    input.cash.forEach((value, shop) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        invalid(`cash[${shop}] must be a finite number`)
      }
      if (value !== ledger[shop]) {
        invalid(`cash[${shop}] does not match the ledger`)
      }
    })
  }

  return {
    version: 1,
    seed: input.seed,
    agents: input.agents.slice(),
    events,
    cash: ledger,
  }
}

/* ------------------------------------------------------------------ *
 * World / day model
 * ------------------------------------------------------------------ */

function buildDayViews(currentWorld) {
  const opens = new Map()
  const closes = new Map()
  for (const event of currentWorld.events) {
    if (event.type === 'open') opens.set(event.day, event)
    if (event.type === 'close') closes.set(event.day, event)
  }

  const views = []
  for (let day = 1; day <= DAYS; day++) {
    const open = opens.get(day)
    const close = closes.get(day)
    if (!open || !close) continue
    const events = currentWorld.events.filter(
      event => event.day === day && (event.type === 'sale' || event.type === 'walk'),
    )
    const baseCash = day === 1
      ? shops.map(() => START_CASH)
      : views[day - 2].close.results.map(result => result.cash)
    const view = { day, open, close, events, baseCash }
    view.summary = describeClose(view)
    view.intro = describeOpen(view)
    view.plan = buildWalkerPlan(view)
    views.push(view)
  }
  return views
}

function buildCashSeries(dayViews) {
  return shops.map((_, shop) => [
    START_CASH,
    ...dayViews.map(view => view.close.results[shop].cash),
  ])
}

function cashAt(shopIndex, atPosition) {
  const series = cashSeries[shopIndex]
  if (!series || series.length === 0) return START_CASH
  const clamped = clamp(atPosition, 0, DAYS)
  const low = Math.min(DAYS, Math.floor(clamped + EPSILON))
  const high = Math.min(DAYS, low + 1)
  const fraction = clamped - low
  const from = series[low] ?? series.at(-1) ?? START_CASH
  const to = series[high] ?? from
  return from + (to - from) * fraction
}

function describeOpen(view) {
  const prices = view.open.decisions
    .map((decision, shop) => `${shops[shop].name} $${decision.price}`)
    .join(' · ')
  return `Day ${view.day} opens with ${view.open.visitors} customers. ${prices}.`
}

function describeClose(view) {
  const results = view.close.results
  let leaderIndex = 0
  results.forEach((result, shop) => {
    if (result.sold > results[leaderIndex].sold) leaderIndex = shop
  })
  const leader = shops[leaderIndex]
  const leaderResult = results[leaderIndex]
  const leaderNet = leaderResult.revenue - leaderResult.cost
  const soldWord = plural(leaderResult.sold, 'cup')

  let first
  if (leaderNet < 0) {
    first = `The busiest shop lost money: ${leader.name} sold ${leaderResult.sold} ${soldWord} yet finished ${formatMoney(Math.abs(leaderNet))} in the red after rent.`
  } else if (leaderNet > 0) {
    first = `${leader.name} was busiest with ${leaderResult.sold} ${soldWord}, ending ${formatMoney(leaderNet)} ahead after rent.`
  } else {
    first = `${leader.name} was busiest with ${leaderResult.sold} ${soldWord}, breaking even after rent.`
  }

  const soldOut = results
    .map((result, shop) => (
      result.leftover === 0 && view.open.decisions[shop].cups > 0 ? shops[shop].name : null
    ))
    .filter(Boolean)
  const diverted = view.events.filter(event => event.type === 'sale' && event.diverted).length
  const totalSold = results.reduce((total, result) => total + result.sold, 0)
  const walks = view.events.filter(event => event.type === 'walk').length
  const extras = []

  if (soldOut.length > 0) {
    extras.push(
      `${joinNames(soldOut)} sold out${diverted > 0
        ? `, pushing ${diverted} ${plural(diverted, 'buyer')} to a rival`
        : ''}.`,
    )
  } else if (diverted > 0) {
    extras.push(`${diverted} ${plural(diverted, 'buyer')} diverted to a rival counter.`)
  }
  extras.push(`${totalSold} of ${view.open.visitors} visitors bought a cup; ${walks} walked away.`)

  return `${first} ${extras.join(' ')}`
}

function describeLive(view, event, sold, diverted, walks, sampleIndex) {
  const totalSold = sold.reduce((total, count) => total + count, 0)
  const soldOut = shops
    .map((shop, shopIndex) => {
      const cups = view.open.decisions[shopIndex].cups
      return cups === 0 || sold[shopIndex] >= cups ? shop.name : null
    })
    .filter(Boolean)
  const soldOutText = joinNames(soldOut)

  if (event.type === 'walk') {
    if (soldOut.length === shops.length) {
      return `Every counter is empty — a visitor walks away. ${walks} ${plural(walks, 'customer')} have left so far.`
    }
    if (sampleIndex % 3 === 0) {
      return `A visitor checks the prices and walks on; ${walks} ${plural(walks, 'customer')} empty-handed so far, ${totalSold} cups sold.`
    }
    if (sampleIndex % 3 === 1) {
      return `No cup for this one — ${walks} ${plural(walks, 'visitor')} have walked away today.`
    }
    return `A customer leaves without buying. ${totalSold} cups sold, ${walks} walks so far.`
  }

  const shop = shops[event.shop]
  const cups = view.open.decisions[event.shop].cups
  const remaining = Math.max(0, cups - sold[event.shop])

  if (event.diverted) {
    return `${soldOutText || 'A sold-out counter'} ${soldOut.length > 1 ? 'are' : 'is'} out, so a buyer diverts to ${shop.name} at $${event.price}.`
  }

  if (remaining === 0 && cups > 0) {
    const tail = diverted > 0
      ? ` ${diverted} ${plural(diverted, 'buyer')} ${diverted === 1 ? 'has' : 'have'} already diverted.`
      : ''
    return `${shop.name} just sold out at $${event.price} — all ${sold[event.shop]} cups gone.${tail}`
  }

  let leaderIndex = 0
  sold.forEach((count, shopIndex) => {
    if (count > sold[leaderIndex]) leaderIndex = shopIndex
  })
  const leader = shops[leaderIndex]
  const leaderDecision = view.open.decisions[leaderIndex]
  const leaderNet = sold[leaderIndex] * leaderDecision.price -
    leaderDecision.cups * CUP_COST - DAILY_RENT
  if (sold[leaderIndex] >= 20 && leaderNet < 0 && sampleIndex % 4 === 0) {
    return `${leader.name} leads with ${sold[leaderIndex]} cups, yet rent still has it ${formatMoney(Math.abs(leaderNet))} in the red.`
  }

  const variants = [
    `${shop.name} rings up a $${event.price} cup — ${remaining} left on the counter.`,
    `A $${event.price} cup goes over the counter at ${shop.name}; ${sold[event.shop]} sold today.`,
    `${shop.name} is moving coffee — ${sold[event.shop]} cups sold, ${remaining} still warm.`,
  ]
  let text = variants[sampleIndex % variants.length]
  if (soldOut.length > 0 && !soldOut.includes(shop.name)) {
    text += ` ${soldOutText} ${soldOut.length > 1 ? 'are' : 'is'} already out.`
  }
  return text
}

function buildWalkerPlan(view) {
  const visitors = view.open.visitors
  const count = Math.min(MAX_WALKERS_PER_DAY, Math.max(0, visitors))
  if (count === 0) return []

  const samples = []
  const used = new Set()
  for (let index = 0; index < count; index++) {
    let customer = Math.min(visitors - 1, Math.floor((index + 0.5) * visitors / count))
    while (used.has(customer) && customer < visitors - 1) customer++
    while (used.has(customer) && customer > 0) customer--
    used.add(customer)
    samples.push(customer)
  }
  samples.sort((a, b) => a - b)

  const plan = []
  const sold = shops.map(() => 0)
  let diverted = 0
  let walks = 0
  let sampleIndex = 0

  for (const event of view.events) {
    if (event.type === 'sale') {
      sold[event.shop] += 1
      if (event.diverted) diverted += 1
    } else {
      walks += 1
    }
    while (sampleIndex < samples.length && event.customer >= samples[sampleIndex]) {
      plan.push({
        appear: samples[sampleIndex] / visitors,
        event,
        sold: sold.slice(),
        diverted,
        walks,
        narration: describeLive(view, event, sold, diverted, walks, sampleIndex),
      })
      sampleIndex += 1
    }
  }

  // Valid traces record one event per visitor; this keeps a sparse trace usable.
  while (sampleIndex < samples.length) {
    const customer = samples[sampleIndex]
    const event = { type: 'walk', day: view.day, customer }
    walks += 1
    plan.push({
      appear: customer / visitors,
      event,
      sold: sold.slice(),
      diverted,
      walks,
      narration: describeLive(view, event, sold, diverted, walks, sampleIndex),
    })
    sampleIndex += 1
  }

  plan.sort((a, b) => a.appear - b.appear)
  return plan
}

/* ------------------------------------------------------------------ *
 * Storyboard / video timeline
 * ------------------------------------------------------------------ */

function synthesizeWords(caption, startMs, endMs) {
  const tokens = caption.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []
  const span = Math.max(1, endMs - startMs)
  return tokens.map((word, index) => ({
    word,
    startMs: startMs + (span * index) / tokens.length,
    endMs: startMs + (span * (index + 1)) / tokens.length,
  }))
}

function normalizeWords(input, caption, startMs, endMs) {
  if (!Array.isArray(input) || input.length === 0) {
    return synthesizeWords(caption, startMs, endMs)
  }

  const timed = input.every(item => (
    item &&
    typeof item.word === 'string' &&
    item.word.length > 0 &&
    Number.isFinite(Number(item.startMs)) &&
    Number.isFinite(Number(item.endMs))
  ))
  if (!timed) return synthesizeWords(caption, startMs, endMs)

  return input.map(item => {
    const wordStart = Number(item.startMs)
    const wordEnd = Math.max(wordStart + 1, Number(item.endMs))
    return { word: item.word, startMs: wordStart, endMs: wordEnd }
  })
}

function dayHeadline(view) {
  const results = view.close.results
  const totalSold = results.reduce((total, result) => total + result.sold, 0)
  let busiestIndex = 0
  results.forEach((result, shop) => {
    if (result.sold > results[busiestIndex].sold) busiestIndex = shop
  })
  const busiest = shops[busiestIndex]
  const busiestResult = results[busiestIndex]
  const busiestNet = busiestResult.revenue - busiestResult.cost
  const soldOut = results
    .map((result, shop) => (
      result.leftover === 0 && view.open.decisions[shop].cups > 0 ? shops[shop].name : null
    ))
    .filter(Boolean)
  const diverted = view.events.filter(event => event.type === 'sale' && event.diverted).length

  if (busiestNet < 0) {
    return `Day ${view.day}: ${busiest.name} sells the most — ${busiestResult.sold} cups — and still loses ${formatMoney(Math.abs(busiestNet))}.`
  }

  if (soldOut.length > 0) {
    const names = joinNames(soldOut)
    const verb = soldOut.length > 1 ? 'sell' : 'sells'
    const tail = diverted > 0
      ? ` ${diverted} ${plural(diverted, 'buyer')} ${diverted === 1 ? 'diverts' : 'divert'} to a rival.`
      : ''
    return `Day ${view.day}: ${names} ${verb} out.${tail}`
  }

  if (diverted > 0) {
    return `Day ${view.day}: ${diverted} ${plural(diverted, 'buyer')} ${diverted === 1 ? 'diverts' : 'divert'} to a rival as ${busiest.name} leads with ${busiestResult.sold}.`
  }

  return `Day ${view.day}: ${busiest.name} leads with ${busiestResult.sold} cups; ${totalSold} sold street-wide.`
}

function outroCaption(viewList) {
  if (viewList.length === 0) return 'The week closes on Coffee Street.'

  const soldTotals = shops.map(() => 0)
  viewList.forEach(view => {
    view.close.results.forEach((result, shop) => {
      soldTotals[shop] += result.sold
    })
  })
  const finalResults = viewList.at(-1).close.results
  let winnerIndex = 0
  finalResults.forEach((result, shop) => {
    if (result.cash > finalResults[winnerIndex].cash) winnerIndex = shop
  })
  let busiestIndex = 0
  soldTotals.forEach((sold, shop) => {
    if (sold > soldTotals[busiestIndex]) busiestIndex = shop
  })

  const winner = shops[winnerIndex]
  const busiest = shops[busiestIndex]
  const winnerCash = finalResults[winnerIndex].cash

  if (winnerIndex === busiestIndex) {
    return `${winner.name} wins the week with ${formatMoney(winnerCash)} after selling the most cups.`
  }

  const busiestNet = finalResults[busiestIndex].cash - START_CASH
  if (busiestNet < 0) {
    return `${winner.name} wins with ${formatMoney(winnerCash)} — ${busiest.name} sold the most cups but ended ${formatMoney(Math.abs(busiestNet))} down.`
  }
  return `${winner.name} takes the week with ${formatMoney(winnerCash)}; ${busiest.name} sold the most cups but trails on cash.`
}

function buildDefaultStoryboard(targetWorld = world) {
  const views = targetWorld === world && days.length === DAYS
    ? days
    : targetWorld ? buildDayViews(targetWorld) : []

  const beats = []
  const introEnd = DEFAULT_INTRO_MS
  beats.push({
    startMs: 0,
    endMs: introEnd,
    day: 0,
    dayProgress: 0,
    caption: DEFAULT_INTRO_CAPTION,
    words: synthesizeWords(DEFAULT_INTRO_CAPTION, 0, introEnd),
  })

  for (let day = 1; day <= DAYS; day++) {
    const startMs = DEFAULT_INTRO_MS + (day - 1) * DEFAULT_DAY_BEAT_MS
    const endMs = startMs + DEFAULT_DAY_BEAT_MS
    const view = views[day - 1]
    const caption = view ? dayHeadline(view) : `Day ${day} on Coffee Street.`
    beats.push({
      startMs,
      endMs,
      day,
      dayProgress: 0,
      endDay: day,
      endDayProgress: 1,
      caption,
      words: synthesizeWords(caption, startMs, endMs),
    })
  }

  const outroStart = DEFAULT_INTRO_MS + DAYS * DEFAULT_DAY_BEAT_MS
  const outroEnd = outroStart + DEFAULT_OUTRO_MS
  const finalCaption = outroCaption(views)
  beats.push({
    startMs: outroStart,
    endMs: outroEnd,
    day: DAYS,
    dayProgress: 1,
    caption: finalCaption,
    words: synthesizeWords(finalCaption, outroStart, outroEnd),
  })

  return normalizeStoryboard({ totalDurationMs: outroEnd, beats })
}

function normalizeStoryboard(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('storyboard must be an object')
  }
  if (!Array.isArray(input.beats) || input.beats.length === 0) {
    throw new Error('storyboard.beats must be a non-empty array')
  }

  const beats = input.beats.map((beat, index) => {
    if (!beat || typeof beat !== 'object' || Array.isArray(beat)) {
      throw new Error(`storyboard beat ${index + 1} must be an object`)
    }
    const startMs = Number(beat.startMs)
    const rawEnd = Number(beat.endMs)
    const endMs = Number.isFinite(rawEnd)
      ? rawEnd
      : startMs + Math.max(1, Number(beat.durationMs) || 0)
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error(`storyboard beat ${index + 1} needs a valid startMs/endMs range`)
    }

    const day = clamp(
      Number.isFinite(Number(beat.day)) ? Math.floor(Number(beat.day)) : 0,
      0,
      DAYS,
    )
    const dayProgress = clamp(
      Number.isFinite(Number(beat.dayProgress)) ? Number(beat.dayProgress) : 0,
      0,
      1,
    )
    const rawEndDay = beat.endDay ?? beat.toDay
    const endDay = clamp(
      Number.isFinite(Number(rawEndDay)) ? Math.floor(Number(rawEndDay)) : day,
      0,
      DAYS,
    )
    const rawEndProgress = beat.endDayProgress ?? beat.toDayProgress
    const endDayProgress = clamp(
      Number.isFinite(Number(rawEndProgress))
        ? Number(rawEndProgress)
        : endDay === day ? dayProgress : 1,
      0,
      1,
    )

    const caption = typeof beat.caption === 'string' ? beat.caption : ''
    return {
      startMs,
      endMs,
      day,
      dayProgress,
      endDay,
      endDayProgress,
      caption,
      // Only the default storyboard synthesizes timings. A custom beat that
      // omits `words` renders as plain caption text.
      words: Array.isArray(beat.words) && beat.words.length > 0
        ? normalizeWords(beat.words, caption, startMs, endMs)
        : undefined,
    }
  }).sort((a, b) => a.startMs - b.startMs)

  const lastBeat = beats.at(-1)
  const suppliedTotal = Number(input.totalDurationMs)
  const totalDurationMs = Number.isFinite(suppliedTotal) && suppliedTotal > 0
    ? suppliedTotal
    : lastBeat.endMs

  return { totalDurationMs, beats }
}

function syncStoryboard() {
  activeStoryboard = customStoryboard ?? buildDefaultStoryboard(world)
}

function getDurationMs() {
  return activeStoryboard?.totalDurationMs ?? 0
}

function resolveStoryboardFrame(timeMs) {
  const total = getDurationMs()
  const time = clamp(timeMs, 0, total)
  const beats = activeStoryboard?.beats ?? []
  if (beats.length === 0) return { time, day: 0, dayProgress: 0, beat: null }

  let index = beats.findIndex(beat => time < beat.endMs - EPSILON)
  if (index < 0) index = beats.length - 1
  const beat = beats[index]
  const span = Math.max(1, beat.endMs - beat.startMs)
  const local = clamp((time - beat.startMs) / span, 0, 1)

  let day
  let dayProgress
  if (beat.endDay === beat.day) {
    day = beat.day
    dayProgress = beat.dayProgress + (beat.endDayProgress - beat.dayProgress) * local
  } else {
    const start = beat.day + beat.dayProgress
    const end = beat.endDay + beat.endDayProgress
    const absolute = start + (end - start) * local
    day = clamp(Math.floor(absolute + EPSILON), 0, DAYS)
    dayProgress = clamp(absolute - day, 0, 1)
  }

  return { time, day: clamp(day, 0, DAYS), dayProgress: clamp(dayProgress, 0, 1), beat }
}

function positionForFrame(day, dayProgress) {
  if (!Number.isFinite(day) || day <= 0) return 0
  const clampedDay = clamp(Math.floor(day), 1, DAYS)
  const progress = clamp(dayProgress, 0, 1)
  if (progress >= 1 - EPSILON) return clampedDay
  // The interactive timeline treats integer positions as the previous close.
  // Nudge the opening frame just past the boundary so day N opens live at 0%.
  return Math.min(DAYS, clampedDay - 1 + Math.max(progress, 1e-4))
}

/* ------------------------------------------------------------------ *
 * UI construction
 * ------------------------------------------------------------------ */

const PREOPEN_TEXT = `Pre-opening: three shops, ${formatMoney(START_CASH)} each, ${DAYS} days of rent. Between 90 and 140 customers will walk the street each day.`

function populateRules() {
  ui.rules.textContent = `Three shops share Coffee Street for ${DAYS} days. Each shop starts with ${formatMoney(START_CASH)}; cups cost $${CUP_COST} to prepare, rent is ${formatMoney(DAILY_RENT)}/day, and 90–140 customers arrive each day. Customers pick the best value they can afford and spill to another shop when one sells out. Unsold cups expire at close.`
}

function buildShopCards() {
  ui.shops.replaceChildren()
  shopViews = shops.map((shop, index) => {
    const card = createNode('article', 'shop-card')
    card.style.setProperty('--shop-color', shop.color)
    card.setAttribute('aria-label', shop.name)

    const awning = createNode('div', 'shop-awning')
    const header = createNode('div', 'shop-header')
    const name = createNode('span', 'shop-name', shop.name)
    const agent = createNode('span', 'shop-agent', world.agents[index] ?? 'Agent')
    header.append(name, agent)

    const sign = createNode('div', 'shop-sign')
    const price = createNode('span', 'shop-price', '—')
    const cups = createNode('span', 'shop-cups', 'closed')
    sign.append(price, cups)

    const meter = createNode('div', 'shop-meter')
    const fill = createNode('div', 'shop-meter-fill')
    fill.style.width = '0%'
    meter.append(fill)

    const status = createNode('span', 'shop-status is-idle', 'ready')
    const cash = createNode('div', 'shop-cash', formatMoney(START_CASH))

    card.append(awning, header, sign, meter, status, cash)
    ui.shops.append(card)
    return { card, price, cups, fill, status, cash }
  })
}

function buildLegend() {
  ui.legend.replaceChildren()
  legendViews = shops.map(shop => {
    const item = createNode('div', 'legend-item')
    item.style.setProperty('--shop-color', shop.color)
    const swatch = createNode('span', 'legend-swatch')
    const name = createNode('span', 'legend-name', shop.name)
    name.title = shop.name
    const cash = createNode('span', 'legend-cash', formatMoney(START_CASH))
    const delta = createNode('span', 'legend-delta is-pos', '$0')
    item.append(swatch, name, cash, delta)
    ui.legend.append(item)
    return { item, name, cash, delta }
  })
}

function setStatus(shopView, text, modifier) {
  shopView.status.textContent = text
  shopView.status.className = `shop-status${modifier ? ` ${modifier}` : ''}`
}

function pulseShop(shopIndex) {
  const shopView = shopViews[shopIndex]
  if (!shopView) return
  if (shopView.card.classList.contains('is-pulse')) return
  shopView.card.classList.add('is-pulse')
  window.setTimeout(() => shopView.card.classList.remove('is-pulse'), 560)
}

/* ------------------------------------------------------------------ *
 * Painting the day
 * ------------------------------------------------------------------ */

function render() {
  const p = clamp(position, 0, DAYS)
  renderSky(p)
  renderShops(p)
  renderEvent(p)
  updateLegend(p)
  drawChart(p)

  const seekValue = String(Math.min(DAYS, Math.max(0, Math.floor(p + EPSILON))))
  if (ui.seek.value !== seekValue) ui.seek.value = seekValue
  updatePlayButton()
}

function renderSky(p) {
  if (p <= EPSILON) {
    ui.day.textContent = `Day 0 / ${DAYS}`
    ui.visitors.textContent = 'pre-opening'
    return
  }

  const completed = Math.min(DAYS, Math.floor(p + EPSILON))
  const fraction = p - completed
  const view = days[fraction <= EPSILON ? completed - 1 : completed]
  if (!view) return

  if (fraction <= EPSILON) {
    ui.day.textContent = `Day ${completed} / ${DAYS} · close`
  } else {
    ui.day.textContent = `Day ${completed + 1} / ${DAYS} · ${Math.round(fraction * 100)}%`
  }
  ui.visitors.textContent = `${view.open.visitors} visitors`
}

function renderShops(p) {
  if (shopViews.length === 0) return

  if (p <= EPSILON) {
    shopViews.forEach(shopView => {
      shopView.price.textContent = '—'
      shopView.cups.textContent = 'closed'
      shopView.fill.style.width = '0%'
      shopView.cash.textContent = formatMoney(START_CASH)
      shopView.card.classList.remove('is-sold-out')
      setStatus(shopView, 'ready', 'is-idle')
    })
    return
  }

  const completed = Math.min(DAYS, Math.floor(p + EPSILON))
  const fraction = p - completed
  if (fraction <= EPSILON) {
    renderShopClose(days[completed - 1])
  } else {
    renderShopLive(days[completed], fraction)
  }
}

function renderShopClose(view) {
  if (!view) return
  view.close.results.forEach((result, index) => {
    const shopView = shopViews[index]
    const decision = view.open.decisions[index]
    const cups = decision.cups
    const remaining = Math.max(0, result.leftover)
    const soldOut = cups === 0 || remaining === 0

    shopView.price.textContent = `$${decision.price}`
    shopView.cups.textContent = cups === 0
      ? 'no cups'
      : remaining > 0 ? `${remaining} left` : 'sold out'
    shopView.fill.style.width = `${cups > 0 ? clamp((remaining / cups) * 100, 0, 100) : 0}%`
    shopView.cash.textContent = formatMoney(result.cash)
    shopView.card.classList.toggle('is-sold-out', soldOut)

    if (soldOut) {
      setStatus(shopView, cups === 0 ? 'no cups' : 'sold out', 'is-sold-out')
      return
    }
    const net = result.revenue - result.cost
    if (net > 0) setStatus(shopView, `profit ${formatSignedMoney(net)}`, 'is-profit')
    else if (net < 0) setStatus(shopView, `loss ${formatSignedMoney(net)}`, 'is-loss')
    else setStatus(shopView, 'broke even', 'is-profit')
  })
}

function renderShopLive(view, fraction) {
  if (!view) return
  const cursor = fraction * view.open.visitors
  const sold = shops.map(() => 0)
  for (const event of view.events) {
    if (event.type === 'sale' && event.customer < cursor) sold[event.shop] += 1
  }

  view.open.decisions.forEach((decision, index) => {
    const shopView = shopViews[index]
    const cups = decision.cups
    const soldCount = sold[index]
    const remaining = Math.max(0, cups - soldCount)
    const revenue = soldCount * decision.price
    const cost = cups * CUP_COST + DAILY_RENT
    const cash = view.baseCash[index] + revenue - cost
    const soldOut = cups === 0 || remaining === 0

    shopView.price.textContent = `$${decision.price}`
    shopView.cups.textContent = cups === 0
      ? 'no cups'
      : remaining > 0 ? `${remaining} left` : 'sold out'
    shopView.fill.style.width = `${cups > 0 ? clamp((remaining / cups) * 100, 0, 100) : 0}%`
    shopView.cash.textContent = formatMoney(cash)
    shopView.card.classList.toggle('is-sold-out', soldOut)

    if (soldOut) {
      setStatus(shopView, cups === 0 ? 'no cups' : 'sold out', 'is-sold-out')
    } else if (soldCount === 0) {
      setStatus(shopView, 'open', 'is-idle')
    } else {
      setStatus(shopView, 'selling', '')
    }
  })
}

function renderEvent(p) {
  let text = PREOPEN_TEXT

  if (p > EPSILON) {
    const completed = Math.min(DAYS, Math.floor(p + EPSILON))
    const fraction = p - completed
    if (fraction <= EPSILON) {
      text = days[completed - 1]?.summary ?? PREOPEN_TEXT
    } else {
      const view = days[completed]
      if (view) {
        text = view.intro
        for (const entry of view.plan) {
          if (entry.appear <= fraction + EPSILON) text = entry.narration
          else break
        }
      }
    }
  }

  if (ui.event.textContent !== text) ui.event.textContent = text
}

function updateLegend(p) {
  legendViews.forEach((view, index) => {
    const cash = Math.round(cashAt(index, p))
    const delta = cash - START_CASH
    view.cash.textContent = formatMoney(cash)
    view.delta.textContent = formatSignedMoney(delta)
    view.delta.className = `legend-delta ${delta < 0 ? 'is-neg' : 'is-pos'}`
    view.name.title = `${shops[index].name} · ${world?.agents[index] ?? ''}`
  })
}

function renderCaption(beat, timeMs) {
  const caption = ui.caption
  if (!caption) return

  const text = beat?.caption ?? ''
  if (text.length === 0) {
    caption.replaceChildren()
    return
  }

  const words = Array.isArray(beat?.words) ? beat.words : []
  if (words.length === 0) {
    caption.textContent = text
    return
  }

  let activeIndex = -1
  words.forEach((entry, index) => {
    if (timeMs >= entry.startMs - EPSILON) activeIndex = index
  })

  caption.replaceChildren()
  words.forEach((entry, index) => {
    const span = createNode(
      'span',
      `caption-word${index === activeIndex ? ' is-active' : ''}`,
      entry.word,
    )
    caption.append(span)
    if (index < words.length - 1) caption.append(document.createTextNode(' '))
  })
}

/* ------------------------------------------------------------------ *
 * Trajectory chart
 * ------------------------------------------------------------------ */

function resizeCanvas() {
  if (!ui.chart) return
  const rect = ui.chart.getBoundingClientRect()
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
  const width = Math.max(1, Math.round(rect.width))
  const height = Math.max(1, Math.round(rect.height || 210))
  const bufferWidth = Math.round(width * dpr)
  const bufferHeight = Math.round(height * dpr)

  chartState.width = width
  chartState.height = height
  chartState.dpr = dpr

  if (ui.chart.width !== bufferWidth || ui.chart.height !== bufferHeight) {
    ui.chart.width = bufferWidth
    ui.chart.height = bufferHeight
  }
}

function niceStep(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const power = Math.pow(10, Math.floor(Math.log10(raw)))
  const normalized = raw / power
  let nice
  if (normalized <= 1) nice = 1
  else if (normalized <= 2) nice = 2
  else if (normalized <= 2.5) nice = 2.5
  else if (normalized <= 5) nice = 5
  else nice = 10
  return nice * power
}

function chartDomain(p) {
  const clamped = clamp(p, 0, DAYS)
  const complete = Math.min(DAYS, Math.floor(clamped + EPSILON))
  const fraction = clamped - complete
  const values = [START_CASH]

  for (let shop = 0; shop < shops.length; shop++) {
    for (let day = 0; day <= complete; day++) {
      values.push(cashSeries[shop]?.[day] ?? START_CASH)
    }
    if (fraction > EPSILON) values.push(cashAt(shop, clamped))
  }

  let min = Math.min(...values)
  let max = Math.max(...values)
  if (max - min < 600) {
    const middle = (max + min) / 2
    min = middle - 300
    max = middle + 300
  }
  const step = niceStep((max - min) / 4)
  let yMin = Math.floor(min / step) * step
  let yMax = Math.ceil(max / step) * step
  if (yMax === yMin) yMax = yMin + step
  return { yMin, yMax, step }
}

function updateScale(p, domain) {
  const through = p <= EPSILON ? 0 : Math.min(DAYS, Math.ceil(p - EPSILON))
  const label = through === 0 ? 'Day 0' : `D0–D${through}`
  ui.scale.textContent = `Cash ${formatMoney(Math.round(domain.yMin))} – ${formatMoney(Math.round(domain.yMax))} · ${label}`
}

function drawChartDot(ctx, x, y, color, radius) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.lineWidth = 1.2
  ctx.strokeStyle = '#fffdf7'
  ctx.stroke()
}

function drawCurrentDot(ctx, x, y, color) {
  ctx.beginPath()
  ctx.arc(x, y, 5, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(255, 253, 247, 0.95)'
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x, y, 3.2, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function drawChart(p) {
  const domain = chartDomain(p)
  updateScale(p, domain)
  if (!chartContext) return

  resizeCanvas()
  const { width, height, dpr } = chartState
  if (width < 2 || height < 2) return

  const ctx = chartContext
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  // Reset paint state so a frame never depends on whichever day was drawn last.
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  ctx.lineDashOffset = 0
  ctx.setLineDash([])
  ctx.globalAlpha = 1

  const pad = { top: 16, right: 14, bottom: 22, left: 46 }
  const plotW = Math.max(1, width - pad.left - pad.right)
  const plotH = Math.max(1, height - pad.top - pad.bottom)
  const xFor = value => pad.left + (clamp(value, 0, DAYS) / DAYS) * plotW
  const yFor = value => pad.top + ((domain.yMax - value) / (domain.yMax - domain.yMin)) * plotH

  ctx.font = '600 9px ui-sans-serif, system-ui, -apple-system, sans-serif'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'right'
  ctx.lineWidth = 1

  const ticks = []
  for (let value = domain.yMin; value <= domain.yMax + domain.step * 0.001; value += domain.step) {
    ticks.push(value)
  }
  for (const value of ticks) {
    const y = yFor(value)
    ctx.strokeStyle = 'rgba(110, 85, 55, 0.10)'
    ctx.beginPath()
    ctx.moveTo(pad.left, y)
    ctx.lineTo(pad.left + plotW, y)
    ctx.stroke()
    ctx.fillStyle = '#7d6853'
    ctx.fillText(formatAxisMoney(value), pad.left - 8, y)
  }

  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (let day = 0; day <= DAYS; day++) {
    const x = xFor(day)
    ctx.strokeStyle = 'rgba(110, 85, 55, 0.07)'
    ctx.beginPath()
    ctx.moveTo(x, pad.top)
    ctx.lineTo(x, pad.top + plotH)
    ctx.stroke()
    ctx.fillStyle = '#7d6853'
    ctx.fillText(`D${day}`, x, pad.top + plotH + 7)
  }

  const baselineY = yFor(START_CASH)
  ctx.save()
  ctx.setLineDash([4, 4])
  ctx.strokeStyle = 'rgba(110, 85, 55, 0.45)'
  ctx.beginPath()
  ctx.moveTo(pad.left, baselineY)
  ctx.lineTo(pad.left + plotW, baselineY)
  ctx.stroke()
  ctx.restore()
  ctx.textAlign = 'right'
  ctx.textBaseline = 'bottom'
  ctx.fillStyle = 'rgba(109, 89, 71, 0.75)'
  ctx.font = '600 8.5px ui-sans-serif, system-ui, -apple-system, sans-serif'
  ctx.fillText(`${formatMoney(START_CASH)} start`, pad.left + plotW, baselineY - 3)
  ctx.font = '600 9px ui-sans-serif, system-ui, -apple-system, sans-serif'

  const clamped = clamp(p, 0, DAYS)
  const complete = Math.min(DAYS, Math.floor(clamped + EPSILON))
  const fraction = clamped - complete

  shops.forEach((shop, shopIndex) => {
    const series = cashSeries[shopIndex]
    if (!series) return
    const points = []
    for (let day = 0; day <= complete; day++) {
      points.push({ x: xFor(day), y: yFor(series[day] ?? START_CASH) })
    }
    if (fraction > EPSILON) {
      points.push({ x: xFor(clamped), y: yFor(cashAt(shopIndex, clamped)) })
    }

    if (points.length > 1) {
      ctx.beginPath()
      points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y)
        else ctx.lineTo(point.x, point.y)
      })
      ctx.strokeStyle = shop.color
      ctx.lineWidth = 2
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.stroke()
    }

    for (let day = 0; day <= complete; day++) {
      drawChartDot(ctx, xFor(day), yFor(series[day] ?? START_CASH), shop.color, 2.4)
    }
    drawCurrentDot(ctx, xFor(clamped), yFor(cashAt(shopIndex, clamped)), shop.color)
  })
}

/* ------------------------------------------------------------------ *
 * Street walkers
 * ------------------------------------------------------------------ */

function clearWalkers() {
  for (const walker of walkers) walker.el.remove()
  walkers = []
  if (shopViews) shopViews.forEach(shopView => shopView.card.classList.remove('is-pulse'))
}

function buildWalkerElement(entry) {
  const event = entry.event
  const element = createNode('div', 'walker')
  const head = createNode('div', 'walker-head')
  const body = createNode('div', 'walker-body')
  element.append(head, body)

  if (event.type === 'sale') {
    element.classList.add('is-sale')
    if (event.diverted) element.classList.add('is-diverted')
    element.append(createNode('span', 'walker-tag', `${event.diverted ? '↷ ' : ''}$${event.price}`))
  } else {
    element.classList.add('is-walk')
  }

  return element
}

function walkerGeometry(entry, dayIndex, streetWidth) {
  const event = entry.event
  const seed = hash32(dayIndex * 1000 + event.customer)
  const fromLeft = event.type === 'sale'
    ? event.shop === 2 || (event.shop === 1 && (seed & 1) === 0)
    : (seed & 1) === 0
  const fromX = fromLeft ? -28 : streetWidth + 28
  const toX = fromLeft ? streetWidth + 28 : -28
  const distance = Math.abs(toX - fromX)
  const duration = 1.05 + (distance / Math.max(1, streetWidth)) * 0.55
  const lane = (seed & 2) ? -7 : 0
  return { fromX, toX, duration, lane }
}

function createWalker(entry, dayIndex) {
  const event = entry.event
  const streetWidth = ui.street.clientWidth || 480
  const element = buildWalkerElement(entry)
  if (event.type === 'sale') pulseShop(event.shop)

  const { fromX, toX, duration, lane } = walkerGeometry(entry, dayIndex, streetWidth)
  element.style.transform = `translate3d(${fromX}px, ${lane}px, 0)`
  ui.street.append(element)
  walkers.push({ el: element, elapsed: 0, duration, fromX, toX, lane })
}

function disableWalkerAnimations(element) {
  element.style.animation = 'none'
  for (const child of element.children) child.style.animation = 'none'
}

function renderFrameWalkers(day, dayProgress, beat) {
  if (day < 1 || day > DAYS) return
  if (dayProgress >= 1 - EPSILON) return

  const plan = walkerPlans[day - 1]
  if (!plan || plan.length === 0) return

  const beatMs = beat && beat.endMs > beat.startMs ? beat.endMs - beat.startMs : DEFAULT_DAY_BEAT_MS
  const daySeconds = Math.max(0.4, beatMs / 1000)
  const streetWidth = ui.street.clientWidth || 480

  for (const entry of plan) {
    if (entry.appear > dayProgress + EPSILON) break
    const { fromX, toX, duration, lane } = walkerGeometry(entry, day - 1, streetWidth)
    const lifetime = Math.max(0.01, duration / daySeconds)
    const elapsed = dayProgress - entry.appear
    if (elapsed > lifetime) continue

    const travel = clamp(elapsed / lifetime, 0, 1)
    const x = fromX + (toX - fromX) * travel
    const element = buildWalkerElement(entry)
    disableWalkerAnimations(element)
    element.style.transform = `translate3d(${x}px, ${lane}px, 0)`
    ui.street.append(element)
    walkers.push({ el: element, elapsed, duration: lifetime, fromX, toX, lane })
  }
}

function applyFramePulse(day, dayProgress) {
  if (day < 1 || day > DAYS) return
  if (dayProgress >= 1 - EPSILON) return
  const view = days[day - 1]
  if (!view) return

  for (const entry of view.plan) {
    if (entry.event.type !== 'sale') continue
    const delta = dayProgress - entry.appear
    if (delta >= 0 && delta <= PULSE_WINDOW_PROGRESS) {
      shopViews[entry.event.shop]?.card.classList.add('is-pulse')
    }
  }
}

function spawnWalkers() {
  if (position >= DAYS - EPSILON) return
  const dayIndex = Math.floor(position + EPSILON)
  if (dayIndex < 0 || dayIndex >= DAYS) return
  const plan = walkerPlans[dayIndex]
  if (!plan) return

  const progress = position - dayIndex
  let cursor = spawnCursors[dayIndex] ?? 0
  while (cursor < plan.length && plan[cursor].appear <= progress + EPSILON) {
    createWalker(plan[cursor], dayIndex)
    cursor++
  }
  spawnCursors[dayIndex] = cursor
}

function updateWalkers(dt) {
  for (let index = walkers.length - 1; index >= 0; index--) {
    const walker = walkers[index]
    walker.elapsed += dt
    const progress = clamp(walker.elapsed / walker.duration, 0, 1)
    const x = walker.fromX + (walker.toX - walker.fromX) * progress
    walker.el.style.transform = `translate3d(${x}px, ${walker.lane}px, 0)`
    if (walker.elapsed >= walker.duration + 0.25) {
      walker.el.remove()
      walkers.splice(index, 1)
    }
  }
}

/* ------------------------------------------------------------------ *
 * Playback
 * ------------------------------------------------------------------ */

function updatePlayButton() {
  if (!ui.play) return
  const label = playing ? 'Pause' : finished ? 'Replay' : 'Play'
  if (ui.play.textContent !== label) ui.play.textContent = label
}

function scheduleFrame() {
  if (!rafId && playing) rafId = requestAnimationFrame(frame)
}

function frame(now) {
  rafId = 0
  if (!playing) return
  if (!lastFrameTime) lastFrameTime = now
  const dt = clamp((now - lastFrameTime) / 1000, 0, 0.08)
  lastFrameTime = now
  advance(dt)
  render()
  if (playing) scheduleFrame()
}

function advance(dt) {
  position = Math.min(DAYS, position + dt / DAY_SECONDS)
  spawnWalkers()
  updateWalkers(dt)

  if (position >= DAYS - EPSILON) {
    position = DAYS
    finished = true
    playing = false
    lastFrameTime = 0
    clearWalkers()
  }
}

function play() {
  if (finished || position >= DAYS - EPSILON) {
    position = 0
    finished = false
    clearWalkers()
    spawnCursors = Array.from({ length: DAYS }, () => 0)
  }
  playing = true
  lastFrameTime = 0
  updatePlayButton()
  render()
  scheduleFrame()
}

function pause() {
  playing = false
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  lastFrameTime = 0
  updatePlayButton()
}

function togglePlay() {
  if (playing) pause()
  else play()
}

function jumpTo(day) {
  pause()
  position = clamp(day, 0, DAYS)
  finished = position >= DAYS - EPSILON
  clearWalkers()
  spawnCursors = Array.from({ length: DAYS }, () => 0)
  render()
}

function stepDay(direction) {
  pause()
  const target = direction > 0
    ? Math.min(DAYS, Math.floor(position + EPSILON) + 1)
    : Math.max(0, Math.ceil(position - EPSILON) - 1)
  jumpTo(target)
}

/* ------------------------------------------------------------------ *
 * Deterministic frame rendering (video export)
 * ------------------------------------------------------------------ */

function renderAt(timeMs) {
  if (!world || !activeStoryboard) {
    return { timeMs: 0, day: 0, dayProgress: 0 }
  }

  // Stop any interactive playback so nothing mutates the frame afterwards.
  if (playing || rafId) pause()

  const requested = Number(timeMs)
  const total = getDurationMs()
  const frame = resolveStoryboardFrame(
    Number.isFinite(requested) ? clamp(requested, 0, total) : 0,
  )

  position = positionForFrame(frame.day, frame.dayProgress)
  finished = position >= DAYS - EPSILON
  lastFrameTime = 0

  clearWalkers()
  render()
  renderFrameWalkers(frame.day, frame.dayProgress, frame.beat)
  applyFramePulse(frame.day, frame.dayProgress)
  renderCaption(frame.beat, frame.time)

  return { timeMs: frame.time, day: frame.day, dayProgress: frame.dayProgress }
}

function loadTrace(trace) {
  const validated = validateTrace(trace)
  loadWorld(validated, 'Imported replay', { autoplay: false })
  renderAt(0)
  window.__tinyWorld.ready = true
  return true
}

function loadStoryboard(storyboard) {
  if (storyboard == null) {
    customStoryboard = null
    syncStoryboard()
    return getDurationMs()
  }
  customStoryboard = normalizeStoryboard(storyboard)
  activeStoryboard = customStoryboard
  return getDurationMs()
}

/* ------------------------------------------------------------------ *
 * Worlds, import / export, keyboard
 * ------------------------------------------------------------------ */

function loadWorld(nextWorld, mode, { autoplay = true } = {}) {
  pause()
  world = nextWorld
  days = buildDayViews(world)
  cashSeries = buildCashSeries(days)
  buildShopCards()
  buildLegend()
  walkerPlans = days.map(view => view.plan)
  spawnCursors = Array.from({ length: DAYS }, () => 0)
  syncStoryboard()
  clearWalkers()
  position = 0
  finished = false
  ui.mode.textContent = mode
  ui.seek.value = '0'
  setError('')
  render()
  if (autoplay) play()
}

function rerun() {
  let seed = randomSeed()
  if (world && seed === world.seed) seed = (seed + 1) >>> 0
  loadWorld(demo(seed), 'Scripted strategies', { autoplay: true })
}

function saveTrace() {
  if (!world) return
  const blob = new Blob([JSON.stringify(world, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `tiny-world-seed-${world.seed}.json`
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function importTrace(file) {
  try {
    const text = await file.text()
    const parsed = JSON.parse(text)
    const imported = validateTrace(parsed)
    loadWorld(imported, 'Imported replay', { autoplay: true })
  } catch (error) {
    setError(`Import failed: ${error.message}`)
  } finally {
    ui.load.value = ''
  }
}

function onKeyDown(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return

  const target = event.target
  const inControl = target instanceof Element && target.closest(
    'input, button, select, textarea, a, [contenteditable="true"]',
  )

  if (event.code === 'Space' || event.key === ' ') {
    if (inControl) return
    event.preventDefault()
    togglePlay()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (inControl) return
    event.preventDefault()
    stepDay(event.key === 'ArrowRight' ? 1 : -1)
  }
}

function setupChartObserver() {
  if (!ui.chart) return
  resizeCanvas()

  if (typeof ResizeObserver === 'function') {
    chartState.observer = new ResizeObserver(() => {
      resizeCanvas()
      render()
    })
    chartState.observer.observe(ui.chart)
  }

  window.addEventListener('resize', () => {
    resizeCanvas()
    render()
  })
}

function bindEvents() {
  ui.play.addEventListener('click', togglePlay)
  ui.seek.addEventListener('input', () => {
    const value = Number.parseInt(ui.seek.value, 10)
    if (Number.isFinite(value)) jumpTo(clamp(value, 0, DAYS))
  })
  ui.rerun.addEventListener('click', rerun)
  ui.save.addEventListener('click', saveTrace)
  ui.load.addEventListener('change', () => {
    const file = ui.load.files?.[0]
    if (file) importTrace(file)
  })
  window.addEventListener('keydown', onKeyDown)
}

function init() {
  if (isVideoMode) document.body.classList.add('mode-video')
  populateRules()
  loadWorld(demo(42), 'Scripted strategies', { autoplay: false })
  bindEvents()
  setupChartObserver()
  if (isVideoMode) renderAt(0)
  else play()
  window.__tinyWorld.ready = true
}

window.__tinyWorld = {
  ready: false,
  loadTrace,
  loadStoryboard,
  getDurationMs,
  renderAt,
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true })
} else {
  init()
}
