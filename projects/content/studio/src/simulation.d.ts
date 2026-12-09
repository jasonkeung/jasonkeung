/**
 * Ambient type surface for the zero-dependency simulation engine that lives
 * outside the studio package (`projects/content/simulation.mjs`).
 *
 * The engine is plain ESM JavaScript. A relative ambient module declaration is
 * not resolvable by TypeScript, so we match the `.mjs` specifier with a
 * wildcard pattern and declare the complete public API here. Consumers import
 * values and types directly from `../../simulation.mjs`.
 */
declare module '*simulation.mjs' {
  export interface ShopDef {
    id: 'moss' | 'peach' | 'blue'
    name: string
    color: string
  }

  export interface ShopDecision {
    price: number
    cups: number
    thought?: string
  }

  export interface OpenEvent {
    type: 'open'
    day: number
    decisions: ShopDecision[]
    visitors: number
  }

  export interface SaleEvent {
    type: 'sale'
    day: number
    customer: number
    shop: number
    price: number
    diverted: boolean
  }

  export interface WalkEvent {
    type: 'walk'
    day: number
    customer: number
  }

  export interface ShopDayResult {
    sold: number
    leftover: number
    revenue: number
    cost: number
    cash: number
  }

  export interface CloseEvent {
    type: 'close'
    day: number
    results: ShopDayResult[]
  }

  export type SimEvent = OpenEvent | SaleEvent | WalkEvent | CloseEvent

  export interface WorldTrace {
    version: number
    seed: number
    agents: string[]
    events: SimEvent[]
    cash: number[]
  }

  /** Compact per-day summary that the video layer can read without re-walking events. */
  export interface DayResult {
    day: number
    decisions: ShopDecision[]
    visitors: number
    results: ShopDayResult[]
  }

  export const DAYS: number
  export const START_CASH: number
  export const CUP_COST: number
  export const DAILY_RENT: number
  export const MAX_THOUGHT_LENGTH: number
  export const shops: readonly ShopDef[]

  export function newWorld(seed: number, agents?: string[]): WorldTrace
  export function runDay(world: WorldTrace, decisions: ShopDecision[]): void
  export function validateDecision(decision: ShopDecision): void
  export function demo(seed: number): WorldTrace
}
