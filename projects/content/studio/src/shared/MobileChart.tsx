import type {CSSProperties} from 'react';

export type MobileChartSeries = {
  id: string;
  name: string;
  color: string;
  /** Finite samples at equally spaced time steps, starting at index zero. */
  values: readonly number[];
  deltaLabel?: string;
};

export type MobileChartProps = {
  series: readonly MobileChartSeries[];
  baseline: number;
  baselineLabel?: string;
  /** 0 is compact, 1 is expanded. Use opacity to hide the chart. */
  focus?: number;
  opacity?: number;
  highlight?: {text: string; color?: string};
  formatDelta?: (delta: number) => string;
  style?: CSSProperties;
};

type Point = {x: number; y: number};

const DEFAULT_ACCENT = '#f5b042';
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const lerp = (a: number, b: number, fraction: number) => a + (b - a) * fraction;
const wholeDollars = new Intl.NumberFormat('en-US', {maximumFractionDigits: 0});
const compactDollars = new Intl.NumberFormat('en-US', {notation: 'compact', maximumFractionDigits: 1});
const formatMoneyDelta = (delta: number) => {
  const magnitude = Math.abs(delta);
  const number = (magnitude >= 1000 ? compactDollars : wholeDollars).format(magnitude);
  return `${delta < 0 ? '−' : '+'}$${number}`;
};

function trajectory(points: Point[]) {
  const [first, ...rest] = points;
  let previous = first;
  let path = `M ${first.x} ${first.y}`;
  for (const point of rest) {
    const middle = (previous.x + point.x) / 2;
    path += ` C ${middle} ${previous.y}, ${middle} ${point.y}, ${point.x} ${point.y}`;
    previous = point;
  }
  return path;
}

export function MobileChart({
  series, baseline, baselineLabel = 'START', focus = 0, opacity = 1,
  highlight, formatDelta = formatMoneyDelta, style,
}: MobileChartProps) {
  const progress = clamp(focus, 0, 1);
  const expand = progress * progress * (3 - 2 * progress);
  const left = lerp(56, 40, expand);
  const right = 120;
  const width = 1080 - left - right;
  const data = series.filter(({values}) => values.length > 0);
  const gap = lerp(62, 76, expand);
  const top = highlight ? 76 : 34;
  const compactHeight = Math.max(260, top + 44 + (data.length - 1) * 62);
  const height = lerp(compactHeight, Math.max(560, top + 44 + (data.length - 1) * 76), expand);
  const bottom = lerp(280, Math.max(280, (1920 - height) / 2), expand);
  const baselineX = 32;
  const plotStart = baselineX + 16 + Math.min(224, baselineLabel.length * 15);
  const plotEnd = width - lerp(236, 280, expand);
  const plotBottom = height - 38;
  const sampleCount = Math.max(2, ...data.map(({values}) => values.length));
  let lowest = baseline;
  let highest = baseline;
  for (const {values} of data) {
    for (const value of values) {
      lowest = Math.min(lowest, value);
      highest = Math.max(highest, value);
    }
  }
  const span = highest - lowest;
  const yFor = (value: number) => lerp(plotBottom, top + 6, span ? 0.09 + ((value - lowest) / span) * 0.82 : 0.5);

  const curves = data.map((item) => {
    const points = item.values.map((value, index) => ({
      x: lerp(plotStart, plotEnd, index / (sampleCount - 1)),
      y: yFor(value),
    }));
    const end = points[points.length - 1];
    return {item, points, end, labelY: end.y, delta: item.values[item.values.length - 1] - baseline};
  });

  // Sort by endpoint and leave space for every subsequent label.
  const labels = [...curves].sort((a, b) => a.end.y - b.end.y);
  labels.forEach((label, index) => {
    const min = index === 0 ? top : labels[index - 1].labelY + gap;
    const max = plotBottom - (labels.length - index - 1) * gap;
    label.labelY = clamp(label.end.y, min, max);
  });
  const baselineY = yFor(baseline);

  return (
    <div style={{
      position: 'absolute', left, right, bottom, height, opacity,
      fontFamily: "'Lato', 'DejaVu Sans', system-ui, sans-serif",
      fontVariantNumeric: 'tabular-nums', pointerEvents: 'none',
      borderRadius: lerp(26, 34, expand), boxShadow: '0 20px 55px rgba(0,0,0,0.55)',
      background: 'linear-gradient(160deg, rgba(27,20,15,0.94), rgba(12,9,7,0.96))',
      overflow: 'hidden', ...style,
    }}>
      <svg width="100%" height="100%" viewBox={`0 0 ${width} ${height}`} style={{position: 'absolute', inset: 0}}>
        <line x1={baselineX} x2={plotEnd} y1={baselineY} y2={baselineY} stroke={DEFAULT_ACCENT}
          strokeWidth={2} strokeDasharray="9 9" opacity={0.85} />
        {curves.map(({item, points, end, labelY}) => (
          <g key={item.id}>
            <path d={trajectory(points)} fill="none" stroke={item.color} strokeWidth={lerp(8, 10, expand)}
              strokeLinecap="round" style={{filter: `drop-shadow(0 0 9px ${item.color})`}} />
            <line x1={end.x} x2={plotEnd + 14} y1={end.y} y2={labelY}
              stroke={item.color} strokeOpacity={0.55} strokeWidth={2} />
            <circle cx={end.x} cy={end.y} r={8} fill={item.color} stroke="#160e0a" strokeWidth={3} />
          </g>
        ))}
        <text x={baselineX} y={baselineY > (top + plotBottom) / 2 ? baselineY + 27 : baselineY - 12}
          fontSize={24} fontWeight={900} fill={DEFAULT_ACCENT} stroke="#160e0a" strokeWidth={6}
          strokeLinejoin="round" paintOrder="stroke fill">{baselineLabel}</text>
      </svg>
      {highlight && (
        <div style={{
          position: 'absolute', top: 14, right: 20, color: '#160e0a',
          background: highlight.color ?? DEFAULT_ACCENT, fontSize: 26, fontWeight: 900,
          padding: '5px 12px', borderRadius: 999,
        }}>{highlight.text}</div>
      )}
      {labels.map(({item, labelY, delta}) => (
        <div key={item.id} style={{
          position: 'absolute', top: labelY, left: plotEnd + 22, right: 16,
          transform: 'translateY(-50%)', display: 'flex', flexDirection: 'column',
          alignItems: 'flex-start', gap: 2, lineHeight: 1, whiteSpace: 'nowrap', fontWeight: 900,
        }}>
          <div style={{
            color: item.color, fontSize: lerp(32, 38, expand), maxWidth: '100%',
            overflow: 'hidden', textOverflow: 'ellipsis',
          }}>{item.name}</div>
          <div style={{
            borderRadius: 999, color: '#160e0a', background: delta >= 0 ? '#6ee7a8' : '#ff827a',
            padding: '2px 9px', fontSize: lerp(24, 26, expand),
          }}>{item.deltaLabel ?? formatDelta(delta)}</div>
        </div>
      ))}
    </div>
  );
}
