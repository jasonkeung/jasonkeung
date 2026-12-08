import type {PigeonholeManifest} from './types';

export const clamp = (value: number) => Math.min(1, Math.max(0, value));
export const ease = (value: number) => 1 - (1 - clamp(value)) ** 3;
export const smooth = (value: number) => {
  const x = clamp(value);
  return x * x * (3 - 2 * x);
};
export const blend = (from: number, to: number, t: number) => from + (to - from) * t;

export function getPigeonholeFrameState(frame: number, manifest: PigeonholeManifest) {
  const shot = manifest.shots.find(({endFrame}) => frame < endFrame) ?? manifest.shots[manifest.shots.length - 1];
  const local = frame - shot.startFrame;
  const length = shot.endFrame - shot.startFrame;
  const age = (event: string, fallbackFrame = Infinity) =>
    local - (shot.events.find(({id}) => id === event)?.frame ?? fallbackFrame);
  // Rounding sample bounds to frames can overlap adjacent word windows.
  const word = shot.words.reduce<(typeof shot.words)[number] | undefined>(
    (current, next) => local >= next.startFrame && local < next.endFrame ? next : current,
    undefined,
  );
  const travel = shot.id === 'zip_compression' ? 1 - ease(local / 6) : 0;
  const scale = shot.id === 'hook_nyc' ? 1 : blend(0.94, 1, ease(local / 12));
  return {
    shot, frame, local, length, age, word, scale,
    drift: Math.sin(frame / 74) * 10,
    breathing: 1 + 0.015 * Math.sin(local / 29),
    whip: travel * 116,
    blur: travel * 8,
  };
}

export type PigeonholeFrameState = ReturnType<typeof getPigeonholeFrameState>;

export function getPigeonholeAudioCues(manifest: PigeonholeManifest) {
  return manifest.shots.flatMap((shot) => shot.events.map(({id, frame, sound, gain}) => ({
    id: `${shot.id}:${id}`,
    frame: shot.startFrame + frame - 3,
    src: `audio/sfx/${sound}.wav`,
    volume: gain,
  })));
}
