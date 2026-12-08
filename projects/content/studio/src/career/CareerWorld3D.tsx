import {useThree} from '@react-three/fiber';
import {useLayoutEffect, useMemo} from 'react';
import {CanvasTexture, Color, PerspectiveCamera, SRGBColorSpace} from 'three';
import {eyeBlink, idleBreath, volumeScale} from '../shared/TinyCharacter3D';
import {motionExit, motionPop, motionScale} from '../shared/TinyHUD';
import type {CareerCameraSpec, CareerFrameState, EngineerFrameState, Vec3} from './types';

function paint(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function windows(emerald: boolean, rows: number) {
  return paint(512, 768, (ctx) => {
    ctx.fillStyle = emerald ? '#254a52' : '#354e72';
    ctx.fillRect(0, 0, 512, 768);
    const unit = 768 / rows;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < 6; col++) {
        const x = col * 85 + 7;
        const y = row * unit + 6;
        const gradient = ctx.createLinearGradient(x, y, x + 65, y + unit);
        gradient.addColorStop(0, emerald ? '#a4e7b5' : '#b5e3fc');
        gradient.addColorStop(0.52, emerald ? '#5ba99e' : '#6a9dc9');
        gradient.addColorStop(1, emerald ? '#346471' : '#426b98');
        ctx.fillStyle = gradient;
        ctx.fillRect(x, y, 72, unit - 11);
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(x + 2, y + 2, 68, 3);
        if ((row * 7 + col * 11) % 13 < 3) {
          ctx.fillStyle = 'rgba(255,224,151,0.76)';
          ctx.fillRect(x + 8, y + unit * 0.49, 56, unit * 0.26);
        }
      }
    }
  });
}

function bricks() {
  return paint(768, 384, (ctx) => {
    ctx.fillStyle = '#7b453f';
    ctx.fillRect(0, 0, 768, 384);
    const shades = ['#d77b59', '#c86e54', '#df8864', '#ba624d', '#cd775c'];
    for (let row = 0; row < 12; row++) {
      for (let col = -1; col < 10; col++) {
        const x = col * 85 + (row % 2) * 42;
        const y = row * 32;
        ctx.fillStyle = shades[((row * 13 + col * 7) % shades.length + shades.length) % shades.length];
        ctx.fillRect(x + 2, y + 2, 81, 28);
        ctx.fillStyle = 'rgba(255,219,168,0.27)';
        ctx.fillRect(x + 3, y + 3, 79, 2);
      }
    }
  });
}

function plaque(label: string, accent: string, fill = '#151d29') {
  return paint(768, 192, (ctx) => {
    ctx.beginPath();
    ctx.roundRect(5, 5, 758, 182, 28);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.font = '900 101px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = accent;
    ctx.fillText(label, 384, 100, 710);
  });
}

function backdrop(sunset: boolean) {
  return paint(540, 960, (ctx) => {
    const sky = ctx.createLinearGradient(0, 0, 0, 960);
    const colors = sunset ? ['#8d82bb', '#f9aa95', '#ffcb8c'] : ['#60a8d7', '#a8d9ef', '#def2ef'];
    colors.forEach((value, i) => sky.addColorStop(i / 2, value));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 540, 960);
  });
}

function CameraRig({spec}: {spec: CareerCameraSpec}) {
  const camera = useThree((state) => state.camera) as PerspectiveCamera;
  useLayoutEffect(() => {
    camera.position.set(...spec.position);
    camera.lookAt(...spec.lookAt);
    camera.rotateZ(spec.roll);
    camera.fov = spec.fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }, [camera, spec]);
  return null;
}

function Block({at, size, color, map, glow}: {
  at: Vec3; size: Vec3; color?: string; map?: CanvasTexture; glow?: string;
}) {
  return (
    <mesh position={at} scale={size}>
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial color={color} map={map} roughness={0.76} emissive={glow} emissiveIntensity={2.25} />
    </mesh>
  );
}

function Sign({at, width, texture, lit = false}: {
  at: Vec3; width: number; texture: CanvasTexture; lit?: boolean;
}) {
  return (
    <mesh position={at}>
      <planeGeometry args={[width, width / 4]} />
      <meshBasicMaterial
        map={texture}
        color={lit ? new Color(2.4, 1.8, 1.28) : '#ffffff'}
        alphaTest={0.45}
        toneMapped={false}
      />
    </mesh>
  );
}

