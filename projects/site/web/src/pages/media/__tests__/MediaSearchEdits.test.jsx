import { MemoryRouter } from 'react-router-dom';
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
  {
    id: 'moment-1', asset_id: 'clip', start_ms: 5000, end_ms: 12000,
    description: 'a wave crashes on the shore', source_kind: 'transcript',
    filename: video.filename, captured_at: video.captured_at,
    frame_url: storage + '/wave-5000.jpg', proxy_url: video.derivatives.proxy.url,
  },
  {
    id: 'moment-2', asset_id: 'other-clip', start_ms: 2000, end_ms: 6000,
    description: 'a bird flies past', source_kind: 'visual',
    filename: otherVideo.filename, captured_at: otherVideo.captured_at,
    thumbnail_url: otherVideo.derivatives.thumbnail.url, proxy_url: otherVideo.derivatives.proxy.url,
  },
  {
    id: 'moment-3', asset_id: 'clip', start_ms: 18000, end_ms: 20000,
    description: 'waves near the bluff', source_kind: 'visual',
    filename: video.filename, captured_at: video.captured_at, thumbnail_url: video.derivatives.thumbnail.url,
  },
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
    if (route === '/days/notes') return reply({ notes: [] });
    if (/^\/assets\/[^/]+\/note$/.test(route)) return reply({ title: '', auto_summary: '', user_note: '' });
    if (route === '/assets') return reply({ assets: [video, photo], next_offset: null });
    if (route === '/assets/clip') return reply(video);
    if (route === '/assets/photo') return reply(photo);
    if (route === '/assets/other-clip') return reply(otherVideo);
    if (route === '/assets/photo/url') return reply({ url: `${storage}/original.jpg` });
    if (route === '/assets/clip/url') return reply({ url: `${storage}/original.mp4` });
    if (route === '/assets/clip/captions') return reply({ asset_id: 'clip', language: request.searchParams.get('language'), format: 'vtt', content: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello' });
    if (route === '/search') return reply({ query: request.searchParams.get('q'), mode: 'keyword', results: moments });
    if (route === '/edits') return reply({ edits: [edit, queuedEdit], next_offset: null });
    if (route === '/edits/edit-1') return reply({ ...edit, output_url: `${storage}/edit.mp4` });
    if (route === '/edits/edit-1/captions') return reply({ edit_id: 'edit-1', language: request.searchParams.get('language'), format: 'vtt', content: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello' });
    if (route === '/edits/edit-1/url') return reply({ url: `${storage}/edit-download.mp4`, expires_in: 300 });
    if (route === '/tokens') return reply({ tokens: [] });
    throw new Error(`Unexpected request: ${route}`);
  });
}

async function start() {
  render(<MemoryRouter><MediaApp /></MemoryRouter>);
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
  it('shows the timed speech behind a visual result', async () => {
    const user = userEvent.setup();
    endpoints((route) => route === '/search' && reply({
      mode: 'keyword', results: [{
        ...moments[1], metadata: { heard_context: { start_ms: 2000, text: 'Look at the gull.' } },
      }],
    }));
    await start();
    await user.type(screen.getByRole('searchbox'), 'gull{Enter}');
    const visual = await screen.findByRole('button', { name: /Play moment, a bird flies past/ });
    expect(within(visual).getByText('Heard at 0:02 · “Look at the gull.”')).toBeVisible();
  });

  it('shows keyframes, metadata, highlights, and opens an exact moment', async () => {
    const user = userEvent.setup();
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'wave');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    const wave = await screen.findByRole('button', { name: /Play moment, a wave crashes on the shore/ });
    expect(wave).toHaveAttribute('aria-haspopup', 'dialog');
    expect(wave.querySelector('img')).toHaveAttribute('src', moments[0].frame_url);
    expect(wave.querySelector('video')).toBeNull();
    expect(within(wave).getByText('wave', { selector: 'mark' })).toBeVisible();
    expect(within(wave).getByText('0:05–0:12')).toBeVisible();
    expect(within(wave).getByText('Transcript')).toBeVisible();
    expect(within(wave).getByText(video.filename)).toHaveAttribute('title', video.filename);
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(video.captured_at));
    expect(within(wave).getByText(date)).toBeVisible();
    expect(screen.getByText('3 moments')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/search\?q=wave&limit=20$/),
      expect.objectContaining({ credentials: 'omit' }),
    );

    await user.click(wave);
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const player = await within(dialog).findByLabelText('Coast.mp4');
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(5);
    await user.click(within(dialog).getByRole('button', { name: 'Close viewer' }));
    await waitFor(() => expect(wave).toHaveFocus());
  });

  it('lazily loads older result videos and falls back to the thumbnail on error', async () => {
    const user = userEvent.setup();
    await start();
    await user.type(screen.getByRole('searchbox'), 'bird{Enter}');
    const bird = await screen.findByRole('button', { name: /Play moment, a bird flies past/ });
    const image = bird.querySelector('img');
    expect(image).toHaveAttribute('src', moments[1].thumbnail_url);
    expect(bird.querySelector('video')).toBeNull();
    const observer = observers.find(({ target }) => bird.contains(target));
    act(() => observer.emit());
    const player = bird.querySelector('video');
    expect(player).toHaveAttribute('src', moments[1].proxy_url + '#t=2');
    expect(player).toHaveAttribute('poster', moments[1].thumbnail_url);
    expect(player).toHaveAttribute('preload', 'metadata');
    expect(player.muted).toBe(true);
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(2);

    fireEvent.error(player);
    expect(bird.querySelector('video')).toBeNull();
    expect(image).toBeVisible();
    fireEvent.error(image);
    expect(bird.querySelector('img')).toBeNull();
    expect(within(bird).getByText('Visual')).toBeVisible();
  });

  it('only plays hover previews on a hover-capable device without reduced motion', async () => {
    const user = userEvent.setup();
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    let reducedMotion = true;
    vi.stubGlobal('matchMedia', (query) => ({ matches: query === '(hover: hover)' || reducedMotion }));
    await start();
    await user.type(screen.getByRole('searchbox'), 'wave{Enter}');
    const wave = await screen.findByRole('button', { name: /Play moment, a wave crashes on the shore/ });
    const frame = wave.querySelector('img').parentElement;
    fireEvent.mouseEnter(frame);
    expect(play).not.toHaveBeenCalled();
    expect(wave.querySelector('video')).toBeNull();

    reducedMotion = false;
    fireEvent.mouseEnter(frame);
    const preview = wave.querySelector('video');
    expect(preview.currentTime).toBe(5);
    expect(play).toHaveBeenCalledOnce();
    preview.currentTime = 8;
    fireEvent.mouseLeave(frame);
    expect(pause).toHaveBeenCalledOnce();
    expect(preview.currentTime).toBe(5);
    expect(wave.querySelector('video')).toBeNull();
  });

  it('announces loading and lets an empty filtered search show all sources', async () => {
    const user = userEvent.setup();
    let finishSearch;
    endpoints((route, params) => {
      if (route !== '/search') return;
      if (params.get('source_kind')) return reply({ mode: 'keyword', results: [] });
      if (finishSearch) return reply({ mode: 'keyword', results: moments });
      return new Promise((resolve) => { finishSearch = resolve; });
    });
    await start();

    await user.type(screen.getByRole('searchbox'), 'wave{Enter}');
    const status = await screen.findByText('Searching your library…');
    expect(status).toHaveAttribute('role', 'status');
    expect(status.parentElement.querySelectorAll('.aspect-video')).toHaveLength(6);
    await act(() => finishSearch(reply({ mode: 'keyword', results: moments })));

    const sources = within(screen.getByRole('group', { name: 'Search result source' }));
    await user.click(sources.getByRole('button', { name: 'Transcript' }));
    expect(await screen.findByText('No moments found')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all sources' }));
    expect(await screen.findByText('3 moments')).toBeVisible();
    expect(sources.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters results by source without showing internal search mode labels', async () => {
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
    expect(await screen.findByText('3 moments')).toBeVisible();
    expect(screen.queryByText('Keyword')).not.toBeInTheDocument();

    const sources = within(screen.getByRole('group', { name: 'Search result source' }));
    await user.click(sources.getByRole('button', { name: 'Visual' }));
    expect(await screen.findByText('2 moments')).toBeVisible();
    expect(screen.queryByText('AI Reranked')).not.toBeInTheDocument();
    expect(sources.getByRole('button', { name: 'Visual' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('a bird flies past')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Play moment, a wave crashes/ })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/search\?q=wave&limit=20&source_kind=visual$/),
      expect.anything(),
    );

    await user.click(sources.getByRole('button', { name: 'All' }));
    expect(await screen.findByRole('button', { name: /Play moment, a wave crashes/ })).toBeVisible();
  });

  it('fetches an asset not in the timeline when opening a moment', async () => {
    const user = userEvent.setup();
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'bird');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.click(await screen.findByRole('button', { name: /Play moment, a bird flies past/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Other.mp4' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/media\/assets\/other-clip$/), expect.anything());
    const player = await within(dialog).findByLabelText('Other.mp4');
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(2);
  });

  it('navigates through search moments by button and arrow keys, seeking again on the same asset', async () => {
    const user = userEvent.setup();
    endpoints((route) => {
      if (route === '/search') return reply({ mode: 'keyword', results: [moments[0], moments[2], moments[1]] });
    });
    await start();
    await user.type(screen.getByRole('searchbox'), 'wave{Enter}');
    await user.click(await screen.findByRole('button', { name: /Play moment, a wave crashes/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const player = await within(dialog).findByLabelText('Coast.mp4');
    Object.defineProperty(player, 'readyState', { value: 1 });
    fireEvent.loadedMetadata(player);
    expect(player.currentTime).toBe(5);
    const previous = within(dialog).getByRole('button', { name: 'Previous item' });
    expect(previous).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Next item' }));
    expect(within(dialog).getByLabelText('Coast.mp4')).toBe(player);
    expect(player.currentTime).toBe(18);
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    const last = await screen.findByRole('dialog', { name: 'Other.mp4' });
    expect(within(last).getByRole('button', { name: 'Next item' })).toBeDisabled();
    fireEvent.keyDown(last, { key: 'ArrowLeft' });
    await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const restored = await within(dialog).findByLabelText('Coast.mp4');
    fireEvent.loadedMetadata(restored);
    expect(restored.currentTime).toBe(18);
  });

  it('focuses search on slash and clears and blurs on Escape', async () => {
    const user = userEvent.setup();
    await start();
    const search = screen.getByRole('searchbox');
    await user.keyboard('/');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
    await user.keyboard('/');
    expect(search).toHaveValue('/');
    await user.clear(search);
    await user.keyboard('wave{Enter}');
    await screen.findByRole('heading', { name: 'Results for “wave”' });
    await user.keyboard('{Escape}');
    expect(search).not.toHaveFocus();
    expect(search).toHaveValue('');
    expect(screen.getByRole('group', { name: 'Media type' })).toBeVisible();
  });

  it('clears search and returns to the normal timeline', async () => {
    const user = userEvent.setup();
    await start();

    await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'wave');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByRole('button', { name: /Play moment, a wave crashes/ });
    expect(screen.queryByRole('group', { name: 'Media type' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('Coast.mp4')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Play moment, a wave crashes/ })).not.toBeInTheDocument();
  });
});

describe('Media captions', () => {
  it('shows the active text track, remounts on language changes, and disables captions', async () => {
    const user = userEvent.setup();
    URL.createObjectURL.mockReturnValueOnce('blob:mock-captions').mockReturnValueOnce('blob:chinese-captions');
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const player = within(dialog).getByLabelText('Coast.mp4');
    const english = { label: 'English', language: 'en', mode: 'disabled' };
    const chinese = { label: 'Chinese (Traditional)', language: 'zh-Hant', mode: 'disabled' };
    const other = { label: 'Other', language: 'vi', mode: 'showing' };
    const textTracks = Object.assign(new EventTarget(), { 0: english, 1: chinese, 2: other, length: 3 });
    Object.defineProperty(player, 'textTracks', { value: textTracks });

    const toggle = within(dialog).getByRole('button', { name: 'Captions off' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(within(dialog).getByRole('button', { name: 'Captions on' })).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/assets\/clip\/captions\?format=vtt&language=en$/),
      expect.anything(),
    ));
    const track = player.querySelector('track');
    expect(track).toHaveAttribute('src', 'blob:mock-captions');
    expect(track).toHaveAttribute('kind', 'subtitles');
    expect(URL.createObjectURL.mock.calls[0][0].type).toBe('text/vtt;charset=utf-8');
    expect(english.mode).toBe('showing');
    expect(other.mode).toBe('disabled');

    expect(track).toHaveAttribute('label', 'English');
    const languages = within(dialog).getByRole('combobox', { name: 'Caption language' });
    expect(languages).toHaveValue('en');
    expect(within(languages).getAllByRole('option').map((option) => [option.value, option.textContent])).toEqual([
      ['en', 'English'], ['zh-Hant', 'Chinese (Traditional)'], ['vi', 'Vietnamese'],
    ]);
    await user.selectOptions(languages, 'zh-Hant');
    await waitFor(() => expect(player.querySelector('track')).toHaveAttribute('label', 'Chinese (Traditional)'));
    const replacement = player.querySelector('track');
    expect(replacement).not.toBe(track);
    expect(chinese.mode).toBe('showing');
    expect(english.mode).toBe('disabled');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/assets\/clip\/captions\?format=vtt&language=zh-Hant$/),
      expect.anything(),
    );

    for (const [target, event] of [[replacement, 'load'], [player, 'loadedmetadata'], [textTracks, 'addtrack']]) {
      chinese.mode = 'disabled';
      fireEvent(target, new Event(event));
      expect(chinese.mode).toBe('showing');
    }

    await user.click(within(dialog).getByRole('button', { name: 'Captions on' }));
    expect(chinese.mode).toBe('disabled');
    expect(player.querySelector('track')).toBeNull();
  });

  it('announces an empty VTT without mounting a track', async () => {
    const user = userEvent.setup();
    endpoints((route, query) => {
      if (route === '/assets/clip/captions') return reply({ language: query.get('language'), content: 'WEBVTT' });
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    await user.click(within(dialog).getByRole('button', { name: 'Captions off' }));

    expect(await within(dialog).findByText('No speech detected in this clip.')).toHaveAttribute('role', 'status');
    expect(within(dialog).getByLabelText('Coast.mp4').querySelector('track')).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('shows a calm message when translation is not configured', async () => {
    const user = userEvent.setup();
    endpoints((route, query) => {
      if (route === '/assets/clip/captions' && query.get('language') === 'vi') return reply({}, 503);
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });

    await user.click(within(dialog).getByRole('button', { name: 'Captions off' }));
    await waitFor(() => expect(within(dialog).getByLabelText('Coast.mp4').querySelector('track')).not.toBeNull());

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Caption language' }), 'vi');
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

    await user.click(screen.getByRole('link', { name: 'Edits' }));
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
    const english = { label: 'English', language: 'en', mode: 'disabled' };
    Object.defineProperty(player, 'textTracks', { value: [english] });

    await user.click(within(dialog).getByRole('button', { name: 'Captions off' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/edits\/edit-1\/captions\?format=vtt&language=en$/),
      expect.anything(),
    ));
    expect(player.querySelector('track')).toHaveAttribute('src', 'blob:mock-captions');
    expect(player.querySelector('track')).toHaveAttribute('label', 'English');
    expect(english.mode).toBe('showing');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Caption language' }), 'vi');
    await waitFor(() => expect(player.querySelector('track')).toHaveAttribute('label', 'Vietnamese'));

    await user.click(within(dialog).getByRole('button', { name: 'Download MP4' }));
    await waitFor(() => expect(downloaded).toEqual([{ href: `${storage}/edit-download.mp4`, name: 'render.mp4' }]));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/media\/edits\/edit-1\/url\?download=1$/), expect.anything());
  });

  it('does not offer a player for a non-ready edit', async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByRole('link', { name: 'Edits' }));
    await screen.findByText('Highlights');
    expect(screen.getAllByRole('button', { name: 'Play' })).toHaveLength(1);
    expect(screen.getByText('Untitled cut')).toBeVisible();
  });
});

