import React, {useMemo} from 'react';
import {AbsoluteFill} from 'remotion';
import {START_CASH} from '../../simulation.mjs';
import {shortAgentLabel} from './director';
import type {FrameState} from './types';

/**
 * Full-bleed phone-video overlay. No cards-inside-a-page, no chrome: only the
 * three things a viewer needs on any given beat — the day, the hook, the word.
 *
 * Layout constants are physical pixels on the 1080x1920 canvas and respect the
 * mobile safe zones from STYLE_GUIDE.md (top UI below 110px, bottom UI above
 * 240px, right edge clear of the ~110px action rail).
 */

const CREAM = '#fffaf0';
const ESPRESSO = '#1a120d';
const AMBER = '#f5b042';
const FONT = "'Lato', 'DejaVu Sans', system-ui, -apple-system, sans-serif";

const DAYS_IN_WEEK = 7;
const SAFE_TOP = 110;
const SAFE_BOTTOM = 240;
const SAFE_RIGHT = 110;

/* ------------------------------------------------------------------ math -- */

const clamp = (value: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, value));

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/* --------------------------------------------------------------- palette -- */

const TONE_COLORS: Record<string, string> = {
  default: CREAM,
  moss: '#6ee7a8',
  peach: '#ff8a75',
  blue: '#8fb3ff',
  profit: '#52e58c',
  loss: '#ff5c5c',
};

const SHOPS = [
  {name: 'Moss', color: '#6ee7a8'},
  {name: 'Peach', color: '#ff8a75'},
  {name: 'Blue', color: '#8fb3ff'},
] as const;

const money = (value: number) =>
  `$${Math.round(Math.abs(value)).toLocaleString('en-US')}`;

const deltaMoney = (value: number) =>
  `${value >= 0 ? '+' : '-'}${money(value)}`;

/* ---------------------------------------------------------------- layout -- */

/**
 * The chart card glides from a compact glass strip in the bottom safe zone to a
 * near-full-screen payoff card as `chartFocus` goes 0 -> 1.
 */
const chartLayout = (focus: number) => {
  const expand = smoothstep(0.35, 1, focus);
  return {
    expand,
    cardHeight: lerp(260, 560, expand),
    cardBottom: lerp(SAFE_BOTTOM, (1920 - 560) / 2, expand),
    cardInset: lerp(56, 40, expand),
    opacity: focus <= 0.01 ? 0 : clamp((focus - 0.01) / 0.14, 0, 1),
  };
};

/* ------------------------------------------------------------------ data -- */

/**
 * `cashHistory` is owned by the director and is series-major:
 * `[mossDays, peachDays, blueDays]`, Day 0 first, last entry interpolated live.
 * The row-major shape is still accepted so the overlay never hard-crashes if the
 * contract is ever reshaped.
 */
const normalizeCashSeries = (history: unknown): number[][] => {
  const raw: unknown[] = Array.isArray(history) ? history : [];
  const nested = raw.filter((entry): entry is unknown[] => Array.isArray(entry));
  const numbers = (values: unknown[]): number[] =>
    values.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    );

  let series: number[][];
  if (nested.length === 3) {
    // Series-major: one array per shop, Day 0 -> live point.
    series = nested.map(numbers);
  } else if (nested.length > 3) {
    // Row-major fallback: one array per day, three shops per row.
    const rows = nested.map(numbers);
    series = [0, 1, 2].map((shop) =>
      rows.map((row) => row[shop] ?? START_CASH),
    );
  } else {
    series = [[], [], []];
  }

  const pointCount = Math.max(2, ...series.map((points) => points.length));

  return series.map((points) => {
    const source = points.length > 0 ? points : [START_CASH];
    return Array.from({length: pointCount}, (_, index) =>
      source[Math.min(index, source.length - 1)] ?? START_CASH
    );
  });
};

/* ---------------------------------------------------------------- chart -- */

type EndLabel = {
  shopIndex: number;
  name: string;
  color: string;
  value: number;
  dotY: number;
  labelY: number;
};

