import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

function open(feed) {
  vi.stubGlobal('fetch', (url, options) => url.startsWith('https://raw.githubusercontent.com/')
    ? Promise.resolve({ ok: false }) : feed(url, options));
  render(<MemoryRouter><Trading /></MemoryRouter>);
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
  expect(screen.getByText(/Does shrinking supply/)).toBeVisible();
  expect(screen.getByText('Modeled fees')).toBeVisible();
  expect(screen.getByText('Change log')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'News-confirmed pressure' }));
  expect(screen.getByText(/Does independent evidence/)).toBeVisible();
  expect(screen.queryByText(/Does shrinking supply/)).toBeNull();
});

it('renders a public journal excerpt as text and links the full history', async () => {
  vi.stubGlobal('fetch', async url => url === '/trading/current.json'
    ? { ok: true, json: async () => ({ ...paper, strategies: [paper.strategies.find(row => row.strategy_id === 'inventory-mm')] }) }
    : { ok: true, text: async () => '## 2026-12-29T00:00:00Z\nExperiment/test outcome: Keep collecting.' });
  render(<MemoryRouter><Trading /></MemoryRouter>);
  expect(await screen.findByText('Keep collecting.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Full research journal' }).href).toMatch(/journal\/inventory-mm.md$/);
});

it('shows per-action net P&L, filters fills and resets on strategy change', async () => {
  const at = Date.now();
  const first = { ...paper.strategies[0], history: [[at - 30000, 0], [at, 1.25]], activity: [
    { at, action: 'buy', role: 'maker', quantity: 3, price: 0.45, fee: 0.01, pnl: -0.02 },
    { at: at - 1000, action: 'accepted', pnl: 0 },
  ] };
  open(vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    ...paper, strategies: [first, { ...paper.strategies[1], activity: [] }],
  }) }));
  expect(await screen.findByText('Bought')).toBeVisible();
  expect(screen.getByText('-$0.02')).toBeVisible();
  expect(screen.getByRole('img', { name: /Net P&L from/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Fills only' }));
  expect(screen.queryByText('Order accepted')).toBeNull();
  expect(screen.getByText(/3 contracts at 45¢/)).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Lead–lag taker' }));
  expect(screen.getByText('No orders recorded yet.')).toBeVisible();
});