describe('Media edit builder and external renders', () => {
  it('paginates videos, reorders clips, and queues the edit after a failed attempt', async () => {
    const user = userEvent.setup();
    const submitted = [];
    endpoints((route, params, options) => {
      if (route === '/assets' && params.get('media_type') === 'video' && params.get('limit') === '20') {
        return params.get('offset') === '20'
          ? reply({ assets: [otherVideo], next_offset: null })
          : reply({ assets: [video], next_offset: 20 });
      }
      if (route === '/edits' && options.method === 'POST') {
        const body = JSON.parse(options.body);
        submitted.push(body);
        if (submitted.length === 1) return reply({}, 503);
        return reply({
          id: 'new-edit', title: body.title, status: 'queued', instructions: body,
          created_at: '2026-11-24T12:00:00Z',
        }, 201);
      }
    });
    await start();
    await user.click(screen.getByRole('link', { name: 'Edits' }));
    await screen.findByText('Highlights');
    await user.click(screen.getByRole('button', { name: 'New edit' }));
    const builder = within(screen.getByRole('form', { name: 'New edit' }));
    await user.type(builder.getByRole('textbox', { name: 'Title' }), 'Two cuts');
    await user.click(await builder.findByRole('button', { name: 'Add clip from Coast.mp4' }));
    await user.click(builder.getByRole('button', { name: 'Load more videos' }));
    await user.click(await builder.findByRole('button', { name: 'Add clip from Other.mp4' }));
    await user.click(builder.getAllByRole('button', { name: 'Move up' })[1]);
    expect(builder.getByText('1. Other.mp4')).toBeVisible();
    const [end] = builder.getAllByRole('textbox', { name: 'End' });
    await user.clear(end);
    await user.type(end, '0:10');
    expect(builder.getByText('Total runtime 1:33')).toBeVisible();

    await user.click(builder.getByRole('button', { name: 'Queue edit' }));
    expect(await builder.findByRole('alert')).toHaveTextContent('Could not queue the edit.');
    expect(builder.getByRole('textbox', { name: 'Title' })).toHaveValue('Two cuts');
    expect(end).toHaveValue('0:10');
    await user.click(builder.getByRole('button', { name: 'Queue edit' }));

    expect(await screen.findByText('Two cuts')).toBeVisible();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Two cutsqueued');
    expect(screen.queryByRole('form', { name: 'New edit' })).toBeNull();
    expect(screen.getByText('Edit queued for rendering.')).toHaveAttribute('role', 'status');
    expect(submitted).toEqual(Array(2).fill({
      title: 'Two cuts', quality: 'proxy',
      clips: [
        { asset_id: 'other-clip', start_ms: 0, end_ms: 10000 },
        { asset_id: 'clip', start_ms: 0, end_ms: 83000 },
      ],
      captions: { enabled: true, burn_in: false, language: null, exclude_background: true },
    }));
  });

  it('polls active edits every four seconds and stops when the queue settles', async () => {
    let calls = 0;
    endpoints((route) => {
      if (route === '/edits') {
        calls += 1;
        return reply({ edits: [{ ...queuedEdit, title: 'Processing', status: calls === 1 ? 'queued' : 'ready' }] });
      }
    });
    await start();

    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(screen.getByRole('link', { name: 'Edits' })));
      expect(screen.getByText('queued')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(3999));
      expect(calls).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByText('ready')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(8000));
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows upload drafts and plays a clipless external render without captions', async () => {
    const user = userEvent.setup();
    const renderEdit = {
      ...edit, id: 'external', title: 'Imported render', duration_ms: 68000,
      instructions: { source: 'external', clips: [] },
    };
    const draft = { ...renderEdit, id: 'draft', title: 'Pending render', status: 'draft', duration_ms: null };
    endpoints((route) => {
      if (route === '/edits') return reply({ edits: [draft, renderEdit] });
      if (route === '/edits/external') return reply({ ...renderEdit, output_url: `${storage}/external.mp4` });
    });
    await start();
    await user.click(screen.getByRole('link', { name: 'Edits' }));
    expect(await screen.findByText('Awaiting upload')).toBeVisible();
    expect(screen.getByText('1:08')).toBeVisible();
    expect(screen.queryByText('0 clips')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Play' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Imported render' }));
    expect(await dialog.findByLabelText('Imported render')).toHaveAttribute('src', `${storage}/external.mp4`);
    expect(dialog.queryByRole('button', { name: /Captions/ })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/edits/external/captions'))).toBe(false);
  });
});