const smoothPath = (points: Array<[number, number]>, lo: number, hi: number) => {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0][0]} ${points[0][1]}`;

  const safe = (value: number) => clamp(value, lo, hi);
  let path = `M ${points[0][0]} ${points[0][1]}`;

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;

    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = safe(p1[1] + (p2[1] - p0[1]) / 6);
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = safe(p2[1] - (p3[1] - p1[1]) / 6);

    path += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2[0]} ${p2[1]}`;
  }

  return path;
};

/**
 * Chart end-labels name the shop for the hand-written demo, but show the short
 * model name (`Claude`, `GPT`, `Gemini`) when LLM agents actually run the shops,
 * so viewers can map each line to the AI that produced it.
 */
const chartLabelFor = (state: FrameState, shopIndex: number): string => {
  const agent = state.shops[shopIndex]?.agent;
  if (typeof agent === 'string' && agent.includes('/')) return shortAgentLabel(agent);
  return SHOPS[shopIndex]?.name ?? '';
};

const CashChart: React.FC<{state: FrameState}> = ({state}) => {
  const focus = clamp(state.chartFocus, 0, 1);
  const layout = chartLayout(focus);
  const {expand} = layout;
  const seriesData = useMemo(
    () => normalizeCashSeries(state.cashHistory),
    [state.cashHistory],
  );
  const pointCount = seriesData[0]?.length ?? 2;

  const cardW = 1080 - layout.cardInset * 2;
  const cardH = layout.cardHeight;

  const padLeft = 30;
  const padRight = lerp(240, 290, expand);
  const padTop = 66;
  const padBottom = lerp(34, 44, expand);

  const x0 = padLeft;
  const x1 = cardW - padRight;
  // Keep the baseline caption in its own space beside the start of the curves.
  const plotStart = x0 + 152;
  const y0 = padTop;
  const y1 = cardH - padBottom;

  const values = seriesData.flat();
  const lo = Math.min(...values, START_CASH);
  const hi = Math.max(...values, START_CASH);
  const mid = (lo + hi) / 2;
  const span = Math.max(hi - lo, 360);
  const domainLo = mid - span * 0.68;
  const domainHi = mid + span * 0.68;

  const xFor = (index: number) =>
    plotStart + ((x1 - plotStart) * index) / Math.max(1, pointCount - 1);

  const yFor = (value: number) =>
    y0 + ((domainHi - value) / (domainHi - domainLo)) * (y1 - y0);

  const series = SHOPS.map((shop, shopIndex) => {
    const label = chartLabelFor(state, shopIndex);
    const valuesForShop = seriesData[shopIndex] ?? [];
    const points = Array.from({length: pointCount}, (_, index) => {
      const cash = valuesForShop[index] ?? START_CASH;
      return [xFor(index), yFor(cash)] as [number, number];
    });
    const last = points[points.length - 1] ?? [x1, yFor(START_CASH)];
    return {
      name: label,
      color: shop.color,
      points,
      value: valuesForShop[pointCount - 1] ?? START_CASH,
      dotY: last[1],
    };
  });

  const gap = lerp(68, 96, expand);

  const labels: EndLabel[] = series
    .map((shop, shopIndex) => ({
      shopIndex,
      name: shop.name,
      color: shop.color,
      value: shop.value,
      dotY: shop.dotY,
      labelY: shop.dotY,
    }))
    .sort((a, b) => a.dotY - b.dotY);

  // Symmetric relaxation: labels start on their dots and push apart evenly,
  // so a tight cluster (all three shops within a few hundred dollars) centres
  // itself instead of cascading off the bottom of the card.
  const minLabelY = lerp(84, 94, expand);
  const maxLabelY = cardH - lerp(36, 44, expand);
  for (let pass = 0; pass < 14; pass++) {
    for (let i = 1; i < labels.length; i++) {
      const overlap = gap - (labels[i].labelY - labels[i - 1].labelY);
      if (overlap > 0) {
        labels[i - 1].labelY -= overlap / 2;
        labels[i].labelY += overlap / 2;
      }
    }
    for (const label of labels) {
      label.labelY = clamp(label.labelY, minLabelY, maxLabelY);
    }
  }
  // Enforce the full gap after relaxation, leaving room for every lower label.
  for (let i = 0; i < labels.length; i++) {
    const minY = i === 0 ? minLabelY : labels[i - 1].labelY + gap;
    const maxY = maxLabelY - (labels.length - 1 - i) * gap;
    labels[i].labelY = clamp(labels[i].labelY, minY, maxY);
  }

  const baselineY = yFor(START_CASH);
  const baselineFont = lerp(22, 24, expand);
  const baselineLabelY = baselineY < y0 + 14 ? baselineY + baselineFont + 8 : baselineY - 12;
  const lineWidth = lerp(6.5, 10, expand);

  return (
    <div
      style={{
        position: 'absolute',
        left: layout.cardInset,
        right: layout.cardInset,
        bottom: layout.cardBottom,
        height: cardH,
        opacity: layout.opacity,
        transform: `scale(${lerp(0.97, 1, layout.opacity)})`,
        borderRadius: lerp(26, 34, expand),
        border: '1px solid rgba(255,250,240,0.14)',
        background:
          'linear-gradient(160deg, rgba(24,18,14,0.90) 0%, rgba(12,9,7,0.94) 100%)',
        boxShadow:
          '0 26px 70px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,250,240,0.10)',
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
        overflow: 'hidden',
        fontFamily: FONT,
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 30,
          top: 18,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          fontSize: lerp(24, 26, expand),
          fontWeight: 800,
          letterSpacing: 3,
          color: 'rgba(255,250,240,0.62)',
          textTransform: 'uppercase',
        }}
      >
        <span
          style={{
            width: 11,
            height: 11,
            borderRadius: 99,
            background: AMBER,
            boxShadow: `0 0 14px ${AMBER}`,
          }}
        />
        <span style={{fontVariantNumeric: 'tabular-nums'}}>
          {`LIVE CASH · DAY ${state.day} / ${DAYS_IN_WEEK}`}
        </span>
      </div>

      <svg
        width="100%"
        height="100%"
        viewBox={`0 0 ${cardW} ${cardH}`}
        style={{position: 'absolute', inset: 0, display: 'block'}}
      >
        {/* $10,000 break-even baseline. */}
        <line
          x1={x0}
          x2={x1}
          y1={baselineY}
          y2={baselineY}
          stroke="rgba(245,176,66,0.62)"
          strokeWidth={2.4}
          strokeDasharray="10 10"
        />
        <text
          x={x0 + 6}
          y={baselineLabelY}
          fill={AMBER}
          fontSize={baselineFont}
          fontWeight={800}
          letterSpacing={0.8}
          fontFamily={FONT}
          style={{fontVariantNumeric: 'tabular-nums'}}
        >
          {`$${START_CASH / 1_000}K START`}
        </text>

        {/* One crisp curve per shop, Day 0 -> now. */}
        {series.map((shop, shopIndex) => (
          <g key={shopIndex}>
            <path
              d={smoothPath(shop.points, y0 - 4, y1 + 4)}
              fill="none"
              stroke={shop.color}
              strokeWidth={lineWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{filter: `drop-shadow(0 0 12px ${shop.color}66)`}}
            />
            <circle
              cx={shop.points[shop.points.length - 1]?.[0] ?? x1}
              cy={shop.dotY}
              r={lerp(7, 12, expand)}
              fill={shop.color}
              stroke={ESPRESSO}
              strokeWidth={3}
            />
            <line
              x1={x1 + 6}
              x2={x1 + 16}
              y1={shop.dotY}
              y2={labels.find((label) => label.shopIndex === shopIndex)?.labelY ?? shop.dotY}
              stroke={`${shop.color}88`}
              strokeWidth={2}
              strokeLinecap="round"
            />
          </g>
        ))}
      </svg>

      {/* Direct end-labels — no legend, no dashboard. */}
      {labels.map((label) => {
        const delta = label.value - START_CASH;
        return (
          <div
            key={label.shopIndex}
            style={{
              position: 'absolute',
              left: x1 + 22,
              right: SAFE_RIGHT - layout.cardInset,
              top: label.labelY,
              transform: 'translateY(-50%)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 4,
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                fontSize: lerp(28, 38, expand),
                lineHeight: 1,
                fontWeight: 900,
                letterSpacing: 0.4,
                color: label.color,
              }}
            >
              {label.name}
            </span>
            <span
              style={{
                fontSize: lerp(20, 26, expand),
                lineHeight: 1,
                fontWeight: 900,
                fontVariantNumeric: 'tabular-nums',
                color: delta >= 0 ? '#062514' : '#2b0b0b',
                background: delta >= 0 ? TONE_COLORS.profit : TONE_COLORS.loss,
                borderRadius: 999,
                padding: '4px 10px',
                letterSpacing: 0.3,
              }}
            >
              {deltaMoney(delta)}
            </span>
          </div>
        );
      })}
    </div>
  );
};

