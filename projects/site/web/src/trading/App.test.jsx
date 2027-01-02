import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Trading, { validSnapshot } from './App';
import demo from './demo.json';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const paper = { ...demo, source: 'paper', as_of_ms: Date.now() };

function open(feed, path = '/trading') {
  vi.stubGlobal('fetch', (url, options) => url.startsWith('https://raw.githubusercontent.com/')
    ? Promise.resolve({ ok: false }) : feed(url, options));
  render(<MemoryRouter initialEntries={[path]}><Trading /></MemoryRouter>);
}

it('labels synthetic results and opens strategy details', async () => {
  open(vi.fn().mockResolvedValue({ status: 204 }));
  expect(await screen.findByText('Synthetic replay.')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Volume breakout' }));
  expect(screen.getByRole('heading', { name: 'Volume breakout' })).toBeVisible();
  expect(screen.getByText('$4.16')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Lead–lag taker' }));
  expect(screen.getAllByText('—')).toHaveLength(2);
});

it('never presents a replay, duplicate or incomplete record as paper data', () => {
  expect(validSnapshot({ ...demo, as_of_ms: Date.now() })).toBe(false);
  expect(validSnapshot({ ...paper, strategies: [...paper.strategies, paper.strategies[0]] })).toBe(false);
  expect(validSnapshot({ ...paper, strategies: [{ ...paper.strategies[0], fill_rate: null }] })).toBe(false);
});

it('retains the last paper snapshot through an outage and recovers', async () => {
  vi.useFakeTimers();
  const feed = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => paper })
    .mockResolvedValueOnce({ status: 204 })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...paper, strategies: [] }) });
  await act(async () => open(feed));
  expect(screen.getByRole('status')).toHaveTextContent('Paper results as of');
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(screen.getByRole('status')).toHaveTextContent('Last known results');
  expect(screen.getByText('+$2.24')).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(screen.getByText('No paper strategies reported.')).toBeVisible();
});

it('flags stale results and halted strategies', async () => {
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    ...paper, as_of_ms: Date.now() - 150000, strategies: [{ ...paper.strategies[0], halted: true }],
  }) }));
  expect(await screen.findByText('Halted')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Last known results');
});

it('shows venue-specific public notes, changes and aggregate ticket accounting', async () => {
  const strategies = ['cash', 'clock', 'pressure', 'confirmed', 'depth-v2'].map(key => ({
    strategy_id: 'ticket-' + key, final_equity_usd: 1000, net_pnl_usd: 0, return_on_capital_pct: 0,
    fees_paid_usd: 0, max_drawdown_usd: 0, fill_count: 0, bought: 0, sold: 0, expired: 0, inventory: 0, realized_usd: 0,
  }));
  const snapshot = { source: 'crowdvolt-paper', as_of_ms: Date.now(), failures: 0, usable_books: 3, strategies };
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => snapshot }));
  fireEvent.click(screen.getByRole('link', { name: 'CrowdVolt' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Supply pressure' }));
  expect(screen.queryByRole('link', { name: /Hold cash|Event timing/ })).toBeNull();
  expect(screen.getByRole('link', { name: 'ticket-depth-v2' })).toBeVisible();
  expect(screen.getByText(/Does shrinking supply/)).toBeVisible();
  expect(screen.getByText('Modeled fees')).toBeVisible();
  expect(screen.getByText('Change log')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'News-confirmed pressure' }));
  expect(screen.getByText(/Does independent evidence/)).toBeVisible();
  expect(screen.queryByText(/Does shrinking supply/)).toBeNull();
});

it('shows dated reviews newest first and links the full journal', async () => {
  vi.stubGlobal('fetch', async url => url === '/trading/current.json'
    ? { ok: true, json: async () => ({ ...paper, strategies: [paper.strategies.find(row => row.strategy_id === 'inventory-mm'), paper.strategies[1]] }) }
    : { ok: true, text: async () => url.endsWith('/inventory-mm.md') ? `
## 2026-12-29T00:00:00Z
Experiment/test outcome: First review.
## 2026-12-29T03:00:00+00:00 — Scheduled
Experiment/test outcome: Keep collecting.
## 2026-12-30
Incomplete review.` : '' });
  render(<MemoryRouter><Trading /></MemoryRouter>);
  expect(await screen.findByText('Keep collecting.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Full research journal' }).href).toMatch(/journal\/inventory-mm.md$/);
  expect(screen.getByText('First review.')).not.toBeVisible();
  fireEvent.click(screen.getByText('Earlier reviews (1)'));
  expect(screen.getByText('First review.')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Lead–lag taker' }));
  expect(screen.queryByText('First review.')).toBeNull();
  expect(screen.queryByText('Keep collecting.')).toBeNull();
});

