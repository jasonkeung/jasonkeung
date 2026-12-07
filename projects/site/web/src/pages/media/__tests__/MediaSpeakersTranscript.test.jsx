import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MediaApp from '../App';

const { auth, supabase } = vi.hoisted(() => ({
  auth: { signInWithGoogle: vi.fn(), signOut: vi.fn() },
  supabase: { auth: { onAuthStateChange: vi.fn(), setSession: vi.fn() } },
}));

vi.mock('@/contexts/SupabaseContext', () => ({
  SupabaseProvider: ({ children }) => children,
  useSupabase: () => ({ supabase, auth }),
}));
vi.mock('@/index.css', () => ({}));

const owner = { access_token: 'synthetic-owner', user: { id: 'owner' } };
const device = { id: 'pocket', name: 'DJI Pocket', auto_clear_verified: false };
const storage = 'https://media.example.test';
const video = {
  id: 'clip', filename: 'Coast.mp4', media_type: 'video', device_id: device.id,
  captured_at: '2026-11-22T12:00:00Z',
  metadata: { duration_sec: 83, width: 3840, height: 2160, location_label: 'Point Reyes' },
  derivatives: {
    thumbnail: { status: 'ready', url: `${storage}/coast.jpg` },
    proxy: { status: 'ready', url: `${storage}/coast-proxy.mp4` },
  },
};

const speakers = [
  { id: 'sp-mom', name: 'Mom', is_recurring: true, created_at: '2026-11-22T12:00:00Z' },
];
const utterances = [
  { id: 'u1', start_ms: 0, end_ms: 2000, text: 'first words', speaker_id: null, is_background: false, speaker: 'SPEAKER_00' },
  { id: 'u2', start_ms: 5000, end_ms: 7000, text: 'second sentence', speaker_id: null, is_background: false, speaker: 'SPEAKER_01' },
];

const fetchMock = vi.fn();
const observers = [];

class CatalogObserver {
  constructor(callback, options) {
    this.callback = callback;
    this.options = options;
    this.disconnect = vi.fn();
    observers.push(this);
  }

  observe(target) { this.target = target; }
  emit(isIntersecting = true) { this.callback([{ target: this.target, isIntersecting }]); }
}

function reply(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function session(value) {
  act(() => supabase.auth.onAuthStateChange.mock.lastCall[0]('INITIAL_SESSION', value));
}

function endpoints(handle = () => undefined) {
  fetchMock.mockImplementation(async (url, options) => {
    const request = new URL(url);
    const route = request.pathname.replace('/api/media', '');
    const override = handle(route, request.searchParams, options);
    if (override) return override;
    if (route === '/devices') return reply({ devices: [device] });
    if (route === '/assets') return reply({ assets: [video], next_offset: null });
    if (route === '/assets/clip') return reply(video);
    if (route === '/assets/clip/url') return reply({ url: `${storage}/original.mp4` });
    if (route === '/assets/clip/captions') return reply({ asset_id: 'clip', language: request.searchParams.get('language'), format: 'vtt', content: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello' });
    if (route === '/assets/clip/transcript') return reply({ asset_id: 'clip', utterances });
    if (route === '/speakers') return reply({ speakers });
    if (route === '/tokens') return reply({ tokens: [] });
    throw new Error(`Unexpected request: ${route}`);
  });
}

async function start() {
  render(<MediaApp />);
  session(owner);
  await screen.findByRole('button', { name: /Coast.mp4/ });
}

beforeEach(() => {
  vi.resetAllMocks();
  observers.length = 0;
  vi.stubEnv('VITE_API_URL', 'http://127.0.0.1:8000');
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('IntersectionObserver', CatalogObserver);
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  URL.createObjectURL = vi.fn(() => 'blob:mock-captions');
  URL.revokeObjectURL = vi.fn();
  const style = document.createElement('style');
  style.id = 'test-popovers';
  style.textContent = '[popover][data-open] { display: block; }';
  document.head.append(style);
  supabase.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  auth.signInWithGoogle.mockResolvedValue(undefined);
  supabase.auth.setSession.mockResolvedValue({ error: null });
  endpoints();
});

afterEach(() => {
  cleanup();
  document.getElementById('test-popovers')?.remove();
  window.history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Media transcript & speakers', () => {
  it('opens the transcript panel and seeks the video on timestamp click', async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const player = within(dialog).getByLabelText('Coast.mp4');
    fireEvent.loadedMetadata(player);

    await user.click(within(dialog).getByText('Transcript'));
    expect(await within(dialog).findByText('first words')).toBeVisible();
    expect(within(dialog).getByText('second sentence')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/assets\/clip\/transcript\?include_background=true$/),
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/speakers$/),
      expect.anything(),
    );

    await user.click(within(dialog).getByRole('button', { name: '0:05' }));
    expect(player.currentTime).toBe(5);
  });

  it('keeps the transcript separate from the selected subtitle track', async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    await user.click(within(dialog).getByRole('button', { name: 'Captions off' }));
    const languages = within(dialog).getByRole('combobox', { name: 'Caption language' });
    expect(languages).toHaveValue('en');
    expect(within(languages).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'English', 'Chinese (Traditional)', 'Vietnamese',
    ]);
    await user.selectOptions(languages, 'vi');
    const player = within(dialog).getByLabelText('Coast.mp4');
    await waitFor(() => expect(player.querySelector('track')).toHaveAttribute('srclang', 'vi'));
    await user.click(within(dialog).getByText('Transcript'));
    expect(await within(dialog).findByText('second sentence')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '0:05' }));
    expect(player.currentTime).toBe(5);
    expect(player.querySelector('track')).toHaveAttribute('label', 'Vietnamese');
  });

  it('creates and assigns a new speaker to an utterance', async () => {
    const user = userEvent.setup();
    const created = { id: 'sp-dad', name: 'Dad', is_recurring: true, created_at: '2026-11-22T12:00:00Z' };
    endpoints((route, query, options) => {
      if (route === '/speakers' && options.method === 'POST') return reply(created, 201);
      if (route === '/utterances/u1' && options.method === 'PATCH') {
        const body = JSON.parse(options.body);
        return reply({ ...utterances[0], ...body });
      }
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    await user.click(within(dialog).getByText('Transcript'));
    await within(dialog).findByText('first words');

    await user.click(within(dialog).getAllByRole('button', { name: '+ New speaker' })[0]);
    await user.type(within(dialog).getByLabelText('New speaker name'), 'Dad');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/speakers$/),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Dad' }) }),
    ));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/utterances\/u1$/),
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ speaker_id: 'sp-dad' }) }),
    ));
    expect(within(dialog).getAllByRole('combobox', { name: 'Speaker' })[0]).toHaveValue('sp-dad');
  });

  it('toggles an utterance between background and main voice', async () => {
    const user = userEvent.setup();
    endpoints((route, query, options) => {
      if (route === '/utterances/u1' && options.method === 'PATCH') {
        const body = JSON.parse(options.body);
        return reply({ ...utterances[0], ...body });
      }
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    await user.click(within(dialog).getByText('Transcript'));
    await within(dialog).findByText('first words');

    await user.click(within(dialog).getAllByRole('button', { name: 'Main voice' })[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/utterances\/u1$/),
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ is_background: true }) }),
    ));
    expect(await within(dialog).findByRole('button', { name: 'Background' })).toBeVisible();
  });
});
