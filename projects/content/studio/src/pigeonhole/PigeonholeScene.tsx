import type {ReactNode} from 'react';
import {motionPop} from '../shared/TinyHUD';
import {blend, clamp, ease, smooth} from './director';
import type {PigeonholeFrameState} from './director';

export const BLUE = '#5b9bff';
export const AMBER = '#ff9f43';
export const RED = '#ff5c5c';
export const MINT = '#52e58c';
const INK = '#0e1118';
const PAPER = '#f2f4ff';
const MUTED = '#a4afc4';
const CENTER = 518;
const glow = (color: string) => ({filter: `drop-shadow(0 0 15px ${color}a0)`});
const pop = (age: number) => motionPop(Math.max(0, age));

type BeatProps = {state: PigeonholeFrameState};

const headings = {
  hook_nyc: ['NEW YORK CITY', 'Same hair', 'count?', AMBER],
  socks_warmup: ['THE SOCK DRAWER', 'Two colors.', 'Three socks.', AMBER],
  pigeons_rule: ['THE PIGEONHOLE PRINCIPLE', 'Four pigeons.', 'Three holes.', BLUE],
  nyc_proof: ['NEW YORK CITY', 'A city full', 'of collisions.', RED],
  zip_compression: ['LOSSLESS COMPRESSION', 'Can ZIP shrink', 'every file?', AMBER],
  loop_payoff: ['THE PIGEONHOLE PRINCIPLE', 'Different examples.', 'Same rule.', MINT],
} as const;

function Label({x = CENTER, y, fill = MUTED, size = 32, align = 'middle', children}: {
  x?: number; y: number; fill?: string; size?: number; align?: 'start' | 'middle' | 'end'; children: ReactNode;
}) {
  return <text x={x} y={y} fill={fill} textAnchor={align} fontSize={size} fontWeight={750} letterSpacing={2.2}>{children}</text>;
}

function Result({y = 1266, color, children, lit = false}: {y?: number; color: string; children: ReactNode; lit?: boolean}) {
  return <g transform={`translate(${CENTER} ${y})`} style={lit ? glow(color) : undefined}>
    <rect x={-418} y={-59} width={836} height={108} rx={25} fill={color} fillOpacity={0.075} stroke={color} strokeOpacity={0.6} strokeWidth={2} />
    <text textAnchor="middle" dominantBaseline="central" fill={color} fontSize={43} fontWeight={850} letterSpacing={1}>{children}</text>
  </g>;
}

function Circumscribe({x, y, rx, ry, age, color}: {
  x: number; y: number; rx: number; ry: number; age: number; color: string;
}) {
  if (age < 0) return null;
  return <ellipse cx={x} cy={y} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={4}
    pathLength={100} strokeDasharray={100} strokeDashoffset={100 * (1 - ease((age + 1) / 17))}
    opacity={blend(1, 0.42, ease((age - 21) / 35))} />;
}

function FlashAround({x, y, r, age, color}: {x: number; y: number; r: number; age: number; color: string}) {
  if (age < 0 || age > 28) return null;
  return <g transform={`translate(${x} ${y})`} stroke={color} strokeWidth={4} strokeLinecap="round">
    {Array.from({length: 10}, (_, i) => {
      const t = clamp((age - (i % 3) * 2) / 22);
      return <path key={i} transform={`rotate(${i * 36 + 10})`}
        d={`M ${r + 36 * t} 0 h ${24 * Math.sin(Math.PI * t)}`} opacity={1 - t} />;
    })}
  </g>;
}

const towers = [
  [82, 98, 231], [166, 69, 312], [223, 87, 259], [300, 103, 375], [380, 66, 207],
  [434, 92, 459], [514, 71, 272], [572, 91, 331], [650, 73, 415], [709, 83, 242],
  [781, 84, 334], [849, 99, 267],
] as const;

