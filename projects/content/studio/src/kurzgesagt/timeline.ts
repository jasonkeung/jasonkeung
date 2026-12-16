import type {ComponentType} from "react";
import type {Palette, PaletteId} from "./palettes";

export const EPISODE_FPS = 30;
export const DEFAULT_EPISODE_FRAMES = 1800;

export interface WordTiming {
  word: string;
  start: number;
  end: number;
}

export type CameraParams =
  | {mode: "hold"}
  | {mode: "pan"; dir: readonly [number, number]; speedPxS?: number; panStart?: number; panEnd?: number};

export interface SceneSlot {
  title: string;
  voice: string;
  camera: CameraParams | CameraParams["mode"];
  start_s?: number;
  end_s?: number;
  pauseAfter?: number;
  musicDrop?: boolean;
  reveals?: readonly {at_s: number; action: string}[];
}

export interface EpisodeSpec {
  slug: string;
  title: string;
  palette_preset: PaletteId;
  scenes: readonly SceneSlot[];
}

export interface EpisodeAudioMeta {
  durationSeconds: number;
  durationInFrames: number;
  wordCount: number;
  speechEndSeconds: number;
  voice: "bm_george" | "bm_daniel" | "bm_lewis" | "andrew" | "brian" | "ryan" | "ava";
  sceneBounds?: readonly {
    startSeconds: number;
    endSeconds: number;
    musicDrop: boolean;
  }[];
}

export interface SyncedScene {
  slot: SceneSlot;
  from: number;
  to: number;
  words: readonly WordTiming[];
}

export interface SceneProps {
  frame: number;
  durationInFrames: number;
  fps: number;
  camera: CameraParams;
  palette: Palette;
  words: readonly WordTiming[];
  idPrefix: string;
  slot: SceneSlot;
  cue: (indexOrSubstring: number | string, fallbackFrame: number) => number;
}

export interface EpisodeModule {
  compositionId: string;
  spec: EpisodeSpec;
  words: readonly WordTiming[];
  audio?: EpisodeAudioMeta;
  scenes: readonly ComponentType<SceneProps>[];
  Hud?: ComponentType<SceneProps & {episodeFrame: number}>;
}

const tokens = (phrase: string) => phrase.trim().split(/\s+/).map(
  (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""),
).filter(Boolean);

export function buildWordSyncedScenes(
  scenes: readonly SceneSlot[],
  words: readonly WordTiming[],
  fps: number,
  totalFrames: number,
  bounds?: EpisodeAudioMeta["sceneBounds"],
): SyncedScene[] {
  if (scenes.length !== 9 || !Number.isInteger(totalFrames) || totalFrames < 9 || !Number.isFinite(fps) || fps <= 0) {
    throw new Error("The episode timeline requires nine scenes, at least nine frames, and positive FPS.");
  }

  if (words.some(({start, end}, index) =>
    !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start ||
    start < (words[index - 1]?.start ?? 0)
  )) {
    throw new Error("Word timings must have finite, ordered, nonnegative timestamps.");
  }

  if (bounds && (bounds.length !== scenes.length || bounds.some(({startSeconds, endSeconds}, index) =>
    !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds ||
    startSeconds < (bounds[index - 1]?.endSeconds ?? 0) || endSeconds > totalFrames / fps
  ))) {
    throw new Error("Recorded scene bounds must be ordered and fit inside the episode.");
  }

  const aligned = words.flatMap((word) => tokens(word.word).map((token) => ({token, word})));
  let cursor = 0;
  let previousCut = 0;
  const starts = scenes.map((slot, index) => {
    const expected = tokens(slot.voice);
    const entries = aligned.slice(cursor, cursor + expected.length);
    if (!expected.length || expected.some((token, offset) => token !== entries[offset]?.token)) {
      throw new Error(`Scene ${index + 1} (${slot.title}) does not match the narration at word ${cursor + 1}. Update the scene text and regenerate voice.`);
    }
    const bound = bounds?.[index];
    if (bound && entries.some(({word}) => word.start < bound.startSeconds || word.end > bound.endSeconds)) {
      throw new Error(`Scene ${index + 1} has word timings outside its recorded voice bounds.`);
    }
    cursor += expected.length;
    const from = index === 0 ? 0 : Math.round(entries[0].word.start * fps) - 3;
    if (index > 0 && (from <= previousCut || from >= totalFrames)) {
      throw new Error(`Scene ${index + 1} cannot cut three frames before its first word inside the episode.`);
    }
    previousCut = from;
    return {slot, from, words: entries.map(({word}) => word)};
  });
  if (cursor !== aligned.length) {
    throw new Error(`The narration has ${aligned.length - cursor} extra words after scene nine.`);
  }
  return starts.map((scene, index) => ({...scene, to: starts[index + 1]?.from ?? totalFrames}));
}

export function frameAtWord(
  words: readonly WordTiming[],
  indexOrSubstring: number | string,
  fps: number,
  fallbackFrame: number,
): number {
  const query = typeof indexOrSubstring === "string" ? tokens(indexOrSubstring) : [];
  const word = typeof indexOrSubstring === "number" ? words[indexOrSubstring] : query.length
    ? words.find((_, index) => query.every((token, offset) => {
        const candidate = words[index + offset];
        const actual = candidate && tokens(candidate.word)[0];
        return query.length === 1 ? actual?.includes(token) : actual === token;
      }))
    : undefined;
  return word ? Math.round(word.start * fps) : fallbackFrame;
}

export {frameAtWord as cue};
