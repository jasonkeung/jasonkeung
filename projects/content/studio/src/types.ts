/**
 * Shared, render-agnostic contract between the deterministic director
 * (`director.ts`), the 3D scene (`World3D.tsx`) and the 2D overlay
 * (`OverlayHUD.tsx`). Every field here is a plain value so a frame can be
 * produced on the server (Remotion render) and consumed without side effects.
 */

export type ShotId =
  | 'hook_in_media_res'
  | 'closeup_customer'
  | 'medium_moss'
  | 'medium_peach'
  | 'wide_crowd'
  | 'chart_payoff'

export type CaptionTone = 'default' | 'moss' | 'peach' | 'blue' | 'profit' | 'loss'

export type CameraSpec = {
  position: [number, number, number]
  lookAt: [number, number, number]
  fov: number
  roll?: number
  dofStrength?: number
  focusDistance?: number
}

export type ShopFrameState = {
  index: 0 | 1 | 2
  id: 'moss' | 'peach' | 'blue'
  name: string
  agent: string
  color: string
  x: number
  price: number
  cupsPrepared: number
  cupsLeft: number
  sold: number
  cash: number
  dailyNet: number
  soldOut: boolean
  dimmed: boolean
  pulse: number
  thought: string | null
}

export type ActiveThoughtState = {
  shopIndex: 0 | 1 | 2
  name: string
  agent: string
  color: string
  text: string
  opacity: number
}

export type WalkerFrameState = {
  id: number
  x: number
  y: number
  z: number
  facingY: number
  kind: 'sale' | 'diverted' | 'walk'
  shopIndex: number
  hasCup: boolean
  mood: 'neutral' | 'happy' | 'shocked' | 'sad'
  callout: string | null
  calloutColor: string
  isHero: boolean
  shirtColor: string
}

export type CaptionWordState = {
  word: string
  tone: CaptionTone
  wordProgress: number
}

export type FrameState = {
  frame: number
  timeMs: number
  day: number
  dayProgress: number
  shot: ShotId
  camera: CameraSpec
  topHook: string | null
  shops: [ShopFrameState, ShopFrameState, ShopFrameState]
  walkers: WalkerFrameState[]
  cashHistory: [number[], number[], number[]]
  chartFocus: number
  sunset: number
  caption: CaptionWordState | null
  activeThought: ActiveThoughtState | null
}

export type AudioCue = {
  id: string
  frame: number
  src: string
  volume: number
}

/** Word timings are relative to the beginning of their audio clip. */
export type WordWindow = {
  word: string
  startFrame: number
  endFrame: number
}

/** Start-inclusive, end-exclusive composition frames. */
export type ShotWindow = {
  id: ShotId
  startFrame: number
  endFrame: number
  durationFrames?: number
  src?: string
  text?: string
  words?: WordWindow[]
}

export type NarrationSegment = {
  shot: ShotId
  startFrame: number
  endFrame: number
  text: string
}

/** Street layout shared by the director and the 3D scene. */
export const SHOP_X: readonly [number, number, number] = [-4.2, 0, 4.2]

export const VIDEO_FPS = 30

/** 22 seconds at 30 fps. */
export const VIDEO_DURATION_FRAMES = 660
