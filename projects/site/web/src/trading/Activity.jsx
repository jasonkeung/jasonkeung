import { useId, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Change, dollars, money, rate, validTime } from './performance';

const time = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const labels = new Map(Object.entries({
  accepted: 'Order accepted', canceled: 'Order canceled', replaced: 'Quote updated',
  rejected: 'Order rejected', replace_rejected: 'Update rejected',
  submit_buy: 'Buy submitted', submit_sell: 'Sale submitted', cancel_buy: 'Buy canceled',
  cancel_sell: 'Sale canceled', buy: 'Bought', sell: 'Sold', expire: 'Expired unsold', release: 'Payout released', settle: 'Settled',
}));
const reasons = new Map(Object.entries({
  clock: 'Entry window', pressure: 'Supply pressure', confirmed: 'News confirmed',
  deadline: 'Event approaching', target: 'Profit target', stop: 'Loss limit', timeout: 'Timed out',
  missing_or_invalid: 'No usable quote', exit_withdrawn: 'Exit conditions changed',
  entry_withdrawn: 'Entry conditions changed', schedule_change: 'Schedule changed',
  expired: 'Event started', unsold: 'Full cost written off', payout: 'Cash available',
}));
const weatherReasons = new Map(Object.entries({
  confirmed: 'Quote confirmed', unconfirmed: 'Quote unconfirmed', target_or_timeout: 'Target bid or time limit',
  yes: 'Outcome YES', no: 'Outcome NO', void: 'Voided', elimination: 'Elimination', lag: 'Price lag',
  revision: 'Forecast revision', nowcast: 'Nowcast',
}));
const isFill = item => item.action === 'buy' || item.action === 'sell';
const isTrade = item => isFill(item) || item.action === 'expire' || item.action === 'settle';

function Trade({ item, venue }) {
  const ticket = venue === 'crowdvolt';
  const unit = ticket ? 'ticket' : venue === 'weather' ? 'NO contract' : 'contract';
  const price = item.price_usd ?? item.price;
  const quantity = item.quantity;
  const limit = ['accepted', 'replaced', 'submit_buy', 'submit_sell', 'cancel_buy', 'cancel_sell'].includes(item.action);
  const side = limit && ['buy', 'sell'].includes(item.side) && !item.action.includes(item.side) ? item.side : '';
  return <div className="min-w-0 wrap-anywhere">
    <strong>{labels.get(item.action)}{side && ' ' + side}</strong>
    {typeof item.instrument === 'string' && <span className="ml-2">{' '}{item.instrument}</span>}
    <div className="text-sm text-(--text-secondary)">
      {Number.isFinite(quantity) && <>{quantity} {unit}{quantity !== 1 && 's'}</>}
      {Number.isFinite(price) && <> {limit ? 'limit ' : ''}at {ticket ? dollars.format(price) : +(price * 100).toFixed(4) + '¢'}</>}
    </div>
    {venue === 'copy' && item.action === 'buy' && Number.isFinite(item.leader_price) && <p className="text-sm">Leader paid {+(item.leader_price * 100).toFixed(3)}¢, {Math.round((item.at - item.leader_ms) / 1000)}s earlier</p>}
    {Number.isFinite(item.trade_pnl) && <div className="text-sm">{ticket ? 'Ticket' : 'Trade'} P&amp;L <Change value={item.trade_pnl} /></div>}
  </div>;
}

