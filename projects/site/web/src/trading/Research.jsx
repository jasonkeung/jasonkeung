import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';

const repo = 'https://github.com/jasonkeung/jasonkeung';
export const notes = new Map([
  ['touch-maker', [
    'Joins the best bid and ask with five contracts per side. A reported trade has to reach our place in the queue.',
    'Does quoting at the best prices produce more fills than the inventory maker after accounting for adverse price moves?',
  ]],
  ['breakout-60s', [
    'Buys a new high over roughly one minute when six-second volume reaches 1.1 times the prior average. Exits on fading volume or a three-cent gain.',
    'Can a shorter signal catch enough momentum to cover both sides of the spread and taker fees?',
  ]],
  ['inventory-mm', [
    'Posts passive quotes around a price weighted by order book depth. It adjusts quotes as inventory builds.',
    'Can the spread cover losses when prices move against us after a fill? This is the benchmark for both adaptive makers.',
    'Started the fixed-width comparison across multiple markets.', 114,
  ]],
  ['adaptive-30s', [
    'Learns how far the price tends to move over the next 30 seconds and adjusts the width of its quotes.',
    'Do wider quotes before fast moves reduce losses enough to offset fewer fills? Compare with the fixed maker on the same markets.',
    'Added a short-horizon forecast to the inventory maker.', 114,
  ]],
  ['adaptive-2m', [
    'Uses a two-minute forecast of price movement to adjust passive quotes after each market warms up.',
    'Does the longer forecast filter out noise or react too slowly? Compare post-fill losses and fill rates against the 30-second maker.',
    'Added a longer forecast window alongside the 30-second model.', 114,
  ]],
  ['breakout-baseline', [
    'Buys when a trade clears the prior high on unusually strong volume. It tries to sell when volume fades or the profit target is reached.',
    'Does momentum last long enough to cover the spread, fees and slippage on both trades? Count completed trades separately from partial fills.',
    'Began tracking the breakout control across the live market set.', 114,
  ]],
  ['lead-lag-maker', [
    'Uses a move on a related exchange to set a passive limit price on the slower market.',
    'Can we get filled before the prices converge without taking on too much adverse selection?',
    'Added a passive cross-exchange replay example.', 111,
  ]],
  ['lead-lag-taker', [
    'Responds to a cross-exchange price gap by taking available liquidity on the slower market.',
    'Does a faster entry justify paying the spread and taker fees compared with the passive version?',
    'Added an immediate-execution cross-exchange replay example.', 111,
  ]],
  ['ticket-cash', [
    'Keeps the entire simulated balance in cash. It never submits an order.',
    'Do the active portfolios beat holding cash after fees, delayed payouts and unsold tickets?',
    'Established a no-trade control with the same starting capital.', 118,
  ]],
  ['ticket-clock', [
    'Retired from new entries. The offline benchmark buys three to four days before the event when a bid is near the ask. Existing positions can still exit.',
    'Is timing alone enough to capture late demand? Compare with cash and the more selective supply strategy.',
    'Introduced a timing baseline with a transfer delay and an expiry loss.', 118,
  ]],
  ['ticket-pressure', [
    'Looks for a rising bid, fewer tickets at the cheapest ask and more buyers than sellers at the best prices.',
    'Does shrinking supply predict higher resale bids? Compare net proceeds and expiries with the timing baseline. A vanished listing alone never counts as a sale.',
    'Combined bid momentum and depth changes across consecutive fresh observations.', 118,
  ]],
  ['ticket-confirmed', [
    'Uses the same supply test, then requires recent positive news or a public artist announcement. Adverse evidence such as severe weather can veto a purchase.',
    'Does independent evidence improve results over supply pressure alone? Check whether fewer trades avoid losses or miss profitable exits.',
    'Added timestamped evidence checks at order submission and execution.', 118,
  ]],
]);

export const ticketNames = new Map([
  ['ticket-cash', 'Hold cash'],
  ['ticket-clock', 'Event timing (retired)'],
  ['ticket-pressure', 'Supply pressure'],
  ['ticket-confirmed', 'News-confirmed pressure'],
]);

const reviewDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

