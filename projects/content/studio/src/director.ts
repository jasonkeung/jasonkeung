/**
 * Tiny World · Coffee Street — deterministic video director.
 *
 * `getFrameState(world, frame)` is a pure function: the same world and frame
 * always produce the exact same frame description. There is no randomness, no
 * clock access and no mutation of the input world. The 3D scene and the 2D
 * overlay both read this single source of truth.
 *
 * World-space layout (must stay in sync with World3D.tsx):
 *   - ground plane at y = 0
 *   - shop buildings at x = -4.2 / 0 / +4.2, z = -1.2
 *   - counter / doorway at z = 0.6 (customers queue at z ≈ 0.75)
 *   - sidewalk band z = 1.6 … 2.4
 *   - road band z = 2.6 … 6.5
 *
 * The demo uses a 22-second shot table. Recorded episodes supply their own shot windows.
 */

import { DAILY_RENT, DAYS, START_CASH, shops } from '../../simulation.mjs'
import type { SimEvent, ShopDecision, WorldTrace } from '../../simulation.mjs'
import { SHOP_X, VIDEO_FPS } from './types'
import type {
  ActiveThoughtState,
  AudioCue,
  CameraSpec,
  CaptionTone,
  CaptionWordState,
  FrameState,
  NarrationSegment,
  ShopFrameState,
  ShotId,
  ShotWindow,
  WalkerFrameState,
} from './types'

type ShopIndex = 0 | 1 | 2
type WalkerKind = WalkerFrameState['kind']
type WalkerMood = WalkerFrameState['mood']

const SHOP_COUNT = 3
/** Walkers enter/exit this far off both sides of the street. */
const STREET_EDGE = 13
// Opposing streams are 0.82 m apart, both inside the sidewalk and clear of the lamps.
const EASTBOUND_Z = 1.20
const WESTBOUND_Z = 2.02
const WALK_SPEED = 1.24
const COUNTER_Z = 0.75
const HERO_APPROACH_Z = 2.05

const HERO_ID = 9001

// ---------------------------------------------------------------------------
// Shot table
// ---------------------------------------------------------------------------

const SHOT_WINDOWS: readonly ShotWindow[] = [
  { id: 'hook_in_media_res', startFrame: 0, endFrame: 75 },
  { id: 'medium_moss', startFrame: 75, endFrame: 165 },
  { id: 'closeup_customer', startFrame: 165, endFrame: 300 },
  { id: 'wide_crowd', startFrame: 300, endFrame: 450 },
  { id: 'medium_peach', startFrame: 450, endFrame: 540 },
  { id: 'chart_payoff', startFrame: 540, endFrame: 660 },
]

const SHOP_SHORT_NAMES: readonly [string, string, string] = ['MOSS', 'PEACH', 'BLUE']
const SHOP_TONES: readonly [CaptionTone, CaptionTone, CaptionTone] = ['moss', 'peach', 'blue']

/** Agents that the hand-written `demo()` trace ships with. */
export const DEFAULT_AGENTS: readonly string[] = ['Volume', 'Adaptive', 'Premium']

/**
 * Clean, viewer-facing model label for an agent string.
 *
 * `anthropic/claude-sonnet-5.5` -> `Claude`, `openai/gpt-6.2-sol` -> `GPT`,
 * `google/gemini-3.8-flash` -> `Gemini`. Any other string falls back to its last
 * path segment (so `openrouter/~deepseek/deepseek-flash` -> `deepseek-flash`).
 */
export function shortAgentLabel(agent: string): string {
  const raw = typeof agent === 'string' ? agent.trim() : ''
  if (!raw) return 'Agent'

  const segment = raw.split('/').filter((part) => part.length > 0).pop() ?? raw
  const bare = segment.replace(/^~+/, '')
  const lower = bare.toLowerCase()

  if (lower.startsWith('claude')) return 'Claude'
  if (lower.startsWith('gpt') || lower.startsWith('chatgpt')) return 'GPT'
  if (lower.startsWith('gemini')) return 'Gemini'

  return segment
}

/**
 * True when a trace was produced by LLM agents instead of the canned demo
 * personas — either the model slugs contain a provider path, or the agent list
 * simply is not the default `['Volume', 'Adaptive', 'Premium']`.
 */
export function isLlmTrace(world: WorldTrace): boolean {
  const agents = Array.isArray(world?.agents) ? world.agents : []
  if (agents.some((agent) => typeof agent === 'string' && agent.includes('/'))) return true
  if (agents.length !== DEFAULT_AGENTS.length) return agents.length > 0
  return agents.some((agent, index) => agent !== DEFAULT_AGENTS[index])
}

const CROWD_BY_SHOT: Record<ShotId, number> = {
  hook_in_media_res: 30,
  medium_moss: 18,
  closeup_customer: 0, // Reserve the sidewalk and shop-front path for the hero's approach and reaction.
  wide_crowd: 30,
  medium_peach: 20,
  chart_payoff: 14,
}

// ---------------------------------------------------------------------------
// Data-driven story summary & captions (strictly honest to the world trace)
// ---------------------------------------------------------------------------

type CaptionBeat = { word: string; tone: CaptionTone }

type WorldSummary = {
  totalSold: [number, number, number]
  finalCash: [number, number, number]
  net: [number, number, number]
  busiestIndex: ShopIndex
  winnerIndex: ShopIndex
  day1Prices: [number, number, number]
  day2Prices: [number, number, number]
  dayFourSecond?: number
  daySevenUndercut: boolean
  /** Lowest price any shop charged on any day (the bottom of the price war). */
  minPrice: number
  /** Every shop finished below its starting cash. */
  allLost: boolean
  /** Trace came from LLM agents rather than the demo personas. */
  llm: boolean
  /** Viewer-facing name per shop: model label for LLM traces, shop name otherwise. */
  labels: [string, string, string]
}

