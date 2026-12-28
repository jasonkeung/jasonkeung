import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import Site from './App';

afterEach(cleanup);

it.each(['jasonkeung.com', 'www.jasonkeung.com'])('links from the public site %s to canonical Drive', (hostname) => {
  window.history.replaceState(null, '', '/');
  render(<Site hostname={hostname} />);
  expect(screen.getByRole('heading', { name: 'Jason Keung' })).toBeVisible();
  expect(screen.getByRole('link', { name: /^Media/ })).toHaveAttribute('href', 'https://drive.jasonkeung.com/');
});

it('does not serve library sign-in or a Media manifest on the public apex /media path', () => {
  window.history.replaceState(null, '', '/media');
  render(<Site hostname="jasonkeung.com" />);
  expect(screen.getByRole('link', { name: 'Open Media on Drive' })).toHaveAttribute('href', 'https://drive.jasonkeung.com/');
  expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
  expect(document.head.querySelector('link[rel="manifest"]')).toBeNull();
});

it('keeps the Drive root special case scoped to the exact hostname', () => {
  window.history.replaceState(null, '', '/');
  render(<Site hostname="drive.jasonkeung.com.example.invalid" />);
  expect(screen.getByRole('heading', { name: 'Jason Keung' })).toBeVisible();
  expect(screen.getByRole('link', { name: /^Media/ })).toHaveAttribute('href', '/media');
});

it('does not expose other project routes on the canonical Drive host', () => {
  window.history.replaceState(null, '', '/games');
  render(<Site hostname="drive.jasonkeung.com" />);
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to Media' })).toHaveAttribute('href', '/');
});

it('does not expose /admin or /content on the canonical Drive host', () => {
  for (const path of ['/admin', '/content']) {
    window.history.replaceState(null, '', path);
    render(<Site hostname="drive.jasonkeung.com" />);
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    cleanup();
  }
});

it('opens Harvest Defense through Games without a configured backend', async () => {
  const user = userEvent.setup();
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.history.replaceState(null, '', '/');

  try {
    render(<Site />);
    await user.click(screen.getByRole('link', { name: /Games/ }));
    await user.click(await screen.findByRole('link', { name: /Harvest Defense/ }, { timeout: 5000 }));
    expect(await screen.findByRole('button', { name: /Start Wave 1/ }, { timeout: 5000 })).toBeVisible();
  } finally {
    cleanup();
    getContext.mockRestore();
  }
});

it('lists all six original games and their routes', async () => {
  window.history.replaceState(null, '', '/games');
  const { container } = render(<Site />);

  for (const [name, route] of [
    ['Wordle', 'wordle'],
    ['Connections', 'connections'],
    ['Our Connections', 'ourconnections'],
    ['Our Connections V2', 'ourconnections-v2'],
    ['Word Hunt', 'wordhunt'],
    ['Harvest Defense', 'towerdefense'],
  ]) {
    expect(await screen.findByText(name, { exact: true })).toBeVisible();
    expect(container.querySelector(`a[href="/games/${route}"]`)).toBeInTheDocument();
  }
});

it.each([
  ['wordle', 'Wordle'],
  ['wordhunt', 'Word Hunt'],
  ['connections', 'Connections'],
  ['ourconnections', 'Our Connections'],
  ['ourconnections-v2', 'Our Connections V2'],
])('opens %s directly as a guest', async (route, name) => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
  vi.stubGlobal('fetch', fetch);
  window.history.replaceState(null, '', `/games/${route}`);

  try {
    render(<Site />);
    await screen.findByRole('link', { name: /Games/ });
    if (route.startsWith('ourconnections')) {
      expect(screen.getByTitle(name)).toBeInTheDocument();
    } else {
      expect(screen.getByText(name, { exact: true })).toBeVisible();
    }
    if (route === 'connections') {
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/connections/games'), expect.anything());
    }
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});
