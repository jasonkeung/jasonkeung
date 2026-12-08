import {Composition} from 'remotion';
import {CoffeeStreetVideo} from './CoffeeStreetVideo';
import {CareerVideo, DEFAULT_CAREER_MANIFEST} from './career/CareerVideo';
import type {CareerVideoProps} from './career/CareerVideo';
import {DEFAULT_PIGEONHOLE_MANIFEST, PigeonholeVideo} from './pigeonhole/PigeonholeVideo';
import type {PigeonholeVideoProps} from './pigeonhole/PigeonholeVideo';
import {VIDEO_DURATION_FRAMES, VIDEO_FPS} from './types';

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="CoffeeStreet"
        component={CoffeeStreetVideo}
        width={1080}
        height={1920}
        fps={VIDEO_FPS}
        durationInFrames={VIDEO_DURATION_FRAMES}
        defaultProps={{seed: 42}}
        calculateMetadata={({props}) => ({
          durationInFrames: typeof props.durationInFrames === 'number' ? props.durationInFrames : VIDEO_DURATION_FRAMES,
        })}
      />
      <Composition
        id="CareerEquity"
        component={CareerVideo}
        width={1080}
        height={1920}
        fps={DEFAULT_CAREER_MANIFEST.fps}
        durationInFrames={DEFAULT_CAREER_MANIFEST.totalFrames}
        defaultProps={{seed: 42, manifest: DEFAULT_CAREER_MANIFEST}}
        calculateMetadata={({props}: {props: CareerVideoProps}) => ({
          durationInFrames: (props.manifest ?? DEFAULT_CAREER_MANIFEST).totalFrames,
          fps: (props.manifest ?? DEFAULT_CAREER_MANIFEST).fps,
        })}
      />
      <Composition
        id="Pigeonhole2D"
        component={PigeonholeVideo}
        width={1080}
        height={1920}
        fps={30}
        durationInFrames={DEFAULT_PIGEONHOLE_MANIFEST.totalFrames}
        defaultProps={{manifest: DEFAULT_PIGEONHOLE_MANIFEST}}
        calculateMetadata={({props}: {props: PigeonholeVideoProps}) => ({
          durationInFrames: (props.manifest ?? DEFAULT_PIGEONHOLE_MANIFEST).totalFrames,
        })}
      />
    </>
  );
};