it('shows per-action net P&L, filters fills and resets on strategy change', async () => {
  const at = Date.now();
  const first = { ...paper.strategies[0], history: [[at - 30000, 0], [at, 1.25]], activity: [
    { at, action: 'buy', role: 'maker', quantity: 3, price: 0.45, fee: 0.0964, pnl: -0.0216 },
    { at: at - 1000, action: 'accepted', pnl: 0 },
  ] };
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    ...paper, strategies: [first, { ...paper.strategies[1], activity: [] }],
  }) }));
  const list = within(await screen.findByRole('list', { name: 'Recent activity' }));
  expect(list.getByText(/Fee \$0\.10/)).toBeVisible();
  expect(list.getByText('Bought')).toBeVisible();
  expect(screen.getByText('-$0.02')).toBeVisible();
  expect(screen.getByRole('img', { name: /Net P&L from/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Fills only' }));
  expect(screen.queryByText('Order accepted')).toBeNull();
  expect(list.getByText(/3 contracts at 45¢/)).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Lead–lag taker' }));
  expect(screen.getByText('No orders recorded yet.')).toBeVisible();
});

it('inspects actual fills by time and leaves limit orders off the return curve', async () => {
  const at = Date.now();
  const row = { ...paper.strategies[0], history: [[at - 3000, 0], [at, 2.24]], activity: [
    { at: at - 1000, action: 'accepted', side: 'sell', instrument: 'example-limit', price_usd: 0.6, quantity: 5, pnl: 1 },
    { at: at - 2000, action: 'buy', instrument: 'example-contract', price_usd: 0.51, quantity: 2, pnl: -1.25 },
  ] };
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, strategies: [row] }) }));
  const chart = within(await screen.findByRole('figure'));
  expect(screen.getByText('5 contracts limit at 60¢')).toBeVisible();
  fireEvent.click(chart.getByRole('button', { name: 'Previous trade' }));
  expect(chart.getByText('example-contract')).toBeVisible();
  expect(chart.getByText('2 contracts at 51¢')).toBeVisible();
  expect(chart.getByText('-0.125%')).toBeVisible();
  fireEvent.keyDown(chart.getByRole('slider'), { key: 'ArrowRight' });
  expect(chart.getByText('+0.224%')).toBeVisible();
  fireEvent.keyDown(chart.getByRole('slider'), { key: 'Home' });
  expect(chart.getByText('$0.00')).toBeVisible();
  expect(chart.getByText('0%')).toBeVisible();
});

it.each([
  ['off', 'US feed recording is off.', false],
  ['off', 'US feed recording is off.', true],
  ['recording', 'Timed US feed recording is active.', false],
  ['storage_limit', 'US feed recording stopped at the storage limit.', true],
  [undefined, 'US feed recording status unavailable.', true],
])('distinguishes capture status %s from saved intervals (%s, retained %s)', async (capture, label, retained) => {
  const latest = retained ? { start_ms: 1000, end_exclusive_ms: 2000 } : null;
  const archive = { capture, latest, spans: retained ? 1 : 0, bytes: 1500000, budget_bytes: 10e9 };
  const feed = { received: 10, routed: 7 };
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, feed, archive }) }));
  fireEvent.click(await screen.findByText('Feed details'));
  expect(screen.getByText(/10 received/)).toBeVisible();
  const status = screen.getByText(/Total paper storage/);
  expect(status).toBeVisible();
  expect(status).toHaveTextContent(label);
  expect(status).toHaveTextContent(retained ? 'Latest saved interval' : 'No saved replay intervals');
  expect(status).toHaveTextContent('2 MB. Recording budget is 10000 MB.');
});