function Skyline({base = 1055, faint = false}: {base?: number; faint?: boolean}) {
  return <g transform={`translate(0 ${base})`} opacity={faint ? 0.32 : 1}>
    <path d="M75 0H956" stroke="#435673" strokeWidth={2} />
    {towers.map(([x, w, h], i) => <g key={x} transform={`translate(${x} ${-h})`}>
      <path d={`M0 ${h}V0H${w}V${h}Z`} fill={i % 2 ? '#202b40' : '#172236'} stroke="#384a66" strokeWidth={2} />
      {i % 3 === 0 && <path d={`M12 0v-21h${w - 24}v21 M${w / 2} -21v-39`} fill="#24324a" stroke="#526280" strokeWidth={2} />}
      {Array.from({length: Math.floor(h / 29) * 2 - 2}, (_, j) => <rect key={j} x={17 + (j % 2) * 27}
        y={23 + Math.floor(j / 2) * 28} width={9} height={12} rx={2} fill={j % 5 === 0 ? AMBER : '#516789'} opacity={j % 5 === 0 ? 0.35 : 0.38} />)}
    </g>)}
  </g>;
}

function Hook({state}: BeatProps) {
  const age = state.age('pair');
  const zoom = 1 + 0.42 * smooth((age + 29) / 94);
  const arc = ease((age + 1) / 23);
  return <>
    <g transform={`translate(${CENTER} 822) scale(${zoom}) translate(${-CENTER} -822)`}>
      <g opacity={blend(1, 0.46, arc)}><Skyline /></g>
      {Array.from({length: 100}, (_, i) => {
        const x = 138 + (i * 139 % 755) + 10 * Math.sin(i * 0.7 + state.local / 24);
        const y = 602 + (i * 67 % 399) + 9 * Math.sin(i + state.local / 33);
        return <circle key={i} cx={x} cy={y} r={2.5 + i % 4} fill={AMBER}
          opacity={(0.3 + i % 5 * 0.12) * (1 - 0.69 * arc)} />;
      })}
      <g style={glow(AMBER)}>
        <path d="M412 845 Q517 664 623 845" fill="none" stroke={AMBER} strokeWidth={3} pathLength={1}
          strokeDasharray={1} strokeDashoffset={1 - arc} />
        {[412, 623].map((x) => <g key={x}>
          <circle cx={x} cy={845} r={18 + 4 * Math.sin(state.local / 17)} fill="none" stroke={AMBER} opacity={0.68} />
          <circle cx={x} cy={845} r={8 + arc * 4} fill={AMBER} />
        </g>)}
      </g>
    </g>
    <g opacity={arc}>
      <Label y={1220} fill={AMBER}>TWO STRANGERS</Label>
      <Label y={1283} size={43} fill={PAPER}>ONE HAIR COUNT</Label>
    </g>
  </>;
}

function Sock({dark = false}: {dark?: boolean}) {
  return <g strokeLinejoin="round" strokeLinecap="round">
    <path d="M-26-68H28V17Q27 40 7 51L-28 68Q-50 77-59 58Q-67 42-49 32L-27 21Z"
      fill={dark ? '#211e23' : '#28528c'} stroke={AMBER} strokeWidth={5} />
    <path d="M-26-49H28M-26-38H28M-52 36Q-33 42-28 66M27 16Q12 11 2 28"
      fill="none" stroke={AMBER} strokeWidth={4} opacity={0.65} />
  </g>;
}

function Bucket({x, y, label, small = false, front = false}: {
  x: number; y: number; label?: string; small?: boolean; front?: boolean;
}) {
  return <g transform={`translate(${x} ${y}) scale(${small ? 0.41 : 1})`}>
    {front ? <>
      <path d="M-128-27H128L100 131Q97 145 77 145H-77Q-97 145-100 131Z" fill="#192e51" stroke={BLUE} strokeWidth={5} />
      <path d="M-128-27Q0 24 128-27" fill="none" stroke={BLUE} strokeWidth={5} />
      {label && <Label x={0} y={100} fill={BLUE} size={37}>{label}</Label>}
    </> : <ellipse cy={-27} rx={128} ry={25} fill="#101a2d" stroke={BLUE} strokeWidth={5} />}
  </g>;
}

