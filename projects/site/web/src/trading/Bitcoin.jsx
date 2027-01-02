export const bitcoin = new Map([
  ['btc-paired', ['Paired accumulation', 'Buys the cheaper side at up to 45¢ including fees. Adds after a 5¢ drop and targets a combined cost of 98¢ or less.', '−$26.82']],
  ['btc-inventory', ['Inventory hedge', 'Holds one unmatched unit at a time. In the last minute it accepts a combined cost up to $1.03 to reduce exposure.', '−$25.12']],
  ['btc-reversal', ['Reversal', 'Waits for a 10¢ decline and a bounce of at least 3¢ within two minutes before trying to build a pair.', '−$0.25']],
  ['btc-nowcast', ['Settlement nowcast', 'Uses Kraken trades to estimate the final minute’s average. Requires 2¢ of estimated edge after fees. Kalshi settles on the BRTI index.']],
  ['btc-impulse', ['Spot impulse', 'At minute three, tests whether the last ten seconds of Kraken price movement predict a reversal large enough to beat fees and spread.']],
  ['btc-cheap-control', ['Longshot control', 'Buys one side for 10¢ or less and holds to settlement. This tests the cheap-entry claim in isolation.', '−$12.02']],
]);

export function BitcoinBook({ data }) {
  const q = data.quote;
  return <section className="mb-5 border-y border-(--border-default) py-3 text-sm">
    {q && Number.isFinite(q.end) && Number.isFinite(q.ask) && Number.isFinite(q.bid)
      ? <div className="flex flex-wrap gap-x-6 gap-y-1">
        <strong>BTC 5 min ending {new Date(q.end * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</strong>
        <span>YES ask <strong>{q.ask}¢</strong> × {q.ask_qty}</span>
        <span>NO ask <strong>{100 - q.bid}¢</strong> × {q.bid_qty}</span>
      </div>
      : <p>Waiting for a two-sided BTC quote.</p>}
    <p className="mt-1 text-(--text-secondary)">Kalshi paper portfolios start at $1,000 each. {data.spot_age == null || data.spot_age > 10 ? 'Waiting for fresh Kraken data.' : ''}</p>
  </section>;
}

export function BitcoinNotes({ row }) {
  const test = bitcoin.get(row.strategy_id)?.[2];
  return <section id="research" className="mt-7 scroll-mt-4 border-t border-(--border-default) pt-6 leading-relaxed">
    <h3 className="text-xl font-bold">Research notes</h3>
    <p className="mt-2">{test ? <>Historical estimate <strong className="text-(--loss)">{test}</strong> across 897 rounds using one-minute candles and a 60-second delay. Candle data lacks order size.</> : 'The historical spot study found no confirmed fills on minute candles.'}</p>
    <p className="mt-2">Live paper orders need a later quote with enough size within 3–10 seconds. Each fill pays a modeled taker fee. A completed pair pays $1. An unmatched contract can expire worthless.</p>
    <p className="mt-2">This round has {row.submitted ?? 0} submitted orders for this strategy.</p>
  </section>;
}