it('keeps historical scenarios and audit flags scoped to the selected strategy', async () => {
  const [first, second] = paper.strategies;
  const backtests = [null, { start_ms: null, end_ms: Date.now(), scenarios: {
    base: { [first.strategy_id]: { net_pnl_usd: 20, extra_cost_pnl_usd: -2 } },
    slow: { [first.strategy_id]: { net_pnl_usd: -10 } },
  }, audit: { [first.strategy_id]: ['sparse_closes', 'slow_reversal'] } }];
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, strategies: [first, second], backtests }) }));
  expect(await screen.findByText(/Unknown start/)).toBeVisible();
  expect(screen.getByText(/US backtests run on demand/)).toBeVisible();
  expect(screen.getByText('No saved run')).toBeVisible();
  expect(screen.getAllByText('+$20.00')).toHaveLength(2);
  expect(screen.getByText('-$10.00')).toBeVisible();
  expect(screen.getByText(/Higher latency erases profit/)).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Lead–lag taker' }));
  expect(screen.getByText('+$20.00')).toBeVisible();
  expect(screen.getByText(/No historical results/)).toBeVisible();
});

it('separates ticket limits from purchases and expiries sharing a closing mark', async () => {
  const at = Date.now();
  const id = 'ticket-pressure';
  const strategies = ['pressure', 'confirmed'].map(key => ({
    strategy_id: 'ticket-' + key, final_equity_usd: 1000, net_pnl_usd: 0, return_on_capital_pct: 0,
    fees_paid_usd: 0, max_drawdown_usd: 0, fill_count: 0, bought: 0, sold: 0, expired: 0, inventory: 0, realized_usd: 0,
  }));
  const ticket = { at: at - 1000, instrument: 'Evening concert', quantity: 1, price_usd: 35, pnl: -10 };
  strategies[0] = { ...strategies[0], history: [[at - 3000, 0], [at, 0]], activity: [
    { ...ticket, action: 'buy' },
    { at: ticket.at, action: 'expire', instrument: 'Matinee', pnl: -10, trade_pnl: -5 },
    { ...ticket, at: at - 2000, action: 'submit_buy', price_usd: 36 },
  ] };
  const snapshot = { source: 'crowdvolt-paper', as_of_ms: at, failures: 0, usable_books: 3, strategies,
    backtests: [{ start_ms: at - 60000, end_ms: at, confirmed_frames: 0,
      scenarios: { base: { [id]: { pnl_usd: 16, sold: 1, expired: 0, inventory: 1 } }, slower_transfer: {} },
      audit: { [id]: ['open_inventory'] } }] };
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => snapshot }));
  fireEvent.click(screen.getByRole('link', { name: 'CrowdVolt' }));
  const chart = within(await screen.findByRole('figure'));
  expect(screen.getByText('1 ticket limit at $36.00')).toBeVisible();
  fireEvent.click(chart.getByRole('button', { name: 'Previous trade' }));
  expect(chart.getByText('Evening concert')).toBeVisible();
  expect(chart.getByText('1 ticket at $35.00')).toBeVisible();
  expect(chart.getByText('Matinee')).toBeVisible();
  expect(chart.getByText('-$5.00')).toBeVisible();
  expect(chart.getByText('-$10.00')).toBeVisible();
  fireEvent.click(chart.getByRole('button', { name: 'Latest' }));
  expect(chart.queryByText('Matinee')).toBeNull();
  expect(screen.getAllByText('+$16.00')).toHaveLength(2);
  expect(screen.getByText(/Open inventory/)).toBeVisible();
  expect(screen.getByText('Unavailable')).toBeVisible();
});

it('distinguishes a blocked maker queue from a completed zero-fill replay', async () => {
  const strategy_id = 'adaptive-30s';
  const diagnostics = { active: 16, pool: 32, trades: 15, eligible: 0, selected_trades: 10,
    books: 100, accepted: 5, canceled: 3, rejected: 0, resting: 2, front: 0, ahead: 30.5, ready: 0, best: 12 };
  const strategies = [{ ...paper.strategies[1], strategy_id, diagnostics }];
  const backtests = [{ end_ms: Date.now(), scenarios: { base: { [strategy_id]: { net_pnl_usd: 0, fill_count: 0 } } } }];
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, strategies, backtests }) }));
  expect(await screen.findByText(/30.5 contracts ahead/)).toBeVisible();
  expect(screen.getByText(/Best progress 12/)).toBeVisible();
  expect(screen.getByText(/Waiting for a trade at or through/)).toBeVisible();
  expect(within(screen.getByRole('rowheader', { name: /Adaptive maker/ })).getByText('$0.00')).toBeVisible();
  expect(screen.queryByText('Pending')).toBeNull();
});