function summarizeWorld(world: WorldTrace): WorldSummary {
  const totalSold: [number, number, number] = [0, 0, 0]
  const finalCash: [number, number, number] = [
    world.cash[0] ?? START_CASH,
    world.cash[1] ?? START_CASH,
    world.cash[2] ?? START_CASH,
  ]
  const day1Prices: [number, number, number] = [3, 6, 7]
  const day2Prices: [number, number, number] = [3, 6, 7]
  const dayFour = world.events.find((event) => event.type === 'open' && event.day === 4)
  const daySix = world.events.find((event) => event.type === 'open' && event.day === 6)
  const daySeven = world.events.find((event) => event.type === 'open' && event.day === 7)
  const dayFourSecond = dayFour?.type === 'open' ? dayFour.decisions[1]?.price : undefined
  const daySevenUndercut = daySix?.type === 'open' && daySeven?.type === 'open'
    && daySix.decisions.every((decision) => decision.price === daySix.decisions[1].price)
    && daySeven.decisions[1].price < Math.min(daySeven.decisions[0].price, daySeven.decisions[2].price)
  let minPrice = Number.POSITIVE_INFINITY

  for (const event of world.events) {
    if (event.type === 'open') {
      for (const decision of event.decisions) {
        const price = decision?.price
        if (Number.isFinite(price) && price < minPrice) minPrice = price
      }
      if (event.day === 1) {
        for (let i = 0; i < SHOP_COUNT; i++) {
          day1Prices[i] = event.decisions[i]?.price ?? day1Prices[i]
        }
      } else if (event.day === 2) {
        for (let i = 0; i < SHOP_COUNT; i++) {
          day2Prices[i] = event.decisions[i]?.price ?? day2Prices[i]
        }
      }
    } else if (event.type === 'close') {
      for (let i = 0; i < SHOP_COUNT; i++) {
        totalSold[i] += event.results[i]?.sold ?? 0
        if (Number.isFinite(event.results[i]?.cash)) {
          finalCash[i] = event.results[i].cash
        }
      }
    }
  }

  const net: [number, number, number] = [
    finalCash[0] - START_CASH,
    finalCash[1] - START_CASH,
    finalCash[2] - START_CASH,
  ]

  let busiestIndex: ShopIndex = 0
  let winnerIndex: ShopIndex = 0
  for (let i = 1; i < SHOP_COUNT; i++) {
    const idx = i as ShopIndex
    if (totalSold[idx] > totalSold[busiestIndex]) busiestIndex = idx
    if (finalCash[idx] > finalCash[winnerIndex]) winnerIndex = idx
  }

  const allLost = net.every((value) => value < 0)
  const llm = isLlmTrace(world)
  const labels = [0, 1, 2].map((index) => {
    const agent = world.agents?.[index]
    return llm && typeof agent === 'string' && agent.trim().length > 0
      ? shortAgentLabel(agent)
      : SHOP_SHORT_NAMES[index]
  }) as [string, string, string]

  return {
    totalSold,
    finalCash,
    net,
    busiestIndex,
    winnerIndex,
    day1Prices,
    day2Prices,
    dayFourSecond,
    daySevenUndercut,
    minPrice: Number.isFinite(minPrice) ? minPrice : 0,
    allLost,
    llm,
    labels,
  }
}

/** Shop indices ordered by how they finished, best cash first. */
function finishingOrder(summary: WorldSummary): [ShopIndex, ShopIndex, ShopIndex] {
  const indices: ShopIndex[] = [0, 1, 2]
  indices.sort((a, b) => summary.net[b] - summary.net[a] || a - b)
  return indices as [ShopIndex, ShopIndex, ShopIndex]
}

function formatDollar(amount: number): string {
  return `$${Math.round(Math.abs(amount)).toLocaleString('en-US')}`
}

/** Prices are integers 3–10 (see `validateDecision`); TTS reads words faster. */
const PRICE_WORDS: Record<number, string> = {
  3: 'three',
  4: 'four',
  5: 'five',
  6: 'six',
  7: 'seven',
  8: 'eight',
  9: 'nine',
  10: 'ten',
}

function spokenPrice(price: number): string {
  return PRICE_WORDS[price] ?? formatDollar(price)
}

function spokenStartCash(): string {
  const thousands = START_CASH / 1000
  return thousands === 10 ? 'ten thousand dollars' : formatDollar(START_CASH)
}

function formatSignedDollar(amount: number): string {
  return `${amount >= 0 ? '+' : '-'}${formatDollar(amount)}`
}

function topHookFor(shot: ShotId, summary: WorldSummary): string | null {
  if (shot !== 'hook_in_media_res' && shot !== 'chart_payoff') return null
  // Price-war branch: volume is irrelevant when every single shop finishes down.
  if (summary.allLost) return summary.llm ? '3 AIS GOT $10K. ALL 3 LOST.' : '3 SHOPS. ALL 3 LOST.'
  if (summary.net[summary.busiestIndex] < 0) return 'MOST CUPS, STILL LOST?'
  if (summary.winnerIndex !== summary.busiestIndex) return 'BUSIEST DIDN’T WIN?'
  return '3 SHOPS. 1 WINNER.'
}

function captionTone(word: string, shot: ShotId, summary: WorldSummary): CaptionTone {
  const name = summary.labels.findIndex((label) => label.toLowerCase() === word.toLowerCase())
  if (name >= 0) return SHOP_TONES[name]
  if (/^(lost|losing|undercut|nuclear|rent|bleed|dry|betrayed|down|seventy-dollar)$/i.test(word)
      || (shot === 'chart_payoff' && summary.allLost && /^\d+$/.test(word))) return 'loss'
  if (/^(cash|won|winner)$/i.test(word)) return 'profit'
  return 'default'
}