function Review({ entry }) {
  return <div className="mt-4">
    <h4 className="font-bold">Review on <time dateTime={new Date(entry.at).toISOString()}>{reviewDate.format(entry.at)} UTC</time></h4>
    <p className="mt-1 wrap-anywhere">{entry.outcome}</p>
  </div>;
}

function Journal({ id }) {
  const [entries, setEntries] = useState([]);
  const path = 'trading-research-journal/projects/trading/journal/' + encodeURIComponent(id) + '.md';
  useEffect(() => {
    const controller = new AbortController();
    fetch('https://raw.githubusercontent.com/jasonkeung/jasonkeung/' + path,
      { credentials: 'omit', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
      .then(response => response.ok ? response.text() : '')
      .then(text => {
        if (controller.signal.aborted || text.length > 500000) return;
        const reviews = [];
        for (const section of text.split(/^## /m).slice(1)) {
          const stamp = section.match(/^\d{4}-\d{2}-\d{2}(?:T\S+)?/)?.[0];
          const at = Date.parse(stamp);
          const outcome = section.match(/^Experiment\/test outcome:[ \t]*(.+)$/mi)?.[1]?.trim();
          if (Number.isFinite(at) && outcome) reviews.push({ at, outcome });
        }
        setEntries(reviews.sort((a, b) => b.at - a.at));
      }).catch(() => {});
    return () => controller.abort();
  }, [path]);
  return <>
    {entries.length > 0 && <Review entry={entries[0]} />}
    {entries.length > 1 && <details className="mt-3">
      <summary className="cursor-pointer py-2 font-bold">Earlier reviews ({entries.length - 1})</summary>
      {entries.slice(1).map((entry, i) => <Review key={i} entry={entry} />)}
    </details>}
    <a className="mt-4 inline-flex items-center gap-1 underline underline-offset-4" href={repo + '/blob/' + path}>
      Full research journal <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  </>;
}

export default function Research({ row, demo }) {
  const id = row.strategy_id;
  const ticket = id.startsWith('ticket-');
  const note = notes.get(id);
  const [, test, launch, pr] = note ?? [];
  const changes = ticket
    ? [[120, 'Labeled the fee model as a stress test. Both sides of the CrowdVolt quote still need verification.'],
      [119, 'Started the New York paper run using CrowdVolt quotes collected by Tickr.']]
    : demo ? [] : [[116, 'Added session archives and fill logs for replay.']];
  if (launch) changes.push([pr, launch]);
  return <section id="research" className="scroll-mt-4 mt-7 grid gap-7 border-t border-(--border-default) pt-6 leading-relaxed md:grid-cols-[3fr_2fr]">
    <div>
      <h3 className="text-xl font-bold">Research notes</h3>
      {test && <><h4 className="mt-4 font-bold">What we’re testing</h4><p className="mt-1">{test}</p></>}
      {!demo && /^[a-z0-9_-]+$/.test(id) && <Journal key={id} id={id} />}
      {ticket && id !== 'ticket-cash' && <div className="mt-4">
        <h4 className="font-bold">Paper observations</h4>
        <p className="mt-1">{row.bought === 0
          ? 'No purchases yet. We need filled entries and resale opportunities to evaluate this idea.'
          : row.sold + row.expired === 0
            ? 'Every purchase is still open. Changes in quoted bids affect the estimate until a sale or expiry.'
            : `Of ${row.bought} purchases, ${row.sold} resold and ${row.expired} expired. Unsold tickets lose their purchase cost at event start.`}</p>
      </div>}
      {ticket && <a className="mt-4 inline-flex items-center gap-1 underline underline-offset-4"
        href={repo + '/blob/main/projects/trading/docs/ticket-paper.md'}>Experiment protocol <ArrowUpRight size={16} aria-hidden="true" /></a>}
    </div>
    {note && <div>
      <h3 className="text-xl font-bold">Change log</h3>
      <time dateTime="2026-12-29" className="mt-2 block text-sm text-(--text-secondary)">Dec 29, 2026</time>
      <ol className="mt-3 space-y-4">{changes.map(([number, text]) =>
        <li key={number} className="border-l-2 border-(--border-default) pl-4">{text}{' '}
          <a className="underline underline-offset-4" href={repo + '/pull/' + number}>#{number}</a>
        </li>)}</ol>
    </div>}
  </section>;
}