it('shows the last saved experiment even when it uses older market data', async () => {
  const first = paper.strategies[0];
  const report = (end_ms, net_pnl_usd) => ({
    end_ms, scenarios: { base: { [first.strategy_id]: { net_pnl_usd } } },
  });
  const backtests = [report(3000, 77), { ...report(1000, 42), saved_ms: 4000 }];
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, strategies: [first], backtests }) }));
  expect(await screen.findByText(/Saved .* UTC/)).toBeVisible();
  expect(within(screen.getByRole('rowheader', { name: /Lead–lag maker/ })).getByText('+$42.00')).toBeVisible();
});

function weatherSnapshot(at) {
  const active_ids = ['weather-elimination', 'weather-lag', 'weather-revision', 'weather-nowcast'];
  return {
    source: 'kalshi-weather-paper', as_of_ms: at, usable_books: 3, failures: 0, active_ids, backtests: [], stations: [],
    strategies: active_ids.map(strategy_id => ({
      strategy_id, final_equity_usd: 1000, net_pnl_usd: 0, return_on_capital_pct: 0, fees_paid_usd: 0,
      max_drawdown_usd: 0, fill_count: 0, bought: 0, sold: 0, expired: 0, inventory: 0, realized_usd: 0,
      diagnostics: { books: 3, eligible: 2, signals: 0, pending: 0, positions: 0 }, history: [], activity: [],
    })),
  };
}

it('keeps weather accounts separate and includes settlements on the curve but outside fills', async () => {
  const at = Date.now();
  const weather = weatherSnapshot(at);
  const contract = { instrument: 'KXHIGHNY', quantity: 1 };
  Object.assign(weather.strategies[0], {
    bought: 1, expired: 1, fill_count: 1, fees_paid_usd: 0.02, net_pnl_usd: 0.37, final_equity_usd: 1000.37,
    realized_usd: 0.37, return_on_capital_pct: 0.037, history: [[at - 3000, 0], [at, 0.37]],
    activity: [
      { ...contract, at: at - 1000, action: 'settle', reason: 'no', price_usd: 1, pnl: 0.37, trade_pnl: 0.37 },
      { ...contract, at: at - 2000, action: 'buy', reason: 'confirmed', price_usd: 0.61, fee: 0.02, pnl: -0.02 },
    ],
  });
  const feed = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, weather }) });
  open(feed, '/trading?venue=weather&strategy=weather-lag');
  expect(await screen.findByText(/target bid or after 15 minutes/)).toBeVisible();
  expect(feed).toHaveBeenCalledWith('/trading/current.json', expect.anything());
  expect(screen.getByRole('link', { name: 'Weather (Kalshi)' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('No orders recorded yet.')).toBeVisible();
  expect(screen.getByText(/cannot establish subsecond arbitrage/)).toBeVisible();
  expect(screen.queryByText(/Backtest|Full research journal|Tickr|US backtests/)).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Elimination' }));
  expect(screen.getByText(/at least 2°F/)).toBeVisible();
  expect(screen.getByText('Eligible').parentElement).toHaveTextContent('Eligible2');
  expect(screen.getByText('$1,000.37')).toBeVisible();
  expect(screen.getByText('Settled', { selector: 'dt' }).parentElement).toHaveTextContent('Settled1');
  const chart = within(screen.getByRole('figure'));
  const activity = within(screen.getByRole('list', { name: 'Recent activity' }));
  expect(activity.getByText('Settled')).toBeVisible();
  expect(activity.getByText('1 NO contract at 61¢')).toBeVisible();
  expect(activity.getByText(/Quote confirmed/)).toBeVisible();
  expect(activity.getByText('Outcome NO')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Fills only' }));
  expect(activity.queryByText('Settled')).toBeNull();
  fireEvent.click(chart.getByRole('button', { name: 'Previous trade' }));
  expect(chart.getByText('Settled')).toBeVisible();
  expect(chart.getByText(/Trade P&L/)).toHaveTextContent('+$0.37');
  fireEvent.click(screen.getByRole('link', { name: 'Polymarket US' }));
  expect(await screen.findByRole('link', { name: 'Lead–lag maker' })).toBeVisible();
  expect(screen.queryByText(/Station data/)).toBeNull();
});

it('reports delayed weather, missing forecasts and separate station and quote ages', async () => {
  const at = Date.now();
  const weather = weatherSnapshot(at - 180000);
  weather.failures = 1;
  weather.stations = [
    { series: 'KXHIGHNY', station: 'KNYC', day: '2026-12-31', source: 'METAR', temp_f: 0, forecast_f: null,
      observed_ms: at - 76 * 60000, updated_ms: at - 180000, books: 3 },
    { series: 'KXHIGHCHI', station: 'KMDW', day: '2026-12-31', source: null, temp_f: null, forecast_f: -4,
      observed_ms: null, updated_ms: null, books: null },
  ];
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, weather }) }), '/trading?venue=weather');
  fireEvent.click(await screen.findByText('Station data'));
  expect(screen.getByRole('status')).toHaveTextContent(/Delayed feed.*1 failed request/);
  expect(screen.getByText(/0 of 2 recent readings. 3 usable books/)).toBeVisible();
  expect(screen.getAllByText('Stale')).toHaveLength(2);
  expect(screen.getByText('METAR')).toBeVisible();
  expect(screen.getByText('0°F')).toBeVisible();
  expect(screen.getByText('-4°F')).toBeVisible();
  expect(screen.getAllByText('Unavailable')).toHaveLength(3);
});

