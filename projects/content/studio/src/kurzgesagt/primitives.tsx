import {createContext, useContext, useId, useMemo, type ReactNode} from "react";
import {spring, useVideoConfig} from "remotion";
import type {Palette} from "./palettes";
import type {CameraParams} from "./timeline";

const sans = "Lato, Arial, sans-serif";
const mono = "Noto Mono, monospace";
const overscan = createContext(0);
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const ease = (value: number) => clamp(value) ** 2 * (3 - 2 * clamp(value));

function noise(seed: number) {
  const value = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return value - Math.floor(value);
}

function usePaintId(idPrefix: string, name: string) {
  return `${idPrefix}-${name}-${useId().replace(/[^\w-]/g, "")}`;
}

function easedTravel(seconds: number, duration: number) {
  const t = Math.max(0, Math.min(seconds, duration));
  const ramp = Math.min(0.15, duration / 2);
  if (!ramp) return 0;
  const integral = (x: number) => ramp * (x ** 3 - x ** 4 / 2);
  if (t <= ramp) return integral(t / ramp);
  if (t >= duration - ramp) return duration - ramp - integral((duration - t) / ramp);
  return t - ramp / 2;
}

export function CameraRig({
  frame, fps, durationInFrames, margin = 32, children, ...camera
}: CameraParams & {frame: number; fps: number; durationInFrames: number; margin?: number; children: ReactNode}) {
  if (camera.mode === "hold") {
    return <overscan.Provider value={margin}><g>{children}</g></overscan.Provider>;
  }
  const {dir: [x, y], speedPxS = 66.9, panStart = 0, panEnd = durationInFrames} = camera;
  const start = Math.max(0, panStart);
  const duration = Math.max(0, Math.min(durationInFrames, panEnd) - start) / fps;
  const speed = Math.hypot(x, y) ? speedPxS / Math.hypot(x, y) : 0;
  const halfTravel = easedTravel(duration, duration) / 2;
  const offset = (easedTravel((frame - start) / fps, duration) - halfTravel) * speed;
  return <overscan.Provider value={margin + Math.ceil(Math.abs(halfTravel * speed) * Math.max(Math.abs(x), Math.abs(y)))}>
    <g transform={`translate(${x * offset} ${y * offset})`}>{children}</g>
  </overscan.Provider>;
}

export function FacetedBackdrop({
  idPrefix, palette, seed = 1, cellWidth = 110, cellHeight = 85, contrast = .58,
}: {idPrefix: string; palette: Palette; seed?: number; cellWidth?: number; cellHeight?: number; contrast?: number}) {
  const {width, height} = useVideoConfig();
  const margin = useContext(overscan);
  const id = usePaintId(idPrefix, "facets");
  const mesh = useMemo(() => {
    const dx = Math.max(24, cellWidth), dy = Math.max(24, cellHeight);
    const cols = Math.ceil((width + 2 * margin) / dx) + 2;
    const rows = Math.ceil((height + 2 * margin) / dy) + 2;
    const vertex = (row: number, col: number) => {
      const n = seed + row * 137 + col * 29;
      return `${col * dx - margin - dx + dx * .65 * noise(n)},${row * dy - margin - dy + dy * .65 * noise(n + 23)}`;
    };
    return Array.from({length: rows * cols}, (_, i) => {
      const row = Math.floor(i / cols), col = i % cols;
      const a = vertex(row, col), b = vertex(row, col + 1);
      const c = vertex(row + 1, col), d = vertex(row + 1, col + 1);
      const colors = [palette.bgDeep, palette.bgMid, palette.bgGlow, palette.surface, palette.surfaceAlt];
      const n = seed + i * 7;
      return <g key={i}>
        <polygon points={`${a} ${b} ${c}`} fill={colors[Math.floor(noise(n + 1) * colors.length)]} opacity={contrast * (.18 + .52 * noise(n + 2))}/>
        <polygon points={`${c} ${b} ${d}`} fill={colors[Math.floor(noise(n + 3) * colors.length)]} opacity={contrast * (.16 + .54 * noise(n + 4))}/>
        {i % 7 === 0 && <path d={`M${b}L${c}`} stroke={palette.muted} strokeWidth={3} opacity=".2"/>}
      </g>;
    });
  }, [cellHeight, cellWidth, contrast, height, margin, palette, seed, width]);
  return <g>
    <defs>
      <linearGradient id={id} x2=".82" y2="1">
        <stop stopColor={palette.bgGlow} stopOpacity=".84"/>
        <stop offset=".34" stopColor={palette.bgMid} stopOpacity=".26"/>
        <stop offset=".67" stopColor={palette.bgDeep} stopOpacity=".15"/>
        <stop offset="1" stopColor={palette.nearBlack} stopOpacity=".95"/>
      </linearGradient>
    </defs>
    <rect x={-margin} y={-margin} width={width + 2 * margin} height={height + 2 * margin} fill={palette.bgDeep}/>
    {mesh}
    <rect x={-margin} y={-margin} width={width + 2 * margin} height={height + 2 * margin} fill={`url(#${id})`}/>
  </g>;
}

