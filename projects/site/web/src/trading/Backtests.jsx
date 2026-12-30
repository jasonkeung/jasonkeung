import { Change, validTime } from './performance';

const scenarios = new Map(Object.entries({
  base: 'Base case', slow: 'Higher latency', probabilistic: 'Probabilistic fills', optimistic: 'Optimistic fills',
  param_minus: 'Lower parameter', param_plus: 'Higher parameter', zero_residual: 'No residual fees',
  slower_transfer: 'Slower transfer', earlier_entry: 'Earlier entry', later_entry: 'Later entry', higher_cost: 'Higher cost',
}));
const flags = new Map(Object.entries({
  short_or_unknown_window: 'Under one hour or unknown duration', sparse_closes: 'Fewer than 30 closes',
  nonpositive: 'No net profit', inspect_profit: 'Review reported profit', open_inventory: 'Open inventory',
  cost_untested: 'Extra costs untested', cost_sensitive: 'Extra costs erase profit',
}));

function explain(flag) {
  const match = flag.match(/^(.+)_(inconclusive|reversal)$/);
  if (match && scenarios.has(match[1])) {
    return scenarios.get(match[1]) + (match[2] === 'reversal' ? ' erases profit' : ' inconclusive');
  }
  return flags.get(flag) ?? flag.replaceAll('_', ' ');
}

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });

function Window({ report, id, ticket }) {
  const audit = report.audit?.[id];
  const labels = ticket ? ['Sold', 'Expired', 'Held'] : ['Fills', 'Round trips', 'After extra cost'];
  const rows = [...scenarios].filter(([key]) => Object.hasOwn(report.scenarios, key));
  return <article className="mt-4">
    <h4 className="font-bold">{validTime(report.start_ms) ? date.format(report.start_ms) : 'Unknown start'} to {date.format(report.end_ms)} UTC</h4>
    {!ticket && validTime(report.saved_ms) && <p className="text-sm text-(--text-secondary)">Saved {date.format(report.saved_ms)} UTC</p>}
    {ticket && <p className="text-sm text-(--text-secondary)">
      {Number.isSafeInteger(report.events) && `${report.events} events. `}
      {Number.isSafeInteger(report.frames) && `${report.frames} observations. `}
      {Number.isSafeInteger(report.confirmed_frames) && `${report.confirmed_frames} confirmed.`}
    </p>}
    <table className="replays mt-3 block w-full table-fixed text-right text-sm wrap-anywhere sm:table">
      <thead className="sr-only sm:not-sr-only"><tr className="bg-(--selection) text-(--venue)">
        <th className="w-1/3 py-2 text-left">Scenario</th><th>Net P&amp;L</th>
        {labels.map(label => <th key={label}>{label}</th>)}
      </tr></thead>
      <tbody className="block sm:table-row-group">{rows.map(([key, label]) => {
        const row = report.scenarios[key]?.[id];
        const counts = ticket ? [row?.sold, row?.expired, row?.inventory] : [row?.fill_count, row?.completed_episodes];
        const metrics = counts.map(count => Number.isSafeInteger(count) ? count : '—');
        if (!ticket) metrics.push(<Change key="cost" value={row?.extra_cost_pnl_usd} />);
        return <tr key={key} className="grid grid-cols-3 gap-1 border-t border-(--border-subtle) px-(--gutter) py-3 sm:table-row">
          <th className="col-span-2 text-left sm:py-2" scope="row">{label}</th>
          {!row ? <td colSpan={4}>Unavailable</td> : <>
            <td className="font-bold"><Change value={ticket ? row.pnl_usd : row.net_pnl_usd} /></td>
            {metrics.map((metric, i) => <td key={labels[i]} className="text-left sm:text-right">
              <span aria-hidden="true" className="block text-xs text-(--text-secondary) sm:hidden">{labels[i]}</span>
              {metric}
            </td>)}
          </>}
        </tr>;
      })}</tbody>
    </table>
    <p className="mt-3 text-sm">
      <strong className="text-(--warning-text)">{Array.isArray(audit) && audit.includes('sparse_closes') ? 'Insufficient evidence. ' : 'Audit. '}</strong>
      {!Array.isArray(audit) ? 'Unavailable' : audit.filter(flag => typeof flag === 'string').map(explain).join('. ') || 'No flags reported'}
    </p>
  </article>;
}

function results(reports, id, ticket) {
  return (Array.isArray(reports) ? reports : []).filter(report =>
    validTime(report?.end_ms) && (report.start_ms == null || (validTime(report.start_ms) && report.start_ms <= report.end_ms)) &&
    [...scenarios.keys()].some(key => Number.isFinite(report.scenarios?.[key]?.[id]?.[ticket ? 'pnl_usd' : 'net_pnl_usd'])))
    .sort((a, b) => (validTime(b.saved_ms) ? b.saved_ms : b.end_ms) - (validTime(a.saved_ms) ? a.saved_ms : a.end_ms));
}

export function ReplayResult({ reports, id, ticket }) {
  const field = ticket ? 'pnl_usd' : 'net_pnl_usd';
  const latest = results(reports, id, ticket).find(report => Number.isFinite(report.scenarios.base?.[id]?.[field]));
  if (!latest) return <span className="text-(--text-secondary)">{ticket ? 'Pending' : 'No saved run'}</span>;
  const row = latest.scenarios.base[id];
  const count = ticket ? row.bought : row.fill_count;
  return <span title={'Base case ending ' + date.format(latest.end_ms) + ' UTC'}>
    <Change value={row[field]} />
    {Number.isSafeInteger(count) && <span className="ml-1 text-xs text-(--text-secondary)">{count} {ticket ? 'bought' : 'fills'}</span>}
  </span>;
}

export default function Backtests({ reports, id, ticket }) {
  const windows = results(reports, id, ticket);
  return <section id="backtests" className="mt-8 scroll-mt-4 border-t border-(--border-default) pt-6">
    <h3 className="text-xl font-bold">Historical backtests</h3>
    {!windows.length ? <p>No historical results available for this strategy.</p> : <>
      <p>Replay results are separate from live paper returns. {ticket
        ? 'Every 12 hours we replay up to 14 days of ticket history. These windows overlap.'
        : 'US backtests run on demand using recorded trades and order books. Check the dates below. Saved results can predate the current strategy.'}</p>
      <Window report={windows[0]} id={id} ticket={ticket} />
      {windows.length > 1 && <details>
        <summary className="cursor-pointer py-4 font-bold">Earlier runs ({windows.length - 1})</summary>
        {windows.slice(1).map((report, i) => <Window key={i} report={report} id={id} ticket={ticket} />)}
      </details>}
    </>}
  </section>;
}