it('never substitutes other venues or demo data for missing or invalid weather reports', async () => {
  vi.useFakeTimers();
  const weather = weatherSnapshot(Date.now());
  const feed = vi.fn();
  for (const snapshot of [paper, { ...paper, weather: { ...weather, source: 'crowdvolt-paper' } },
    { ...paper, weather }, paper, { ...paper, weather: { ...weather, usable_books: 0 } }]) {
    feed.mockResolvedValueOnce({ ok: true, json: async () => snapshot });
  }
  await act(async () => open(feed, '/trading?venue=weather'));
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for the first Kalshi weather snapshot.');
  expect(screen.queryByRole('table')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(screen.getByRole('status')).toHaveTextContent('Paper feed unavailable');
  expect(screen.queryByRole('table')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(screen.getByRole('status')).toHaveTextContent('Paper results as of');
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(screen.getByRole('status')).toHaveTextContent('Last known results');
  expect(screen.getByText(/3 usable books/)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(screen.getByText(/0 usable books/)).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Paper results as of');
});

it('separates BTC portfolios from the weather and US feeds', async () => {
  const btc = weatherSnapshot(Date.now());
  btc.source = 'kalshi-btc-paper';
  btc.quote = { end: 1798865400, bid: 32, ask: 36, bid_qty: 10, ask_qty: 20 };
  btc.strategies = ['paired', 'inventory', 'reversal', 'nowcast', 'impulse', 'cheap-control']
    .map(id => ({ ...btc.strategies[0], strategy_id: 'btc-' + id }));
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, btc }) }), '/trading?venue=btc&strategy=btc-paired');
  expect(await screen.findByRole('heading', { name: 'Paired accumulation' })).toBeVisible();
  expect(screen.getByText('68¢')).toBeVisible();
  expect(screen.getByText('−$26.82')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Spot impulse' }));
  expect(screen.getByRole('heading', { name: 'Spot impulse' })).toBeVisible();
  expect(screen.queryByText('Station data')).toBeNull();
});

it('shows simulated wallet returns separately from leader history', async () => {
  const copy = weatherSnapshot(Date.now());
  copy.source = 'international-copy-paper';
  copy.strategies = [{ ...copy.strategies[0], strategy_id: 'copy-alpha', leader: 'Alpha', address: '0x' + 'a'.repeat(40),
    prior: [12, 123, 1234], signals: 7, pending: 0, skips: 6, gaps: 0, net_pnl_usd: -0.02, final_equity_usd: 999.98 }];
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...paper, copy }) }), '/trading?venue=copy');
  expect(await screen.findByRole('heading', { name: 'Alpha' })).toBeVisible();
  expect(screen.getByText('$999.98')).toBeVisible();
  expect(screen.getByText('$1,234.00')).toBeVisible();
  expect(screen.getByRole('link', { name: 'View public wallet' })).toHaveAttribute('href', 'https://polymarket.com/profile/' + copy.strategies[0].address);
});
