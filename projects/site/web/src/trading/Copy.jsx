import { dollars } from './performance';

export function CopyNotes({ row }) {
  const last = row.last;
  return <section id="research" className="mt-7 scroll-mt-4 border-t border-(--border-default) pt-6 leading-relaxed">
    <h3 className="text-xl font-bold">Research notes</h3>
    <p className="mt-2"><a className="text-(--venue) underline underline-offset-4" href={`https://polymarket.com/profile/${row.address}`}>View public wallet</a></p>
    {row.prior ? <>
      <p className="mt-4">Leader’s historical position P&amp;L through January 1, 2027 UTC, excluding rebates</p>
      <dl className="mt-2 flex flex-wrap gap-x-8 gap-y-2">{[7, 30, 60].map((days, i) =>
        <div key={days}><dt className="text-sm">{days} days</dt><dd className="font-bold">{dollars.format(row.prior[i])}</dd></div>)}</dl>
    </> : <p className="mt-2">Case study selected from prior wallet research. Evaluated separately from leaderboard picks.</p>}
    {last && <p className="mt-4">Last observed trade on {new Date(last.at).toLocaleString()}<br />
      {last.side} {last.outcome} at {+(last.price * 100).toFixed(3)}¢ on {last.instrument}</p>}
    <p className="mt-4">We watch new buys worth at least $100. Each simulation buys 10 shares at a later ask with enough size, up to 2¢ or 5% above the original fill, whichever is smaller.</p>
    <p className="mt-2">The first observed sale or opposing buy triggers an exit. Otherwise we try to sell after 24 hours or collect the settlement. Public data can miss hedges, merges and partial exits.</p>
  </section>;
}

export function CopySignals({ row }) {
  return <dl className="mb-6 grid grid-cols-2 gap-3 border-y border-(--border-default) py-4 sm:grid-cols-4">
    {[['Signals', row.signals], ['Pending', row.pending], ['Skipped', row.skips], ['Feed gaps', row.gaps]].map(([label, value]) =>
      <div key={label}><dt className="text-sm text-(--text-secondary)">{label}</dt><dd className="text-xl font-bold">{value}</dd></div>)}
  </dl>;
}
