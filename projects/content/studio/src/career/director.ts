import {LOYALTY_TAX_YEAR} from '../../../career-sim.mjs';
import type {ArchetypeId, CareerTrace} from '../../../career-sim.mjs';
import type {
  CareerAudioCue, CareerFrameState, CareerManifest, CareerShot, CareerShotId, EngineerFrameState, Vec3,
} from './types';

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => clamp(n) ** 2 * (3 - 2 * clamp(n));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const blend = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t),
];

const normalize = (word: string) => word.toLowerCase().replace(/[^a-z0-9$ -]/g, '');

const LOYAL_FOCAL_Z = 2.43;
// The hopper crosses eastbound behind the loyal engineer during the mug gag.
const EASTBOUND_PASS_Z = 1.59;

export const careerMoney = (value: number, precision = 2) => value >= 1e6
  ? `$${Number((value / 1e6).toFixed(precision))}M`
  : value >= 1e3 ? `$${Math.round(value / 1e3)}K` : `$${Math.round(value)}`;

const voiceBeat = (shot: CareerShot, word: string, lead = 2) => {
  const match = shot.words.find((entry) => normalize(entry.word) === word);
  return match ? shot.startFrame + Math.max(0, match.startFrame - lead) : shot.endFrame;
};

const INTRO_BEATS = {
  loyal: {stats: ['forty-five', 'fifty', 'five'], gesture: 'fifty'},
  hopper: {stats: ['pay', 'hops', 'bonus'], gesture: 'bonus'},
  startup: {stats: ['paycheck', 'half', 'four'], gesture: 'half'},
} as const;

const jumpHeight = (age: number, airtime: number) => {
  const phase = clamp(age / airtime);
  return 4 * phase * (1 - phase);
};

function jumpShape(age: number, airtime: number) {
  if (age < 0) return 1 - 0.14 * clamp((age + 4) / 3);
  if (age < airtime) return 1 + 0.14 * (1 - clamp(age / 4)) ** 2;
  const landingAge = age - airtime;
  return 1 - 0.12 * Math.cos(landingAge * 0.58) * (1 - clamp(landingAge / 11)) ** 2;
}

const CAMERAS: Record<CareerShotId, {position: Vec3; lookAt: Vec3; fov: number; dof: number}> = {
  hook_paradox: {position: [0.58, 5.9, 15.9], lookAt: [0, 3.2, 0.9], fov: 72, dof: 0},
  meet_loyal: {position: [-3.3, 1.73, 6.05], lookAt: [-4.02, 1.37, 2.35], fov: 39, dof: 2},
  meet_hopper: {position: [0.62, 1.84, 6.95], lookAt: [0, 1.38, 2.65], fov: 44, dof: 2},
  meet_startup: {position: [4.85, 1.86, 6.25], lookAt: [4.08, 1.41, 2.35], fov: 40, dof: 2},
  gag_loyalty_tax: {position: [-4.3, 2.09, 8.65], lookAt: [-4.2, 1.45, 2.42], fov: 56, dof: 1.65},
  gag_startup_wipeout: {position: [4.64, 1.79, 6.4], lookAt: [4.13, 1.26, 2.35], fov: 43, dof: 2},
  unicorn_jackpot: {position: [4.95, 2.86, 8.3], lookAt: [4.15, 2.03, 1.23], fov: 49, dof: 0},
  final_verdict: {position: [3.7, 6.6, 15.3], lookAt: [0, 3.2, -0.4], fov: 57, dof: 0},
};

const SFX = {
  hook_paradox: [['chime', 'yacht', 0.19], ['soldout', 'missed', 0.13]],
  meet_loyal: [['pop', 'loyal', 0.14]],
  meet_hopper: [['pop', 'job-hopper', 0.15], ['tick', 'walks', 0.18], ['chime', 'bonus', 0.24]],
  meet_startup: [['pop', 'startup', 0.14], ['chime', 'grant', 0.16]],
  gag_loyalty_tax: [['tick', 'gray', 0.15], ['pop', 'mug', 0.16], ['chime', 'bonus', 0.22]],
  gag_startup_wipeout: [['soldout', 'cash', 0.21], ['pop', 'box', 0.12]],
  unicorn_jackpot: [['chime', 'hits', 0.29], ['whoosh', 'hits', 0.26], ['chime', 'million', 0.21]],
  final_verdict: [['whoosh', 'scoreboard', 0.18], ['chime', 'dock', 0.19]],
} as const;

