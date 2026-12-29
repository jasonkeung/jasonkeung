import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import demo from './demo.json';

const names = new Map([
  ['adaptive-30s', 'Adaptive maker (30 seconds)'],
  ['adaptive-2m', 'Adaptive maker (2 minutes)'],
  ['inventory-mm', 'Inventory market maker'],
  ['lead-lag-maker', 'Lead–lag maker'],
  ['lead-lag-taker', 'Lead–lag taker'],
  ['breakout-baseline', 'Volume breakout'],
]);
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const name = row => names.get(row.strategy_id) ?? row.strategy_id;
const signed = value => (value >= 0.005 ? '+' : '') + dollars.format(Math.round(value * 1e6) / 1e6);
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

function useFeed() {
  const [feed, setFeed] = useState({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function poll() {
      try {
        const response = await fetch('/trading/current.json', {
          headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (response.status === 204 || response.status === 404) {
          setFeed(old => old.data ? { ...old, status: 'error' } : { status: 'empty' });
        } else {
          if (!response.ok) throw new Error();
          const data = await response.json();
          if (!validSnapshot(data)) throw new Error();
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
  }, []);
  return feed;
}

function Detail({ row }) {
  const metrics = [
    ['Equity', dollars.format(row.final_equity_usd)],
    ['Fees', dollars.format(row.fees_paid_usd)],
    ['Rebates', dollars.format(row.rebates_earned_usd)],
    ['Orders', row.total_submitted_orders.toLocaleString()],
    ['Fill rate', row.total_submitted_orders ? percent.format(row.fill_rate) : '—'],
    ['Round trips', row.completed_episodes.toLocaleString()],
    ['Win rate', row.win_rate == null ? '—' : percent.format(row.win_rate)],
  ];
  return <section className="mt-10">
    <h2 className="text-2xl font-bold wrap-anywhere">{name(row)}</h2>
    {row.strategy_id.startsWith('adaptive-') && Number.isSafeInteger(row.training_samples) &&
      <p className="mt-2 text-(--text-secondary)">{row.training_samples.toLocaleString()} training samples across markets. Each market needs 30 samples before quotes adapt.</p>}
    <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
      <div className="sm:hidden">
        <dt className="text-sm text-(--text-secondary)">Max drawdown</dt>
        <dd className="text-xl font-bold">{percent.format(row.max_drawdown_pct / 100)}</dd>
      </div>
      {metrics.map(([label, value]) => <div key={label}>
        <dt className="text-sm text-(--text-secondary)">{label}</dt>
        <dd className="text-xl font-bold">{value}</dd>
      </div>)}
    </dl>
  </section>;
}

function Results({ strategies }) {
  const [params] = useSearchParams();
  const rows = [...strategies].sort((a, b) => b.net_pnl_usd - a.net_pnl_usd);
  if (!rows.length) return <p>No paper strategies reported.</p>;
  const selected = rows.find(row => row.strategy_id === params.get('strategy')) ?? rows[0];
  const scale = Math.max(0.01, ...rows.map(row => Math.abs(row.net_pnl_usd)));
  return <>
    <table className="w-full table-fixed text-right wrap-anywhere text-sm sm:text-base">
      <caption className="sr-only">Strategy results ranked by net profit in US dollars</caption>
      <thead className="text-(--text-secondary)">
        <tr>
          <th className="w-[42%] py-3 text-left sm:w-[28%]">Strategy</th>
          <th className="hidden sm:table-cell"><span className="sr-only">Relative profit</span></th>
          <th className="w-[31%] sm:w-[14%]">Net P&amp;L</th>
          <th className="w-[27%] sm:w-[12%]">Return</th>
          <th className="hidden w-[18%] sm:table-cell">Max drawdown</th>
          <th className="hidden w-[9%] sm:table-cell">Fills</th>
        </tr>
      </thead>
      <tbody>{rows.map(row => {
        const pnl = row.net_pnl_usd;
        const color = pnl < 0 ? 'text-(--state-danger)' : pnl > 0 ? 'text-(--accent-moss-deep)' : '';
        return <tr key={row.strategy_id} className="border-t border-(--border-default)">
          <th scope="row" className="pr-2 text-left wrap-anywhere">
            <Link to={'?strategy=' + encodeURIComponent(row.strategy_id)} preventScrollReset
              aria-current={selected === row ? 'true' : undefined}
              className="inline-block py-4 underline-offset-4 hover:underline aria-current:underline">{name(row)}</Link>
            {row.halted && <span className="ml-1 text-(--state-danger)">Halted</span>}
            <span className="block pb-2 font-normal sm:hidden">{row.fill_count} fills</span>
          </th>
          <td aria-hidden="true" className={'relative hidden sm:table-cell ' + color}>
            <span className="absolute inset-y-2 left-1/2 w-px bg-(--border-default)" />
            <span className="absolute top-1/2 h-4 -translate-y-1/2 bg-current"
              style={{ [pnl < 0 ? 'right' : 'left']: '50%', width: Math.abs(pnl) / scale * 48 + '%' }} />
          </td>
          <td className={'font-bold ' + color}>{signed(pnl)}</td>
          <td>{percent.format(row.return_on_capital_pct / 100)}</td>
          <td className="hidden sm:table-cell">{percent.format(row.max_drawdown_pct / 100)}</td>
          <td className="hidden sm:table-cell">{row.fill_count.toLocaleString()}</td>
        </tr>;
      })}</tbody>
    </table>
    <Detail row={selected} />
  </>;
}

export default function Trading() {
  const { status, data } = useFeed();
  const stale = data && Date.now() - data.as_of_ms > 120000;
  return <div className="jk-design min-h-dvh bg-(--surface-page) font-(family-name:--font-body) text-(--text-primary)">
    <main className="mx-auto max-w-5xl px-4 py-8 tabular-nums sm:px-8 sm:py-12">
      <Link to="/" className="inline-flex items-center gap-2 hover:underline"><ArrowLeft size={16} aria-hidden="true" />Jason Keung</Link>
      <h1 className="mt-8 font-(family-name:--font-display) text-5xl font-bold tracking-tight uppercase sm:text-7xl">Paper trading</h1>
      <div role="status" className="mt-3 mb-8 text-(--text-secondary)">
        {status === 'loading' && 'Loading paper results…'}
        {status === 'empty' && <><strong>Synthetic replay.</strong> No paper feed connected. Each strategy started with $1,000.</>}
        {status === 'error' && 'Paper feed unavailable. Retrying automatically. '}
        {data && <>{stale || status === 'error' ? 'Last known results' : 'Paper results'} as of {new Date(data.as_of_ms).toLocaleString()}.</>}
        {Number.isSafeInteger(data?.fresh_markets) && Number.isSafeInteger(data?.market_count) &&
          <p>{data.fresh_markets} of {data.market_count} markets updated within 10 seconds of this snapshot.</p>}
        {Number.isSafeInteger(data?.started_ms) && <p>Session started {new Date(data.started_ms).toLocaleString()}.</p>}
      </div>
      {data && <Results strategies={data.strategies} />}
      {status === 'empty' && <Results strategies={demo.strategies} />}
    </main>
  </div>;
}
