import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authState = {
  session: null,
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
};

vi.mock('@/contexts/SupabaseContext', () => ({
  useSupabase: () => ({
    supabase: {
      auth: {
        onAuthStateChange: (callback) => {
          callback('INITIAL_SESSION', authState.session);
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        },
      },
    },
    auth: {
      signInWithGoogle: (...args) => authState.signInWithGoogle(...args),
      signOut: (...args) => authState.signOut(...args),
    },
  }),
}));

import AdminApp from '../App';

function renderAdmin() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <AdminApp />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  const style = document.createElement('style');
  style.id = 'test-popovers';
  style.textContent = '[popover][data-open] { display: block; }';
  document.head.append(style);
  authState.session = null;
  authState.signInWithGoogle = vi.fn().mockResolvedValue(undefined);
  authState.signOut = vi.fn().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  document.getElementById('test-popovers')?.remove();
  vi.unstubAllGlobals();
});

describe('AdminApp', () => {
  it('shows Google sign-in when signed out', async () => {
    const user = userEvent.setup();
    renderAdmin();

    expect(screen.getByRole('heading', { name: 'Admin' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(authState.signInWithGoogle).toHaveBeenCalledWith(`${window.location.origin}/admin`);
  });

  it('shows access denied when the backend returns 403', async () => {
    authState.session = { access_token: 'tok-403', user: { id: 'u1', email: 'other@example.com' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ detail: 'Forbidden' }),
    }));

    renderAdmin();
    expect(await screen.findByText('This Google account does not have access to Admin.')).toBeVisible();
  });

  it('lists keys, creates a key with 422 label fallback, displays the secret once, and revokes', async () => {
    const user = userEvent.setup();
    authState.session = { access_token: 'tok-ok', user: { id: 'u1', email: 'jason.keungg@gmail.com' } };

    let keys = [
      { id: 'k1', name: 'Existing CLI', prefix: 'jk_live_abcd', created_at: '2026-12-20T00:00:00Z' },
    ];
    let postAttempts = 0;

    const fetchMock = vi.fn().mockImplementation(async (url, options = {}) => {
      const method = options.method || 'GET';
      if (method === 'GET' && url.endsWith('/inference/admin')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ keys, models: ['gpt-5', 'claude-sonnet'] }),
        };
      }
      if (method === 'POST' && url.endsWith('/inference/admin/keys')) {
        postAttempts += 1;
        const body = JSON.parse(options.body);
        if (postAttempts === 1 && 'name' in body) {
          return { ok: false, status: 422, json: async () => ({ detail: 'label required' }) };
        }
        keys = [...keys, { id: 'k2', label: body.label, key_prefix: 'jk_live_efgh', created_at: '2026-12-24T00:00:00Z' }];
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: 'k2', label: body.label, key: 'jk_live_secret_value_123' }),
        };
      }
      if (method === 'DELETE' && url.endsWith('/inference/admin/keys/k1')) {
        keys = keys.filter((k) => k.id !== 'k1');
        return { ok: true, status: 204 };
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin();

    expect(await screen.findByText('Existing CLI')).toBeVisible();
    expect(screen.getByText('jk_live_abcd')).toBeVisible();
    expect(screen.getByText('gpt-5')).toBeVisible();

    await user.type(screen.getByLabelText('Key name'), 'Warp Factory');
    await user.click(screen.getByRole('button', { name: 'Create key' }));

    const disclosure = await screen.findByRole('dialog', { name: 'Warp Factory' });
    expect(within(disclosure).getByRole('textbox', { name: 'New inference key' })).toHaveValue('jk_live_secret_value_123');
    expect(postAttempts).toBe(2);

    await user.click(within(disclosure).getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(screen.queryByDisplayValue('jk_live_secret_value_123')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Warp Factory')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Revoke Existing CLI' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke key' }));

    await waitFor(() => {
      expect(screen.queryByText('Existing CLI')).not.toBeInTheDocument();
    });
  });
});