function Tower({x, frame, emerald = false}: {x: number; frame: number; emerald?: boolean}) {
  const rows = emerald ? 9 : 12;
  const glass = useMemo(() => windows(emerald, rows), [emerald, rows]);
  const sign = useMemo(() => plaque(emerald ? 'BIG TECH B' : 'BIG TECH A', emerald ? '#a1f1d0' : '#cbe7ff'), [emerald]);
  const height = emerald ? 6.25 : 8.15;
  const metal = emerald ? '#4a7b80' : '#5c7c9f';
  return (
    <group position={[x, 0, -0.75]}>
      <Block at={[0, 0.35, 0]} size={[3.72, 0.58, 2.95]} color="#737b95" />
      <Block at={[0, height / 2 + 0.44, -0.1]} size={[3.17, height, 2.31]} map={glass} />
      <Block at={[0, height + 0.51, -0.1]} size={[3.29, 0.22, 2.45]} color={metal} />
      <Block at={[0, height + 0.78, -0.36]} size={[2.12, 0.43, 1.51]} color={metal} />
      {[-1.53, 1.53].map((edge) => (
        <Block key={edge} at={[edge, height / 2 + 0.41, 1.05]} size={[0.14, height, 0.19]} color={metal} />
      ))}
      <Block at={[0, 0.72, 1.16]} size={[1.46, 1.2, 0.2]} color="#253a54" />
      <Block at={[0, 0.72, 1.274]} size={[0.055, 1.2, 0.025]} color="#a8cbda" />
      <Block at={[0, 1.47, 1.24]} size={[2.85, 0.16, 0.82]} color={metal} />
      <Sign at={[0, 2.42, 1.12]} width={2.91} texture={sign} />
      {[[1, 4], [4, 1], [3, 5], [2, 7]].map(([col, row], index) => {
        const phase = Math.max(0, Math.sin(frame / (51 + index * 8) + index * 2.1 + x));
        return (
          <mesh key={col} position={[(col * 85 + 43) / 512 * 3.17 - 1.585, height * (1 - (row + 0.55) / rows) + 0.44, 1.058]}>
            <planeGeometry args={[0.39, height / rows * 0.55]} />
            <meshBasicMaterial color="#ffe0a2" transparent opacity={0.19 * phase ** 4} depthWrite={false} />
          </mesh>
        );
      })}
    </group>
  );
}

function Clouds({frame, sunset}: {frame: number; sunset: boolean}) {
  const color = sunset ? '#e5c4d2' : '#d0e8f4';
  return (
    <>
      {[-14, -8, 1, 8, 16].map((x, index) => (
        <group key={x} position={[x + frame * (0.0013 + index * 0.0004), 5 + index % 3 * 1.65, -12 - index % 2 * 4]}>
          {[-1, 0, 1].map((lobe) => (
            <mesh key={lobe} position={[lobe * 0.88, lobe === 0 ? 0.24 : 0, lobe * 0.15]}
              scale={[1.18, lobe === 0 ? 0.54 : 0.32, 0.47]}>
              <icosahedronGeometry args={[1, 1]} />
              <meshBasicMaterial color={color} />
            </mesh>
          ))}
        </group>
      ))}
    </>
  );
}

function Loft({state}: {state: CareerFrameState}) {
  const {loftSign, ipoSign, impactAge} = state;
  const brick = useMemo(bricks, []);
  const sign = useMemo(() => plaque('STARTUP LOFT', '#ffe1a3', '#382435'), []);
  const shutdown = useMemo(() => plaque('OUT OF CASH', '#ffafa1', '#491c29'), []);
  const ipo = useMemo(() => ipoSign ? plaque(ipoSign, '#ffe287', '#52233d') : null, [ipoSign]);
  const intro = state.shot === 'meet_startup';
  const launching = loftSign === 'ipo';
  const reactionScale = motionScale(motionPop(impactAge), 0.05) * motionExit(state.framesLeft);
  const signPosition: Vec3 = intro ? [-0.48, 2.46, 1.50] : [launching ? -0.16 : 0, 2.29, 1.40];
  const signWidth = intro ? 1.84 : launching ? 2.75 * reactionScale : 3.12;
  const flash = impactAge < 27 && Math.floor(impactAge / 5) % 2 === 0;
  const flight = Math.max(0, impactAge - 4);
  const height = launching ? flight * 0.016 + flight ** 2 * 0.00155 : 0;

  return (
    <group position={[4.2, 0, -0.75]}>
      <Block at={[0, 1.39, 0]} size={[3.45, 2.57, 2.75]} map={brick} />
      <Block at={[0, 2.73, 0]} size={[3.7, 0.21, 2.97]} color="#623942" />
      <Block at={[-0.22, 0.88, 1.4]} size={[2.0, 1.52, 0.1]} color="#3a3042" />
      {[0.53, 0.93, 1.33].map((y) => (
        <Block key={y} at={[-0.22, y, 1.46]} size={[1.8, 0.12, 0.045]} color="#596e81" />
      ))}
      <Block at={[1.29, 0.82, 1.41]} size={[0.49, 1.44, 0.13]} color="#c59057" />
      {loftSign === 'shutdown' ? (
        <Sign at={[-0.20, 2.46, 1.51]} width={1.52 * reactionScale} texture={shutdown} lit={flash} />
      ) : (
        <Sign at={signPosition} width={signWidth} texture={ipo ?? sign}
          lit={launching && (flash || impactAge >= 27)} />
      )}
      <Block at={[0.57, 2.94, 0.13]} size={[0.94, 0.25, 0.82]} color="#594653" />
      {height < 14 && (
        <group position={[0.57 + height * 0.15, 3.09 + height, 0.14]} rotation={[0, 0, -0.17]}>
          <mesh position={[0, 0.45, 0]}>
            <capsuleGeometry args={[0.18, 0.61, 4, 12]} />
            <meshStandardMaterial color="#f0ddaa" />
          </mesh>
          <mesh position={[0, 0.93, 0]}>
            <coneGeometry args={[0.19, 0.38, 12]} />
            <meshStandardMaterial color="#f16f60" />
          </mesh>
          <Block at={[0, 0.22, 0]} size={[0.65, 0.16, 0.12]} color="#e56866" />
          <mesh position={[0, 0.57, 0.164]}>
            <cylinderGeometry args={[0.101, 0.101, 0.07, 16]} />
            <meshBasicMaterial color={ipo ? new Color(2.1, 1.6, 0.65) : '#638ba3'} />
          </mesh>
          {launching && (
            <>
              <mesh position={[0, -0.27, 0]} rotation={[0, 0, Math.PI]}>
                <coneGeometry args={[0.18, 0.65 + Math.sin(impactAge * 1.6) * 0.17, 12]} />
                <meshBasicMaterial color={new Color(3, 0.8, 0.16)} toneMapped={false} />
              </mesh>
              <mesh position={[0, -0.12, 0]} rotation={[0, 0, Math.PI]}>
                <coneGeometry args={[0.112, 0.37, 10]} />
                <meshBasicMaterial color={new Color(4, 2.6, 1.1)} toneMapped={false} />
              </mesh>
            </>
          )}
        </group>
      )}
    </group>
  );
}

