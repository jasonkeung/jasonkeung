import {AbsoluteFill} from 'remotion';
import type {CareerTrace} from '../../../career-sim.mjs';
import {ArchetypeStatCard, motionExit, motionPop, motionScale} from '../shared/TinyHUD';
import {careerMoney} from './director';
import type {CareerFrameState} from './types';

const CREAM = '#fff5dd';
const CHART_WIDTH = 920;
const CHART_HEIGHT = 788;
const START_X = 38;
const END_X = 548;
const BASELINE = 695;

const pill = {
  color: CREAM,
  background: '#171c2af5',
  border: '2px solid #fff4d541',
  borderRadius: 999,
  fontWeight: 900,
  fontVariantNumeric: 'tabular-nums',
  boxShadow: '0 8px 26px #0e102345',
} satisfies React.CSSProperties;

type Point = [number, number];

function curve(points: Point[]) {
  const [first, ...rest] = points;
  return rest.reduce((path, [x, y], i) => {
    const [prevX, prevY] = points[i];
    const mid = (prevX + x) / 2;
    return `${path} C ${mid} ${prevY}, ${mid} ${y}, ${x} ${y}`;
  }, `M ${first[0]} ${first[1]}`);
}

function pulse(age: number, duration: number) {
  return Math.sin(Math.PI * Math.max(0, Math.min(1, age / duration)));
}

