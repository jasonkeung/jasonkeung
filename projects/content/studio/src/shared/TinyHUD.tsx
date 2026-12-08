import type {CSSProperties} from 'react';
import {Easing, interpolate, spring} from 'remotion';
import type {CaptionTone} from '../types';

const CREAM = '#fffaf0';
const AMBER = '#f5b042';
const INK = '#1a120d';
const FONT = "'Lato', 'DejaVu Sans', system-ui, sans-serif";

const toneColors: Record<CaptionTone, string> = {
  default: CREAM,
  moss: '#6ee7a8',
  peach: '#ff8a75',
  blue: '#8fb3ff',
  profit: '#52e58c',
  loss: '#ff5c5c',
};

const glass: CSSProperties = {
  boxSizing: 'border-box',
  background: 'linear-gradient(160deg, rgba(28,20,15,0.94), rgba(12,9,7,0.94))',
  border: '1px solid rgba(255,250,240,0.18)',
  boxShadow: '0 12px 34px rgba(0,0,0,0.46)',
  backdropFilter: 'blur(14px)',
  color: CREAM,
  fontFamily: FONT,
  fontVariantNumeric: 'tabular-nums',
  pointerEvents: 'none',
};

type BeatStyle = {style?: CSSProperties; opacity?: number};
type Entrance = BeatStyle & {
  /** Frame-derived entrance progress, from 0 to 1. */
  progress?: number;
};

const enter = (progress: number) => interpolate(progress, [0, 1], [0, 1], {
  extrapolateLeft: 'clamp',
  extrapolateRight: 'clamp',
  easing: Easing.out(Easing.cubic),
});

export type DayOrYearPillProps = BeatStyle & {
  unit: 'day' | 'year';
  value: number;
  total?: number;
};

export function DayOrYearPill({unit, value, total, opacity = 1, style}: DayOrYearPillProps) {
  return (
    <div style={{
      ...glass, position: 'absolute', top: 120, left: 40, opacity,
      display: 'flex', alignItems: 'center', gap: 8, padding: '10px 18px',
      borderRadius: 999, fontSize: 28, fontWeight: 900, lineHeight: 1.1,
      textTransform: 'uppercase', whiteSpace: 'nowrap', ...style,
    }}>
      <span>{unit} {value}</span>
      {total !== undefined && <span style={{color: '#c4b8aa'}}>/ {total}</span>}
    </div>
  );
}

export type TopHookBannerProps = BeatStyle & {text: string; accent?: string};

export function TopHookBanner({text, accent = AMBER, opacity = 1, style}: TopHookBannerProps) {
  return (
    <div style={{
      position: 'absolute', top: 120, left: 300, right: 120, opacity,
      display: 'flex', justifyContent: 'center', pointerEvents: 'none', ...style,
    }}>
      <div style={{
        ...glass, padding: '12px 22px', borderRadius: 22, border: `2px solid ${accent}`,
        fontSize: Math.max(32, Math.min(44, 560 / Math.max(1, text.length * 0.56))),
        fontWeight: 900, lineHeight: 1.1, textAlign: 'center', textTransform: 'uppercase',
        textShadow: '0 3px 0 rgba(0,0,0,0.65)',
      }}>{text}</div>
    </div>
  );
}

export type PunchWordProps = Entrance & {
  word: string;
  tone?: CaptionTone;
  color?: string;
};

export function PunchWord({word, tone = 'default', color = toneColors[tone], progress = 1, opacity = 1, style}: PunchWordProps) {
  const scale = interpolate(progress, [0, 0.45, 1], [0.84, 1.07, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.cubic),
  });
  return (
    <div style={{
      position: 'absolute', left: 40, right: 120, bottom: 350, opacity,
      fontFamily: FONT, fontSize: 84, fontWeight: 900, lineHeight: 1,
      letterSpacing: -1.5, textTransform: 'uppercase', textAlign: 'center',
      whiteSpace: 'nowrap', pointerEvents: 'none', ...style,
    }}>
      <span style={{
        display: 'inline-block', transform: `scale(${scale})`, color,
        paintOrder: 'stroke fill', WebkitTextStroke: `10px ${INK}`,
        textShadow: `0 9px 0 ${INK}, 0 16px 30px rgba(0,0,0,0.75)`,
      }}>{word}</span>
    </div>
  );
}

