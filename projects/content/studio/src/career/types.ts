import type {ArchetypeId} from '../../../career-sim.mjs';

export type CareerShotId =
  | 'hook_paradox'
  | 'meet_loyal'
  | 'meet_hopper'
  | 'meet_startup'
  | 'gag_loyalty_tax'
  | 'gag_startup_wipeout'
  | 'unicorn_jackpot'
  | 'final_verdict';

export type Vec3 = [number, number, number];

export interface CareerCameraSpec {
  position: Vec3;
  lookAt: Vec3;
  fov: number;
  roll: number;
  dofStrength: number;
  focusDistance: number;
}

export interface MotionWindow {
  age: number;
  framesLeft: number;
}

export interface EngineerFrameState {
  id: string;
  archetype: ArchetypeId;
  color: string;
  position: Vec3;
  facing: number;
  stride: number;
  reaction: number;
  squashY: number;
  delayedJump: number;
  gestureAge: number;
  boxAge: number;
  visualState: 'fresh' | 'aged' | 'rich' | 'broke' | 'unicorn';
  prop: 'none' | 'mug' | 'bonus_bag' | 'equity_paper' | 'worthless_box' | 'cash_burst';
  propLabel?: string;
  callout?: MotionWindow & {text: string};
}

export interface CareerFrameState {
  shot: CareerShotId;
  camera: CareerCameraSpec;
  engineers: EngineerFrameState[];
  year: number;
  years: number;
  sunset: boolean;
  intro?: MotionWindow & {archetype: ArchetypeId; activeIndex: number | null};
  hook: boolean;
  hookPulseAge: number;
  caption?: {word: string; color: string; age: number};
  loftSign: 'normal' | 'shutdown' | 'ipo';
  ipoSign?: string;
  impactAge: number;
  frame: number;
  chart?: MotionWindow & {highlight: ArchetypeId | null; badgePulseAge: number};
  framesLeft: number;
}

export interface CareerWord {
  word: string;
  startFrame: number;
  endFrame: number;
}

export interface CareerShot {
  id: CareerShotId;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  src: string;
  text: string;
  words: CareerWord[];
}

export interface CareerManifest {
  seed: number;
  fps: number;
  totalFrames: number;
  shots: CareerShot[];
}

export interface CareerAudioCue {
  id: string;
  frame: number;
  src: string;
  volume: number;
}