function Lamp({x, z}: {x: number; z: number}) {
  return (
    <group position={[x, 0.13, z]}>
      <Block at={[0, 0.08, 0]} size={[0.34, 0.16, 0.29]} color="#374861" />
      <Block at={[0, 1.28, 0]} size={[0.095, 2.45, 0.095]} color="#374861" />
      <Block at={[0.17, 2.51, 0]} size={[0.43, 0.13, 0.14]} color="#374861" />
      <Block at={[0.29, 2.40, 0]} size={[0.25, 0.11, 0.22]} color="#fff0cb" />
    </group>
  );
}

function Boulevard({sunset}: {sunset: boolean}) {
  return (
    <>
      <Block at={[0, -0.28, -6.5]} size={[74, 0.38, 55]} color={sunset ? '#57537d' : '#617990'} />
      <Block at={[0, 0, -0.6]} size={[16.5, 0.26, 8.65]} color={sunset ? '#a39ab0' : '#b9c9cc'} />
      <Block at={[0, 0.025, 3.65]} size={[16.5, 0.22, 0.14]} color="#d2c8bc" />
      {[-7, -4.7, -2.35, 0, 2.35, 4.7, 7].map((x) => (
        <group key={x}>
          <Block at={[x, -0.08, 6]} size={[1.07, 0.015, 0.085]} color="#cbd2c8" />
          <Block at={[x, 0.13, 2.2]} size={[0.022, 0.012, 2.8]} color="#8c9cab" />
        </group>
      ))}
      {[-5.65, -1.88, 1.89, 5.66].map((x) => (
        <Block key={x} at={[x, -0.081, 7.65]} size={[0.51, 0.02, 1.61]} color="#aabdbf" />
      ))}
      {[-6.2, -2.12, 2.16, 6.38].map((x, index) => (
        <group key={x} position={[x, 0.13, index % 2 ? 0.32 : 1.45]}>
          <Block at={[0, 0.16, 0]} size={[0.79, 0.32, 0.66]} color="#586a7d" />
          <Block at={[0, 0.52, 0]} size={[0.12, 0.7, 0.11]} color="#825c55" />
          <mesh position={[0, 0.96, 0]} scale={[0.47, 0.64, 0.43]}>
            <icosahedronGeometry args={[1, 1]} />
            <meshStandardMaterial color={index % 2 ? '#579a74' : '#8db477'} roughness={1} />
          </mesh>
          <mesh position={[0.23, 0.85, 0.15]} scale={[0.29, 0.36, 0.29]}>
            <icosahedronGeometry args={[1, 0]} />
            <meshStandardMaterial color="#6d9b63" roughness={1} />
          </mesh>
        </group>
      ))}
      <Lamp x={-5.8} z={3.44} />
      <Lamp x={-1.72} z={3.53} />
      <Lamp x={2.34} z={3.4} />
      <Lamp x={6.45} z={3.49} />
      {[-11.3, -8.5, -5.7, -2.9, 0.6, 3.4, 6.9, 9.6, 12.2].map((x, index) => {
        const height = 2.7 + ((index * 7) % 5) * 0.99;
        return (
          <group key={x}>
            <Block at={[x, height / 2, -6.6 - index % 3]} size={[2.45, height, 2.7]} color={sunset ? '#7e7094' : '#789bb6'} />
            <Block at={[x, height + 0.14, -6.6 - index % 3]} size={[1.53, 0.29, 1.6]} color={sunset ? '#987da2' : '#9db9ca'} />
          </group>
        );
      })}
    </>
  );
}