export function StarField({palette, seed = 1, count = 145, seconds = 0}: {
  palette: Palette; seed?: number; count?: number; seconds?: number;
}) {
  const {width, height} = useVideoConfig();
  const margin = useContext(overscan);
  return <g>{Array.from({length: count}, (_, i) => {
    const n = seed + i * 7;
    const x = noise(n) * (width + 2 * margin) - margin;
    const y = noise(n + 1) * (height + 2 * margin) - margin;
    const r = 1 + noise(n + 2) * 3;
    const opacity = .5 + .24 * Math.sin(seconds * (1 + noise(n + 3)) + i * 27);
    return i % 11 === 0
      ? <path key={i} transform={`translate(${x} ${y})`} d="M-8 0Q0-1 0-10Q1-1 8 0Q1 1 0 10Q-1 1-8 0" fill={i % 2 ? palette.primary : palette.warm} opacity={opacity + .2}/>
      : <circle key={i} cx={x} cy={y} r={r} fill={palette.ink} opacity={opacity}/>;
  })}</g>;
}

export function GlowOrb({idPrefix, x, y, radius, palette, strength = .72}: {
  idPrefix: string; x: number; y: number; radius: number; palette: Palette; strength?: number;
}) {
  const halo = usePaintId(idPrefix, "halo");
  const enamel = usePaintId(idPrefix, "orb");
  return <g transform={`translate(${x} ${y})`}>
    <defs>
      <radialGradient id={halo}>
        <stop offset=".35" stopColor={palette.primary} stopOpacity={strength}/>
        <stop offset=".7" stopColor={palette.bgGlow} stopOpacity={strength * .6}/>
        <stop offset="1" stopColor={palette.bgGlow} stopOpacity="0"/>
      </radialGradient>
      <radialGradient id={enamel} cx=".32" cy=".29" r=".78">
        <stop stopColor={palette.ink}/>
        <stop offset=".28" stopColor={palette.primary}/>
        <stop offset=".72" stopColor={palette.surface}/>
        <stop offset="1" stopColor={palette.bgDeep}/>
      </radialGradient>
    </defs>
    <circle r={radius * 1.65} fill={`url(#${halo})`}/>
    <circle r={radius} fill={`url(#${enamel})`} stroke={palette.primary} strokeWidth={2}/>
  </g>;
}

export function OrbitalRings({x, y, radius, color, count = 4, tilt = -18, seconds = 0}: {
  x: number; y: number; radius: number; color: string; count?: number; tilt?: number; seconds?: number;
}) {
  return <g transform={`translate(${x} ${y}) rotate(${tilt})`} fill={color}>
    {Array.from({length: count}, (_, i) => {
      const rx = radius + i * 28, ry = rx * .36;
      const phase = i * 2.4 + seconds * (.42 - i * .035);
      return <g key={i}>
        <ellipse rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={i === 0 ? 3 : 1.5} opacity={.48}/>
        <circle cx={rx * Math.cos(phase)} cy={ry * Math.sin(phase)} r={i === 0 ? 6 : 4}/>
      </g>;
    })}
  </g>;
}

