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

function renderAdmin(initialEntry = '/admin') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AdminApp />
    </MemoryRouter>,
  );
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

beforeEach(() => {
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  window.localStorage.clear();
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
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url) => {
      if (url.endsWith('/health') || url.endsWith('/tickrhealth')) {
        return jsonResponse({ status: 'ok' });
      }
      return jsonResponse({ detail: 'Forbidden' }, 403);
    }));

    renderAdmin();
    expect(await screen.findByText('This Google account does not have access to Admin.')).toBeVisible();
  });

  it('keeps health indicators and Inference tab accessible when Traffic analytics returns 401', async () => {
    const user = userEvent.setup();
    authState.session = { access_token: 'tok-ok', user: { id: 'u1', email: 'jason.keungg@gmail.com' } };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url) => {
      const path = new URL(url).pathname;
      if (path === '/health' || path === '/tickrhealth') {
        return jsonResponse({ status: 'ok' });
      }
      if (path === '/inference/admin') {
        return jsonResponse({
          keys: [{ id: 'k1', name: 'CLI Key', prefix: 'jk_live_1234', created_at: '2026-12-20T00:00:00Z' }],
          models: ['gpt-5'],
        });
      }
      return jsonResponse({ detail: 'Invalid authentication token' }, 401);
    }));

    renderAdmin();

    expect(await screen.findByLabelText('API OK')).toBeVisible();
    expect(await screen.findByText(/Traffic analytics rejected authentication \(401\)/)).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Inference' }));
    expect(await screen.findByText('CLI Key')).toBeVisible();
  });

  it('shows API and Tickets health, traffic metrics, app drill-down, events filter, users, and remote jobs', async () => {
    const user = userEvent.setup();
    authState.session = { access_token: 'tok-ok', user: { id: 'u1', email: 'jason.keungg@gmail.com' } };

    let jobTriggered = false;

    const fetchMock = vi.fn().mockImplementation(async (url, options = {}) => {
      const parsed = new URL(url);
      const path = parsed.pathname;
      const method = options.method || 'GET';

      if (path === '/health') {
        return jsonResponse({ status: 'ok', uptime_seconds: 3720 });
      }
      if (path === '/tickrhealth') {
        return jsonResponse(
          { status: 'unhealthy', reason: 'tickr_data_stale', event_fresh: true, listing_fresh: false },
          503,
        );
      }
      if (path === '/api/media/admin/breakdown') {
        const app = parsed.searchParams.get('app');
        if (app === 'tickets') {
          return jsonResponse({
            app: 'tickets',
            days: 30,
            group_by: 'label',
            items: [{ key: 'home', count: 42 }, { key: 'event_detail', count: 18 }],
          });
        }
        return jsonResponse({
          app: null,
          days: 30,
          group_by: 'app',
          items: [{ key: 'tickets', count: 60 }, { key: 'games', count: 15 }],
        });
      }
      if (path === '/api/media/admin/summary') {
        const app = parsed.searchParams.get('app');
        return jsonResponse({
          app,
          label: null,
          days: 30,
          pageviews_per_day: [
            { date: '2026-12-24', count: app === 'tickets' ? 25 : 30 },
            { date: '2026-12-25', count: app === 'tickets' ? 35 : 45 },
          ],
          searches_per_day: [],
          top_searches: [{ term: 'fred again', count: 9 }],
          total_pageviews: app === 'tickets' ? 60 : 75,
          total_searches: 9,
          unique_sessions: 14,
          unique_users: 4,
        });
      }
      if (path === '/api/media/admin/events') {
        const excludeSelf = parsed.searchParams.get('exclude_self') === 'true';
        const events = excludeSelf
          ? [{ id: 2, created_at: '2026-12-26T18:00:00Z', app: 'tickets', event_type: 'pageview', label: 'home', path: '/tickets/landing', email: null }]
          : [
            { id: 1, created_at: '2026-12-26T19:00:00Z', app: 'tickets', event_type: 'pageview', label: 'home', path: '/tickets/landing', email: 'jason.keungg@gmail.com' },
            { id: 2, created_at: '2026-12-26T18:00:00Z', app: 'tickets', event_type: 'pageview', label: 'home', path: '/tickets/landing', email: null },
          ];
        return jsonResponse({ events, total: events.length });
      }
      if (path === '/api/media/admin/users') {
        return jsonResponse({
          users: [{ user_id: 'u1', display_name: 'Jason Keung', email: 'jason.keungg@gmail.com', created_at: '2026-12-01T00:00:00Z' }],
          total: 1,
        });
      }
      if (path === '/api/media/admin/jobs') {
        return jsonResponse({
          jobs: [{
            name: 'archive_ticket_events',
            label: 'Archive ticket events',
            description: 'Archive completed ticket events.',
            status: jobTriggered ? 'running' : 'succeeded',
            can_run: !jobTriggered,
            last_run: {
              run_id: 'run-1',
              status: 'succeeded',
              finished_at: '2026-12-26T20:00:00Z',
              logs_path: '/api/media/admin/jobs/run-1/logs',
            },
          }],
        });
      }
      if (path === '/api/media/admin/jobs/run-1/logs') {
        return jsonResponse({ run_id: 'run-1', job_name: 'archive_ticket_events', status: 'succeeded', logs: 'Archived 12 events.' });
      }
      if (method === 'POST' && path === '/api/media/admin/jobs/archive_ticket_events/run') {
        jobTriggered = true;
        return jsonResponse({ run: { run_id: 'run-2', status: 'queued' } }, 202);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin();

    expect(await screen.findByLabelText('API OK')).toBeVisible();
    expect(await screen.findByLabelText('Tickets Unhealthy')).toBeVisible();
    expect(screen.getByLabelText('Tickets Unhealthy')).toHaveAttribute(
      'title',
      expect.stringContaining('listings stale'),
    );

    expect(await screen.findByText('75')).toBeVisible();
    expect(screen.getByText('fred again')).toBeVisible();
    expect(screen.getByText('Jason Keung')).toBeVisible();

    await user.click(screen.getByRole('button', { name: /tickets\s*60/i }));
    expect(await screen.findByRole('heading', { name: 'Views in tickets' })).toBeVisible();
    expect(await screen.findByText('event_detail')).toBeVisible();

    await user.click(screen.getByRole('checkbox', { name: 'Exclude events from me' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/media/admin/events?'),
        expect.any(Object),
      );
      const calledExcludeSelf = fetchMock.mock.calls.some(([calledUrl]) =>
        calledUrl.includes('/api/media/admin/events') && calledUrl.includes('exclude_self=true'),
      );
      expect(calledExcludeSelf).toBe(true);
    });

    await user.click(screen.getByRole('button', { name: 'View logs' }));
    expect(await screen.findByText('Archived 12 events.')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Run now' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Run job' }));
    await waitFor(() => {
      expect(jobTriggered).toBe(true);
    });
  });

  it('switches to Inference tab, lists keys, creates a key with 422 label fallback, displays secret once, and revokes', async () => {
    const user = userEvent.setup();
    authState.session = { access_token: 'tok-ok', user: { id: 'u1', email: 'jason.keungg@gmail.com' } };

    let keys = [
      { id: 'k1', name: 'Existing CLI', prefix: 'jk_live_abcd', created_at: '2026-12-20T00:00:00Z' },
    ];
    let postAttempts = 0;

    const fetchMock = vi.fn().mockImplementation(async (url, options = {}) => {
      const method = options.method || 'GET';
      const path = new URL(url).pathname;

      if (path === '/health' || path === '/tickrhealth') {
        return jsonResponse({ status: 'ok' });
      }
      if (method === 'GET' && path === '/inference/admin') {
        return jsonResponse({ keys, models: ['gpt-5', 'claude-sonnet'] });
      }
      if (method === 'POST' && path === '/inference/admin/keys') {
        postAttempts += 1;
        const body = JSON.parse(options.body);
        if (postAttempts === 1 && 'name' in body) {
          return jsonResponse({ detail: 'label required' }, 422);
        }
        keys = [...keys, { id: 'k2', label: body.label, key_prefix: 'jk_live_efgh', created_at: '2026-12-24T00:00:00Z' }];
        return jsonResponse({ id: 'k2', label: body.label, key: 'jk_live_secret_value_123' }, 201);
      }
      if (method === 'DELETE' && path === '/inference/admin/keys/k1') {
        keys = keys.filter((k) => k.id !== 'k1');
        return { ok: true, status: 204 };
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin('/admin?tab=inference');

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