function Socks({state}: BeatProps) {
  const collision = state.age('match', state.local - state.age('sock3'));
  const socks = [
    {event: 'sock1', x: 334, dx: -74, dark: true},
    {event: 'sock2', x: 702, dx: 66, dark: false},
    {event: 'sock3', x: 334, dx: 156, dark: true},
  ] as const;
  return <>
    <path d="M126 1074H911" stroke="#293b58" strokeWidth={2} />
    <rect x={170} y={540} width={696} height={145} rx={30} fill="#161f30" stroke="#304058" strokeWidth={2} />
    <path d="M188 624H848" stroke="#293b58" strokeWidth={2} />
    <path d="M471 594H565" stroke="#637694" strokeWidth={7} strokeLinecap="round" />
    {[334, 702].map((x) => <Bucket key={x} x={x} y={915} />)}
    {socks.map(({event, x, dx, dark}, i) => {
      const age = state.age(event);
      if (age < -28) return null;
      const draw = pop(age + 28);
      const flight = smooth((age + 24) / 24);
      const target = x + (i === 0 ? -42 : i === 2 ? 40 : 0);
      const y = blend(644, 856, flight) - Math.sin(Math.PI * flight) * 141;
      const squash = 1 - 0.28 * Math.exp(-Math.max(0, age) / 5) * (age >= 0 ? 1 : 0);
      return <g key={event} opacity={clamp(draw * 2)} transform={`translate(${blend(CENTER + dx, target, flight)} ${y}) rotate(${blend(19, i === 0 ? -19 : 14, flight)}) scale(${draw / Math.sqrt(squash)} ${draw * squash})`}>
        <Sock dark={dark} />
      </g>;
    })}
    {[334, 702].map((x, i) => <Bucket key={x} x={x} y={915} label={i ? 'BLUE' : 'BLACK'} front />)}
    <Circumscribe x={334} y={899} rx={155} ry={174} age={collision} color={MINT} />
    <FlashAround x={334} y={895} r={164} age={collision} color={MINT} />
    {collision >= 0 && <g opacity={ease((collision + 1) / 8)}><Result color={MINT} lit>MATCH!</Result></g>}
    {collision < 0 && <Label y={1267} fill={PAPER}>DRAW WITHOUT LOOKING</Label>}
  </>;
}

function Pigeon({blink = false, angry = false}: {blink?: boolean; angry?: boolean}) {
  return <g strokeLinejoin="round" strokeLinecap="round">
    <path d="M-36 17l-39-22 16 41 36 4" fill="#965a35" stroke={AMBER} strokeWidth={4} />
    <path d="M-19 42v14m32-14v14m-42 0h19m13 0h20" stroke={AMBER} strokeWidth={5} />
    <ellipse cx={-8} cy={11} rx={51} ry={37} fill="#ba6e3c" stroke={AMBER} strokeWidth={4} />
    <path d="M-52 2Q-22-12 8 15Q-22 44-50 20Z" fill="#e58a42" stroke="#713f2c" strokeWidth={3} />
    <path d="M-35 15q13 7 30 3" fill="none" stroke="#7e4c34" strokeWidth={3} />
    <circle cx={29} cy={-22} r={35} fill={AMBER} stroke="#6c3e2e" strokeWidth={4} />
    <path d="M54-20l24 8-24 9Z" fill="#ffd087" stroke="#74462e" strokeWidth={3} />
    {blink ? <path d="M31-22h20" stroke={INK} strokeWidth={4} /> : <>
      <ellipse cx={40} cy={-23} rx={14} ry={16} fill={PAPER} />
      <circle cx={45} cy={-22} r={7} fill={INK} />
      <circle cx={47} cy={-25} r={2.5} fill={PAPER} />
    </>}
    {angry && <path d="M26-40l26 11" stroke={INK} strokeWidth={7} />}
  </g>;
}

