import type {ThreeElements} from '@react-three/fiber';

export type TinyCharacterAccessory =
  | 'glasses' | 'sunglasses' | 'lanyard' | 'messyHair' | 'grayHair' | 'goldCrown' | 'slumped';
export type TinyCharacterProp = 'mug' | 'bonus_bag' | 'equity_paper' | 'worthless_box' | 'cash_burst';
export type TinyCharacterMood = 'neutral' | 'happy' | 'shocked' | 'sad';

export type TinyCharacter3DProps = ThreeElements['group'] & {
  shirtColor?: string;
  pantsColor?: string;
  skinColor?: string;
  hairColor?: string;
  accessories?: readonly TinyCharacterAccessory[];
  mood?: TinyCharacterMood;
  prop?: TinyCharacterProp;
  /** Render time in seconds. Drives deterministic motion when frames render out of order. */
  time?: number;
  /** Walk intensity, from standing (0) to full stride (1). */
  stride?: number;
  /** Stable actor identifier used to offset blink timing. */
  actorId?: string;
  /** Vertical deformation with reciprocal horizontal scaling. */
  squashY?: number;
};

type Vec3 = [number, number, number];
export function volumeScale(squashY: number): Vec3 {
  const height = Math.max(0.001, squashY);
  const width = 1 / Math.sqrt(height);
  return [width, height, width];
}

export function eyeBlink(actorId: string, time: number) {
  let seed = 0;
  for (const char of actorId) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  const period = 54 + seed % 43;
  const phase = ((Math.round(time * 30) + (seed >>> 8) % period) % period + period) % period;
  return [0.55, 0.09, 0.09, 0.55][phase] ?? 1;
}

export const idleBreath = (time: number) => Math.sin(time * 2.76);

type PartProps = {position?: Vec3; rotation?: Vec3; color: string};
const INK = '#211923';
const GOLD = '#ffc153';
const PAPER = '#f9eabc';

function Block({size, color, ...transform}: PartProps & {size: Vec3}) {
  return (
    <mesh {...transform} castShadow receiveShadow>
      <boxGeometry args={size} />
      <meshStandardMaterial color={color} flatShading />
    </mesh>
  );
}

function Round({size, color, position, rotation}: PartProps & {size: Vec3}) {
  return (
    <mesh position={position} rotation={rotation} scale={size} castShadow receiveShadow>
      <sphereGeometry args={[1, 12, 8]} />
      <meshStandardMaterial color={color} flatShading />
    </mesh>
  );
}

function Capsule({radius, length, color, ...transform}: PartProps & {radius: number; length: number}) {
  return (
    <mesh {...transform} castShadow receiveShadow>
      <capsuleGeometry args={[radius, length, 4, 10]} />
      <meshStandardMaterial color={color} flatShading />
    </mesh>
  );
}

function Ring({radius, thickness, color, ...transform}: PartProps & {radius: number; thickness: number}) {
  return (
    <mesh {...transform} castShadow>
      <torusGeometry args={[radius, thickness, 5, 14]} />
      <meshStandardMaterial color={color} flatShading />
    </mesh>
  );
}

function Crown({tilt}: {tilt: number}) {
  return (
    <group position={[0, 0.31, 0]} rotation={[0, 0, tilt]}>
      <mesh position={[0, 0.055, 0]} castShadow>
        <cylinderGeometry args={[0.198, 0.16, 0.11, 8]} />
        <meshStandardMaterial color={GOLD} metalness={0.45} roughness={0.38} flatShading />
      </mesh>
      {Array.from({length: 8}, (_, index) => {
        const angle = index * Math.PI / 4;
        return (
          <mesh key={index} position={[Math.cos(angle) * 0.17, 0.14, Math.sin(angle) * 0.17]} castShadow>
            <coneGeometry args={[0.061, 0.145, 4]} />
            <meshStandardMaterial color={GOLD} metalness={0.45} roughness={0.38} flatShading />
          </mesh>
        );
      })}
      <Round position={[0, 0.07, 0.19]} size={[0.038, 0.044, 0.018]} color="#dc5162" />
    </group>
  );
}

