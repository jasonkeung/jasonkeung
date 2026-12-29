import { useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';

const money = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 4, signDisplay: 'exceptZero',
});
const time = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const labels = new Map(Object.entries({
  accepted: 'Order accepted', canceled: 'Order canceled', replaced: 'Quote updated',
  rejected: 'Order rejected', replace_rejected: 'Update rejected',
  submit_buy: 'Buy submitted', submit_sell: 'Sale submitted', cancel_buy: 'Buy canceled',
  cancel_sell: 'Sale canceled', buy: 'Bought', sell: 'Sold', expire: 'Expired unsold', release: 'Payout released',
}));
const reasons = new Map(Object.entries({
  clock: 'Entry window', pressure: 'Supply pressure', confirmed: 'News confirmed',
  deadline: 'Event approaching', target: 'Profit target', stop: 'Loss limit', timeout: 'Timed out',
  missing_or_invalid: 'No usable quote', exit_withdrawn: 'Exit conditions changed',
  entry_withdrawn: 'Entry conditions changed', schedule_change: 'Schedule changed',
  expired: 'Event started', unsold: 'Full cost written off', payout: 'Cash available',
}));
const color = value => value > 0 ? 'text-(--accent-moss-deep)' : value < 0 ? 'text-(--state-danger)' : '';

function History({ points }) {
  if (points.length < 2) return null;
  const start = points[0][0];
  const end = points.at(-1)[0];
  const values = points.map(p => p[1]);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const y = v => high === low ? 45 : 85 - (v - low) / (high - low) * 80;
  const line = points.map(([t, v]) => [1000 * (t - start) / Math.max(1, end - start), y(v)].join(',')).join(' ');
  return <figure className="my-4">
    <svg viewBox="0 0 1000 90" preserveAspectRatio="none" className={'h-24 w-full ' + color(values.at(-1))}
      role="img" aria-label={`Net P&L from ${money.format(values[0])} to ${money.format(values.at(-1))}`}>
      <path d={`M0 ${y(0)} H1000`} stroke="var(--border-default)" strokeDasharray="5 5" />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
    <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-(--text-secondary)">
      <span>{time.format(start)}</span>
      <span>Low {money.format(Math.min(...values))} / High {money.format(Math.max(...values))}</span>
      <span>{time.format(end)}</span>
    </figcaption>
  </figure>;
}

function explanation(item) {
  const details = [];
  if (Number.isFinite(item.quantity) && Number.isFinite(item.price)) {
    details.push(`${item.quantity} contracts at ${+(item.price * 100).toFixed(4)}¢`);
  }
  if (item.role) details.push(item.role);
  if (item.reason) details.push(reasons.get(item.reason) ?? item.reason.replaceAll('_', ' '));
  if (item.fee) details.push(`${item.fee < 0 ? 'Rebate' : 'Fee'} $${+Math.abs(item.fee).toFixed(6)}`);
  return details.join(', ');
}

export default function Activity({ row, ticket }) {
  const [fills, setFills] = useState(false);
  const [limit, setLimit] = useState(6);
  const history = (row.history ?? []).filter(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
  const events = (row.activity ?? []).filter(item => labels.has(item?.action) && Number.isFinite(item.at) &&
    (!fills || item.action === 'buy' || item.action === 'sell'));
  return <section className="mt-7 border-t border-(--border-default) pt-6">
    <div className="flex flex-wrap items-baseline justify-between gap-3">
      <h3 className="text-xl font-bold">Net P&amp;L</h3>
      <strong className={'text-2xl ' + color(row.net_pnl_usd)}>{money.format(row.net_pnl_usd)}</strong>
    </div>
    <History points={history} />
    <div className="mt-5 flex items-center justify-between gap-2">
      <h3 className="text-xl font-bold">Recent activity</h3>
      <Button variant={fills ? 'secondary' : 'outline'} size="sm" aria-pressed={fills}
        onClick={() => { setFills(!fills); setLimit(6); }}>Fills only</Button>
    </div>
    <p className="my-3 text-sm text-(--text-secondary)">
      {ticket ? 'P&L includes open tickets marked at the latest usable bid. Actions in the same update share a closing balance.'
        : 'P&L includes open positions and fees for this session. The chart samples every 15 minutes.'}
    </p>
    {!events.length ? <p>{!row.activity ? 'Activity history unavailable.' : fills ? 'No recent fills.' :
      row.strategy_id === 'ticket-cash' ? 'The cash control places no orders.' : 'No orders recorded yet.'}</p> :
      <ol>{events.slice(0, limit).map((item, index) => <li key={item.at + '-' + index}
        className="grid grid-cols-[1fr_auto] items-center gap-x-3 border-t border-(--border-default) py-3 sm:grid-cols-[12rem_1fr_auto]">
        <time dateTime={new Date(item.at).toISOString()} className="text-xs text-(--text-secondary) sm:text-sm">{time.format(item.at)}</time>
        <div className="col-start-1 sm:col-start-2 sm:row-start-1">
          <strong>{labels.get(item.action)}</strong>
          <div className="text-sm text-(--text-secondary)">{explanation(item)}</div>
          {Number.isFinite(item.trade_pnl) && <div className={'text-sm ' + color(item.trade_pnl)}>
            Ticket P&amp;L {money.format(item.trade_pnl)}
          </div>}
        </div>
        <div className="col-start-2 row-span-2 row-start-1 text-right sm:col-start-3 sm:row-span-1">
          <span className="block text-xs text-(--text-secondary)">Net P&amp;L</span>
          <span className={color(item.pnl)}>{Number.isFinite(item.pnl) ? money.format(item.pnl) : '—'}</span>
        </div>
      </li>)}</ol>}
    {events.length > limit && <Button variant="outline" className="mt-3" onClick={() => setLimit(limit + 10)}>Show more</Button>}
  </section>;
}
