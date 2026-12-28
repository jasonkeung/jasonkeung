import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({ user: null }));

vi.mock('./contexts/SupabaseContext', () => ({
  SupabaseProvider: ({ children }) => children,
  useSupabase: () => ({
    supabase: {
      auth: {
        getUser: async () => ({ data: { user: authState.user } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      },
    },
    auth: {},
  }),
}));

import Site from './App';

afterEach(cleanup);

it('hides private service cards on the home page for non-owners', async () => {
  authState.user = { email: 'visitor@example.com' };
  window.history.replaceState(null, '', '/');
  render(<Site hostname="jasonkeung.com" />);
  expect(await screen.findByRole('link', { name: /^Games/ })).toBeVisible();
  expect(screen.queryByRole('link', { name: /^Content/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /^Inference/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /^Admin/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /^Tickets/ })).not.toBeInTheDocument();
});

it('shows all screen and service cards on the home page when signed in as owner', async () => {
  authState.user = { email: 'jason.keungg@gmail.com' };
  window.history.replaceState(null, '', '/');
  render(<Site hostname="jasonkeung.com" />);
  expect(await screen.findByRole('link', { name: /^Content/ })).toHaveAttribute('href', '/content');
  expect(screen.getByRole('link', { name: /^Inference/ })).toHaveAttribute('href', '/inference');
  expect(screen.getByRole('link', { name: /^Admin/ })).toHaveAttribute('href', '/admin');
  expect(screen.getByRole('link', { name: /^Tickets/ })).toHaveAttribute('href', 'https://tickr.nyc');
  expect(screen.getByRole('link', { name: /^Media/ })).toHaveAttribute('href', 'https://drive.jasonkeung.com/');
  expect(screen.getByRole('link', { name: /^Games/ })).toHaveAttribute('href', '/games');
  expect(screen.getByRole('link', { name: /^Design Field Guide/ })).toHaveAttribute('href', '/design');
});

it('shows all screen and service cards on the home page for the factory test operator account', async () => {
  authState.user = { email: 'jason.keungg+test@gmail.com' };
  window.history.replaceState(null, '', '/');
  render(<Site hostname="jasonkeung.com" />);
  expect(await screen.findByRole('link', { name: /^Inference/ })).toHaveAttribute('href', '/inference');
  expect(screen.getByRole('link', { name: /^Admin/ })).toHaveAttribute('href', '/admin');
});