function WealthChart({trace, chart}: {trace: CareerTrace; chart: NonNullable<CareerFrameState['chart']>}) {
  const {age, framesLeft, highlight, badgePulseAge} = chart;
  const reveal = motionPop(age);
  const exit = motionExit(framesLeft);
  if (!reveal || !exit) return null;
  const badgeReveal = motionPop(age - 18);
  const maxWealth = Math.max(1, ...trace.yearly.flatMap((year) => trace.archetypes.map(({id}) => year[id].median)));
  const yFor = (value: number) => BASELINE - value / maxWealth * 540;
  const series = trace.archetypes.map(({id, label, color}) => {
    const points = trace.yearly.map((year, i): Point => [
      START_X + (END_X - START_X) * i / trace.years, yFor(year[id].median),
    ]);
    const y = points[trace.years][1];
    return {id, label: id === 'startup' ? 'Startup' : label, color, points, y, labelY: y,
      value: trace.yearly[trace.years][id].median};
  }).sort((a, b) => a.y - b.y);
  series.forEach((line, i) => {
    if (i > 0) line.labelY = Math.max(line.labelY, series[i - 1].labelY + 53);
  });
  const lucky = trace.summary.topUnicorn;
  return (
    <div style={{
      position: 'absolute', width: CHART_WIDTH, height: CHART_HEIGHT, top: 620, left: 36,
      opacity: Math.min(1, reveal) * exit,
      transform: `translateY(${(1 - reveal) * 55 + (1 - exit) * 30}px) scale(${motionScale(reveal, 0.87)})`,
      borderRadius: 38, overflow: 'hidden',
      background: 'linear-gradient(145deg, #24283afa, #101523 72%)',
      boxShadow: '0 26px 78px #0809219c, inset 0 0 0 2px #f7e6bf36',
    }}>
      {lucky && (
        <div style={{
          ...pill, position: 'absolute', top: 30, right: 33, color: '#ffdf86', borderColor: '#f6c47290',
          background: '#342818', fontSize: 26, padding: '10px 18px',
          opacity: Math.min(1, badgeReveal),
          transform: `scale(${motionScale(badgeReveal, 0.7) + pulse(badgePulseAge, 24) * 0.07})`,
        }}>
          ★ {trace.summary.unicornCount} LUCKY GUY: {careerMoney(lucky.finalWealth, 1)}
        </div>
      )}
      <svg width={CHART_WIDTH} height={CHART_HEIGHT} style={{position: 'absolute', inset: 0}}>
        <line x1={START_X} x2={END_X} y1={BASELINE} y2={BASELINE}
          stroke="#cdbac57d" strokeWidth={2} strokeDasharray="9 10" />
        <text x={START_X} y={BASELINE + 40} fill="#e1d5df" fontSize={24} fontWeight={800}>YEAR 0</text>
        <text x={END_X} y={BASELINE + 40} fill="#e1d5df" textAnchor="end" fontSize={24} fontWeight={800}>
          YEAR {trace.years}
        </text>
        {series.map(({id, label, color, points, y, labelY, value}, index) => {
          const lineReveal = motionPop(age - index * 4);
          const labelReveal = motionPop(age - 9 - index * 4);
          const labelScale = motionScale(labelReveal, 0.85);
          const active = highlight === id;
          return (
            <g key={id}>
              <g opacity={Math.min(1, lineReveal)}>
                <path d={curve(points)} fill="none" stroke={color} pathLength={1}
                  strokeDasharray={1} strokeDashoffset={1 - Math.min(1, lineReveal)}
                  strokeWidth={active ? 14 : 10} strokeLinecap="round" />
                <circle cx={END_X} cy={y} r={8 * Math.min(1, labelReveal)} fill={color} />
              </g>
              <g opacity={Math.min(1, labelReveal)}
                transform={`translate(${END_X} ${labelY}) scale(${labelScale}) translate(${-END_X} ${-labelY})`}>
                <text x={END_X + 15} y={labelY + 12} fill={color} fontSize={36} fontWeight={900}>{label}</text>
                <rect x={777} y={labelY - 23} width={116} height={46} rx={23} fill={color}
                  stroke={active ? CREAM : 'none'} strokeWidth={3} />
                <text x={835} y={labelY + 9} fill="#15202a" textAnchor="middle" fontSize={26} fontWeight={900}>
                  {careerMoney(value)}
                </text>
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function CareerHUD({state, trace}: {state: CareerFrameState; trace: CareerTrace}) {
  const {caption, chart, hook, intro} = state;
  const archetype = intro && trace.archetypes.find(({id}) => id === intro.archetype);
  const introRows = intro && trace.summary.compBreakdown[intro.archetype];
  const chartOpacity = chart ? Math.min(1, motionPop(chart.age)) * motionExit(chart.framesLeft) : 0;
  const age = caption?.age ?? 0;
  const scale = 1 - 0.1 * Math.max(0, 1 - age / 3) + 0.035 * Math.max(0, 1 - Math.abs(age - 3) / 5);
  const captionSize = Math.min(84, 1380 / (caption?.word.length || 1));
  return (
    <AbsoluteFill style={{fontFamily: 'Arial, Helvetica, sans-serif', pointerEvents: 'none'}}>
      <AbsoluteFill style={{background: 'linear-gradient(#121a2f38, transparent 26%, transparent 68%, #10152757)'}} />
      <div style={{...pill, position: 'absolute', left: 36, top: 132, padding: '12px 19px', fontSize: 28, letterSpacing: 1.4}}>
        YEAR {state.year} / {state.years}
      </div>
      {hook && (
        <div style={{
          ...pill, position: 'absolute', top: 130, left: 262, right: 124,
          textAlign: 'center', padding: '12px 16px', fontSize: 37, letterSpacing: 0.2,
          borderColor: '#f6c472', background: '#211d2b',
          transform: `scale(${1 + 0.065 * pulse(state.hookPulseAge, 22)})`,
        }}>
          {trace.summary.unicornCount} IN {trace.summary.startupCount} HIT BIG
        </div>
      )}
      {chartOpacity > 0 && <AbsoluteFill style={{background: '#121726', opacity: chartOpacity * 0.44}} />}
      {chart && <WealthChart chart={chart} trace={trace} />}
      {intro && archetype && introRows && (
        <>
          <ArchetypeStatCard
            rows={intro.archetype === 'startup'
              ? [introRows[0], introRows[1], {label: 'VEST', value: `${trace.summary.startupVestingYears} YRS`}]
              : introRows}
            accent={archetype.color}
            layout="columns"
            age={intro.age}
            framesLeft={intro.framesLeft}
            activeIndex={intro.activeIndex}
            style={{
              top: intro.archetype === 'hopper' ? 192 : 533,
              bottom: 'auto', left: 0, right: 0, marginInline: 'auto',
              padding: '9px 24px',
            }}
          />
          <div style={{
            ...pill, position: 'absolute', left: '50%', top: intro.archetype === 'startup' ? 440 : 1250,
            transform: `translateX(-50%) scale(${motionScale(motionPop(intro.age), 0.82)})`,
            color: archetype.color, textTransform: 'uppercase',
            opacity: Math.min(1, motionPop(intro.age)) * motionExit(intro.framesLeft),
            fontSize: 36, letterSpacing: 1.6, padding: '12px 24px',
          }}>
            {archetype.label}
          </div>
        </>
      )}
      {caption && (
        <div style={{
          position: 'absolute', left: 36, right: 124, top: state.shot === 'final_verdict' ? 485 : 1470,
          textAlign: 'center', color: caption.color, fontSize: captionSize, fontWeight: 900,
          letterSpacing: -1.5, lineHeight: 1.1, whiteSpace: 'nowrap', textTransform: 'uppercase',
          transform: `scale(${scale})`, paintOrder: 'stroke fill', WebkitTextStroke: '9px #11101d',
          textShadow: '0 12px 22px #090813a6',
        }}>
          {caption.word}
        </div>
      )}
    </AbsoluteFill>
  );
}
