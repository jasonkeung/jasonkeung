import {useMemo} from "react";
import {AbsoluteFill, Audio, staticFile, useCurrentFrame, useVideoConfig} from "remotion";
import {PALETTES} from "./palettes";
import {buildWordSyncedScenes, frameAtWord, type EpisodeModule, type SceneProps, type SyncedScene} from "./timeline";

export type EpisodeInputProps = {
  muteVoice: boolean;
};

export function EpisodeShell({episode, muteVoice}: EpisodeInputProps & {episode: EpisodeModule}) {
  const episodeFrame = useCurrentFrame();
  const {fps, durationInFrames, width, height} = useVideoConfig();
  const {spec, scenes, words, Hud, audio} = episode;
  const timeline = useMemo((): SyncedScene[] => {
    if (spec.scenes.length !== 9 || scenes.length !== 9) {
      throw new Error(`${spec.slug} requires nine scene slots and nine scene renderers.`);
    }
    if (words.length || audio) return buildWordSyncedScenes(spec.scenes, words, fps, durationInFrames, audio?.sceneBounds);
    const starts = spec.scenes.map((slot, index) => {
      const nominal = [0, 4, 14, 20, 26, 32, 38, 44, 50];
      return index === 0 ? 0 : Math.round((slot.start_s ?? nominal[index]) * durationInFrames / 60);
    });
    return spec.scenes.map((slot, index) => {
      const from = starts[index], to = starts[index + 1] ?? durationInFrames;
      if (!(from < to && to <= durationInFrames)) throw new Error(`Invalid draft scene interval in ${spec.slug}.`);
      return {slot, from, to, words: []};
    });
  }, [audio, durationInFrames, fps, scenes.length, spec, words]);
  const index = timeline.findIndex(({from, to}) => episodeFrame >= from && episodeFrame < to);
  const {slot, from, to, words: sceneWords} = timeline[index];
  const Scene = scenes[index];
  const palette = PALETTES[spec.palette_preset];
  const camera = slot.camera === "pan" ? {mode: "pan", dir: [1, 0]} satisfies SceneProps["camera"]
    : slot.camera === "hold" ? {mode: "hold"} satisfies SceneProps["camera"] : slot.camera;
  const props: SceneProps = {
    frame: episodeFrame - from,
    durationInFrames: to - from,
    fps,
    camera,
    palette,
    slot,
    words: sceneWords.map((word) => ({...word, start: word.start - from / fps, end: word.end - from / fps})),
    idPrefix: `${spec.slug}-scene-${index + 1}`,
    cue: (query, fallback) => frameAtWord(sceneWords, query, fps, fallback + from) - from,
  };
  const hudHeight = Hud ? width / 20 : 0;
  const sceneHeight = height - hudHeight;
  const assets = `episodes/${spec.slug}`;
  return <AbsoluteFill style={{backgroundColor: palette.bgDeep}}>
    {audio && <>
      {!muteVoice && <Audio src={staticFile(`${assets}/voice.wav`)}/>}
      <Audio src={staticFile(`${assets}/music.wav`)}/>
      <Audio src={staticFile(`${assets}/effects.wav`)}/>
    </>}
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={sceneHeight} aria-label={spec.title}>
      <Scene key={index} {...props}/>
    </svg>
    {Hud && <svg viewBox="0 0 1920 96" width={width} height={hudHeight} aria-label="Episode progress">
      <Hud {...props} idPrefix={`${spec.slug}-hud`} episodeFrame={episodeFrame}/>
    </svg>}
  </AbsoluteFill>;
}