function Pigeons({state}: BeatProps) {
  const impact = state.age('squeeze');
  const rule = state.age('rule');
  const holes = [244, 518, 792];
  const lobby = [204, 403, 615, 812];
  return <>
    <path d="M103 1061H932" stroke="#293b58" strokeWidth={2} />
    {holes.map((x, i) => <g key={x} transform={`translate(${x} 828)`}>
      <path d="M-110 202V20a110 105 0 0 1 220 0v182Z" fill="#152744" stroke={BLUE} strokeWidth={4} />
      <path d="M-91 166V23a91 86 0 0 1 182 0v143Z" fill="#0d1729" />
      <rect x={-113} y={161} width={226} height={43} rx={11} fill="#243e67" stroke={BLUE} strokeWidth={3} />
      <Label x={0} y={192} size={28} fill={BLUE}>HOLE {i + 1}</Label>
    </g>)}
    {lobby.map((x, i) => {
      const age = i === 3 ? impact : state.age(`hop${i + 1}`);
      const moving = smooth((age + 23) / 23);
      const endX = i === 3 ? 552 : i === 1 && impact >= 0 ? blend(518, 476, ease(impact / 6)) : holes[i];
      const reject = i === 3 ? Math.sin(Math.PI * clamp((age + 49) / 27)) : 0;
      const bounce = Math.sin(Math.PI * moving);
      const squash = (i === 3 && impact >= 0 ? 0.78 : 1) - (age >= 0 ? 0.19 * Math.exp(-age / 6) : 0);
      const start = pop(state.local - i * 5);
      const y = blend(652, i === 3 ? 910 : 926, moving) - 114 * bounce - 54 * reject;
      return <g key={x} opacity={clamp(start * 1.65)}
        transform={`translate(${blend(x, endX, moving) + reject * 48} ${y}) scale(${start * (i === 3 && impact >= 0 ? 0.78 : 1) / Math.sqrt(squash)} ${start * squash * state.breathing})`}>
        <Pigeon blink={(state.local + i * 29) % 87 < 4} angry={i === 3 && impact >= 0} />
      </g>;
    })}
    {impact >= 0 && <g style={glow(RED)}>
      <Circumscribe x={518} y={900} rx={127} ry={149} age={impact} color={RED} />
    </g>}
    {impact >= 0 && <text x={CENTER} y={1215} textAnchor="middle" fontSize={42} fontWeight={850}>
      <tspan fill={AMBER}>ITEMS (4)</tspan><tspan fill={PAPER}> &gt; </tspan><tspan fill={BLUE}>HOLES (3)</tspan>
    </text>}
    {rule >= 0 && <g opacity={ease((rule + 1) / 12)}>
      <Label y={1294} fill={MINT} size={44}>→ COLLISION</Label>
    </g>}
  </>;
}

const numberFormat = new Intl.NumberFormat('en-US');
function CityProof({state}: BeatProps) {
  const bucketAge = state.age('buckets');
  const populationAge = state.age('population');
  const overflow = state.age('overflow');
  const buckets = Math.round(150_001 * Math.min(1, pop(bucketAge + 38)));
  const population = Math.round(8_300_000 * Math.min(1, pop(populationAge + 27)));
  const zoom = blend(1.13, 1, ease(state.local / 58));
  return <>
    <g transform={`translate(${CENTER} 800) scale(${zoom}) translate(${-CENTER} -800)`}>
      <Skyline base={1000} faint />
      <g style={{fontVariantNumeric: 'tabular-nums'}} textAnchor="middle" fontWeight={860}>
        {bucketAge >= -38 && <>
          <text x={299} y={651} fontSize={73} fill={BLUE}>{numberFormat.format(buckets)}</text>
          <Label x={299} y={700} fill={BLUE}>BUCKETS</Label>
        </>}
        {populationAge >= -27 && <>
          <text x={726} y={651} fontSize={73} fill={AMBER}>{numberFormat.format(population)}</text>
          <Label x={726} y={700} fill={AMBER}>NEW YORKERS</Label>
        </>}
      </g>
      {bucketAge < -38 && <g opacity={ease((state.local - 36) / 16)}>
        <Label y={681} fill={PAPER} size={36}>ASSUME 0–150,000 HAIRS</Label>
        <Label y={734} fill={MUTED}>ONE BUCKET PER POSSIBLE COUNT</Label>
      </g>}
      {Array.from({length: 7}, (_, i) => 172 + i * 115).map((x, i) => <g key={x}
        opacity={ease((bucketAge + 21 - i * 2) / 12)}>
        <Bucket x={x} y={1020} small />
        {Array.from({length: 15}, (_, j) => {
          const t = clamp((populationAge + 10 - j * 2 - i) / 32);
          const scatter = overflow >= 0 ? Math.sin(Math.PI * clamp((overflow + (j % 4) * 3) / 35)) : 0;
          return <circle key={j} cx={x + (j * 33 % 73) - 36 + scatter * ((j % 7) - 3) * 9}
            cy={blend(758 + j % 4 * 13, 1003 - Math.floor(j / 4) * 14, t) - scatter * (j % 6) * 14}
            r={5 + j % 3} fill={AMBER} opacity={ease(t * 3) * (0.65 + (j % 3) * 0.15)} />;
        })}
        <Bucket x={x} y={1020} small front />
      </g>)}
      {overflow >= 0 && <g style={glow(RED)}>
        <rect x={457} y={925} width={120} height={169} rx={27} fill={RED}
          fillOpacity={0.035 + 0.14 * Math.exp(-overflow / 13)} stroke={RED} strokeWidth={3} />
      </g>}
    </g>
    {overflow >= 0 && <g opacity={ease((overflow + 1) / 10)}>
      <Result color={RED}>AT LEAST 56 STRANGERS</Result>
      <Label y={1362} size={29} fill={PAPER}>IN THE SAME BUCKET</Label>
    </g>}
  </>;
}

