import {AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame} from 'remotion';
import bundledManifest from '../../public/audio/pigeonhole/manifest.json';
import {PunchWord} from '../shared/TinyHUD';
import {clamp, getPigeonholeAudioCues, getPigeonholeFrameState} from './director';
import {AMBER, BLUE, MINT, RED, PigeonholeScene} from './PigeonholeScene';
import type {PigeonholeManifest} from './types';

export const DEFAULT_PIGEONHOLE_MANIFEST = bundledManifest as PigeonholeManifest;

export type PigeonholeVideoProps = {manifest?: PigeonholeManifest};

const highlight: Record<string, string> = {
  socks: AMBER, pigeons: AMBER, yorkers: AMBER, stuff: AMBER,
  holes: BLUE, buckets: BLUE, slots: BLUE, slot: BLUE,
  roommate: RED, collision: RED, unzip: RED, 'fifty-six': RED,
  matching: MINT, math: MINT,
};

export function PigeonholeVideo({manifest = DEFAULT_PIGEONHOLE_MANIFEST}: PigeonholeVideoProps) {
  const frame = useCurrentFrame();
  const state = getPigeonholeFrameState(frame, manifest);
  const word = state.word?.word.replace(/[^\p{L}\p{N}'’-]/gu, '');
  return (
    <AbsoluteFill style={{background: '#0e1118'}}>
      <PigeonholeScene state={state} />
      {word && state.word && (
        <PunchWord
          word={word}
          color={highlight[word.toLowerCase()]}
          progress={clamp((state.local - state.word.startFrame + 1) / 5)}
          style={{left: 80, right: 140, bottom: 367, fontSize: Math.min(75, 1100 / word.length)}}
        />
      )}
      <Audio src={staticFile('audio/pigeonhole/voice.wav')} />
      <Audio src={staticFile('audio/pigeonhole/music.wav')} />
      {getPigeonholeAudioCues(manifest).map(({id, frame: start, src, volume}) => (
        <Sequence key={id} from={start} layout="none">
          <Audio src={staticFile(src)} volume={volume} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
