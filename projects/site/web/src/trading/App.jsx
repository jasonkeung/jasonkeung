import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import Activity from './Activity';
import Research, { notes, ticketNames } from './Research';
import Entry from './Entry';
import Backtests, { ReplayResult } from './Backtests';
import { Change, dollars, validTime } from './performance';
import { marketLimit, Stations, WeatherEntry, WeatherResearch, weatherStrategies } from './Weather';
import { bitcoin, BitcoinBook, BitcoinNotes } from './Bitcoin';
import { CopyNotes, CopySignals } from './Copy';
import demo from './demo.json';
import './trading.css';

const venues = new Map([
  ['markets', 'Polymarket US'],
  ['crowdvolt', 'CrowdVolt'],
  ['weather', 'Weather (Kalshi)'],
  ['btc', 'BTC 5 min'],
  ['copy', 'Wallets'],
]);
const names = new Map([
  ...[...weatherStrategies].map(([id, strategy]) => [id, strategy.name]),
  ...[...bitcoin].map(([id, [label]]) => [id, label]),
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
const name = row => row.leader ?? names.get(row.strategy_id) ?? row.strategy_id;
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

function validPortfolio(data, source, pattern, required) {
  const keys = ['final_equity_usd', 'net_pnl_usd', 'fees_paid_usd', 'return_on_capital_pct', 'max_drawdown_usd',
    'fill_count', 'bought', 'sold', 'expired', 'inventory', 'realized_usd'];
  return data?.source === source && Number.isSafeInteger(data.as_of_ms) && data.as_of_ms > 0 &&
    data.as_of_ms <= Date.now() + 5000 && Number.isSafeInteger(data.usable_books) && Number.isSafeInteger(data.failures) &&
    Array.isArray(data.strategies) && data.strategies.length >= required.size &&
    data.strategies.every(row => typeof row?.strategy_id === 'string' && pattern.test(row.strategy_id) && keys.every(key => Number.isFinite(row[key]))) &&
    new Set(data.strategies.map(row => row.strategy_id)).size === data.strategies.length &&
    [...required.keys()].every(id => data.strategies.some(row => row.strategy_id === id));
}

export function validTickets(data) {
  return validPortfolio(data, 'crowdvolt-paper', /^ticket-[a-z0-9][a-z0-9_-]{0,47}$/, ticketNames);
}

function validWeather(data) {
  return validPortfolio(data, 'kalshi-weather-paper', /^weather-[a-z0-9][a-z0-9_-]{0,47}$/, weatherStrategies) &&
    data.usable_books >= 0 && data.failures >= 0 &&
    Array.isArray(data.stations) && data.stations.every(s => s &&
      ['series', 'station', 'day', 'source'].every(k => s[k] == null || typeof s[k] === 'string') &&
      (s.books == null || (Number.isSafeInteger(s.books) && s.books >= 0)));
}

function validCopies(data) {
  return validPortfolio(data, 'international-copy-paper', /^copy-[a-z0-9]+$/, new Map()) &&
    data.strategies.length > 0 && data.strategies.every(r =>
      typeof r.leader === 'string' && /^0x[a-f0-9]{40}$/.test(r.address) &&
      [r.signals, r.skips, r.pending, r.gaps].every(Number.isSafeInteger) &&
      (r.prior == null || (Array.isArray(r.prior) && r.prior.length === 3 && r.prior.every(Number.isFinite))));
}

const validators = { copy: validCopies, weather: validWeather, crowdvolt: validTickets,
  btc: value => validPortfolio(value, 'kalshi-btc-paper', /^btc-[a-z-]+$/, bitcoin), markets: validSnapshot };

function useFeed(venue) {
  const [feed, setFeed] = useState({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function poll() {
      try {
        const response = await fetch(venue === 'crowdvolt' ? '/trading/tickets.json' : '/trading/current.json', {
          headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        const empty = () => setFeed(old => old.data ? { ...old, status: 'error' } : { status: 'empty' });
        if (response.status === 204 || response.status === 404) return empty();
        if (!response.ok) throw new Error();
        const snapshot = await response.json();
        const nested = ['weather', 'btc', 'copy'].includes(venue);
        const data = nested ? snapshot?.[venue] : snapshot;
        if (nested && data == null) return empty();
        const validate = validators[venue];
        if (!validate(data)) throw new Error();
        setFeed({ status: 'ready', data });
      } catch {
        if (!controller.signal.aborted) setFeed(old => ({ ...old, status: 'error' }));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, venue === 'btc' ? 10000 : 30000);
      }
    }
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [venue]);
  return feed;
}

function Detail({ row, venue, synthetic, backtests }) {
  const ticket = venue === 'crowdvolt';
  const copy = venue === 'copy';
  const btc = venue === 'btc';
  const weather = venue === 'weather';
  const portfolio = venue !== 'markets';
  const pilot = portfolio && !ticket;
  const heading = useRef(null);
  const location = useLocation();
  const [params] = useSearchParams();
  const selected = params.get('strategy');
  useEffect(() => {
    if (!location.hash && selected === row.strategy_id) heading.current?.focus();
  }, [selected, row.strategy_id, location]);
  const metrics = portfolio ? [
    ['Equity', dollars.format(row.final_equity_usd)],
    ['Realized P&L', <Change value={row.realized_usd} />],
    ['Modeled fees', dollars.format(row.fees_paid_usd)],
    ['Bought', row.bought], ['Sold', row.sold], ['Held', row.inventory], [pilot ? 'Settled' : 'Expired', row.expired],
  ] : [
    ['Equity', dollars.format(row.final_equity_usd)],
    ['Fees', dollars.format(row.fees_paid_usd)],
    ['Rebates', dollars.format(row.rebates_earned_usd)],
    ['Orders', row.total_submitted_orders.toLocaleString()],
    ['Fill rate', row.total_submitted_orders ? percent.format(row.fill_rate) : '—'],
    ['Round trips', row.completed_episodes.toLocaleString()],
    ['Win rate', row.win_rate == null ? '—' : percent.format(row.win_rate)],
  ];
  const brief = btc ? bitcoin.get(row.strategy_id)?.[1] : weather ? weatherStrategies.get(row.strategy_id)?.brief : notes.get(row.strategy_id)?.[0];
  const closes = portfolio ? row.sold + row.expired : row.completed_episodes;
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
      {!synthetic && !pilot && <a className="py-3" href="#backtests">Backtests</a>}
    </div>
    {copy && <CopySignals row={row} />}
    {!btc && !copy && (weather ? <WeatherEntry diagnostics={row.diagnostics} /> : !synthetic && <Entry row={row} ticket={ticket} />)}
    {!synthetic && <Activity key={row.strategy_id} row={row} venue={venue} />}
    <dl className="mt-6 grid grid-cols-2 gap-4 bg-(--wash) p-(--gutter) sm:grid-cols-4">
      {[...metrics, ['Max drawdown', drawdown(row, portfolio)]].map(([label, value]) => <div key={label}>
        <dt className="text-sm text-(--text-secondary)">{label}</dt>
        <dd className="text-xl font-bold wrap-anywhere">{value}</dd>
      </div>)}
    </dl>
    {closes < 30 &&
      <p className="mt-4"><strong className="text-(--warning-text)">Insufficient evidence.</strong> Only {closes} {pilot ? 'sales or settlements' : ticket ? 'sales or expiries' : 'completed round trips'} recorded.</p>}
    {row.strategy_id.startsWith('adaptive-') && Number.isSafeInteger(row.training_samples) &&
      <p className="mt-2 text-(--text-secondary)">{row.training_samples.toLocaleString()} training samples across markets. Each market needs 30 samples before quotes adapt.</p>}
    {copy ? <CopyNotes row={row} /> : btc ? <BitcoinNotes row={row} /> : weather ? <WeatherResearch /> : <Research row={row} demo={synthetic} />}
    {!synthetic && !pilot && <Backtests reports={backtests} id={row.strategy_id} ticket={ticket} />}
  </section>;
}

function drawdown(row, portfolio) {
  return portfolio ? dollars.format(row.max_drawdown_usd) : percent.format(row.max_drawdown_pct / 100);
}

function Results({ strategies, venue = 'markets', synthetic = false, backtests }) {
  const ticket = venue === 'crowdvolt';
  const portfolio = venue !== 'markets';
  const [params] = useSearchParams();
  const rows = strategies.filter(row => !ticket || !['ticket-cash', 'ticket-clock'].includes(row.strategy_id))
    .sort((a, b) => b.net_pnl_usd - a.net_pnl_usd);
  const [initial] = useState(() => rows[0]?.strategy_id);
  if (!rows.length) return <p>No paper strategies reported.</p>;
  const selected = rows.find(row => row.strategy_id === params.get('strategy')) ??
    rows.find(row => row.strategy_id === initial) ?? rows[0];
  const count = row => portfolio ? row.inventory : row.total_submitted_orders;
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
          <th className="hidden w-[14%] sm:table-cell">{portfolio ? 'Held' : 'Orders'}</th>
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
            <Link to={(portfolio ? '?venue=' + venue + '&' : '?') + 'strategy=' + encodeURIComponent(row.strategy_id)} preventScrollReset
              aria-current={selected === row ? 'true' : undefined}
              className="flex min-h-8 items-center gap-1">
              {selected === row ? <ChevronDown size={16} className="shrink-0" aria-hidden="true" /> :
                <ChevronRight size={16} className="shrink-0" aria-hidden="true" />}
              {name(row)}
            </Link>
            {!synthetic && (!portfolio || ticket) && <span className="ml-5 mb-1 block text-xs font-normal">
              <span className="text-(--text-secondary)">Backtest </span>
              <ReplayResult reports={backtests} id={row.strategy_id} ticket={ticket} />
            </span>}
            {venue === 'copy' && <span className="ml-5 mb-1 block text-xs font-normal text-(--text-secondary)">{row.prior ? 'Screened' : 'Case study'} · {row.signals} signals</span>}
            {row.halted && <span className="ml-5 text-(--loss)">Halted</span>}
            <span className="ml-5 mb-2 block text-xs font-normal text-(--text-secondary) sm:hidden">
              <span className="max-[374px]:hidden">{count(row).toLocaleString()} {portfolio ? 'held' : 'orders'}, </span>
              {row.fill_count} fills
            </span>
          </th>
          <td className="font-bold"><Change value={pnl} /></td>
          <td><Change value={row.return_on_capital_pct} percent /></td>
          <td className="hidden sm:table-cell">{drawdown(row, portfolio)}</td>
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
    <Detail row={selected} venue={venue} synthetic={synthetic} backtests={backtests} />
  </>;
}

export default function Trading() {
  const [params] = useSearchParams();
  const requested = params.get('venue');
  const venue = venues.has(requested) ? requested : 'markets';
  return <Venue key={venue} venue={venue} />;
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

function Venue({ venue }) {
  const ticket = venue === 'crowdvolt';
  const copy = venue === 'copy';
  const btc = venue === 'btc';
  const weather = venue === 'weather';
  const { status, data } = useFeed(venue);
  const stale = data && Date.now() - data.as_of_ms > (ticket ? 1800000 : btc ? 30000 : marketLimit);
  return <div data-venue={ticket ? 'tickets' : venue} className="jk-design trading min-h-dvh bg-(--surface-page) font-(family-name:--font-body) text-(--text-primary)">
    <main className="mx-auto max-w-5xl px-4 py-5 tabular-nums sm:px-8 sm:py-8">
      <Link to="/" className="inline-flex items-center gap-2 hover:underline"><ArrowLeft size={16} aria-hidden="true" />Jason Keung</Link>
      <header className="mt-4 flex flex-col gap-4 min-[850px]:flex-row min-[850px]:items-center min-[850px]:justify-between">
        <h1 className="font-(family-name:--font-display) text-[clamp(2rem,12vw,3rem)] leading-none font-bold tracking-tight uppercase sm:text-6xl">Paper <span className="text-(--venue)">trading</span></h1>
        <nav aria-label="Trading venue" className="grid grid-cols-3 self-start bg-(--surface-card) sm:flex sm:flex-wrap max-sm:w-full min-[850px]:self-center">
          {[...venues].map(([id, label]) =>
            <Link key={id} to={id === 'markets' ? '/trading' : '/trading?venue=' + id} preventScrollReset aria-current={venue === id ? 'page' : undefined}
              className="venue-link">{label}</Link>)}
        </nav>
      </header>
      <div role="status" className="my-3 text-sm text-(--text-secondary)">
        {status === 'loading' && 'Loading paper results…'}
        {ticket && status === 'empty' && 'Waiting for the first CrowdVolt snapshot.'}
        {copy && status === 'empty' && 'Waiting for wallet tracking data.'}
        {btc && status === 'empty' && 'Waiting for the first BTC snapshot.'}
        {weather && status === 'empty' && 'Waiting for the first Kalshi weather snapshot.'}
        {venue === 'markets' && status === 'empty' && <><strong>Synthetic replay.</strong> No paper feed connected. Each strategy started with $1,000.</>}
        {status === 'error' && <strong className="text-(--loss)">Paper feed unavailable. Retrying automatically. </strong>}
        {stale && <strong className="text-(--loss)">Delayed feed. </strong>}
        {data && <>{stale || status === 'error' ? 'Last known results' : 'Paper results'} as of {new Date(data.as_of_ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.</>}
        {(venue !== 'markets') && data?.failures > 0 && <strong className="text-(--loss)"> {data.failures} failed {data.failures === 1 ? 'request' : 'requests'}.</strong>}
      </div>
      {copy && data && <p className="mb-5 text-sm">International Polymarket research. Results show each $1,000 simulated follower after fees. Leader returns appear separately in research notes.</p>}
      {btc && data && <BitcoinBook data={data} />}
      {weather && data && <Stations stations={data.stations} usable={data.usable_books} />}
      {weather && !data && status !== 'loading' && <WeatherResearch />}
      {data && <Results strategies={data.strategies} venue={venue} backtests={data.backtests} />}
      {venue === 'markets' && status === 'empty' && <Results strategies={demo.strategies} synthetic />}
      {!weather && !btc && !copy && data && <details className="mt-8 border-t border-(--border-default) text-sm text-(--text-secondary)">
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