const inputs = Array.from({length: 16}, (_, i) => i.toString(2).padStart(4, '0'));
const outputs = Array.from({length: 3}, (_, n) =>
  Array.from({length: 2 ** (n + 1)}, (_, i) => i.toString(2).padStart(n + 1, '0')),
).flat();
const chipX = (i: number, columns: number) => CENTER + (i % columns - (columns - 1) / 2) * 106;
const inputY = (i: number) => 624 + Math.floor(i / 8) * 85;
const slotY = (i: number) => 974 + Math.floor(i / 7) * 81;

function Chip({x, y, bits, color, selected = false}: {
  x: number; y: number; bits: string; color: string; selected?: boolean;
}) {
  return <g transform={`translate(${x} ${y})`}>
    <rect x={-47} y={-30} width={94} height={60} rx={13}
      fill={color} fillOpacity={selected ? 0.25 : 0.105} stroke={color} strokeOpacity={selected ? 1 : 0.68}
      strokeWidth={selected ? 4 : 2} />
    <text textAnchor="middle" dominantBaseline="central" fill={color} fontSize={30} fontWeight={800}
      fontFamily="'DejaVu Sans Mono', monospace">{bits}</text>
  </g>;
}

function Zip({state}: BeatProps) {
  const inputAge = state.age('inputs');
  const slotAge = state.age('slots');
  const collision = state.age('collision');
  const glitch = state.age('glitch');
  const special = [5, 11];
  const target = 5;
  const targetX = chipX(target, 7);
  const targetY = slotY(target);
  const mapping = ease((collision + 56) / 34);
  const crash = ease((collision + 22) / 22);
  const jitter = glitch < 0 ? 0 : Math.sin(glitch * 2.3) * Math.max(0, 10 - glitch * 0.65);
  return <>
    {inputAge < -15 && <g opacity={1 - ease((inputAge + 29) / 14)}>
      <g transform={`translate(${CENTER} 754) scale(${state.breathing})`}>
        <rect x={-320} y={-113} width={286} height={220} rx={28} fill={AMBER} fillOpacity={0.1} stroke={AMBER} strokeWidth={3} />
        <rect x={92} y={-80} width={228} height={154} rx={23} fill={BLUE} fillOpacity={0.13} stroke={BLUE} strokeWidth={3} />
        <text x={-177} y={15} textAnchor="middle" fill={AMBER} fontSize={75} fontFamily="monospace" fontWeight={850}>1011</text>
        <text x={207} y={15} textAnchor="middle" fill={BLUE} fontSize={65} fontFamily="monospace" fontWeight={850}>11</text>
        <path d="M-9-3H59m-14-14 14 14-14 14" stroke={PAPER} fill="none" strokeWidth={4} strokeLinecap="round" />
      </g>
      <Label y={1007} fill={PAPER}>SHRINK IT. RESTORE IT EXACTLY.</Label>
    </g>}
    <g opacity={ease((inputAge + 16) / 12)}>
      <Label y={550} fill={AMBER}>16 POSSIBLE 4-BIT FILES</Label>
    </g>
    <g opacity={ease((slotAge + 15) / 13)}>
      <Label y={1121} fill={BLUE}>14 SHORTER SLOTS · 1–3 BITS</Label>
    </g>
    {[1, 3, 10, 14].map((i, order) => {
      const t = ease(mapping * 1.5 - order * 0.13);
      const x = chipX(i, 8);
      const y = inputY(i) + 32;
      const endX = chipX(order * 3, 7);
      const endY = slotY(order * 3) - 33;
      return <path key={i} d={`M${x} ${y} C${x} 843 ${endX} 850 ${endX} ${endY}`}
        fill="none" stroke={BLUE} opacity={collision >= 0 ? 0.15 : 0.45} strokeWidth={3}
        pathLength={1} strokeDasharray={1} strokeDashoffset={1 - t} markerEnd={t > 0.9 ? 'url(#pigeon-blue-arrow)' : undefined} />;
    })}
    {special.map((i) => {
      const x = chipX(i, 8);
      const y = inputY(i) + 32;
      return <path key={i} d={`M${x} ${y} C${x} 820 ${targetX} 829 ${targetX} ${targetY - 36}`}
        stroke={collision >= 0 ? RED : AMBER} fill="none" strokeWidth={4} opacity={crash > 0 ? 0.9 : 0}
        pathLength={1} strokeDasharray={1} strokeDashoffset={1 - crash} markerEnd={crash > 0.95 ? 'url(#pigeon-red-arrow)' : undefined} />;
    })}
    {inputs.map((bits, i) => <g key={bits} opacity={ease((inputAge + 15 - (i % 8) * 2 - Math.floor(i / 8) * 4) / 12)}>
      <Chip x={chipX(i, 8)} y={inputY(i)} bits={bits} color={AMBER} selected={collision >= -17 && special.includes(i)} />
    </g>)}
    {outputs.map((bits, i) => <g key={bits} opacity={ease((slotAge + 14 - (i % 7) * 2 - Math.floor(i / 7) * 5) / 12)}>
      <Chip x={chipX(i, 7)} y={slotY(i)} bits={bits} color={collision >= 0 && i === target ? RED : BLUE}
        selected={collision >= 0 && i === target} />
    </g>)}
    {collision >= -22 && collision < 0 && special.map((i) => {
      const t = smooth((collision + 22) / 22);
      return <circle key={i} cx={blend(chipX(i, 8), targetX, t)} cy={blend(inputY(i) + 34, targetY - 25, t)}
        r={7 + 4 * Math.sin(Math.PI * t)} fill={AMBER} />;
    })}
    <g style={collision >= 0 && glitch < 0 ? glow(RED) : undefined}>
      <Circumscribe x={targetX} y={targetY} rx={67} ry={41} age={collision} color={RED} />
    </g>
    <FlashAround x={targetX} y={targetY} r={62} age={collision} color={RED} />
    {collision >= 0 && glitch < 0 && <Result color={RED}>TWO INPUTS → ONE CODE</Result>}
    {glitch >= 0 && <>
      {glitch < 12 && <g opacity={0.63 - glitch * 0.045}>
        <path d="M127 1240H921m-771 49h710m-618 29h662" stroke={RED} strokeWidth={4} strokeDasharray="160 23 72 26" />
        <g transform={`translate(${-jitter * 2} -9)`}><Label y={1273} fill={RED} size={49}>UNZIP → ???</Label></g>
      </g>}
      <g transform={`translate(${jitter} 0)`}><Result color={RED} lit>UNZIP → ???</Result></g>
      <Label y={1362} fill={PAPER}>WAS IT 1011 OR 0101?</Label>
    </>}
  </>;
}