function shadowTexture() {
  return paint(64, 64, (ctx) => {
    const radial = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
    radial.addColorStop(0, 'rgba(29,30,69,0.65)');
    radial.addColorStop(1, 'rgba(29,30,69,0)');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, 64, 64);
  });
}

const COMPLEXIONS = {loyal: '#dca179', hopper: '#996347', startup: '#efbe91'};
const HAIR = {loyal: '#45313e', hopper: '#24202c', startup: '#703c33'};
const SIDES = [-1, 1];

function Orb({at, size, color}: {at: Vec3; size: Vec3; color: string}) {
  return (
    <mesh position={at} scale={size}>
      <sphereGeometry args={[1, 16, 10]} />
      <meshStandardMaterial color={color} roughness={0.76} />
    </mesh>
  );
}

function Shades({dark}: {dark: boolean}) {
  const frame = dark ? '#141e2e' : '#2c2a36';
  return (
    <group position={[0, -0.004, 0.264]}>
      <Block at={[0, 0.012, 0.009]} size={[0.085, 0.028, 0.035]} color={frame} />
      {SIDES.map((side) => (
        <group key={side} position={[side * 0.122, 0, 0]} rotation={[0, side * 0.17, 0]}>
          {dark ? (
            <>
              <Block at={[0, 0, 0.007]} size={[0.198, 0.11, 0.03]} color={frame} />
              <Block at={[0.032, 0.027, 0.024]} size={[0.079, 0.012, 0.009]} color="#7592a9" />
            </>
          ) : SIDES.map((edge) => (
            <group key={edge}>
              <Block at={[0, edge * 0.054, 0]} size={[0.19, 0.019, 0.026]} color={frame} />
              <Block at={[edge * 0.088, 0, 0]} size={[0.017, 0.10, 0.026]} color={frame} />
            </group>
          ))}
        </group>
      ))}
    </group>
  );
}

function Crown({tilt}: {tilt: number}) {
  const gold = '#ffbf40';
  return (
    <group position={[0, 0.315, -0.025]} rotation={[0.09, 0, -0.12 + tilt]}>
      <mesh>
        <cylinderGeometry args={[0.248, 0.222, 0.13, 12]} />
        <meshStandardMaterial color={gold} emissive="#a74d12" emissiveIntensity={0.48} metalness={0.42} roughness={0.25} />
      </mesh>
      {Array.from({length: 6}, (_, i) => {
        const angle = i * Math.PI / 3;
        return (
          <group key={i} position={[Math.sin(angle) * 0.203, 0.108, Math.cos(angle) * 0.203]}>
            <mesh rotation={[0, angle, 0]}>
              <coneGeometry args={[0.13, i % 2 ? 0.19 : 0.25, 4]} />
              <meshStandardMaterial color="#ffd966" emissive="#c5782a" emissiveIntensity={0.49} metalness={0.35} roughness={0.28} />
            </mesh>
            <Orb at={[0, 0.105, 0]} size={[0.034, 0.034, 0.034]} color="#fff4ba" />
          </group>
        );
      })}
      <mesh position={[0, 0.023, 0.24]} rotation={[0, 0, Math.PI / 4]}>
        <boxGeometry args={[0.074, 0.074, 0.029]} />
        <meshBasicMaterial color="#ff676b" />
      </mesh>
    </group>
  );
}

