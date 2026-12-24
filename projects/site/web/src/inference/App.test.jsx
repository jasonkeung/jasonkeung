import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InferenceApp from './App';

const state = vi.hoisted(() => ({ user: null, listener: null }));
const mockSupabase = {
  auth: {
    getUser: async () => ({ data: { user: state.user } }),
    getSession: async () => ({ data: { session: state.user ? { access_token: 'owner-session' } : null } }),
    onAuthStateChange: callback => {
      state.listener = callback;
      return { data: { subscription: { unsubscribe() {} } } };
    },
  },
};
const mockAuth = {
  signOut: async () => state.listener('SIGNED_OUT', null),
  signInWithGoogle: async () => ({}),
};

vi.mock('../contexts/SupabaseContext', () => ({
  useSupabase: () => ({ supabase: mockSupabase, auth: mockAuth }),
}));
vi.mock('../api', () => ({ getUrl: async () => 'https://api.example.test' }));

const status = { connected: true, plan_enabled: true, email: 'jason.keungg@gmail.com', keys: [] };
const renderApp = () => render(<MemoryRouter><InferenceApp /></MemoryRouter>);

describe('Inference dashboard', () => {
  beforeEach(() => {
    state.user = { id: 'owner', email: 'jason.keungg@gmail.com' };
    state.listener = null;
    global.fetch = vi.fn(async (_url, options) => ({
      ok: true,
      json: async () => (options.method === 'POST' ? { key: 'jk_inf_shown_once', id: 'key-id' } : status),
    }));
  });

  afterEach(cleanup);

  it('keeps settings private from other signed-in users', async () => {
    state.user = { id: 'other', email: 'other@example.com' };
    renderApp();
    expect(await screen.findByText('Owner access')).toBeInTheDocument();
    expect(screen.queryByText('API keys')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retains loaded settings and a new secret during same-user token refresh', async () => {
    renderApp();
    await screen.findByText('API keys');
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'My app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    await screen.findByText('jk_inf_shown_once');
    await act(async () => state.listener('TOKEN_REFRESHED', { user: { ...state.user } }));
    expect(screen.getByText('API keys')).toBeInTheDocument();
    expect(screen.getByText('jk_inf_shown_once')).toBeInTheDocument();
    expect(screen.queryByText('Loading inference settings…')).not.toBeInTheDocument();
    expect(fetch.mock.calls.every(([, options]) => options.cache === 'no-store')).toBe(true);
  });

  it('clears secrets and settings on sign-out', async () => {
    renderApp();
    await screen.findByText('API keys');
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'My app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    await screen.findByText('jk_inf_shown_once');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('Owner access');
    expect(screen.queryByText('jk_inf_shown_once')).not.toBeInTheDocument();
    expect(screen.queryByText('API keys')).not.toBeInTheDocument();
  });

  it('displays per-model TPS and estimated API value when usage is present', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ...status,
        usage_totals: { requests: 3, input_tokens: 12000, output_tokens: 3000, avg_tps: 75.5, estimated_cost_usd: 0.42 },
        usage_by_model: [{
          model: 'gpt-6.3-astra',
          requests: 3,
          input_tokens: 12000,
          output_tokens: 3000,
          avg_tps: 75.5,
          last_tps: 82.0,
          estimated_cost_usd: 0.42,
        }],
      }),
    }));
    renderApp();
    expect(await screen.findByText('gpt-6.3-astra')).toBeInTheDocument();
    expect(screen.getByText('$0.42 est. API value')).toBeInTheDocument();
    expect(screen.getByText(/82\.0 tok\/s/)).toBeInTheDocument();
  });
});
