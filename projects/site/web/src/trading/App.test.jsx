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
  vi.stubGlobal('fetch', feed);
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
