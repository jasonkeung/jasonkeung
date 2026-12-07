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
const photo = {
  id: 'photo', filename: 'Dunes.jpg', media_type: 'image', captured_at: '2026-11-18T15:00:00Z',
  derivatives: { thumbnail: { status: 'processing', url: null } },
};
const otherVideo = {
  id: 'other-clip', filename: 'Other.mp4', media_type: 'video', device_id: device.id,
  captured_at: '2026-11-20T12:00:00Z',
  metadata: { duration_sec: 30, width: 1920, height: 1080 },
  derivatives: {
    thumbnail: { status: 'ready', url: `${storage}/other.jpg` },
    proxy: { status: 'ready', url: `${storage}/other-proxy.mp4` },
  },
};
const moments = [
  { id: 'moment-1', asset_id: 'clip', start_ms: 5000, end_ms: 12000, description: 'a wave crashes on the shore', source_kind: 'transcript' },
  { id: 'moment-2', asset_id: 'other-clip', start_ms: 2000, end_ms: 6000, description: 'a bird flies past', source_kind: 'visual' },
];
const edit = {
  id: 'edit-1', title: 'Highlights', status: 'ready',
  instructions: {
    clips: [
      { asset_id: 'clip', start_ms: 0, end_ms: 2000 },
      { asset_id: 'clip', start_ms: 5000, end_ms: 12000 },
    ],
    quality: 'proxy',
  },
  created_at: '2026-11-22T12:00:00Z',
  output_storage_key: 'edits/edit-1/render_720p.mp4',
};
const queuedEdit = {
  id: 'edit-2', title: '', status: 'queued',
  instructions: { clips: [{ asset_id: 'clip', start_ms: 0, end_ms: 1000 }], quality: 'proxy' },
  created_at: '2026-11-21T12:00:00Z',
};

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
    if (route === '/assets') return reply({ assets: [video, photo], next_offset: null });
    if (route === '/assets/clip') return reply(video);
    if (route === '/assets/photo') return reply(photo);
    if (route === '/assets/other-clip') return reply(otherVideo);
    if (route === '/assets/photo/url') return reply({ url: `${storage}/original.jpg` });
    if (route === '/assets/clip/url') return reply({ url: `${storage}/original.mp4` });
    if (route === '/assets/clip/captions') return reply({ asset_id: 'clip', language: 'en', format: 'vtt', content: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello' });
    if (route === '/search') return reply({ query: request.searchParams.get('q'), mode: 'keyword', results: moments });
    if (route === '/edits') return reply({ edits: [edit, queuedEdit], next_offset: null });
    if (route === '/edits/edit-1') return reply({ ...edit, output_url: `${storage}/edit.mp4` });
    if (route === '/edits/edit-1/captions') return reply({ edit_id: 'edit-1', language: 'en', format: 'vtt', content: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello' });
    if (route === '/edits/edit-1/url') return reply({ url: `${storage}/edit-download.mp4`, expires_in: 300 });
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

describe('Media search', () => {
  it('searches moments, shows timecoded results, and opens a moment in the viewer', async () => {
    const user = userEvent.setup();
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'wave');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    expect(await screen.findByText('a wave crashes on the shore')).toBeVisible();
    expect(screen.getByText('a bird flies past')).toBeVisible();
    expect(screen.getByText('0:05–0:12')).toBeVisible();
    expect(screen.getByText('0:02–0:06')).toBeVisible();
    expect(screen.getByText('transcript')).toBeVisible();
    expect(screen.getByText('visual')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/search\?q=wave&limit=20$/),
      expect.objectContaining({ credentials: 'omit' }),
    );

    // The first moment's asset is already in the timeline, so no extra fetch.
    await user.click(screen.getAllByRole('button', { name: 'Play moment' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const player = await within(dialog).findByLabelText('Coast.mp4');
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(5);
  });

  it('shows the search mode and filters results by source', async () => {
    const user = userEvent.setup();
    endpoints((route, params) => {
      if (route !== '/search') return;
      const source = params.get('source_kind');
      return reply({
        mode: source ? 'hybrid+rerank' : 'keyword',
        results: source ? moments.filter((item) => item.source_kind === source) : moments,
      });
    });
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'wave');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Keyword')).toBeVisible();

    const sources = within(screen.getByRole('group', { name: 'Search result source' }));
    await user.click(sources.getByRole('button', { name: 'Visual' }));
    expect(await screen.findByText('AI Reranked')).toBeVisible();
    expect(sources.getByRole('button', { name: 'Visual' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('a bird flies past')).toBeVisible();
    expect(screen.queryByText('a wave crashes on the shore')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/search\?q=wave&limit=20&source_kind=visual$/),
      expect.anything(),
    );

    await user.click(sources.getByRole('button', { name: 'All' }));
    expect(await screen.findByText('a wave crashes on the shore')).toBeVisible();
  });

  it('fetches an asset not in the timeline when opening a moment', async () => {
    const user = userEvent.setup();
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'bird');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('a bird flies past');

    await user.click(screen.getAllByRole('button', { name: 'Play moment' })[1]);
    const dialog = await screen.findByRole('dialog', { name: 'Other.mp4' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/media\/assets\/other-clip$/), expect.anything());
    const player = await within(dialog).findByLabelText('Other.mp4');
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(2);
  });

  it('clears search and returns to the normal timeline', async () => {
    const user = userEvent.setup();
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'wave');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('a wave crashes on the shore');
    expect(screen.queryByText('Coast.mp4')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByText('Coast.mp4')).toBeVisible();
    expect(screen.queryByText('a wave crashes on the shore')).not.toBeInTheDocument();
  });
});

describe('Media captions', () => {
  it('enables captions and switches language', async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });

    const toggle = within(dialog).getByRole('button', { name: 'Captions off' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(within(dialog).getByRole('button', { name: 'Captions on' })).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/assets\/clip\/captions\?format=vtt$/),
      expect.anything(),
    ));
    const player = within(dialog).getByLabelText('Coast.mp4');
    const track = player.querySelector('track');
    expect(track).toHaveAttribute('src', 'blob:mock-captions');
    expect(track).toHaveAttribute('kind', 'subtitles');

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Caption language' }), 'es');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/assets\/clip\/captions\?format=vtt&language=es$/),
      expect.anything(),
    ));
  });

  it('shows a calm message when translation is not configured', async () => {
    const user = userEvent.setup();
    endpoints((route, query) => {
      if (route === '/assets/clip/captions' && query.get('language') === 'es') return reply({}, 503);
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });

    await user.click(within(dialog).getByRole('button', { name: 'Captions off' }));
    await waitFor(() => expect(within(dialog).getByLabelText('Coast.mp4').querySelector('track')).not.toBeNull());

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Caption language' }), 'es');
    expect(await within(dialog).findByText('Translation is not configured yet.')).toBeVisible();
  });
});