function HandProp({prop}: {prop: TinyCharacterProp}) {
  switch (prop) {
    case 'mug':
      return (
        <>
          <Ring position={[0.105, 0.015, 0]} radius={0.053} thickness={0.013} color={GOLD} />
          <mesh castShadow>
            <cylinderGeometry args={[0.088, 0.075, 0.16, 12]} />
            <meshStandardMaterial color={GOLD} flatShading />
          </mesh>
          <Ring position={[0, 0.08, 0]} rotation={[Math.PI / 2, 0, 0]} radius={0.079} thickness={0.009} color={PAPER} />
          <mesh position={[0, 0.08, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[0.072, 12]} />
            <meshStandardMaterial color="#5e3622" />
          </mesh>
        </>
      );
    case 'bonus_bag':
      return (
        <>
          <Round size={[0.18, 0.22, 0.13]} color="#af6942" />
          <Block position={[0, 0.183, 0]} rotation={[0, 0, -0.15]} size={[0.13, 0.053, 0.095]} color={GOLD} />
          <Round position={[0, -0.01, 0.125]} size={[0.064, 0.064, 0.016]} color={GOLD} />
          <Block position={[0, -0.01, 0.143]} size={[0.023, 0.08, 0.01]} color="#92632a" />
        </>
      );
    case 'equity_paper':
      return (
        <group rotation={[0, -0.15, -0.15]}>
          <Block size={[0.22, 0.29, 0.021]} color={PAPER} />
          <Block position={[0, 0.075, 0.015]} size={[0.15, 0.02, 0.008]} color="#4d7464" />
          <Block position={[0, 0.025, 0.015]} size={[0.15, 0.012, 0.008]} color="#4d7464" />
          <Round position={[0.055, -0.068, 0.016]} size={[0.038, 0.038, 0.012]} color="#d55a50" />
        </group>
      );
    case 'worthless_box':
      return (
        <>
          <Block position={[0, 0.12, 0]} size={[0.32, 0.24, 0.25]} color="#9b6549" />
          <Block position={[0, 0.25, 0]} rotation={[0, 0, 0.09]} size={[0.36, 0.035, 0.28]} color="#c38b63" />
          <Block position={[0, 0.125, 0.13]} rotation={[0, 0, Math.PI / 4]} size={[0.11, 0.021, 0.009]} color="#401f21" />
          <Block position={[0, 0.125, 0.13]} rotation={[0, 0, -Math.PI / 4]} size={[0.11, 0.021, 0.009]} color="#401f21" />
        </>
      );
    case 'cash_burst':
      return (
        <>
          {[0, 1, 2, 3, 4].map((index) => (
            <group key={index} rotation={[0, 0, (index - 2) * 0.55]}>
              <Block position={[0, 0.47, 0.05 * index]} rotation={[index * 0.24, 0, 0.15]}
                size={[0.155, 0.095, 0.017]} color={index % 2 ? '#50c779' : '#97e398'} />
            </group>
          ))}
        </>
      );
  }
}

/** Low-poly rig facing +Z with its origin at foot level for ground placement. */
export function TinyCharacter3D({
  shirtColor = '#449682', pantsColor = '#32354c', skinColor = '#ce946c', hairColor = '#4d302c',
  accessories = [], mood = 'neutral', prop, time = 0, stride = 0, actorId = 'tiny', squashY = 1, children, ...groupProps
}: TinyCharacter3DProps) {
  const has = (accessory: TinyCharacterAccessory) => accessories.includes(accessory);
  const sunglasses = has('sunglasses');
  const slumped = has('slumped');
  const intensity = Math.min(1, Math.max(0, stride));
  const cycle = time * Math.PI * 3.4;
  const swing = Math.sin(cycle) * intensity;
  const headSwing = Math.sin(cycle - 2 / 30 * Math.PI * 3.4) * intensity;
  const propSwing = Math.sin(cycle - 3 / 30 * Math.PI * 3.4) * intensity;
  const blink = eyeBlink(actorId, time);
  const lift = Math.abs(Math.sin(cycle)) * intensity * 0.065;
  const eyebrow = {neutral: 0.04, happy: 0.22, shocked: 0.12, sad: -0.36}[mood];
  const hair = has('grayHair') ? '#bcb5bb' : hairColor;
  const groundProp = prop === 'worthless_box' || prop === 'cash_burst';

  return (
    <group {...groupProps}>
      <group position={[0, lift, 0]} scale={volumeScale(squashY * (1 + 0.015 * idleBreath(time)))}>
        {[-1, 1].map((side) => (
          <group key={side} position={[side * 0.115, 0.52, 0]} rotation={[side * swing * 0.63, 0, 0]}>
            <Capsule position={[0, -0.15, 0]} radius={0.088} length={0.27} color={pantsColor} />
            <Round position={[0, -0.445, 0.047]} size={[0.095, 0.072, 0.153]} color={INK} />
          </group>
        ))}
        <group position={[0, 0.53, 0]} rotation={[slumped ? 0.26 : 0, 0, swing * 0.045]}>
          <Capsule position={[0, 0.34, 0]} radius={0.235} length={0.25} color={shirtColor} />
          {has('lanyard') && (
            <>
              {[-1, 1].map((side) => (
                <Block key={side} position={[side * 0.064, 0.46, 0.204]} rotation={[0, 0, side * -0.31]}
                  size={[0.021, 0.26, 0.023]} color="#ede2a2" />
              ))}
              <Block position={[0, 0.305, 0.241]} size={[0.104, 0.126, 0.021]} color={PAPER} />
              <Block position={[0, 0.326, 0.255]} size={[0.073, 0.023, 0.009]} color="#427086" />
            </>
          )}
          {[-1, 1].map((side) => {
            const holding = side === 1 && prop && !groundProp;
            return (
              <group key={side} position={[side * 0.231, 0.46, 0]}
                rotation={[holding ? -0.9 - swing * 0.15 : -side * swing * 0.54, 0, side * 0.17]}>
                <Capsule radius={0.071} length={0.21} position={[0, -0.128, 0]} color={shirtColor} />
                <Round position={[0, -0.297, 0]} size={[0.066, 0.077, 0.062]} color={skinColor} />
                {holding && (
                  <group position={[0, -0.31, 0.12]} rotation={[0.9 + propSwing * 0.12, 0, -0.17]}>
                    <HandProp prop={prop} />
                  </group>
                )}
              </group>
            );
          })}
          <group position={[0, 0.851, slumped ? 0.082 : 0.025]} rotation={[(slumped ? 0.15 : 0) + headSwing * 0.045, 0, headSwing * 0.035]}>
            <Round size={[0.235, 0.27, 0.207]} color={skinColor} />
            <Round position={[0, 0.142, -0.06]} size={[0.233, 0.151, 0.166]} color={hair} />
            {has('messyHair') && [-1, 0, 1].map((side) => (
              <Round key={side} position={[side * 0.113, 0.224, 0.025]}
                rotation={[0.25, 0, side * -0.48]} size={[0.075, 0.113, 0.105]} color={hair} />
            ))}
            {[-1, 1].map((side) => (
              <group key={side}>
                <Round position={[side * 0.217, -0.013, -0.005]} size={[0.043, 0.059, 0.043]} color={skinColor} />
                <Round position={[side * 0.08, 0.035, 0.183]}
                  size={[0.025, (mood === 'shocked' ? 0.038 : 0.027) * blink, 0.024]} color={INK} />
                <Block position={[side * 0.08, 0.089, 0.182]} rotation={[0, 0, side * eyebrow]}
                  size={[0.067, 0.019, 0.022]} color={hair} />
                {(sunglasses || has('glasses')) && (
                  <>
                    <Ring position={[side * 0.083, 0.037, 0.215]} radius={0.059} thickness={0.009} color={INK} />
                    {sunglasses && <Round position={[side * 0.083, 0.037, 0.215]} size={[0.059, 0.055, 0.018]} color="#252e4a" />}
                  </>
                )}
              </group>
            ))}
            {(sunglasses || has('glasses')) && (
              <Block position={[0, 0.043, 0.221]} size={[0.053, 0.017, 0.013]} color={INK} />
            )}
            <Round position={[0, -0.022, 0.201]} size={[0.029, 0.028, 0.031]} color={skinColor} />
            {mood === 'shocked' ? (
              <Round position={[0, -0.101, 0.191]} size={[0.034, 0.043, 0.014]} color={INK} />
            ) : (
              <>
                <Block position={[0, -0.109, 0.192]} size={[0.062, 0.014, 0.013]} color={INK} />
                {mood !== 'neutral' && [-1, 1].map((side) => (
                  <Block key={side} position={[side * 0.039, mood === 'happy' ? -0.101 : -0.117, 0.19]}
                    rotation={[0, 0, side * (mood === 'happy' ? 0.55 : -0.55)]}
                    size={[0.035, 0.013, 0.013]} color={INK} />
                ))}
              </>
            )}
            {has('goldCrown') && <Crown tilt={propSwing * 0.065 + idleBreath(time - 3 / 30) * 0.018} />}
          </group>
        </group>
      </group>
      {groundProp && (
        <group position={[0.43, prop === 'cash_burst' ? 0.68 + Math.sin(time * 6) * 0.05 : 0, 0.15]}>
          <HandProp prop={prop} />
        </group>
      )}
      {children}
    </group>
  );
}