function Face({engineer, skin, frame, crownTilt}: {
  engineer: EngineerFrameState; skin: string; frame: number; crownTilt: number;
}) {
  const {archetype, visualState} = engineer;
  const aged = visualState === 'aged';
  const broke = visualState === 'broke';
  const unicorn = visualState === 'unicorn';
  const startup = archetype === 'startup';
  const darkGlasses = archetype === 'hopper' || unicorn;
  const hair = aged ? '#b8bcc4' : HAIR[archetype];
  const blink = eyeBlink(engineer.id, frame / 30);
  return (
    <>
      <Orb at={[0, 0, 0]} size={[0.301, 0.318, 0.263]} color={skin} />
      {SIDES.map((side) => <Orb key={side} at={[side * 0.284, -0.035, 0]} size={[0.053, 0.073, 0.053]} color={skin} />)}
      <mesh position={[0, 0.1, -0.026]} scale={[1.035, 0.75, 0.94]}>
        <sphereGeometry args={[0.308, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.65]} />
        <meshStandardMaterial color={hair} roughness={0.91} />
      </mesh>
      {startup && !unicorn ? [-2, -1, 0, 1, 2].map((spike) => (
        <mesh key={spike} position={[spike * 0.089, 0.313 - Math.abs(spike) * 0.023, spike % 2 ? 0.033 : -0.036]}
          rotation={[spike % 2 ? 0.35 : -0.23, 0, -spike * 0.32 - 0.17]}>
          <coneGeometry args={[0.087, 0.20 + (spike + 2) * 0.017, 5]} />
          <meshStandardMaterial color={hair} roughness={0.89} />
        </mesh>
      )) : !unicorn && (
        <mesh position={[-0.077, 0.224, 0.163]} scale={[0.21, 0.066, 0.089]} rotation={[0.14, -0.11, 0.22]}>
          <sphereGeometry args={[1, 16, 10]} />
          <meshStandardMaterial color={hair} />
        </mesh>
      )}
      <Orb at={[0.008, -0.067, 0.264]} size={[0.047, 0.048, 0.048]} color={skin} />
      {SIDES.map((side) => {
        const eyeHeight = (aged ? 0.027 : startup ? 0.064 : 0.052) * blink;
        const irisY = broke ? side * 0.020 + Math.sin(frame / 5) * 0.008 : -0.002;
        return (
          <group key={side} position={[side * 0.112, -0.014, 0.24]}>
            <Orb at={[0, 0, 0.009]} size={[0.061, eyeHeight, 0.025]} color="#fff1d9" />
            <Orb at={[broke ? side * 0.026 : 0.008, irisY * blink, 0.031]}
              size={[0.024, Math.min(eyeHeight, 0.032), 0.012]} color="#251b2c" />
            <mesh position={[0, aged ? 0.042 : 0.09, 0.007]} rotation={[0, 0, side * (broke ? -0.38 : aged ? 0.17 : -0.14)]}>
              <boxGeometry args={[0.10, 0.026, 0.025]} />
              <meshStandardMaterial color={hair} />
            </mesh>
          </group>
        );
      })}
      {(darkGlasses || archetype === 'loyal') && <Shades dark={darkGlasses} />}
      {startup && !broke ? (
        <>
          <Orb at={[0, -0.151, 0.221]} size={[0.103, 0.057, 0.030]} color="#5d283d" />
          <Orb at={[0, -0.129, 0.244]} size={[0.078, 0.017, 0.013]} color="#fff4dd" />
        </>
      ) : (
        <mesh position={[aged || broke ? 0 : 0.045, aged || broke ? -0.204 : -0.125, 0.215]}
          scale={[1, 0.46, 1]} rotation={[0, 0, aged || broke ? 0.39 : Math.PI + 0.6]}>
          <torusGeometry args={[0.073, 0.013, 8, 20, Math.PI * 0.78]} />
          <meshBasicMaterial color="#4d2839" />
        </mesh>
      )}
      {unicorn && <Crown tilt={crownTilt} />}
    </>
  );
}

function HandProp({prop, label}: {prop: EngineerFrameState['prop']; label?: string}) {
  const isMug = prop === 'mug';
  const isPaper = prop === 'equity_paper';
  const isBag = prop === 'bonus_bag';
  const mark = useMemo(() => {
    if (isMug) return plaque(label ?? 'COFFEE', '#253655', '#fff1db');
    if (isPaper) return plaque('EQUITY!', '#542b1b', '#ffd776');
    if (isBag && label) return plaque(label, '#e4ffb4', '#163d37');
    return null;
  }, [isBag, isMug, isPaper, label]);
  if (!mark) return null;
  if (isMug) {
    return (
      <group position={[0.019, 0.022, 0.065]}>
        <mesh>
          <cylinderGeometry args={[0.104, 0.098, 0.178, 16]} />
          <meshStandardMaterial color="#fff1db" roughness={0.31} />
        </mesh>
        <mesh position={[0, 0.09, 0]}>
          <cylinderGeometry args={[0.087, 0.087, 0.005, 16]} />
          <meshStandardMaterial color="#635041" />
        </mesh>
        <mesh position={[0.111, 0, 0]}>
          <torusGeometry args={[0.052, 0.016, 8, 14]} />
          <meshStandardMaterial color="#fff1db" />
        </mesh>
        <Sign at={[0, 0, 0.105]} width={0.189} texture={mark} />
      </group>
    );
  }
  if (isBag) {
    return (
      <group position={[0.016, -0.166, 0.033]}>
        <mesh position={[0, 0.138, 0]}>
          <torusGeometry args={[0.074, 0.018, 8, 16]} />
          <meshStandardMaterial color="#153832" />
        </mesh>
        <Block at={[0, 0, 0]} size={[0.417, 0.245, 0.149]} color="#248954" />
        <Block at={[0, 0.08, 0.088]} size={[0.40, 0.033, 0.023]} color="#66e5a0" />
        <Sign at={[0, -0.026, 0.08]} width={0.36} texture={mark} />
      </group>
    );
  }
  return (
    <group position={[-0.124, 0.106, 0.081]} rotation={[0, -0.07, 0.14]}>
      <Block at={[0, 0, 0]} size={[0.376, 0.27, 0.022]} color="#ffdc68" glow="#c78323" />
      <Sign at={[0, 0.016, 0.015]} width={0.355} texture={mark} />
      {[-0.047, -0.073].map((y) => (
        <Block key={y} at={[0, y, 0.015]} size={[0.22, 0.008, 0.005]} color="#a46924" />
      ))}
    </group>
  );
}