const captionWords = (text: string): string[] =>
  text.match(/[+-]?\$?\d+(?:,\d{3})*|[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []

function captionPlanFor(window: ShotWindow, summary: WorldSummary): CaptionBeat[] {
  const words = window.words?.length
    ? window.words.map((entry) => entry.word)
    : captionWords(window.text ?? narrationForShot(window.id, summary))
  return words.map((word) => ({
    word: word.toUpperCase(),
    tone: captionTone(word, window.id, summary),
  }))
}

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value

const lerp = (from: number, to: number, t: number): number => from + (to - from) * t

const fract = (value: number): number => value - Math.floor(value)

const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2

/** Deterministic 32-bit integer hash (no `Math.random()` anywhere). */
function hash32(value: number): number {
  let h = value >>> 0
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b)
  h ^= h >>> 16
  return h >>> 0
}

// ---------------------------------------------------------------------------
// Shot / timeline
// ---------------------------------------------------------------------------

function findShot(frame: number, windows: readonly ShotWindow[]): ShotWindow {
  for (const window of windows) {
    if (frame < window.endFrame) return window
  }
  return windows[windows.length - 1]
}

function shotProgress(frame: number, window: ShotWindow): number {
  const last = window.endFrame - 1
  if (last <= window.startFrame) return 0
  return clamp((frame - window.startFrame) / (last - window.startFrame), 0, 1)
}

function wordFrame(window: ShotWindow, word: string, fallback: number, last = false): number {
  const words = window.words ?? []
  const matches = words.filter((entry) => entry.word.toLowerCase() === word)
  const match = matches[last ? matches.length - 1 : 0]
  return match ? window.startFrame + match.startFrame : localToFrame(window, fallback)
}

function impactFrame(window: ShotWindow, priceWar: boolean): number {
  if (window.id === 'closeup_customer') {
    return wordFrame(window, priceWar ? 'undercut' : 'sold', HERO_APPROACH_END) - 1
  }
  return wordFrame(window, 'betrayed', 0.7) - 1
}

function heroProgress(window: ShotWindow, local: number, shock: number): number {
  const impact = shotProgress(shock, window)
  return local < impact
    ? lerp(0, HERO_APPROACH_END, local / Math.max(0.01, impact))
    : lerp(HERO_APPROACH_END, 1, (local - impact) / Math.max(0.01, 1 - impact))
}

/**
 * Day + intra-day progress for each shot. All values are honest fractions of
 * the simulation clock, so shop state, cash and walkers always agree.
 */
function timeline(
  shot: ShotId,
  local: number,
  dayChange?: number,
  priceWar = false,
): { day: number; dayProgress: number } {
  switch (shot) {
    case 'hook_in_media_res':
      // In media res: the Day 1 rush is already underway.
      return { day: 1, dayProgress: lerp(0.55, 0.95, local) }
    case 'medium_moss':
      return { day: 1, dayProgress: lerp(0.2, 0.95, local) }
    case 'closeup_customer':
      if (dayChange !== undefined && local >= dayChange) {
        return { day: 4, dayProgress: lerp(0.12, 0.62, (local - dayChange) / Math.max(0.01, 1 - dayChange)) }
      }
      return { day: 2, dayProgress: lerp(0.12, 0.62, local) }
    case 'wide_crowd': {
      // The narrated price war returns to matching prices by Days 5 and 6.
      const absolute = priceWar ? lerp(4.62, 6.1, local) : lerp(2.15, 5.5, local)
      const day = clamp(Math.floor(absolute), 1, DAYS)
      return { day, dayProgress: clamp(absolute - day, 0, 1) }
    }
    case 'medium_peach': {
      // Days 6 → 7, settling just before the final close.
      const change = dayChange ?? 0.5
      const absolute = local < change
        ? lerp(6.1, 7, local / Math.max(0.01, change))
        : lerp(7, 7.9, (local - change) / Math.max(0.01, 1 - change))
      const day = clamp(Math.floor(absolute), 1, DAYS)
      return { day, dayProgress: clamp(absolute - day, 0, 1) }
    }
    case 'chart_payoff':
      return { day: DAYS, dayProgress: 1 }
  }
}

// ---------------------------------------------------------------------------
// Simulation reads
// ---------------------------------------------------------------------------

type DayContext = {
  decisions: ShopDecision[]
  prices: number[]
  cups: number[]
  visitors: number
  saleProgress: [number[], number[], number[]]
}

const DEFAULT_DECISIONS: readonly ShopDecision[] = [
  { price: 4, cups: 0 },
  { price: 6, cups: 0 },
  { price: 8, cups: 0 },
]

function lastKnownDecisions(world: WorldTrace, day: number): ShopDecision[] {
  for (let d = day - 1; d >= 1; d--) {
    for (let index = world.events.length - 1; index >= 0; index--) {
      const event = world.events[index]
      if (event.type === 'open' && event.day === d) {
        return event.decisions.map((decision) => ({ ...decision }))
      }
    }
  }
  return DEFAULT_DECISIONS.map((decision) => ({ ...decision }))
}

function dayContext(world: WorldTrace, day: number): DayContext {
  const dayEvents: SimEvent[] = []
  for (const event of world.events) {
    if (event.day === day) dayEvents.push(event)
  }

  let total = 0
  for (const event of dayEvents) {
    if (event.type === 'sale' || event.type === 'walk') total++
  }

  const saleProgress: [number[], number[], number[]] = [[], [], []]
  let decisions: ShopDecision[] | null = null
  let visitors = 0
  let cursor = 0

  for (const event of dayEvents) {
    if (event.type === 'open') {
      decisions = event.decisions.map((decision) => ({ ...decision }))
      visitors = event.visitors
      continue
    }
    if (event.type !== 'sale' && event.type !== 'walk') continue
    cursor++
    const progress = cursor / Math.max(1, total)
    if (event.type === 'sale' && event.shop >= 0 && event.shop < SHOP_COUNT) {
      saleProgress[event.shop as ShopIndex].push(progress)
    }
  }

  const resolved = decisions ?? lastKnownDecisions(world, day)
  return {
    decisions: resolved,
    prices: resolved.map((decision) => decision.price),
    cups: resolved.map((decision) => decision.cups),
    visitors,
    saleProgress,
  }
}

function closeCash(world: WorldTrace, day: number): number[] | null {
  for (const event of world.events) {
    if (event.type === 'close' && event.day === day) {
      return event.results.map((result) => result.cash)
    }
  }
  return null
}

function startCashFor(world: WorldTrace, day: number, shop: ShopIndex): number {
  if (day <= 1) return START_CASH
  for (let d = day - 1; d >= 1; d--) {
    const cash = closeCash(world, d)
    if (cash && Number.isFinite(cash[shop])) return cash[shop]
  }
  return START_CASH
}

function liveCash(world: WorldTrace, day: number, dayProgress: number, shop: ShopIndex): number {
  const start = startCashFor(world, day, shop)
  const end = closeCash(world, day)?.[shop]
  if (end === undefined || !Number.isFinite(end)) return start
  return lerp(start, end, clamp(dayProgress, 0, 1))
}

/** Day-boundary cash points plus one linearly interpolated live point. */
function cashHistory(
  world: WorldTrace,
  day: number,
  dayProgress: number,
): [number[], number[], number[]] {
  const clampedDay = clamp(day, 1, DAYS)
  const history: [number[], number[], number[]] = [[], [], []]

  for (let shop = 0; shop < SHOP_COUNT; shop++) {
    const series = history[shop as ShopIndex]
    let last = START_CASH
    series.push(last)
    for (let d = 1; d < clampedDay; d++) {
      const cash = closeCash(world, d)
      if (cash && Number.isFinite(cash[shop])) last = cash[shop]
      series.push(last)
    }
    const end = closeCash(world, clampedDay)?.[shop]
    series.push(end === undefined ? last : lerp(last, end, clamp(dayProgress, 0, 1)))
  }

  return history
}

function soldBy(sales: readonly number[], dayProgress: number): number {
  let count = 0
  for (const progress of sales) {
    if (progress <= dayProgress) count++
  }
  return count
}

/** Fast decaying sale flash, 1 at the sale frame → 0 shortly after. */
function pulseAt(sales: readonly number[], dayProgress: number): number {
  // A closed day has no live register animation; avoid freezing a glow on screen.
  if (dayProgress >= 1 - 1e-9) return 0
  let pulse = 0
  for (const progress of sales) {
    if (progress <= dayProgress) {
      const decay = 1 - (dayProgress - progress) / 0.08
      if (decay > pulse) pulse = decay
    }
  }
  return clamp(pulse, 0, 1)
}

function dimmedFor(shot: ShotId, index: ShopIndex): boolean {
  switch (shot) {
    case 'medium_moss':
      return index !== 0
    case 'closeup_customer':
      return index === 2
    case 'medium_peach':
      return index === 0
    default:
      return false
  }
}

function buildShops(
  world: WorldTrace,
  context: DayContext,
  day: number,
  dayProgress: number,
  shot: ShotId,
  heroShock: boolean,
): [ShopFrameState, ShopFrameState, ShopFrameState] {
  const progress = clamp(dayProgress, 0, 1)

  const build = (index: ShopIndex): ShopFrameState => {
    const shop = shops[index]
    const price = context.prices[index] ?? 0
    const cupsPrepared = context.cups[index] ?? 0
    const liveSold = soldBy(context.saleProgress[index], progress)
    let sold = liveSold
    let cupsLeft = Math.max(0, cupsPrepared - sold)

    // The close-up is a stylised "primer" beat: Moss & Mug has just flipped its
    // SOLD OUT sign, so the hero (and the crowd) visibly divert to Peach Press.
    if (heroShock && index === 0) {
      sold = cupsPrepared
      cupsLeft = 0
    }

    const start = startCashFor(world, day, index)
    const cash = liveCash(world, day, progress, index)

    return {
      index,
      id: shop.id,
      name: shop.name,
      agent: world.agents[index] ?? 'Agent',
      color: shop.color,
      x: SHOP_X[index],
      price,
      cupsPrepared,
      cupsLeft,
      sold,
      cash,
      dailyNet: cash - start,
      soldOut: cupsLeft === 0,
      dimmed: dimmedFor(shot, index),
      pulse: pulseAt(context.saleProgress[index], progress),
      thought: context.decisions[index]?.thought?.trim() || null,
    }
  }

  return [build(0), build(1), build(2)]
}

// ---------------------------------------------------------------------------
// Crowd (deterministic, no Math.random)
// ---------------------------------------------------------------------------

const SHIRT_COLORS: readonly string[] = [
  '#f2c14e',
  '#7ac6a8',
  '#e58080',
  '#8ba3e8',
  '#e5a06a',
  '#b9a0e0',
  '#7fc9d8',
  '#d6d0c4',
  '#a8b86a',
  '#e08fb4',
]

const ALT_SHOP: readonly [ShopIndex, ShopIndex, ShopIndex] = [1, 2, 0]

function buildCrowd(
  world: WorldTrace,
  day: number,
  dayProgress: number,
  shopStates: [ShopFrameState, ShopFrameState, ShopFrameState],
  shot: ShotId,
): WalkerFrameState[] {
  const count = CROWD_BY_SHOT[shot]
  const clock = day + clamp(dayProgress, 0, 1)
  const slotsPerLane = Math.ceil(count / 2)
  const firstLane = hash32(world.seed >>> 0) & 1
  const walkers: WalkerFrameState[] = []

  for (let index = 0; index < count; index++) {
    const base = hash32((world.seed >>> 0) ^ Math.imul(index + 1, 0x9e3779b1))

    const eastbound = (index & 1) === firstLane
    // At peak density, 15 slots on a 26 m loop leave at least 1.3 m
    // between adjacent walkers, including across the wrap. A shared speed
    // keeps those gaps constant as the simulation advances.
    const stagger = (((base >>> 10) % 97) / 97 - 0.5) * 0.25
    const offset = (Math.floor(index / 2) + (eastbound ? 0.25 : 0.75) + stagger) / slotsPerLane
    const shirtColor = SHIRT_COLORS[(base >>> 22) % SHIRT_COLORS.length]

    const phase = fract(clock * WALK_SPEED + offset)
    const x = eastbound
      ? -STREET_EDGE + 2 * STREET_EDGE * phase
      : STREET_EDGE - 2 * STREET_EDGE * phase

    let shopIndex = ((base >>> 16) % SHOP_COUNT) as ShopIndex
    let kind: WalkerKind = 'walk'
    let hasCup = false
    let mood: WalkerMood = 'neutral'

    // Roughly 60 % of the crowd intends to buy; the rest just passes through.
    if ((base >>> 13) % 10 < 6) {
      if (shopStates[shopIndex].cupsLeft > 0) {
        kind = 'sale'
        hasCup = true
        mood = 'happy'
      } else {
        const alternative = ALT_SHOP[shopIndex]
        if (shopStates[alternative].cupsLeft > 0) {
          kind = 'diverted'
          shopIndex = alternative
          hasCup = true
          mood = 'happy'
        } else {
          mood = 'sad'
        }
      }
    }

    walkers.push({
      id: index,
      x,
      y: 0,
      z: eastbound ? EASTBOUND_Z : WESTBOUND_Z,
      facingY: eastbound ? Math.PI / 2 : -Math.PI / 2,
      kind,
      shopIndex,
      hasCup,
      mood,
      callout: null,
      calloutColor: shops[shopIndex].color,
      isHero: false,
      shirtColor,
    })
  }

  return walkers
}

// ---------------------------------------------------------------------------
// Hero customer (the "primer trick" close-up)
// ---------------------------------------------------------------------------

type HeroPose = {
  x: number
  y: number
  z: number
  facingY: number
  kind: WalkerKind
  shopIndex: ShopIndex
  hasCup: boolean
  mood: WalkerMood
  callout: string | null
  calloutColor: string
}

const HERO_START_X = -6.6
const HERO_APPROACH_END = 0.36
const HERO_SHOCK_END = 0.47
const HERO_TRAVEL_END = 0.8

const CALL_OUT_LOSS = '#ef4444'
const CALL_OUT_PROFIT = '#34d399'

function heroAt(local: number, peachPrice: number): HeroPose {
  const t = clamp(local, 0, 1)

  let x: number
  let y = 0
  let z: number
  let facingY: number
  let kind: WalkerKind = 'walk'
  let shopIndex: ShopIndex = 0
  let hasCup = false
  let mood: WalkerMood = 'neutral'
  let callout: string | null = null
  let calloutColor = CALL_OUT_LOSS

  if (t < HERO_APPROACH_END) {
    // Walk diagonally off the sidewalk up to the Moss & Mug counter.
    const u = easeInOutCubic(t / HERO_APPROACH_END)
    x = lerp(HERO_START_X, SHOP_X[0], u)
    z = lerp(HERO_APPROACH_Z, COUNTER_Z, u)
    facingY = Math.PI / 2
  } else if (t < HERO_SHOCK_END) {
    // SOLD OUT! — hop backwards, facing the camera.
    const u = clamp((t - HERO_APPROACH_END) / (HERO_SHOCK_END - HERO_APPROACH_END), 0, 1)
    x = SHOP_X[0]
    z = COUNTER_Z + 0.55 * easeInOutCubic(u)
    y = 0.35 * Math.sin(Math.PI * u)
    facingY = 0
    mood = 'shocked'
    callout = 'SOLD OUT!'
    calloutColor = CALL_OUT_LOSS
  } else if (t < HERO_TRAVEL_END) {
    // Visibly turn and walk across to Peach Press.
    const u = clamp((t - HERO_SHOCK_END) / (HERO_TRAVEL_END - HERO_SHOCK_END), 0, 1)
    const eased = easeInOutCubic(u)
    x = lerp(SHOP_X[0], SHOP_X[1], eased)
    z = lerp(COUNTER_Z + 0.55, COUNTER_Z, eased)
    facingY = Math.PI / 2
    kind = 'diverted'
    shopIndex = 1
  } else {
    // Buys the $6 cup at Peach Press.
    const u = clamp((t - HERO_TRAVEL_END) / (1 - HERO_TRAVEL_END), 0, 1)
    x = SHOP_X[1]
    z = COUNTER_Z
    y = 0.16 * Math.sin(Math.PI * clamp(u / 0.3, 0, 1))
    facingY = 0
    kind = 'sale'
    shopIndex = 1
    hasCup = true
    mood = 'happy'
    callout = `+$${peachPrice}`
    calloutColor = CALL_OUT_PROFIT
  }

  // Keep the SOLD OUT reaction on screen long enough to read.
  if (t >= HERO_APPROACH_END && t < 0.5) {
    callout = 'SOLD OUT!'
    calloutColor = CALL_OUT_LOSS
  }

  return { x, y, z, facingY, kind, shopIndex, hasCup, mood, callout, calloutColor }
}

function heroWalker(pose: HeroPose): WalkerFrameState {
  return {
    id: HERO_ID,
    x: pose.x,
    y: pose.y,
    z: pose.z,
    facingY: pose.facingY,
    kind: pose.kind,
    shopIndex: pose.shopIndex,
    hasCup: pose.hasCup,
    mood: pose.mood,
    callout: pose.callout,
    calloutColor: pose.calloutColor,
    isHero: true,
    shirtColor: '#f79009',
  }
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------

function impactRoll(framesSinceImpact: number): number {
  if (framesSinceImpact < 0 || framesSinceImpact >= 7) return 0
  return 0.05 * (1 - framesSinceImpact / 7) ** 2 * Math.cos(framesSinceImpact * 1.3)
}

function cameraFor(shot: ShotId, local: number, hero: HeroPose | null, kick: number): CameraSpec {
  // A linear component keeps the camera creeping through the eased endpoints.
  const glide = 0.3 * local + 0.7 * (1 - (1 - local) ** 2)
  const tilt = 3.5 * Math.PI / 180

  switch (shot) {
    case 'hook_in_media_res':
      return {
        position: [lerp(-5.4, -4.5, glide), lerp(3.55, 3.2, glide), lerp(10, 9.1, glide)],
        lookAt: [-0.9, 1.16, -0.5],
        fov: 44,
      }
    case 'medium_moss': {
      const position: CameraSpec['position'] = [
        lerp(-5.6, -2.6, glide), lerp(2.5, 2.3, glide), lerp(4.4, 4.2, glide),
      ]
      const lookAt: CameraSpec['lookAt'] = [SHOP_X[0], 1.1, -0.28]
      return { position, lookAt, fov: 40, dofStrength: 2.5, focusDistance: distance(position, lookAt) }
    }
    case 'closeup_customer': {
      const x = hero?.x ?? SHOP_X[0]
      const y = hero?.y ?? 0
      const z = hero?.z ?? COUNTER_Z
      const position: CameraSpec['position'] = [
        x + lerp(0.48, -0.24, glide), lerp(1.48, 1.27, glide) + y * 0.48, z + lerp(3.15, 2.75, glide),
      ]
      // Frame the shop sign above the customer, while the focus plane tracks their eyes.
      const lookAt: CameraSpec['lookAt'] = [x, 1.12 + y * 0.55, z - 0.26]
      const eyes: CameraSpec['lookAt'] = [x, 0.88 + y, z + 0.14]
      const focusDistance = lookAt.reduce((dot, axis, index) =>
        dot + (axis - position[index]) * (eyes[index] - position[index]), 0) / distance(position, lookAt)
      return { position, lookAt, fov: 38, roll: tilt + kick, dofStrength: 4.2, focusDistance }
    }
    case 'wide_crowd':
      return {
        position: [lerp(-0.9, 1.15, glide), lerp(6.4, 7.6, glide), lerp(10.3, 11.6, glide)],
        lookAt: [0, 0.7, 0.1],
        fov: 47,
      }
    case 'medium_peach': {
      const position: CameraSpec['position'] = [
        lerp(2.8, 1.2, glide), lerp(2.7, 2.35, glide), lerp(5.8, 4.9, glide),
      ]
      const lookAt: CameraSpec['lookAt'] = [0.65, 1.15, -0.3]
      return {
        position, lookAt, fov: 40, roll: -tilt * (0.25 + 0.75 * glide) - kick,
        dofStrength: 2.5, focusDistance: distance(position, lookAt),
      }
    }
    case 'chart_payoff':
      return {
        position: [lerp(-1.6, 0.0, glide), lerp(8.15, 7.7, glide), lerp(12.6, 12.05, glide)],
        lookAt: [0, 0.5, 0],
        fov: 46,
      }
  }
}

function distance(from: CameraSpec['position'], to: CameraSpec['lookAt']): number {
  return Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
}

function chartFocusFor(shot: ShotId, local: number): number {
  switch (shot) {
    case 'wide_crowd':
      return 0.35
    case 'medium_peach':
      return 0.45
    case 'chart_payoff':
      return lerp(0.45, 1.0, easeInOutCubic(clamp(local * 3, 0, 1)))
    default:
      return 0
  }
}

function activeThoughtFor(
  window: ShotWindow,
  frame: number,
  shopStates: [ShopFrameState, ShopFrameState, ShopFrameState],
): ActiveThoughtState | null {
  const shot = window.id
  const local = shotProgress(frame, window)
  let targetIndex: ShopIndex | null = null
  let start = 0
  let end = 1

  if (shot === 'medium_moss') {
    targetIndex = 0
    start = shotProgress(wordFrame(window, 'claude', 0.14), window)
    end = 0.92
  } else if (shot === 'wide_crowd') {
    targetIndex = 2
    start = shotProgress(wordFrame(window, 'crowd', 0.24), window)
    end = 0.82
  } else if (shot === 'medium_peach') {
    targetIndex = 1
    start = shotProgress(wordFrame(window, 'truce', 0.12), window)
    end = 0.98
  }

  if (targetIndex === null || local < start || local > end) return null
  const shop = shopStates[targetIndex]
  if (!shop.thought) return null

  const fadeWindow = 0.1
  const fadeIn = clamp((local - start) / fadeWindow, 0, 1)
  const fadeOut = clamp((end - local) / fadeWindow, 0, 1)
  const opacity = Math.min(fadeIn, fadeOut)
  if (opacity <= 0.01) return null

  return {
    shopIndex: targetIndex,
    name: shop.name,
    agent: shop.agent,
    color: shop.color,
    text: shop.thought,
    opacity,
  }
}

// ---------------------------------------------------------------------------
// Captions
// ---------------------------------------------------------------------------

function captionFor(
  window: ShotWindow,
  frame: number,
  summary: WorldSummary,
): CaptionWordState | null {
  const plan = captionPlanFor(window, summary)
  const timings = window.words
  const local = frame - window.startFrame
  const span = window.endFrame - window.startFrame
  for (let index = 0; index < plan.length; index++) {
    const start = timings?.[index]?.startFrame ?? Math.floor((index * span) / plan.length)
    const end = timings?.[index + 1]?.startFrame ?? timings?.[index]?.endFrame
      ?? Math.floor(((index + 1) * span) / plan.length)
    if (local >= start && local < end) {
      const voiceEnd = timings?.[index]?.endFrame ?? end
      if (local >= voiceEnd + 4) return null
      return { ...plan[index], wordProgress: clamp((local - start) / Math.max(1, voiceEnd - start), 0, 1) }
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getFrameState(
  world: WorldTrace,
  frame: number,
  fps = VIDEO_FPS,
  shotWindows?: ShotWindow[],
): FrameState {
  const windows = shotWindows?.length ? shotWindows : SHOT_WINDOWS
  const safeFrame = Number.isFinite(frame) ? Math.floor(frame) : 0
  const clampedFrame = clamp(safeFrame, 0, windows[windows.length - 1].endFrame - 1)
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : VIDEO_FPS

  const summary = summarizeWorld(world)
  const window = findShot(clampedFrame, windows)
  const local = shotProgress(clampedFrame, window)
  const priceWar = summary.allLost && summary.llm
  const impact = impactFrame(window, priceWar)
  const dayChange = priceWar && window.id === 'closeup_customer'
    ? shotProgress(wordFrame(window, 'four', 0.72, true), window)
    : priceWar && window.id === 'medium_peach' ? shotProgress(impact, window) : undefined
  const { day, dayProgress } = timeline(window.id, local, dayChange, priceWar)
  const heroLocal = heroProgress(window, local, impact)
  const context = dayContext(world, day)
  const hero = window.id === 'closeup_customer' ? heroAt(heroLocal, context.prices[1]) : null
  const kick = impactRoll(clampedFrame - impact)
  const camera = cameraFor(window.id, local, hero, kick)

  const shopStates = buildShops(world, context, day, dayProgress, window.id, hero?.mood === 'shocked')
  const walkers = buildCrowd(world, day, dayProgress, shopStates, window.id)
  if (hero) walkers.push(heroWalker(hero))

  return {
    frame: clampedFrame,
    timeMs: (clampedFrame / safeFps) * 1000,
    day,
    dayProgress,
    shot: window.id,
    camera,
    topHook: topHookFor(window.id, summary),
    shops: shopStates,
    walkers,
    cashHistory: cashHistory(world, day, dayProgress),
    chartFocus: chartFocusFor(window.id, local),
    sunset: window.id === 'wide_crowd' ? easeInOutCubic(local)
      : Number(window.id === 'medium_peach' || window.id === 'chart_payoff'),
    caption: captionFor(window, clampedFrame, summary),
    activeThought: activeThoughtFor(window, clampedFrame, shopStates),
  }
}

// ---------------------------------------------------------------------------
// Audio cues (deterministic micro-SFX) & narration
// ---------------------------------------------------------------------------

const SFX_SRC = {
  whoosh: 'audio/sfx/whoosh.wav',
  pop: 'audio/sfx/pop.wav',
  soldout: 'audio/sfx/soldout.wav',
  chime: 'audio/sfx/chime.wav',
  tick: 'audio/sfx/tick.wav',
} as const

function localToFrame(window: ShotWindow, local: number): number {
  return window.startFrame + Math.round(local * (window.endFrame - 1 - window.startFrame))
}

/** Sales inside each street shot's visible day-window, mapped to frames. */
function purchaseBeatFrames(world: WorldTrace, windows: readonly ShotWindow[], priceWar: boolean): number[] {
  const beats: number[] = []
  for (const window of windows) {
    if (window.id !== 'hook_in_media_res' && window.id !== 'medium_moss' && window.id !== 'medium_peach') continue
    const change = priceWar ? shotProgress(impactFrame(window, priceWar), window) : undefined
    let previous = timeline(window.id, 0, change)
    let sales = dayContext(world, previous.day).saleProgress.flat()
    for (let frame = window.startFrame + 1; frame < window.endFrame; frame++) {
      const current = timeline(window.id, shotProgress(frame, window), change)
      const newDay = current.day !== previous.day
      if (newDay) sales = dayContext(world, current.day).saleProgress.flat()
      const since = newDay ? 0 : previous.dayProgress
      if (sales.some((sale) => sale > since && sale <= current.dayProgress)) beats.push(frame)
      previous = current
    }
  }
  return thinBeats(beats)
}

/** Keep purchase pops spaced (≈ 0.5 s apart) so they never read as noise. */
function thinBeats(beats: number[]): number[] {
  const unique = [...new Set(beats)].sort((a, b) => a - b)
  const out: number[] = []
  let last = Number.NEGATIVE_INFINITY
  for (const frame of unique) {
    if (frame - last >= 14) {
      out.push(frame)
      last = frame
    }
  }
  return out
}

/** Day boundaries inside the wide-crowd time-lapse. */
function wideCrowdDayBoundaryFrames(window: ShotWindow, priceWar: boolean): number[] {
  const frames: number[] = []
  let previousDay = timeline('wide_crowd', 0, undefined, priceWar).day
  const last = window.endFrame - 1
  for (let frame = window.startFrame + 1; frame <= last; frame++) {
    const day = timeline('wide_crowd', shotProgress(frame, window), undefined, priceWar).day
    if (day !== previousDay) {
      frames.push(frame)
      previousDay = day
    }
  }
  return frames
}

/** First frame in `chart_payoff` where the cash chart is essentially revealed. */
function chartRevealFrame(window: ShotWindow): number {
  for (let frame = window.startFrame; frame < window.endFrame; frame++) {
    if (chartFocusFor(window.id, shotProgress(frame, window)) >= 0.95) return frame
  }
  return window.endFrame - 1
}

export function getAudioCues(world: WorldTrace, shotWindows?: ShotWindow[]): AudioCue[] {
  const windows = shotWindows?.length ? shotWindows : SHOT_WINDOWS
  const summary = summarizeWorld(world)
  const priceWar = summary.allLost && summary.llm
  const cues: AudioCue[] = []

  windows.slice(1).forEach((window, index) => {
    cues.push({ id: `whoosh-${index + 1}`, frame: window.startFrame, src: SFX_SRC.whoosh, volume: 0.3 })
  })

  for (const window of windows) {
    if (window.id === 'closeup_customer') {
      const shock = impactFrame(window, priceWar)
      const buy = lerp(shock, window.endFrame - 1, (HERO_TRAVEL_END - HERO_APPROACH_END) / (1 - HERO_APPROACH_END))
      cues.push(
        { id: 'soldout-hero', frame: shock, src: SFX_SRC.soldout, volume: 0.32 },
        { id: 'chime-hero-buy', frame: Math.ceil(buy), src: SFX_SRC.chime, volume: 0.28 },
      )
    } else if (window.id === 'wide_crowd') {
      wideCrowdDayBoundaryFrames(window, priceWar).forEach((frame, index) => {
        cues.push({ id: `tick-day-${index + 1}`, frame, src: SFX_SRC.tick, volume: 0.22 })
      })
    } else if (window.id === 'medium_peach' && priceWar) {
      cues.push({ id: 'betrayal', frame: impactFrame(window, priceWar), src: SFX_SRC.soldout, volume: 0.3 })
    } else if (window.id === 'chart_payoff') {
      cues.push({ id: 'chime-payoff', frame: chartRevealFrame(window), src: SFX_SRC.chime, volume: 0.32 })
    }
  }

  purchaseBeatFrames(world, windows, priceWar).forEach((frame, index) => {
    cues.push({ id: `pop-${index + 1}`, frame, src: SFX_SRC.pop, volume: 0.18 })
  })

  return cues.sort((a, b) => a.frame - b.frame)
}

function narrationForShot(shot: ShotId, summary: WorldSummary): string {
  if (summary.allLost) return allLostNarrationForShot(shot, summary)

  const busiest = summary.busiestIndex
  const winner = summary.winnerIndex
  const busiestName = SHOP_SHORT_NAMES[busiest]
  const winnerName = SHOP_SHORT_NAMES[winner]
  const busiestNet = summary.net[busiest]
  const winnerNet = summary.net[winner]

  switch (shot) {
    case 'hook_in_media_res':
      if (busiestNet < 0) {
        return 'The busiest shop on Coffee Street is the one losing money.'
      }
      if (winner !== busiest) {
        return 'The busiest shop still did not win.'
      }
      return 'Three shops. Seven days. One winner.'

    case 'medium_moss':
      return `Moss & Mug priced coffee at ${formatDollar(summary.day1Prices[0])} and packed the line.`

    case 'closeup_customer':
      return `One customer hits sold out, then walks to Peach Press for ${formatDollar(summary.day2Prices[1])}.`

    case 'wide_crowd':
      return 'Zoom out: hundreds of customers, every day, running the same game.'

    case 'medium_peach':
      return `But rent is ${formatDollar(DAILY_RENT)} a day, and thin margins bleed cash.`

    case 'chart_payoff':
      if (busiest !== winner && busiestNet < 0) {
        return `${busiestName} sold ${summary.totalSold[busiest]} cups and lost ${formatDollar(busiestNet)}. ${winnerName} won ${formatSignedDollar(winnerNet)}.`
      }
      return `${winnerName} sold ${summary.totalSold[winner]} cups and finished ${formatSignedDollar(winnerNet)}.`
  }
}

/** Price-war narration (mirrored in `voiceover.mjs`). */
function allLostNarrationForShot(shot: ShotId, summary: WorldSummary): string {
  const [best, second, worst] = finishingOrder(summary)
  const [firstLabel, secondLabel, thirdLabel] = summary.labels
  const [firstPrice, secondPrice, thirdPrice] = summary.day1Prices
  const [dayTwoFirst, dayTwoSecond] = summary.day2Prices
  const coffeeStreetEpisode = firstLabel === 'Claude' && secondLabel === 'GPT' && thirdLabel === 'Gemini'
    && summary.dayFourSecond === summary.minPrice && summary.daySevenUndercut

  switch (shot) {
    case 'hook_in_media_res':
      return `I gave ${firstLabel}, ${secondLabel}, and ${thirdLabel} ${spokenStartCash()} to run competing coffee shops—and all three lost money.`

    case 'medium_moss': {
      const prices = secondPrice === thirdPrice
        ? `${secondLabel} and ${thirdLabel} charge ${spokenPrice(secondPrice)}.`
        : `${secondLabel} charges ${spokenPrice(secondPrice)}, and ${thirdLabel} charges ${spokenPrice(thirdPrice)}.`
      return `Day one starts calm. ${firstLabel} charges ${spokenPrice(firstPrice)} bucks, ${prices} Everyone's making cash.`
    }

    case 'closeup_customer':
      if (coffeeStreetEpisode && dayTwoFirst === dayTwoSecond && dayTwoFirst < Math.min(firstPrice, secondPrice)) {
        return `Then day two hits. ${firstLabel} and ${secondLabel} both undercut to ${spokenPrice(dayTwoFirst)} dollars—stealing the street. By day four, ${secondLabel} goes nuclear at ${spokenPrice(summary.minPrice)}.`
      }
      return `Then they started undercutting, all the way down to ${spokenPrice(summary.minPrice)} dollars.`

    case 'wide_crowd':
      return 'You see, when three rivals fight over the exact same crowd, every dollar you cut forces the others to match.'

    case 'medium_peach': {
      const rent = DAILY_RENT === 70 ? 'seventy-dollar' : `${DAILY_RENT}-dollar`
      const betrayal = coffeeStreetEpisode ? ` They even called a truce—until ${secondLabel} betrayed them on day seven.` : ''
      return `With ${rent} rent, thin margins bleed everyone dry.${betrayal}`
    }

    case 'chart_payoff':
      return `Nobody profited. ${summary.labels[worst]} lost ${Math.round(-summary.net[worst])}, ${summary.labels[second]} lost ${Math.round(-summary.net[second])}, and ${summary.labels[best]} only won by losing the least—down ${Math.round(-summary.net[best])}.`
  }
}

export function getNarrationScript(world: WorldTrace): NarrationSegment[] {
  const summary = summarizeWorld(world)
  return SHOT_WINDOWS.map((window) => ({
    shot: window.id,
    startFrame: window.startFrame,
    endFrame: window.endFrame,
    text: narrationForShot(window.id, summary),
  }))
}