function Loop({state}: BeatProps) {
  const rule = state.age('finalRule');
  const cards = [
    {label: 'SOCKS', event: 'recapSocks'},
    {label: 'ZIP', event: 'recapZip'},
    {label: 'CITY', event: 'recapCity'},
  ];
  return <>
    {cards.map(({label, event}, i) => {
      const t = pop(state.age(event, i * 19) + 1);
      const x = 237 + i * 281;
      return <g key={label} opacity={clamp(t * 2)}
        transform={`translate(${x} ${blend(843, 801, clamp(t))}) scale(${t * state.breathing})`}>
        <rect x={-121} y={-134} width={242} height={260} rx={30} fill="#192130" stroke="#394a66" strokeWidth={3} />
        {label === 'SOCKS' && <g transform="translate(9 -20) rotate(16) scale(.83)"><Sock /></g>}
        {label === 'CITY' && <g transform="translate(-99 -4) scale(.19)"><Skyline base={200} /></g>}
        {label === 'ZIP' && <g transform="translate(0 -17) scale(1.35)"><Chip x={0} y={0} bits="11" color={BLUE} /></g>}
        <Label x={0} y={91} size={30} fill={PAPER}>{label}</Label>
        <path d="M-13 155l13 13 13-13" fill="none" stroke={MINT} strokeWidth={3} opacity={ease((rule + 17) / 20)} />
      </g>;
    })}
    {rule >= 0 && <g transform={`translate(0 ${15 * (1 - ease(rule / 13))})`} opacity={ease((rule + 1) / 11)}>
      <Result y={1184} color={MINT} lit>
        <tspan fill={AMBER}>ITEMS</tspan><tspan fill={PAPER}> &gt; </tspan><tspan fill={BLUE}>SLOTS</tspan><tspan fill={MINT}> = COLLISION</tspan>
      </Result>
    </g>}
  </>;
}

