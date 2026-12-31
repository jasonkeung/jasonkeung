import { validTime } from './performance';

export const weatherStrategies = new Map([
  ['weather-elimination', {
    name: 'Elimination',
    brief: 'Looks for a station reading at least 2°F above the upper limit of the YES range. Holds NO until settlement.',
  }],
  ['weather-lag', {
    name: 'Price lag',
    brief: 'Looks for the temperature to cross 2°F above the YES range while the NO ask lags. Tries to sell at the target bid or after 15 minutes.',
  }],
  ['weather-revision', {
    name: 'Forecast revision',
    brief: 'Looks for a forecast increase of at least 2°F and a new high forecast at least 4°F above the YES range. Holds NO until settlement.',
  }],
  ['weather-nowcast', {
    name: 'Nowcast',
    brief: 'Looks for recent warming and a forecast that both suggest the daily high will exceed the YES range. Holds NO until settlement.',
  }],
]);

export function WeatherResearch() {
  return <section id="research" className="mt-7 scroll-mt-4 border-t border-(--border-default) pt-6 leading-relaxed">
    <h3 className="text-xl font-bold">Research notes</h3>
    <p className="mt-2">Each strategy starts with its own $1,000 and can buy one NO contract per series per day.
      Orders need a later quote at the limit price or better to fill.</p>
    <p className="mt-2">Independent station readings are indicative only. They can differ from the official result Kalshi uses for settlement.
      Delayed public snapshots cannot establish subsecond arbitrage or guarantee a fill.</p>
  </section>;
}

export function WeatherEntry({ diagnostics }) {
  const values = [['Books', diagnostics?.books], ['Eligible', diagnostics?.eligible], ['Signals', diagnostics?.signals],
    ['Pending', diagnostics?.pending], ['Positions', diagnostics?.positions]];
  if (!values.every(([, n]) => Number.isSafeInteger(n) && n >= 0)) return <p>Waiting for entry diagnostics.</p>;
  return <dl className="mb-6 grid grid-cols-3 gap-3 border-y border-(--border-default) py-4 sm:grid-cols-5">
    {values.map(([label, count]) => <div key={label}>
      <dt className="text-sm text-(--text-secondary)">{label}</dt>
      <dd className="text-xl font-bold">{count.toLocaleString()}</dd>
    </div>)}
  </dl>;
}

const temperature = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const degrees = value => Number.isFinite(value) ? temperature.format(value) + '°F' : 'Unavailable';
const time = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const measured = station => Number.isFinite(station.temp_f) && validTime(station.observed_ms);
const observationLimit = 75 * 60000;
export const marketLimit = 2 * 60000;

function Stamp({ at, limit }) {
  if (!validTime(at)) return <span>Time unknown</span>;
  return <>
    <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
    {Date.now() - at > limit && <strong className="text-(--loss)"> Stale</strong>}
  </>;
}

export function Stations({ stations, usable }) {
  const current = stations.filter(s => measured(s) && Date.now() - s.observed_ms <= observationLimit).length;
  return <details className="mb-4 bg-(--wash) px-(--gutter) text-sm">
    <summary className="cursor-pointer py-3 font-bold">
      Station data <span className="ml-2 font-normal">{current} of {stations.length} recent readings. {usable} usable {usable === 1 ? 'book' : 'books'}.</span>
    </summary>
    {stations.length === 0 ? <p className="pb-4">No station data available.</p> : <>
      <p className="pb-3 text-(--text-secondary)">Markets and stations are checked every minute. Readings older than 75 minutes are stale.
        Hourly forecasts refresh at most once every 10 minutes.</p>
      <ul>{stations.map(s => <li key={[s.series, s.station, s.day].join('/')}
        className="grid grid-cols-2 gap-3 border-t border-(--border-subtle) py-3 wrap-anywhere sm:grid-cols-4">
        <div>
          <strong>{s.station ?? 'Unknown station'}</strong>
          <p>{s.series} {s.day}</p>
        </div>
        <div>
          <p>Observed <strong>{degrees(s.temp_f)}</strong></p>
          <div className="text-(--text-secondary)">
            {Number.isFinite(s.temp_f) && s.source && <p>{s.source}</p>}
            {Number.isFinite(s.temp_f) && <Stamp at={s.observed_ms} limit={observationLimit} />}
          </div>
        </div>
        <p>Forecast <strong>{degrees(s.forecast_f)}</strong></p>
        <div>
          <p>Books <strong>{s.books ?? 'Unavailable'}</strong></p>
          <p className="text-(--text-secondary)">{validTime(s.updated_ms) ? <>Received <Stamp at={s.updated_ms} limit={marketLimit} /></> : 'No market update'}</p>
        </div>
      </li>)}</ul>
    </>}
  </details>;
}