// A damping ratio of ~0.67 peaks near 1.06 before settling.
export const motionPop = (age: number) => spring({
  frame: age, fps: 30, durationInFrames: 20,
  config: {mass: 1, stiffness: 100, damping: 13.4},
});

export const motionScale = (reveal: number, from: number) =>
  from + (1 - from) * Math.min(1, reveal) + Math.max(0, reveal - 1);

export const motionExit = (framesLeft: number) => interpolate(framesLeft, [0, 9], [0, 1], {
  extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  easing: Easing.out(Easing.quad),
});

export type ArchetypeStatRow = {label: string; value: string};

export type ArchetypeStatCardProps = Entrance & {
  rows: readonly [ArchetypeStatRow, ArchetypeStatRow, ArchetypeStatRow?];
  accent?: string;
  layout?: 'rows' | 'columns';
  age?: number;
  framesLeft?: number;
  activeIndex?: number | null;
};

export function ArchetypeStatCard({
  rows, accent = AMBER, layout = 'rows', progress = 1, opacity = 1, style,
  age = 28 * progress, framesLeft = Infinity, activeIndex = null,
}: ArchetypeStatCardProps) {
  const reveal = motionPop(age);
  const exit = motionExit(framesLeft);
  const columns = layout === 'columns';
  return (
    <div style={{
      ...glass, position: 'absolute', left: 40, right: 120, bottom: 440, width: 'fit-content',
      maxWidth: 'calc(100% - 160px)', padding: '14px 22px', borderRadius: 22,
      borderLeft: `4px solid ${accent}`, display: 'grid', gridTemplateColumns: columns ? undefined : 'auto auto',
      gridAutoFlow: columns ? 'column' : 'row', gap: '6px 12px',
      alignItems: 'baseline', opacity: opacity * Math.min(1, reveal) * exit,
      transform: `translateY(${20 * (1 - reveal) + 12 * (1 - exit)}px) scale(${motionScale(reveal, 0.78) * (0.92 + 0.08 * exit)})`,
      ...style,
    }}>
      {rows.map((row, index) => {
        if (!row) return null;
        const item = motionPop(age - 4 * index);
        const active = activeIndex === index;
        return (
          <div key={row.label} style={{
            display: 'grid', gridColumn: columns ? undefined : 'span 2', gridTemplateColumns: columns ? undefined : 'subgrid',
            alignItems: 'baseline', lineHeight: 1.05, gap: columns ? 5 : undefined,
            textAlign: columns ? 'center' : undefined, whiteSpace: 'nowrap', padding: '4px 9px',
            borderRadius: 10, border: `1px solid ${active ? accent : 'transparent'}`,
            boxShadow: active ? `0 0 16px ${accent}80` : undefined,
            background: active ? `color-mix(in srgb, ${accent} 17%, transparent)` : undefined,
            opacity: Math.min(1, item),
            transform: `translateY(${10 * (1 - item)}px) scale(${motionScale(item, 0.82) * (active ? 1.07 : 1)})`,
          }}>
            <span style={{color: accent, fontSize: columns ? 28 : 26, fontWeight: 800, textTransform: 'uppercase'}}>{row.label}</span>
            <span style={{fontSize: 32, fontWeight: 900}}>{row.value}</span>
          </div>
        );
      })}
    </div>
  );
}

export type ThoughtBubbleProps = Entrance & {header: string; quote: string; accent?: string};

export function ThoughtBubble({header, quote, accent = AMBER, progress = 1, opacity = 1, style}: ThoughtBubbleProps) {
  const reveal = enter(progress);
  return (
    <div style={{
      ...glass, position: 'absolute', top: 225, left: 40, right: 120,
      marginInline: 'auto', width: 'fit-content', maxWidth: 'calc(100% - 160px)',
      padding: '18px 26px', borderRadius: 24, border: `2px solid ${accent}`,
      opacity: opacity * reveal, transform: `translateY(${14 * (1 - reveal)}px)`, ...style,
    }}>
      <div style={{color: accent, fontSize: 22, fontWeight: 900, letterSpacing: 1.3, textTransform: 'uppercase'}}>
        {header}
      </div>
      <div style={{
        marginTop: 6, fontSize: 34, fontWeight: 700, lineHeight: 1.15,
        display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden',
      }}>“{quote}”</div>
    </div>
  );
}