const beats = {
  hook_nyc: Hook, socks_warmup: Socks, pigeons_rule: Pigeons,
  nyc_proof: CityProof, zip_compression: Zip, loop_payoff: Loop,
};

export function PigeonholeScene({state}: BeatProps) {
  const [chapter, line1, line2, accent] = headings[state.shot.id];
  const Beat = beats[state.shot.id];
  const backgroundX = (state.frame / 9 + state.drift + state.whip) * 0.3;
  const stageX = (state.drift + state.whip) * 0.6;
  return <svg width="1080" height="1920" viewBox="0 0 1080 1920" style={{
    position: 'absolute', inset: 0, fontFamily: "'Lato', 'DejaVu Sans', system-ui, sans-serif",
  }}>
    <defs>
      <radialGradient id="pigeon-stage">
        <stop offset={0} stopColor="#26334b" />
        <stop offset={0.72} stopColor="#182030" stopOpacity={0.66} />
        <stop offset={1} stopColor={INK} stopOpacity={0} />
      </radialGradient>
      <pattern id="pigeon-grid" width={48} height={48} patternUnits="userSpaceOnUse"
        patternTransform={`translate(${backgroundX} ${state.drift * 0.3})`}>
        <path d="M48 0H0V48" fill="none" stroke="#899bb8" strokeWidth={1} opacity={0.08} />
        <circle r={2} fill="#899bb8" opacity={0.32} />
      </pattern>
      {[[BLUE, 'blue'], [RED, 'red']].map(([color, name]) =>
        <marker key={name} id={`pigeon-${name}-arrow`} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={4} markerHeight={4} orient="auto-start-reverse">
          <path d="m0 0 10 5-10 5Z" fill={color} />
        </marker>)}
    </defs>
    <ellipse cx={CENTER + stageX} cy={837} rx={627} ry={720} fill="url(#pigeon-stage)" />
    <rect width={1080} height={1640} fill="url(#pigeon-grid)" opacity={0.7} />
    <path d={`M${96 + stageX} 1138h55m679 0h55M${96 + stageX} 468h55m679 0h55`} stroke="#647795" strokeWidth={2} opacity={0.45} />
    <g transform={`translate(${state.whip + state.drift} 0) translate(${CENTER} 870) scale(${state.scale}) translate(${-CENTER} -870)`}
      style={{filter: state.blur > 0 ? `blur(${state.blur}px)` : undefined}}>
      <Beat state={state} />
    </g>
    <path d="M91 181H149" stroke={accent} strokeWidth={5} strokeLinecap="round" />
    <Label x={166} y={192} size={31} align="start" fill={accent}>{chapter}</Label>
    <text x={86} y={315} fill={PAPER} fontSize={92} letterSpacing={-3} fontWeight={900}>{line1}</text>
    <text x={86} y={413} fill={accent} fontSize={92} letterSpacing={-3} fontWeight={900}>{line2}</text>
  </svg>;
}
