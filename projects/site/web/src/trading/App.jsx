import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import Activity from './Activity';
import Research, { notes, ticketNames } from './Research';
import Entry from './Entry';
import Backtests, { ReplayResult } from './Backtests';
import { Change, dollars, validTime } from './performance';
import demo from './demo.json';
import './trading.css';

const names = new Map([
  ...ticketNames,
  ['adaptive-30s', 'Adaptive maker (30s)'],
  ['adaptive-2m', 'Adaptive maker (2m)'],
  ['touch-maker', 'Best bid and ask'],
  ['breakout-60s', 'Fast breakout (60s)'],
  ['inventory-mm', 'Inventory market maker'],
  ['lead-lag-maker', 'Lead–lag maker'],
  ['lead-lag-taker', 'Lead–lag taker'],
  ['breakout-baseline', 'Volume breakout'],
]);
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const name = row => names.get(row.strategy_id) ?? row.strategy_id;
const fields = Object.keys(demo.strategies[0]).filter(key => !['strategy_id', 'halted', 'win_rate'].includes(key));

export function validSnapshot(data) {
  const ids = new Set();
  return data?.source === 'paper' && Number.isSafeInteger(data.as_of_ms) && data.as_of_ms > 0 &&
    data.as_of_ms <= Date.now() + 5000 && Array.isArray(data.strategies) &&
    data.strategies.every(row => {
      if (typeof row?.strategy_id !== 'string' || !row.strategy_id.trim() || ids.has(row.strategy_id)) return false;
      ids.add(row.strategy_id);
      return typeof row.halted === 'boolean' && fields.every(key => Number.isFinite(row[key])) &&
        (row.win_rate === null || Number.isFinite(row.win_rate));
    });
}

export function validTickets(data) {
  const keys = ['final_equity_usd', 'net_pnl_usd', 'fees_paid_usd', 'return_on_capital_pct', 'max_drawdown_usd',
    'fill_count', 'bought', 'sold', 'expired', 'inventory', 'realized_usd'];
  return data?.source === 'crowdvolt-paper' && Number.isSafeInteger(data.as_of_ms) && data.as_of_ms > 0 &&
    data.as_of_ms <= Date.now() + 5000 && Number.isSafeInteger(data.usable_books) && Number.isSafeInteger(data.failures) &&
    Array.isArray(data.strategies) && data.strategies.length >= ticketNames.size &&
    data.strategies.every(row => typeof row?.strategy_id === 'string' && /^ticket-[a-z0-9][a-z0-9_-]{0,47}$/.test(row.strategy_id) && keys.every(key => Number.isFinite(row[key]))) &&
    new Set(data.strategies.map(row => row.strategy_id)).size === data.strategies.length &&
    [...ticketNames.keys()].every(id => data.strategies.some(row => row.strategy_id === id));
}