function MovingBox({age}: {age: number}) {
  const label = useMemo(() => plaque('DESK STUFF', '#3c291f', '#ddb182'), []);
  if (age < -7) return null;
  const fall = Math.min(1, (age + 7) / 7);
  const settle = Math.max(0, 1 - age / 12);
  const squash = age < 0 ? 1 + 0.1 * fall : 1 - 0.19 * Math.cos(age * 0.56) * settle ** 2;
  const height = 0.73 * (1 - fall ** 2);
  return (
    <group position={[0.52, height, 0.055]} rotation={[0, -0.19, 0]}>
      <group scale={volumeScale(squash)}>
        <group position={[0, 0.16, 0]}>
          <Block at={[0, 0, 0]} size={[0.51, 0.32, 0.40]} color="#aa704b" />
          <Block at={[0, 0.164, 0]} size={[0.53, 0.027, 0.42]} color="#c58d5d" />
          <Block at={[0, 0.182, 0]} size={[0.084, 0.008, 0.42]} color="#edc58e" />
          <Sign at={[0, -0.036, 0.203]} width={0.40} texture={label} />
          <Block at={[0, 0.077, 0.202]} size={[0.15, 0.044, 0.009]} color="#58372a" />
        </group>
      </group>
      {age >= 0 && age < 19 && Array.from({length: 9}, (_, i) => {
        const angle = i * Math.PI * 2 / 9;
        const t = age / 19;
        const radius = 0.19 + (0.31 + (i % 3) * 0.11) * (1 - (1 - t) ** 2);
        const size = 0.045 + t * 0.12 + (i % 3) * 0.012;
        return (
          <mesh key={i} position={[Math.cos(angle) * radius, 0.04 + 0.15 * t, Math.sin(angle) * radius]}
            scale={[size, size * 0.57, size]} rotation={[0, angle, t]}>
            <icosahedronGeometry args={[1, 0]} />
            <meshStandardMaterial color="#e5c9b3" transparent opacity={0.72 * (1 - t) ** 1.5} depthWrite={false} />
          </mesh>
        );
      })}
    </group>
  );
}

function CashBurst({age}: {age: number}) {
  const burst = 1 - (1 - Math.min(1, age / 19)) ** 3;
  return (
    <group position={[0, 1.24, 0]}>
      {Array.from({length: 9}, (_, i) => {
        const angle = age * 0.075 + i * Math.PI * 2 / 9;
        const radius = 0.14 + 0.78 * burst + 0.17 * Math.sin(age / 16 + i);
        const y = 0.22 + 0.61 * Math.sin(age / 17 + i * 1.74);
        return (
          <group key={i} position={[radius * Math.cos(angle), y * burst, radius * Math.sin(angle) * 0.65]}
            scale={0.3 + 0.7 * burst}
            rotation={[0.3 + Math.sin(angle) * 0.55, angle + 0.4, angle * 0.52]}>
            <Block at={[0, 0, 0]} size={[0.244, 0.13, 0.016]} color="#48ce76" />
            <Block at={[0, 0, 0.012]} size={[0.17, 0.084, 0.006]} color="#b4f397" />
            <Orb at={[0, 0, 0.018]} size={[0.027, 0.037, 0.008]} color="#24814e" />
          </group>
        );
      })}
      {Array.from({length: 7}, (_, i) => {
        const angle = i * 2.4 - age / 36;
        const twinkle = (0.052 + 0.042 * Math.sin(i * 5 + age * 0.22)) * burst;
        return (
          <mesh key={i} position={[1.05 * Math.cos(angle), 0.36 + 0.85 * Math.sin(angle), 0.4 * Math.sin(i)]}
            scale={[twinkle, twinkle * 1.65, twinkle]} rotation={[0, 0, angle]}>
            <octahedronGeometry args={[1]} />
            <meshBasicMaterial color={new Color(2.9, 1.67, 0.34)} toneMapped={false} />
          </mesh>
        );
      })}
    </group>
  );
}