function History({ row, events, venue }) {
  const clip = useId();
  const [picked, setPicked] = useState(null);
  const samples = new Map();
  for (const point of Array.isArray(row.history) ? row.history : []) {
    if (Array.isArray(point) && validTime(point[0]) && Number.isFinite(point[1])) {
      samples.set(point[0], { at: point[0], pnl: point[1], trades: [] });
    }
  }
  for (const item of events) {
    if (!isTrade(item)) continue;
    if (!samples.has(item.at) && Number.isFinite(item.pnl)) {
      samples.set(item.at, { at: item.at, pnl: item.pnl, trades: [] });
    }
    samples.get(item.at)?.trades.push(item);
  }
  const points = [...samples.values()].sort((a, b) => a.at - b.at);
  if (!points.length) return <p className="py-4 text-(--text-secondary)">No return history available yet.</p>;
  const start = points[0].at;
  const end = points.at(-1).at;
  const values = points.map(p => p.pnl);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const capital = row.final_equity_usd - row.net_pnl_usd;
  const x = t => end === start ? 500 : 20 + 960 * (t - start) / (end - start);
  const y = v => high === low ? 90 : 164 - (v - low) / (high - low) * 148;
  const line = points.map(p => [x(p.at), y(p.pnl)].join(',')).join(' ');
  const current = samples.get(picked) ?? points.at(-1);
  const index = points.indexOf(current);
  const change = capital > 0 ? current.pnl / capital : null;
  const trades = points.filter(p => p.trades.length);
  const previous = trades.findLast(p => p.at < current.at);
  const next = trades.find(p => p.at > current.at);
  function inspect(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const position = (event.clientX - rect.left) / rect.width * 1000;
    const distance = p => Math.abs(x(p.at) - position);
    const nearest = list => list.reduce((a, b) => distance(a) < distance(b) ? a : b);
    const trade = trades.length && nearest(trades);
    const point = trade && distance(trade) * rect.width / 1000 < 8 ? trade : nearest(points);
    setPicked(point.at === end ? null : point.at);
  }
  function navigate(event) {
    const to = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1,
      ArrowUp: index + 1, Home: 0, End: points.length - 1 }[event.key];
    if (to == null) return;
    event.preventDefault();
    setPicked(points[Math.max(0, Math.min(points.length - 1, to))].at);
  }
  return <figure className="bg-(--surface-card) p-(--gutter)">
    <div className="flex items-start justify-between gap-2">
      <div>
        <h3 className="text-xl font-bold">Paper return</h3>
        <time className="text-sm text-(--text-secondary)" dateTime={new Date(current.at).toISOString()}>{time.format(current.at)}</time>
      </div>
      {points.length > 1 && <Button variant="outline" size="sm" disabled={index === points.length - 1}
        onClick={() => setPicked(null)}>Latest</Button>}
    </div>
    <div className="flex flex-wrap items-baseline gap-x-3 text-2xl font-bold sm:text-3xl">
      <Change value={current.pnl} />
      {change !== null && <span className="text-lg"><Change value={change * 100} percent /></span>}
    </div>
    <div role="slider" tabIndex={0} aria-label="Inspect paper return" aria-valuemin={0} aria-valuemax={points.length - 1}
      aria-valuenow={index} aria-valuetext={time.format(current.at) + ' ' + money.format(current.pnl) + (change === null ? '' : ' ' + rate.format(change))}
      className="relative cursor-crosshair touch-pan-y" onKeyDown={navigate}
      onPointerMove={inspect} onClick={inspect}>
      <svg viewBox="0 0 1000 180" preserveAspectRatio="none" className="h-44 w-full"
        role="img" aria-label={`Net P&L from ${money.format(values[0])} to ${money.format(values.at(-1))}`}>
        <clipPath id={clip + '-gain'}><rect width="1000" height={y(0) - 1} /></clipPath>
        <clipPath id={clip + '-loss'}><rect width="1000" y={y(0) + 1} height="180" /></clipPath>
        {['gain', 'loss'].map(side => <polygon key={side}
          points={`${x(start)},${y(0)} ${line} ${x(end)},${y(0)}`} fill={`var(--${side})`}
          fillOpacity="0.12" clipPath={`url(#${clip}-${side})`} />)}
        <path d={`M0 ${y(0)} H1000`} stroke="var(--text-secondary)" strokeDasharray="5 5" />
        <path d={`M${x(current.at)} 0 V180`} stroke="var(--venue)" strokeOpacity="0.5" />
        <g fill="none" strokeWidth="2">
          <polyline points={line} stroke="currentColor" vectorEffect="non-scaling-stroke" />
          {['gain', 'loss'].map(side => <polyline key={side} points={line} stroke={`var(--${side})`}
            vectorEffect="non-scaling-stroke" clipPath={`url(#${clip}-${side})`} />)}
        </g>
      </svg>
      {[...trades.filter(p => p !== current), current].map(p =>
        <span key={p.at} aria-hidden="true" className={'absolute -translate-x-1/2 -translate-y-1/2 bg-(--venue) ' +
          (p !== current ? 'size-2' : p.trades.length ? 'size-3 ring-2 ring-(--surface-card)' : 'h-3 w-0.5')}
          style={{ left: x(p.at) / 10 + '%', top: y(p.pnl) / 1.8 + '%' }} />)}
    </div>
    <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-(--text-secondary)">
      <span>{time.format(start)}</span>
      <span>Low {money.format(Math.min(...values))} / High {money.format(Math.max(...values))}</span>
      {end !== start && <span>{time.format(end)}</span>}
    </figcaption>
    {!!trades.length && <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
      <div aria-live="polite" className="min-w-0 flex-1 basis-64">
        {current.trades.length ? current.trades.map((item, i) => <Trade key={i} item={item} venue={venue} />)
          : ['btc', 'weather', 'copy'].includes(venue) ? 'Select a square to inspect a trade or settlement.' : 'Select a square to inspect a trade or expiry.'}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!previous} onClick={() => setPicked(previous.at)}>Previous trade</Button>
        <Button size="sm" variant="outline" disabled={!next} onClick={() => setPicked(next.at)}>Next trade</Button>
      </div>
    </div>}
  </figure>;
}

