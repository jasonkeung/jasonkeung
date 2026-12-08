export type ShotId =
  | 'hook_nyc'
  | 'socks_warmup'
  | 'pigeons_rule'
  | 'nyc_proof'
  | 'zip_compression'
  | 'loop_payoff';

export type TimedWord = {word: string; startFrame: number; endFrame: number};

export type PigeonholeEvent = {
  id: string;
  frame: number;
  sound: 'chime' | 'pop' | 'soldout' | 'tick' | 'whoosh';
  gain: number;
};

export type PigeonholeShot = {
  id: ShotId;
  text: string;
  startFrame: number;
  endFrame: number;
  words: TimedWord[];
  events: PigeonholeEvent[];
};

export type PigeonholeManifest = {
  fps: number;
  totalFrames: number;
  shots: PigeonholeShot[];
};