function Engineer({engineer, frame, impactAge, shadow}: {
  engineer: EngineerFrameState; frame: number; impactAge: number; shadow: CanvasTexture;
}) {
  const {archetype, callout, reaction, facing, position, stride, visualState, prop} = engineer;
  const loyal = archetype === 'loyal';
  const hopper = archetype === 'hopper';
  const broke = visualState === 'broke';
  const aged = visualState === 'aged';
  const winning = visualState === 'unicorn';
  const skin = COMPLEXIONS[archetype];
  const color = broke ? '#9a716f' : engineer.color;
  const walk = stride === 0 ? 0 : Math.sin(stride);
  const jump = Math.max(0, reaction);
  const slump = Math.max(0, -reaction);
  const breath = idleBreath(frame / 30);
  const headBreath = idleBreath((frame - 2) / 30);
  const propBreath = idleBreath((frame - 3) / 30);
  const gesture = (delay: number) => {
    const age = engineer.gestureAge - delay;
    return age <= 0 || age >= 27 ? 0 : (1 - Math.max(0, 1 - age / 5) ** 2) * Math.min(1, (27 - age) / 15);
  };
  const badgeColor = broke ? '#ff8b79' : hopper ? '#aefb9f' : '#cbe0ff';
  const badgeText = callout?.text;
  const badge = useMemo(() => badgeText ? plaque(badgeText, badgeColor) : null, [badgeText, badgeColor]);
  const badgeWidth = badgeText?.includes('BONUS') ? 1.48 : broke ? 0.95 : 1.04;
  const badgeReveal = callout ? motionPop(callout.age) : 0;
  const badgeExit = callout ? motionExit(callout.framesLeft) : 0;
  const badgeScale = badgeWidth * motionScale(badgeReveal, 0.7) * (0.9 + 0.1 * badgeExit);
  const badgeOffset = broke ? 0.29 : aged ? 0.25 : badgeText?.endsWith('K!') ? -0.37 : 0.09;
  return (
    <>
      <mesh position={[position[0] + 0.12, position[1] + 0.005, position[2] - 0.12]}
        rotation={[-Math.PI / 2, 0, -0.35]} scale={[1.37 + 0.46 * jump, 0.87 + 0.36 * jump, 1]}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial map={shadow} transparent depthWrite={false} opacity={1 - jump * 0.45} />
      </mesh>
      <group position={position} rotation={[0, facing, 0]}>
        {prop === 'worthless_box' && <MovingBox age={engineer.boxAge} />}
        {prop === 'cash_burst' && <CashBurst age={impactAge} />}
        <group position={[0, Math.abs(walk) * 0.042 + jump * 0.43, 0]}
          scale={volumeScale(engineer.squashY * (1 + breath * 0.015))}>
          {SIDES.map((side) => (
            <group key={side} position={[side * 0.127, 0.456, 0]} rotation={[side * walk * 0.58, 0, 0]}>
              <Block at={[0, -0.16, 0]} size={[0.174, 0.34, 0.19]} color={hopper ? '#34464b' : '#334057'} />
              <Block at={[0, -0.386, 0.053]} size={[0.19, 0.14, 0.29]} color={hopper ? '#232c39' : '#282637'} />
              <Block at={[0, -0.443, 0.053]} size={[0.20, 0.04, 0.30]} color={hopper ? '#e5f4e3' : '#dccabd'} />
            </group>
          ))}
          <group position={[0, 0.44 - slump * 0.055, 0]} rotation={[slump * 0.41, 0, broke ? Math.sin(frame / 11) * 0.058 : breath * 0.013]}>
            <mesh position={[0, 0.239, 0]} scale={[hopper ? 1.12 : 1, 1, 0.74]}>
              <capsuleGeometry args={[0.25, 0.32, 5, 14]} />
              <meshStandardMaterial color={color} />
            </mesh>
            {loyal ? (
              <>
                {SIDES.map((side) => (
                  <group key={side}>
                    <mesh position={[side * 0.087, 0.51, 0.126]} rotation={[0.47, 0, side * 0.89]}>
                      <boxGeometry args={[0.133, 0.088, 0.035]} />
                      <meshStandardMaterial color="#b0cdff" />
                    </mesh>
                    <mesh position={[side * 0.057, 0.405, 0.18]} rotation={[0, 0, -side * 0.34]}>
                      <boxGeometry args={[0.021, 0.22, 0.021]} />
                      <meshStandardMaterial color="#fff7df" />
                    </mesh>
                  </group>
                ))}
                <Block at={[0, 0.257, 0.197]} size={[0.106, 0.128, 0.024]} color="#fff7df" />
                <Block at={[0, 0.284, 0.212]} size={[0.061, 0.039, 0.008]} color="#5b8cff" />
                <Block at={[0, 0.227, 0.212]} size={[0.064, 0.013, 0.008]} color="#344775" />
              </>
            ) : (
              <>
                <mesh position={[0, 0.506, -0.025]} rotation={[1.28, 0, 0]}>
                  <torusGeometry args={[0.15, 0.066, 8, 20]} />
                  <meshStandardMaterial color={broke ? '#75575e' : hopper ? '#269b73' : '#df644f'} />
                </mesh>
                {hopper ? (
                  <Block at={[0, 0.275, 0.19]} size={[0.024, 0.37, 0.024]} color="#28715b" />
                ) : (
                  <>
                    {SIDES.map((side) => (
                      <Block key={side} at={[side * 0.071, 0.394, 0.182]} size={[0.019, 0.139, 0.021]}
                        color={broke ? '#51414c' : '#fff1cc'} />
                    ))}
                    <Block at={[0, 0.122, 0.166]} size={[0.238, 0.103, 0.03]} color={broke ? '#785962' : '#e16b58'} />
                    {broke && (
                      <group position={[-0.151, 0.205, 0.165]} rotation={[0, -0.35, -0.51]}>
                        <Block at={[0, 0, 0]} size={[0.087, 0.079, 0.027]} color="#634753" />
                        <Block at={[0.009, 0.018, 0.016]} size={[0.052, 0.009, 0.01]} color="#c29689" />
                      </group>
                    )}
                  </>
                )}
              </>
            )}
            {SIDES.map((side) => {
              const holding = side === 1 && (prop === 'mug' || prop === 'equity_paper' || prop === 'bonus_bag');
              const forward = holding && prop !== 'bonus_bag';
              const lift = holding ? gesture(0) * (hopper ? 1.52 : loyal ? 0.56 : 0.9) : 0;
              const shoulderX = (forward ? -1.02 - breath * 0.08 : -side * walk * 0.47 - jump * 0.39) - lift;
              const shoulderZ = side * (winning ? 2.5 + Math.sin(impactAge / 8) * 0.18 : forward ? 0.06 : 0.30);
              return (
                <group key={side} position={[side * 0.235, 0.39, 0]} rotation={[shoulderX, 0, shoulderZ]}>
                  <mesh position={[0, -0.123, 0]}>
                    <capsuleGeometry args={[0.085, 0.17, 4, 10]} />
                    <meshStandardMaterial color={color} />
                  </mesh>
                  <Orb at={[0, -0.30, 0.002]} size={[0.076, 0.08, 0.073]} color={skin} />
                  {holding && (
                    <group position={[0, -0.294, 0.044]} rotation={[-shoulderX - slump * 0.41 + propBreath * 0.045 + (gesture(3) - gesture(0)) * 0.40, 0, -shoulderZ]}>
                      <HandProp prop={prop} label={engineer.propLabel} />
                    </group>
                  )}
                </group>
              );
            })}
            <group position={[0, 0.818 + headBreath * 0.012 + (engineer.delayedJump - jump) * 0.065, 0.015]}
              rotation={[slump * 0.13 - engineer.delayedJump * 0.18 + (hopper ? gesture(2) * 0.21 : 0),
                Math.sin((frame - 2) / 25) * 0.041,
                broke ? Math.sin((frame - 2) / 10) * 0.132 + 0.15 : aged ? -0.12 : headBreath * 0.021]}>
              <Face engineer={engineer} skin={skin} frame={frame}
                crownTilt={propBreath * 0.036 + (engineer.delayedJump - jump) * 0.42} />
            </group>
          </group>
        </group>
      </group>
      {badge && badgeReveal > 0 && badgeExit > 0 && (
        <sprite position={[
          position[0] + badgeOffset,
          position[1] + (broke ? 1.73 : aged ? 1.74 : 1.86) + jump * 0.43 + breath * 0.02
            - 0.17 * (1 - badgeReveal) - 0.10 * (1 - badgeExit),
          position[2] + 0.30,
        ]} scale={[badgeScale, badgeScale / 4, 1]}>
          <spriteMaterial map={badge} transparent depthWrite={false}
            opacity={Math.min(1, badgeReveal) * badgeExit} toneMapped={false} />
        </sprite>
      )}
    </>
  );
}