function explanation(item, venue) {
  const descriptions = ['btc', 'weather', 'copy'].includes(venue) ? weatherReasons : reasons;
  const details = [];
  if (typeof item.role === 'string') details.push(item.role);
  if (typeof item.reason === 'string') details.push(descriptions.get(item.reason) ?? item.reason.replaceAll('_', ' '));
  if (Number.isFinite(item.fee) && item.fee) details.push(`${item.fee < 0 ? 'Rebate' : 'Fee'} ${dollars.format(Math.abs(item.fee))}`);
  return details.join(', ');
}

export default function Activity({ row, venue }) {
  const [fills, setFills] = useState(false);
  const [limit, setLimit] = useState(6);
  const activity = Array.isArray(row.activity) ? row.activity.filter(item => labels.has(item?.action) && validTime(item.at)) : [];
  const events = fills ? activity.filter(isFill) : activity;
  return <section>
    <History row={row} events={activity} venue={venue} />
    <p className="mt-2 text-sm text-(--text-secondary)">
      {venue === 'copy' ? 'Unmatched positions use the current bid after fees. Missing depth is marked at zero.' : venue === 'btc' ? 'Pairs are marked at $1. Unmatched units use available bids after fees, or zero when no bid is available.' : venue === 'weather' ? 'Open contracts use the bid after modeled fees, or zero without a usable bid. Squares mark trades and settlements.'
        : venue === 'crowdvolt' ? 'NYC ticket resale via Tickr. Open tickets use the latest usable bid. The stress test adds 5% plus $0.25 per side. Quoted fees are unverified.'
        : 'Session P&L includes open positions and fees. The line connects 15-minute samples and available trade marks.'}
      {' '}Actions in one update share its closing P&amp;L.
    </p>
    <div id="activity" className="mt-5 flex scroll-mt-4 items-center justify-between gap-2">
      <h3 className="text-xl font-bold">Recent activity</h3>
      <Button variant={fills ? 'secondary' : 'outline'} size="sm" aria-pressed={fills}
        onClick={() => { setFills(!fills); setLimit(6); }}>Fills only</Button>
    </div>
    {!events.length ? <p>{!row.activity ? 'Activity history unavailable.' : fills ? 'No recent fills.' : 'No orders recorded yet.'}</p> :
      <ol aria-label="Recent activity">{events.slice(0, limit).map((item, index) => <li key={item.at + '-' + index}
        className="grid bg-(--surface-card) px-(--gutter) grid-cols-[1fr_auto] items-center gap-x-3 border-t border-(--border-subtle) py-3 sm:grid-cols-[12rem_1fr_auto]">
        <time dateTime={new Date(item.at).toISOString()} className="text-xs text-(--text-secondary) sm:text-sm">{time.format(item.at)}</time>
        <div className="col-start-1 min-w-0 wrap-anywhere sm:col-start-2 sm:row-start-1">
          <Trade item={item} venue={venue} />
          <div className="text-sm text-(--text-secondary)">{explanation(item, venue)}</div>
        </div>
        <div className="col-start-2 row-span-2 row-start-1 text-right sm:col-start-3 sm:row-span-1">
          <span className="block text-xs text-(--text-secondary)">Net P&amp;L</span>
          <Change value={item.pnl} />
        </div>
      </li>)}</ol>}
    {events.length > limit && <Button variant="outline" className="mt-3" onClick={() => setLimit(limit + 10)}>Show more</Button>}
  </section>;
}