export function getCareerFrameState(trace: CareerTrace, frame: number, manifest: CareerManifest): CareerFrameState {
  const shot = manifest.shots.find(({startFrame, endFrame}) => frame >= startFrame && frame < endFrame)
    ?? manifest.shots[manifest.shots.length - 1];
  const elapsed = frame - shot.startFrame;
  const {id} = shot;
  const beat = (word: string) => voiceBeat(shot, word);
  const wipeout = id === 'gag_startup_wipeout';
  const jackpot = id === 'unicorn_jackpot';
  const verdict = id === 'final_verdict';
  const wide = id === 'hook_paradox' || verdict;
  const introArchetype = id === 'meet_loyal' ? 'loyal' : id === 'meet_hopper' ? 'hopper'
    : id === 'meet_startup' ? 'startup' : undefined;
  const introBeats = introArchetype ? INTRO_BEATS[introArchetype] : undefined;
  const gestureAge = introBeats ? frame - beat(introBeats.gesture) : -1;
  const activeIndex = introBeats?.stats.reduce((active, word, index) =>
    frame >= beat(word) ? index : active, -1) ?? -1;
  const framesLeft = shot.endFrame - 1 - frame;
  const callout = (text: string, start: number) => frame >= start ? {text, age: frame - start, framesLeft} : undefined;
  const loyaltyGag = id === 'gag_loyalty_tax';
  const unicorn = trace.summary.topUnicorn;
  const impactAge = frame - (wipeout ? beat('cash') : jackpot ? beat('hits') : shot.endFrame);
  const broke = wipeout && impactAge >= 0;
  const ipo = jackpot && impactAge >= 0 && unicorn !== null;
  const aged = loyaltyGag && frame >= beat('gray');
  const {hops} = trace.summary;
  const bonus = careerMoney((loyaltyGag ? hops.find(({year}) => year === LOYALTY_TAX_YEAR)! : hops[0]).bonus);
  const bonusBeat = beat('bonus');
  const hopperMeet = id === 'meet_hopper';
  const hopperCrossing = smooth((frame - beat('walks')) / 74);
  const stroll = smooth((elapsed - 74) / 112);
  const hopperJumpAge = frame - bonusBeat;
  const boxImpactAge = frame - beat('box');
  const yearByShot: Record<CareerShotId, number> = {
    hook_paradox: frame >= beat('eight') ? trace.years : 1,
    meet_loyal: 1,
    meet_hopper: frame >= beat('walks') ? hops[0].year : 1,
    meet_startup: 1,
    gag_loyalty_tax: LOYALTY_TAX_YEAR,
    gag_startup_wipeout: LOYALTY_TAX_YEAR,
    unicorn_jackpot: unicorn?.year ?? trace.years,
    final_verdict: trace.years,
  };
  const year = yearByShot[id];

  const engineer = (archetype: ArchetypeId, fields: Partial<EngineerFrameState>): EngineerFrameState => ({
    id: archetype, archetype,
    color: trace.archetypes.find((entry) => entry.id === archetype)!.color,
    position: [0, 0.14, 2.35], facing: 0, stride: 0, reaction: 0, visualState: 'fresh', prop: 'none',
    squashY: 1, delayedJump: 0, gestureAge: -1, boxAge: -1,
    ...fields,
  });
  const loyal = engineer('loyal', {
    id: trace.summary.heroLoyalId,
    position: [loyaltyGag ? -4.43 : -4.08 + (wide ? Math.sin(frame / 42) * 0.32 : 0), 0.14, LOYAL_FOCAL_Z],
    facing: loyaltyGag ? 0.23 : 0.15,
    stride: wide ? frame * 0.19 + 1 : 0,
    visualState: aged || verdict ? 'aged' : 'fresh',
    reaction: aged ? -smooth((frame - beat('gray')) / 14) : verdict ? -1 : 0,
    prop: 'mug',
    propLabel: aged ? `${year}-YR MUG` : undefined,
    gestureAge: introArchetype === 'loyal' ? gestureAge : -1,
    callout: loyaltyGag ? callout(`${year}-YR MUG...`, beat('mug')) : undefined,
  });
  const hopper = engineer('hopper', {
    id: trace.summary.heroHopperId,
    position: [
      hopperMeet ? lerp(-4.04, -0.06, hopperCrossing)
        : loyaltyGag ? lerp(-5.4, -1.93, stroll) : -0.45 + Math.sin(frame / 40) * 0.6,
      0.14, loyaltyGag ? EASTBOUND_PASS_Z : 2.65,
    ],
    facing: hopperMeet ? 0.2 + 0.54 * Math.sin(Math.PI * hopperCrossing)
      : loyaltyGag ? 0.39 + 0.28 * Math.sin(stroll * Math.PI) : -0.12,
    stride: frame * (hopperMeet || loyaltyGag ? 0.32 : 0.23),
    visualState: 'rich',
    prop: loyaltyGag || (hopperMeet && frame >= bonusBeat) ? 'bonus_bag' : 'none',
    propLabel: `+${bonus}`,
    reaction: hopperMeet ? 0.82 * jumpHeight(hopperJumpAge, 21) : 0,
    squashY: hopperMeet ? jumpShape(hopperJumpAge, 21) : 1,
    delayedJump: hopperMeet ? 0.82 * jumpHeight(hopperJumpAge - 2, 21) : 0,
    gestureAge: hopperMeet ? gestureAge : -1,
    callout: hopperMeet ? callout(`+${bonus} BONUS`, bonusBeat)
      : loyaltyGag ? callout(`+${bonus}!`, bonusBeat) : undefined,
  });
  const startup = engineer('startup', {
    id: (jackpot ? trace.summary.heroUnicornId : trace.summary.heroBrokeStartupId) ?? 'startup',
    position: [3.89 + (wide ? Math.sin(frame / 51) * 0.38 : 0), 0.14, 2.4],
    facing: wipeout ? 0.12 : 0.27,
    stride: wide ? frame * 0.23 + 3 : 0,
    visualState: ipo ? 'unicorn' : broke ? 'broke' : 'fresh',
    prop: ipo ? 'cash_burst' : broke ? 'worthless_box' : 'equity_paper',
    reaction: broke ? -smooth((impactAge + 6) / 13)
      : ipo ? 1.08 * jumpHeight(impactAge, 30) : 0,
    squashY: jackpot && unicorn ? jumpShape(impactAge, 30) : 1,
    delayedJump: ipo ? 1.08 * jumpHeight(impactAge - 2, 30) : 0,
    boxAge: broke ? boxImpactAge : -1,
    gestureAge: introArchetype === 'startup' ? gestureAge : -1,
    callout: broke ? callout('$0 PAPER', beat('zero')) : undefined,
  });

  const base = CAMERAS[id];
  let {position, lookAt} = base;
  let focus: Vec3 = [startup.position[0], broke ? 1.37 : 1.64, startup.position[2] + 0.26];
  const focusOn = ({position: [x, , z]}: EngineerFrameState): Vec3 => [x, 1.59, z + 0.25];
  // Lateral tracks move the camera and its aim together. The other shots move along the lens axis.
  const tail = 0.00028 * elapsed;
  if (hopperMeet) {
    const x = hopper.position[0] + tail;
    position = [x + base.position[0], base.position[1], base.position[2]];
    lookAt = [x + base.lookAt[0], base.lookAt[1], base.lookAt[2]];
    focus = focusOn(hopper);
  } else if (loyaltyGag) {
    const track = 0.68 * (1 - Math.exp(-elapsed / 70)) + tail;
    position = [position[0] + track, position[1], position[2]];
    lookAt = [lookAt[0] + track, lookAt[1], lookAt[2]];
    focus = [loyal.position[0], 1.45, 2.83];
  } else {
    if (id === 'meet_loyal') focus = focusOn(loyal);
    const punch = ipo ? 0.052 * (1 - Math.exp(-impactAge / 11)) : 0;
    const travel = 0.16 * (1 - Math.exp(-elapsed / 55)) + tail + punch;
    position = blend(position, lookAt, wide ? -travel : travel * (jackpot ? 0.72 : 1));
  }

  const kick = ipo && impactAge < 7 ? Math.cos(impactAge * 1.25) * (1 - impactAge / 7) ** 2 : 0;
  const roll = ipo ? (4.4 + 0.6 * kick) * (1 - smooth((impactAge - 7) / 27)) * Math.PI / 180 : 0;
  const direction = lookAt.map((v, i) => v - position[i]);
  const focusDistance = focus.reduce((dot, v, i) => dot + (v - position[i]) * direction[i], 0)
    / Math.hypot(...direction);

  const word = shot.words.find((entry) => elapsed >= entry.startFrame && elapsed < entry.endFrame);
  const wordKey = normalize(word?.word ?? '');
  let captionColor = '#fff5dd';
  if (/dead|last|brutal|worthless|cost/.test(wordKey)) captionColor = '#ff927d';
  else if (/job-hopper|^hop|bonus|rich|raise/.test(wordKey)) captionColor = hopper.color;
  else if (/yacht|jackpot|million|lucky|public|^ipo$/.test(wordKey)) captionColor = '#ffdf86';
  else if (/loyal|lifer/.test(wordKey)) captionColor = loyal.color;
  else if (/startup|gambler|equity/.test(wordKey)) captionColor = startup.color;

  const chartAge = frame - beat('scoreboard') + 12;
  const highlight = frame >= beat('gambler') ? 'startup'
    : frame >= beat('lifer') ? 'loyal' : frame >= beat('hopper') ? 'hopper' : null;

  return {
    shot: id, frame, camera: {position, lookAt, fov: base.fov, roll, dofStrength: base.dof, focusDistance},
    engineers: wide ? [loyal, hopper, startup] : loyaltyGag ? [loyal, hopper]
      : hopperMeet ? [hopper] : id === 'meet_loyal' ? [loyal] : [startup],
    year, years: trace.years, sunset: wipeout || jackpot || verdict,
    intro: introArchetype ? {
      archetype: introArchetype,
      age: elapsed, framesLeft, activeIndex: activeIndex >= 0 ? activeIndex : null,
    } : undefined,
    hook: id === 'hook_paradox', hookPulseAge: frame - beat('missed'),
    caption: word ? {word: word.word, color: captionColor, age: elapsed - word.startFrame} : undefined,
    loftSign: ipo ? 'ipo' : broke ? 'shutdown' : 'normal',
    ipoSign: ipo ? `IPO +${careerMoney(unicorn.payout, 1)}!` : undefined,
    impactAge, framesLeft,
    chart: verdict ? {age: chartAge, framesLeft, highlight, badgePulseAge: frame - beat('yacht')} : undefined,
  };
}

export function getCareerAudioCues(manifest: CareerManifest): CareerAudioCue[] {
  return manifest.shots.flatMap((shot) => {
    const cue = (kind: string, frame: number, volume: number): CareerAudioCue => ({
      id: `${shot.id}-${kind}-${frame}`, frame, src: `audio/sfx/${kind}.wav`, volume,
    });
    const narrationCues = SFX[shot.id].map(([kind, word, volume]) => cue(kind, voiceBeat(shot, word), volume))
      .filter(({frame}) => frame < shot.endFrame);
    return shot.startFrame > 0 ? [cue('whoosh', shot.startFrame, 0.11), ...narrationCues] : narrationCues;
  });
}
