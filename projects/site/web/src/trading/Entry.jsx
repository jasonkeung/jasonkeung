const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function Bars({ rows }) {
  const max = rows[0][1];
  return <dl className="mt-3 grid gap-2 text-sm tabular-nums">
    {rows.map(([label, value]) => <div key={label} className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] items-center gap-3">
      <dt>{label}</dt>
      <dd className="contents">
        <span aria-hidden="true" className="h-2 overflow-hidden bg-(--surface-sunken)">
          <span className="block h-full bg-(--venue)" style={{ width: max ? Math.min(100, 100 * value / max) + '%' : '0%' }} />
        </span>
        <strong className={'min-w-10 text-right ' + (value ? 'text-(--gain)' : 'text-(--text-secondary)')}>{number.format(value)}</strong>
      </dd>
    </div>)}
  </dl>;
}

export default function Entry({ row, ticket }) {
  const d = row.diagnostics;
  const id = row.strategy_id;
  if (id === 'ticket-cash' || id === 'ticket-clock') return null;
  if (!d || !Number.isSafeInteger(ticket ? d.fresh : d.trades)) return <p>Waiting for entry diagnostics.</p>;
  const breakout = id.startsWith('breakout-');
  const rows = ticket ? [
    ['Fresh ticket types', d.fresh], ['In entry window', d.window], ['Prior quote available', d.paired],
    ['Bid rising', d.lift], ['Ask supply shrinking', d.thin], ['Enough bid depth', d.deep],
    ['Cost and resale coverage', d.covered], ...(id === 'ticket-confirmed' ? [['News confirmed', d.confirmed]] : []),
  ] : breakout ? [
    ['Reported trades', d.trades], ['Prior volume available', d.baseline], ['New high', d.high], ['Volume spike too', d.signal],
  ] : [
    ['Reported trades', d.trades], ['At or through our quote', d.eligible], ['Maker fills', row.fill_count],
  ];
  if (!rows.every(([, n]) => Number.isSafeInteger(n) && n >= 0)) return null;
  const blocked = rows.find(row => !row[1]);
  const waiting = {
    'At or through our quote': 'a trade at or through our quote',
    'Maker fills': 'trades to clear the queue',
    'Prior volume available': 'volume in a prior interval',
    'Volume spike too': 'a new high with a volume spike',
    'New high': 'a new high',
    'In entry window': 'events in the entry window',
    'Prior quote available': 'a second fresh quote',
    'Bid rising': 'a stronger bid',
    'Ask supply shrinking': 'fewer tickets offered',
    'Cost and resale coverage': 'an affordable entry with sufficient resale coverage',
    'News confirmed': 'confirmed news',
  };
  return <section className="mb-6 grid items-start gap-5 border-y border-(--border-default) py-5 sm:grid-cols-[1.4fr_1fr] sm:gap-9">
    <div>
      <h3 className="text-xl font-bold">{ticket || breakout ? 'Entry conditions' : 'Fill conditions'}</h3>
      <Bars rows={rows} />
    </div>
    <div className="grid gap-2 text-sm leading-relaxed">
      <strong className={row.halted ? 'text-(--loss)' : 'text-(--venue)'}>
        {row.halted ? 'Strategy halted' : blocked ? 'Waiting for ' + (waiting[blocked[0]] ?? blocked[0].toLowerCase()) : ticket ? 'Signal present' : 'Activity this session'}
      </strong>
      {ticket ? <p>Each step counts ticket types still passing at their latest observation. A purchase needs another qualifying quote after the delay.</p> : <>
        <p>{d.active} of {d.pool} markets selected. {number.format(d.selected_trades)} trades arrived while their markets were selected.</p>
        {breakout ? <p>Signals across the full pool this session. Entry also needs a selected market, a flat position and an executable ask.</p> : <>
          <p>{number.format(d.books)} two-sided updates this session. {d.accepted} orders accepted, {d.canceled} canceled, {d.rejected} rejected.</p>
          <p>{d.resting} resting now · {d.front} first in line · {number.format(d.ahead)} contracts ahead across all quotes.</p>
          {Number.isSafeInteger(d.best) && <div>
            <strong>{d.ready} markets trained</strong> · Best progress {Math.min(30, d.best)}/30
            <div className="mt-1 h-2 bg-(--surface-sunken)" aria-hidden="true">
              <div className="h-full bg-(--gain)" style={{ width: Math.min(100, d.best / 30 * 100) + '%' }} />
            </div>
            <p className="mt-1">Quotes use a fixed width during warmup.</p>
          </div>}
        </>}
      </>}
    </div>
  </section>;
}
