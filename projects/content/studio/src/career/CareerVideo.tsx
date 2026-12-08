import {ThreeCanvas} from '@remotion/three';
import {useMemo} from 'react';
import {AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {runCareerSim} from '../../../career-sim.mjs';
import type {CareerTrace} from '../../../career-sim.mjs';
import bundledManifest from '../../public/audio/career-vo/manifest.json';
import {PostFX} from '../PostFX';
import {CareerHUD} from './CareerHUD';
import {CareerWorld3D} from './CareerWorld3D';
import {getCareerAudioCues, getCareerFrameState} from './director';
import type {CareerManifest} from './types';

export const DEFAULT_CAREER_MANIFEST = bundledManifest as CareerManifest;

export type CareerVideoProps = {
  seed?: number;
  trace?: CareerTrace;
  manifest?: CareerManifest;
};

export const CareerVideo: React.FC<CareerVideoProps> = ({seed, trace, manifest = DEFAULT_CAREER_MANIFEST}) => {
  const simulation = useMemo(() => trace ?? runCareerSim(seed ?? manifest.seed), [seed, trace, manifest.seed]);
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const state = getCareerFrameState(simulation, frame, manifest);
  const cues = useMemo(() => getCareerAudioCues(manifest), [manifest]);

  return (
    <AbsoluteFill style={{background: '#162131'}}>
      {/* Let the 3D canvas follow Remotion's half-resolution draft viewport. */}
      <ThreeCanvas width={width} height={height} dpr={[0.5, 2]} camera={{near: 0.1, far: 80}}>
        <CareerWorld3D state={state} />
        {/* On ANGLE, the lens pass needs the depth resolve from multisampling. */}
        <PostFX camera={state.camera} multisampling={state.camera.dofStrength > 0 ? 2 : 0} />
      </ThreeCanvas>
      <CareerHUD state={state} trace={simulation} />
      {manifest.shots.map((shot) => (
        <Sequence key={shot.id} from={shot.startFrame} durationInFrames={shot.endFrame - shot.startFrame}>
          <Audio src={staticFile(shot.src)} />
        </Sequence>
      ))}
      {cues.map(({id, frame, src, volume}) => (
        <Sequence key={id} from={frame}>
          <Audio src={staticFile(src)} volume={volume} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