/* --------------------------------------------------------------- caption -- */

const OUTLINE: React.CSSProperties = {
  color: ESPRESSO,
  WebkitTextStroke: '4px #1a120d',
  textShadow: [
    '3px 0 0 #1a120d',
    '-3px 0 0 #1a120d',
    '0 3px 0 #1a120d',
    '0 -3px 0 #1a120d',
    '2px 2px 0 #1a120d',
    '-2px 2px 0 #1a120d',
    '2px -2px 0 #1a120d',
    '-2px -2px 0 #1a120d',
  ].join(', '),
};

const PunchWord: React.FC<{state: FrameState; opacity: number}> = ({
  state,
  opacity,
}) => {
  const caption = state.caption;
  if (!caption) return null;

  const progress = clamp(caption.wordProgress, 0, 1);
  // 0.84 -> 1.06 -> 1.0 across the first 25% of the word's window.
  const k = Math.min(1, progress / 0.25);
  const scale =
    k < 0.5
      ? lerp(0.84, 1.06, easeOutCubic(k / 0.5))
      : lerp(1.06, 1.0, easeOutCubic((k - 0.5) / 0.5));

  const color = TONE_COLORS[caption.tone] ?? CREAM;
  const text = caption.word;

  return (
    <div
      style={{
        display: 'inline-block',
        position: 'relative',
        transform: `scale(${scale})`,
        transformOrigin: 'center center',
        opacity,
        fontFamily: FONT,
        fontSize: 84,
        fontWeight: 900,
        lineHeight: 1.02,
        letterSpacing: -1.5,
        textTransform: 'uppercase',
        whiteSpace: 'nowrap',
      }}
    >
      <span
        aria-hidden
        style={{
          ...OUTLINE,
          position: 'absolute',
          left: 0,
          top: 0,
        }}
      >
        {text}
      </span>
      <span
        style={{
          position: 'relative',
          color,
          textShadow:
            '0 8px 0 rgba(16,10,7,0.85), 0 20px 38px rgba(0,0,0,0.55)',
        }}
      >
        {text}
      </span>
    </div>
  );
};