export function HudCard({x, y, width = 360, eyebrow, headline, subtitle, palette, frame, fps, from = 0}: {
  x: number; y: number; width?: number; eyebrow: string; headline: string; subtitle?: string;
  palette: Palette; frame: number; fps: number; from?: number;
}) {
  const elapsed = frame - from;
  const pop = spring({frame: elapsed, fps, config: {mass: .55, damping: 12, stiffness: 190}});
  if (elapsed < 0) return null;
  const height = subtitle ? 132 : 104;
  return <g transform={`translate(${x} ${y + (1 - pop) * 18}) scale(${.92 + .08 * pop})`} opacity={clamp(pop)}>
    <rect width={width} height={height} rx={20} fill={palette.nearBlack} fillOpacity=".87" stroke={palette.primary} strokeOpacity=".64" strokeWidth={2}/>
    <path d="M20 0h62" stroke={palette.primary} strokeWidth={4}/>
    <text x={22} y={30} fontFamily={mono} fontSize={15} letterSpacing={2} fill={palette.primary}>{eyebrow}</text>
    <text x={20} y={80} fontFamily={sans} fontSize={43} fontWeight={900} fill={palette.ink}>{headline}</text>
    {subtitle && <text x={22} y={109} fontFamily={sans} fontSize={19} fill={palette.ink} opacity=".8">{subtitle}</text>}
  </g>;
}

export function ScaleBadge({x, y, label = "NOT TO SCALE", palette}: {
  x: number; y: number; label?: string; palette: Palette;
}) {
  return <g transform={`translate(${x} ${y})`}>
    <rect width={label.length * 11 + 30} height={34} rx={17} fill={palette.nearBlack} stroke={palette.primary} strokeOpacity=".6"/>
    <text x={15} y={23} fontFamily={mono} fontSize={15} letterSpacing={1.3} fill={palette.ink}>{label}</text>
  </g>;
}

export function TitleLockup({x, y, title, eyebrow, subtitle, palette}: {
  x: number; y: number; title: string; eyebrow?: string; subtitle?: string; palette: Palette;
}) {
  return <g transform={`translate(${x} ${y})`} fontFamily={sans} fill={palette.ink}>
    {eyebrow && <text y={-78} fontFamily={mono} fontSize={22} letterSpacing={4} fill={palette.primary}>{eyebrow}</text>}
    <text fontSize={76} fontWeight={900}>{title}</text>
    <path d="M0 22h90" stroke={palette.accent} strokeWidth={5}/>
    {subtitle && <text y={66} fontSize={28}>{subtitle}</text>}
  </g>;
}

export function BeatReveal({frame, fps, from, durationSeconds = .35, extent = 22, children}: {
  frame: number; fps: number; from: number; durationSeconds?: number; extent?: number; children: ReactNode;
}) {
  if (frame < from) return null;
  const t = clamp((frame - from) / Math.max(1, fps * durationSeconds));
  const amount = t < .32 ? .86 * ease(t / .32) : .86 + .14 * ease((t - .32) / .68);
  return <g opacity={amount} transform={`translate(0 ${extent * (1 - amount)})`}>{children}</g>;
}

export function ProgressLegend({frame, durationInFrames, chapters, palette, x = 70, y = 24, width = 1780}: {
  frame: number; durationInFrames: number; chapters: readonly {from: number; label: string}[];
  palette: Palette; x?: number; y?: number; width?: number;
}) {
  const progress = clamp((frame + 1) / durationInFrames);
  return <g transform={`translate(${x} ${y})`}>
    <rect width={width} height={5} rx={2.5} fill={palette.muted} opacity=".5"/>
    <rect width={width * progress} height={5} rx={2.5} fill={palette.primary}/>
    {chapters.map(({from, label}, i) => {
      const start = width * from / durationInFrames;
      const end = width * (chapters[i + 1]?.from ?? durationInFrames) / durationInFrames;
      const limit = Math.max(0, Math.floor((end - start - 8) / 8.5));
      const text = label.length > limit ? `${label.slice(0, Math.max(0, limit - 1))}…` : label;
      return <g key={from} transform={`translate(${start} 0)`}>
        <rect width={2} height={11} fill={palette.ink}/>
        {limit > 1 && <text y={31} fontFamily={mono} fontSize={14} fill={palette.ink} opacity={frame >= from ? 1 : .65}>{text}</text>}
      </g>;
    })}
  </g>;
}