function useFeed(ticket) {
  const [feed, setFeed] = useState({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function poll() {
      try {
        const response = await fetch(ticket ? '/trading/tickets.json' : '/trading/current.json', {
          headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (response.status === 204 || response.status === 404) {
          setFeed(old => old.data ? { ...old, status: 'error' } : { status: 'empty' });
        } else {
          if (!response.ok) throw new Error();
          const data = await response.json();
          if (!(ticket ? validTickets(data) : validSnapshot(data))) throw new Error();
          setFeed({ status: 'ready', data });
        }
      } catch {
        if (!controller.signal.aborted) setFeed(old => ({ ...old, status: 'error' }));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 30000);
      }
    }
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [ticket]);
  return feed;
}

function Detail({ row, ticket, synthetic, backtests }) {
  const heading = useRef(null);
  const location = useLocation();
  const [params] = useSearchParams();
  const selected = params.get('strategy');
  useEffect(() => {
    if (!location.hash && selected === row.strategy_id) heading.current?.focus();
  }, [selected, row.strategy_id, location]);
  const metrics = ticket ? [
    ['Equity', dollars.format(row.final_equity_usd)],
    ['Realized P&L', <Change value={row.realized_usd} />],
    ['Modeled fees', dollars.format(row.fees_paid_usd)],
    ['Bought', row.bought], ['Sold', row.sold], ['Held', row.inventory], ['Expired', row.expired],
  ] : [
    ['Equity', dollars.format(row.final_equity_usd)],
    ['Fees', dollars.format(row.fees_paid_usd)],
    ['Rebates', dollars.format(row.rebates_earned_usd)],
    ['Orders', row.total_submitted_orders.toLocaleString()],
    ['Fill rate', row.total_submitted_orders ? percent.format(row.fill_rate) : '—'],
    ['Round trips', row.completed_episodes.toLocaleString()],
    ['Win rate', row.win_rate == null ? '—' : percent.format(row.win_rate)],
  ];
  const brief = notes.get(row.strategy_id)?.[0];
  const closes = ticket ? row.sold + row.expired : row.completed_episodes;
  return <section className="mt-8">
    <div className="flex items-center justify-between gap-3">
      <h2 ref={heading} tabIndex={-1} className="scroll-mt-4 font-(family-name:--font-display) text-3xl font-bold wrap-anywhere uppercase sm:text-4xl">{name(row)}</h2>
      <a href="#strategies" className="inline-flex shrink-0 items-center gap-1 py-3 text-sm text-(--venue) underline underline-offset-4">
        Compare <ArrowUp size={16} aria-hidden="true" />
      </a>
    </div>
    {brief && <p className="mt-1">{brief}</p>}
    <div className="flex flex-wrap gap-x-5 text-sm font-bold text-(--venue) underline underline-offset-4">
      {!synthetic && <a className="py-3" href="#activity">Activity</a>}
      <a className="py-3" href="#research">Research notes</a>
      {!synthetic && <a className="py-3" href="#backtests">Backtests</a>}
    </div>
    {!synthetic && <Entry row={row} ticket={ticket} />}
    {!synthetic && <Activity key={row.strategy_id} row={row} ticket={ticket} />}
    <dl className="mt-6 grid grid-cols-2 gap-4 bg-(--wash) p-(--gutter) sm:grid-cols-4">
      {[...metrics, ['Max drawdown', drawdown(row, ticket)]].map(([label, value]) => <div key={label}>
        <dt className="text-sm text-(--text-secondary)">{label}</dt>
        <dd className="text-xl font-bold wrap-anywhere">{value}</dd>
      </div>)}
    </dl>
    {closes < 30 &&
      <p className="mt-4"><strong className="text-(--warning-text)">Insufficient evidence.</strong> Only {closes} {ticket ? 'sales or expiries' : 'completed round trips'} recorded.</p>}
    {row.strategy_id.startsWith('adaptive-') && Number.isSafeInteger(row.training_samples) &&
      <p className="mt-2 text-(--text-secondary)">{row.training_samples.toLocaleString()} training samples across markets. Each market needs 30 samples before quotes adapt.</p>}
    <Research row={row} demo={synthetic} />
    {!synthetic && <Backtests reports={backtests} id={row.strategy_id} ticket={ticket} />}
  </section>;
}

function drawdown(row, ticket) {
  return ticket ? dollars.format(row.max_drawdown_usd) : percent.format(row.max_drawdown_pct / 100);
}

function Results({ strategies, ticket = false, synthetic = false, backtests }) {
  const [params] = useSearchParams();
  const rows = strategies.filter(row => !ticket || !['ticket-cash', 'ticket-clock'].includes(row.strategy_id))
    .sort((a, b) => b.net_pnl_usd - a.net_pnl_usd);
  const [initial] = useState(() => rows[0]?.strategy_id);
  if (!rows.length) return <p>No paper strategies reported.</p>;
  const selected = rows.find(row => row.strategy_id === params.get('strategy')) ??
    rows.find(row => row.strategy_id === initial) ?? rows[0];
  const count = row => ticket ? row.inventory : row.total_submitted_orders;
  const scale = Math.max(...rows.map(count));
  return <>
    <table id="strategies" className="ledger scroll-mt-4 w-full table-fixed text-right wrap-anywhere text-sm md:text-base">
      <caption className="sr-only">Strategy results ranked by net profit in US dollars</caption>
      <thead>
        <tr>
          <th className="w-[46%] text-left sm:w-[33%]">Strategy</th>
          <th className="w-[26%] sm:w-[14%]">Net P&amp;L</th>
          <th className="w-[28%] sm:w-[12%]">Return</th>
          <th className="hidden w-[17%] sm:table-cell">Max drawdown</th>
          <th className="hidden w-[14%] sm:table-cell">{ticket ? 'Held' : 'Orders'}</th>
          <th className="count hidden w-[10%] sm:table-cell">Fills</th>
        </tr>
      </thead>
      <tbody>{rows.map(row => {
        const pnl = row.net_pnl_usd;
        return <tr key={row.strategy_id}
          onClick={event => {
            if (!event.target.closest('a')) event.currentTarget.querySelector('a').click();
          }}
          className="cursor-pointer focus-within:outline-2">
          <th scope="row" className="py-1 text-left wrap-anywhere">
            <Link to={(ticket ? '?venue=crowdvolt&' : '?') + 'strategy=' + encodeURIComponent(row.strategy_id)} preventScrollReset
              aria-current={selected === row ? 'true' : undefined}
              className="flex min-h-8 items-center gap-1">
              {selected === row ? <ChevronDown size={16} className="shrink-0" aria-hidden="true" /> :
                <ChevronRight size={16} className="shrink-0" aria-hidden="true" />}
              {name(row)}
            </Link>
            {!synthetic && <span className="ml-5 mb-1 block text-xs font-normal">
              <span className="text-(--text-secondary)">Backtest </span>
              <ReplayResult reports={backtests} id={row.strategy_id} ticket={ticket} />
            </span>}
            {row.halted && <span className="ml-5 text-(--loss)">Halted</span>}
            <span className="ml-5 mb-2 block text-xs font-normal text-(--text-secondary) sm:hidden">
              <span className="max-[374px]:hidden">{count(row).toLocaleString()} {ticket ? 'held' : 'orders'}, </span>
              {row.fill_count} fills
            </span>
          </th>
          <td className="font-bold"><Change value={pnl} /></td>
          <td><Change value={row.return_on_capital_pct} percent /></td>
          <td className="hidden sm:table-cell">{drawdown(row, ticket)}</td>
          <td className="hidden sm:table-cell">
            <div className="flex items-center justify-end gap-2">
              {scale > 0 && <span aria-hidden="true" className="hidden h-2 flex-1 bg-(--surface-sunken) md:block">
                <span className="block h-full bg-(--venue)" style={{ width: count(row) / scale * 100 + '%' }} />
              </span>}
              <span className="shrink-0" style={{ minWidth: scale.toLocaleString().length + 'ch' }}>{count(row).toLocaleString()}</span>
            </div>
          </td>
          <td className="count hidden sm:table-cell">{row.fill_count.toLocaleString()}</td>
        </tr>;
      })}</tbody>
    </table>
    <Detail row={selected} ticket={ticket} synthetic={synthetic} backtests={backtests} />
  </>;
}

export default function Trading() {
  const [params] = useSearchParams();
  const ticket = params.get('venue') === 'crowdvolt';
  return <Venue key={String(ticket)} ticket={ticket} />;
}

const captureLabels = new Map([
  ['off', 'US feed recording is off.'],
  ['starting', 'US feed recording is starting.'],
  ['recording', 'Timed US feed recording is active.'],
  ['storage_limit', 'US feed recording stopped at the storage limit.'],
  ['error', 'US feed recording failed.'],
]);

function ArchiveStatus({ archive }) {
  const { bytes, budget_bytes: budget, latest } = archive;
  const start = latest?.start_ms;
  const end = latest?.end_exclusive_ms;
  return <p>
    {captureLabels.get(archive.capture) ?? 'US feed recording status unavailable.'}
    {validTime(start) && validTime(end) && end > start
      ? ` Latest saved interval from ${new Date(start).toLocaleString()} through ${new Date(end - 1).toLocaleString()}.`
      : archive.spans === 0 && ' No saved replay intervals.'}
    {Number.isSafeInteger(bytes) && Number.isSafeInteger(budget) &&
      ` Total paper storage is ${Math.ceil(bytes / 1e6)} MB. Recording budget is ${budget / 1e6} MB.`}
  </p>;
}

function Venue({ ticket }) {
  const { status, data } = useFeed(ticket);
  const stale = data && Date.now() - data.as_of_ms > (ticket ? 1800000 : 120000);
  return <div data-venue={ticket ? 'tickets' : 'markets'} className="jk-design trading min-h-dvh bg-(--surface-page) font-(family-name:--font-body) text-(--text-primary)">
    <main className="mx-auto max-w-5xl px-4 py-5 tabular-nums sm:px-8 sm:py-8">
      <Link to="/" className="inline-flex items-center gap-2 hover:underline"><ArrowLeft size={16} aria-hidden="true" />Jason Keung</Link>
      <header className="mt-4 flex flex-col gap-4 min-[850px]:flex-row min-[850px]:items-center min-[850px]:justify-between">
        <h1 className="font-(family-name:--font-display) text-[clamp(2rem,12vw,3rem)] leading-none font-bold tracking-tight uppercase sm:text-6xl">Paper <span className="text-(--venue)">trading</span></h1>
        <nav aria-label="Trading venue" className="flex self-start bg-(--surface-card) max-sm:w-full min-[850px]:self-center">
          {[[false, 'Polymarket US', '/trading'], [true, 'CrowdVolt', '/trading?venue=crowdvolt']].map(([active, label, url]) =>
            <Link key={label} to={url} preventScrollReset aria-current={ticket === active ? 'page' : undefined}
              className="venue-link">{label}</Link>)}
        </nav>
      </header>
      <div role="status" className="my-3 text-sm text-(--text-secondary)">
        {status === 'loading' && 'Loading paper results…'}
        {ticket && status === 'empty' && 'Waiting for the first CrowdVolt snapshot.'}
        {!ticket && status === 'empty' && <><strong>Synthetic replay.</strong> No paper feed connected. Each strategy started with $1,000.</>}
        {status === 'error' && <strong className="text-(--loss)">Paper feed unavailable. Retrying automatically. </strong>}
        {stale && <strong className="text-(--loss)">Delayed feed. </strong>}
        {data && <>{stale || status === 'error' ? 'Last known results' : 'Paper results'} as of {new Date(data.as_of_ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.</>}
        {ticket && data?.failures > 0 && <strong className="text-(--loss)"> {data.failures} failed requests.</strong>}
      </div>
      {data && <Results strategies={data.strategies} ticket={ticket} backtests={data.backtests} />}
      {!ticket && status === 'empty' && <Results strategies={demo.strategies} synthetic />}
      {data && <details className="mt-8 border-t border-(--border-default) text-sm text-(--text-secondary)">
        <summary className="cursor-pointer py-4 font-bold">Feed details</summary>
        {ticket && data && <p>{data.usable_books} usable books in the last poll. {data.failures > 0 && `${data.failures} requests failed.`}</p>}
        {Number.isSafeInteger(data?.fresh_markets) && Number.isSafeInteger(data?.market_count) &&
          <p>{data.fresh_markets} of {data.market_count} markets updated within 10 seconds of this snapshot.</p>}
        {data.feed && <p>US trade messages this session · {data.feed.received ?? 0} received · {data.feed.routed ?? 0} routed · {data.feed.without_book ?? 0} without a fresh book · {data.feed.invalid_trade ?? 0} invalid or delayed. {data.feed.gaps ?? 0} book gaps · {data.feed.invalid_book ?? 0} invalid or delayed books.</p>}
        {!ticket && data.archive && <ArchiveStatus archive={data.archive} />}
        {validTime(data?.started_ms) && <p>Session started {new Date(data.started_ms).toLocaleString()}.</p>}
      </details>}
    </main>
  </div>;
}