/* --------------------------------------------------------- thought bubble -- */

const THOUGHT_ACCENT = ['#6ee7a8', '#ff8a75', '#8fb3ff'] as const;

const ThoughtBubble: React.FC<{state: FrameState}> = ({state}) => {
  const thought = state.activeThought;
  if (!thought || thought.opacity <= 0.01) return null;

  const accent = THOUGHT_ACCENT[thought.shopIndex] ?? AMBER;
  const lift = lerp(14, 0, easeOutCubic(thought.opacity));

  return (
    <div
      style={{
        position: 'absolute',
        top: 214,
        left: 40,
        right: SAFE_RIGHT,
        display: 'flex',
        justifyContent: 'center',
        opacity: thought.opacity,
        transform: `translateY(${lift}px)`,
      }}
    >
      <div
        style={{
          maxWidth: '100%',
          padding: '18px 26px',
          borderRadius: 24,
          background:
            'linear-gradient(160deg, rgba(24,18,14,0.88) 0%, rgba(12,9,7,0.92) 100%)',
          border: `2px solid ${accent}88`,
          boxShadow:
            '0 18px 46px rgba(0,0,0,0.48), inset 0 1px 0 rgba(255,250,240,0.12)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 22,
            fontWeight: 900,
            letterSpacing: 1.8,
            textTransform: 'uppercase',
            color: accent,
          }}
        >
          <span
            style={{
              width: 11,
              height: 11,
              borderRadius: 99,
              background: accent,
              boxShadow: `0 0 12px ${accent}`,
            }}
          />
          <span>{`${thought.name} · ${shortAgentLabel(thought.agent)}`}</span>
        </div>
        <div
          style={{
            color: CREAM,
            fontSize: 34,
            fontWeight: 700,
            lineHeight: 1.15,
            letterSpacing: -0.2,
            textShadow: '0 2px 10px rgba(0,0,0,0.6)',
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: 2,
            overflow: 'hidden',
          }}
        >
          {`“${thought.text}”`}
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------- HUD -- */

export const OverlayHUD: React.FC<{state: FrameState}> = ({state}) => {
  const focus = clamp(state.chartFocus, 0, 1);
  const layout = chartLayout(focus);
  const hook = state.topHook?.trim();

  // The punch word rides above the compact chart, then jumps to the top band
  // once the chart takes over the screen as the payoff spotlight.
  const lowerBottom = lerp(
    SAFE_BOTTOM + 70,
    Math.max(SAFE_BOTTOM + 70, layout.cardBottom + layout.cardHeight + 46),
    smoothstep(0.03, 0.12, focus),
  );

  const captionFadeOut = 1 - smoothstep(0.66, 0.69, focus);
  const captionFadeIn = smoothstep(0.69, 0.72, focus);

  // Top-band caption clears the hook banner when the payoff also shows one.
  const captionTop = hook ? 268 : 235;

  const hookFont = Math.max(
    28,
    Math.min(44, Math.floor(700 / Math.max(1, hook ? hook.length * 0.57 : 1))),
  );

  return (
    <AbsoluteFill style={{pointerEvents: 'none', fontFamily: FONT}}>
      {/* Soft top scrim so the day pill + hook read over bright sky. */}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(8,6,4,0.42) 0%, rgba(8,6,4,0.16) 14%, rgba(8,6,4,0) 26%)',
        }}
      />

      {/* Day pill — top-left, tabular, zero chrome. */}
      <div
        style={{
          position: 'absolute',
          left: 40,
          top: SAFE_TOP + 2,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 18px',
          borderRadius: 999,
          background: 'rgba(18,13,10,0.66)',
          border: '1px solid rgba(255,250,240,0.16)',
          boxShadow: '0 8px 22px rgba(0,0,0,0.35)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: CREAM,
          fontSize: 28,
          fontWeight: 900,
          letterSpacing: 1.6,
          fontVariantNumeric: 'tabular-nums',
          textTransform: 'uppercase',
        }}
      >
        <span>{`DAY ${state.day}`}</span>
        <span style={{color: 'rgba(255,250,240,0.45)', fontWeight: 800}}>
          {`/ ${DAYS_IN_WEEK}`}
        </span>
      </div>

      {/* Frame 0 hook + final payoff banner. */}
      {hook ? (
        <div
          style={{
            position: 'absolute',
            top: 130,
            left: 210,
            right: SAFE_RIGHT,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              maxWidth: 760,
              padding: '14px 30px',
              borderRadius: 22,
              background:
                'linear-gradient(180deg, rgba(28,19,13,0.95) 0%, rgba(12,8,6,0.95) 100%)',
              border: '2px solid rgba(245,176,66,0.88)',
              boxShadow:
                '0 16px 40px rgba(0,0,0,0.5), inset 0 0 0 3px rgba(245,176,66,0.10)',
              color: '#fff3e0',
              fontSize: hookFont,
              fontWeight: 900,
              lineHeight: 1.1,
              letterSpacing: 0.4,
              textAlign: 'center',
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
              textShadow: '0 3px 0 rgba(0,0,0,0.65)',
            }}
          >
            {hook}
          </div>
        </div>
      ) : null}

      {/* Agent thought bubble at key decision beats. */}
      <ThoughtBubble state={state} />

      {/* One word at a time, lower-middle safe zone (above the chart). */}
      {captionFadeOut > 0.001 ? (
        <div
          style={{
            position: 'absolute',
            left: 40,
            right: SAFE_RIGHT,
            bottom: lowerBottom,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <PunchWord state={state} opacity={captionFadeOut} />
        </div>
      ) : null}

      {/* Same word, top band — keeps the payoff chart unobstructed. */}
      {captionFadeIn > 0.001 ? (
        <div
          style={{
            position: 'absolute',
            left: 40,
            right: SAFE_RIGHT,
            top: captionTop,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <PunchWord state={state} opacity={captionFadeIn} />
        </div>
      ) : null}

      <CashChart state={state} />
    </AbsoluteFill>
  );
};
