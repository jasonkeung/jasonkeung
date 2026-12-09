import {ThreeCanvas} from '@remotion/three';
import {
  AbsoluteFill,
  Audio,
  OffthreadVideo,
  Sequence,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {useMemo} from 'react';
import {demo} from '../../simulation.mjs';
import type {WorldTrace} from '../../simulation.mjs';
import {OverlayHUD} from './OverlayHUD';
import {World3D} from './World3D';
import {PostFX} from './PostFX';
import type {ShotWindow} from './types';
import {getAudioCues, getFrameState} from './director';

export type CoffeeStreetRenderLayer =
  | {kind: '3d'}
  | {kind: 'bones'}
  | {kind: 'composite'; videoSrc: string; startFrame: number; videoVolume?: number};

export type CoffeeStreetVideoProps = {
  seed?: number;
  trace?: WorldTrace;
  shotWindows?: ShotWindow[];
  durationInFrames?: number;
  voiceover?: Array<{startFrame: number; src: string; volume?: number}>;
  renderLayer?: CoffeeStreetRenderLayer;
};

/**
 * Coffee Street — full-bleed 9:16 phone video. Everything visible is either the
 * 3D street or the story overlay: no page, no card, no chrome.
 */
export const CoffeeStreetVideo: React.FC<CoffeeStreetVideoProps> = ({
  seed = 42,
  trace,
  shotWindows,
  voiceover,
  renderLayer = {kind: '3d'},
}) => {
  const world = useMemo(() => trace ?? demo(seed), [trace, seed]);
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const state = useMemo(() => getFrameState(world, frame, fps, shotWindows), [world, frame, fps, shotWindows]);
  const audioCues = useMemo(() => getAudioCues(world, shotWindows), [world, shotWindows]);

  const showHud = renderLayer.kind !== 'bones';
  const showAudio = renderLayer.kind !== 'bones';

  let visualLayer: React.ReactNode;
  switch (renderLayer.kind) {
    case '3d':
    case 'bones':
      visualLayer = (
        <ThreeCanvas
          width={width}
          height={height}
          camera={{
            position: state.camera.position,
            fov: state.camera.fov,
            near: 0.1,
            far: 100,
          }}
        >
          <World3D state={state} />
          <PostFX camera={state.camera} />
        </ThreeCanvas>
      );
      break;
    case 'composite':
      visualLayer = (
        <Sequence from={renderLayer.startFrame}>
          <OffthreadVideo
            src={staticFile(renderLayer.videoSrc)}
            volume={renderLayer.videoVolume ?? 0}
            style={{width: '100%', height: '100%', objectFit: 'cover'}}
          />
        </Sequence>
      );
      break;
    default: {
      const _exhaustive: never = renderLayer;
      visualLayer = _exhaustive;
    }
  }

  return (
    <AbsoluteFill style={{backgroundColor: '#101828'}}>
      {visualLayer}
      {showHud ? <OverlayHUD state={state} /> : null}

      {showAudio
        ? audioCues.map((cue) => (
            <Sequence key={cue.id} from={cue.frame}>
              <Audio src={staticFile(cue.src)} volume={cue.volume} />
            </Sequence>
          ))
        : null}

      {showAudio
        ? voiceover?.map((clip, index) => (
            <Sequence key={`voiceover-${index}`} from={clip.startFrame}>
              <Audio src={staticFile(clip.src)} volume={clip.volume ?? 1} />
            </Sequence>
          ))
        : null}
    </AbsoluteFill>
  );
};