describe('Media edits', () => {
  it('lists edits and opens a ready edit player with captions and download', async () => {
    const user = userEvent.setup();
    const downloaded = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      downloaded.push({ href: this.href, name: this.download });
    });
    await start();

    await user.click(screen.getByRole('button', { name: 'Edits' }));
    expect(await screen.findByText('Highlights')).toBeVisible();
    expect(screen.getByText('Untitled cut')).toBeVisible();
    expect(screen.getByText('ready')).toBeVisible();
    expect(screen.getByText('queued')).toBeVisible();
    expect(screen.getByText('2 clips')).toBeVisible();
    expect(screen.getByText('1 clip')).toBeVisible();
    expect(screen.getByText('0:09')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/media\/edits$/), expect.anything());

    await user.click(screen.getByRole('button', { name: 'Play' }));
    const dialog = await screen.findByRole('dialog', { name: 'Highlights' });
    const player = await within(dialog).findByLabelText('Highlights');
    expect(player).toHaveAttribute('src', `${storage}/edit.mp4`);

    await user.click(within(dialog).getByRole('button', { name: 'Captions off' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/edits\/edit-1\/captions\?format=vtt$/),
      expect.anything(),
    ));
    expect(player.querySelector('track')).toHaveAttribute('src', 'blob:mock-captions');

    await user.click(within(dialog).getByRole('button', { name: 'Download MP4' }));
    await waitFor(() => expect(downloaded).toEqual([{ href: `${storage}/edit-download.mp4`, name: 'render.mp4' }]));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/media\/edits\/edit-1\/url\?download=1$/), expect.anything());
  });

  it('does not offer a player for a non-ready edit', async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByRole('button', { name: 'Edits' }));
    await screen.findByText('Highlights');
    expect(screen.getAllByRole('button', { name: 'Play' })).toHaveLength(1);
    expect(screen.getByText('Untitled cut')).toBeVisible();
  });
});