export const CareerWorld3D: React.FC<{state: CareerFrameState}> = ({state}) => {
  const sky = useMemo(() => backdrop(state.sunset), [state.sunset]);
  const shadow = useMemo(shadowTexture, []);
  return (
    <>
      <CameraRig spec={state.camera} />
      <primitive attach="background" object={sky} />
      <hemisphereLight args={state.sunset ? ['#ffe0c0', '#716bd7', 1.55] : ['#d9f2ff', '#647fbe', 1.66]} />
      <directionalLight color={state.sunset ? '#ffb46e' : '#fff3da'} intensity={state.sunset ? 2.25 : 1.92}
        position={state.sunset ? [-6, 5, 3] : [-5, 10, 6]} />
      <directionalLight color={state.sunset ? '#9593ff' : '#8cbfff'} intensity={0.58} position={[4, 4, -5]} />
      <Boulevard sunset={state.sunset} />
      <Clouds frame={state.frame} sunset={state.sunset} />
      <Tower x={-4.2} frame={state.frame} />
      <Tower x={0} frame={state.frame} emerald />
      <Loft state={state} />
      {state.engineers.map((engineer) => (
        <Engineer key={engineer.id} engineer={engineer} frame={state.frame} impactAge={state.impactAge} shadow={shadow} />
      ))}
    </>
  );
};
