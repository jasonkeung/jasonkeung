import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@jasonkeung/design-system/toast';
import Site from '@/App';
import MediaApp from '../App';
import { sharedEditUrl } from '../routes';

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
const backingUp = {
  connectionId: 'mount-1', name: 'DJI Pocket', state: 'backing-up', completedItems: 14, totalItems: 38,
  completedBytes: 12.4e9, totalBytes: 41.2e9, etaSeconds: 480, verifiedBytes: 12.4e9,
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

function catalogCalls() {
  return fetchMock.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/assets'));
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
    if (route === '/assets') return reply({
      assets: request.searchParams.has('media_type')
        ? [video, photo].filter((entry) => entry.media_type === request.searchParams.get('media_type'))
        : [video, photo, { id: 'audio', media_type: 'audio', filename: 'Memo.wav' }],
      next_offset: null,
    });
    if (route === '/assets/clip') return reply(video);
    if (route === '/assets/photo') return reply(photo);
    if (route === '/assets/photo/url') return reply({ url: `${storage}/original.jpg` });
    if (route === '/assets/clip/url') return reply({ url: `${storage}/original.mp4` });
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
  // jsdom hides popover elements but does not implement the browser's top layer.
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
  toast.dismiss();
  sessionStorage.clear();
  document.getElementById('test-popovers')?.remove();
  window.history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Media', () => {
  async function drive(path) {
    window.history.replaceState(null, '', path);
    const app = render(<Site hostname="drive.jasonkeung.com" />);
    await waitFor(() => expect(supabase.auth.onAuthStateChange).toHaveBeenCalled());
    return app;
  }

  const film = { id: 'film', title: 'The Eighth Floor', duration_ms: 60002 };
  const playable = { ...film, output_url: `${storage}/film.mp4`, expires_in: 300 };

  it('shows only public films and plays one without authentication or library requests', async () => {
    endpoints((route) => {
      if (route === '/shared/edits') return reply({ edits: [film] });
      if (route === '/shared/edits/film') return reply(playable);
    });
    await drive('/');
    session(null);
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'Browse public films' }));
    await user.click(await screen.findByRole('link', { name: /The Eighth Floor/ }));
    expect(await screen.findByLabelText(film.title)).toHaveAttribute('src', playable.output_url);
    expect(screen.getByText('1:00')).toBeVisible();
    expect(window.location.search).toBe('?watch=film');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, options] of fetchMock.mock.calls) expect(options.headers).not.toHaveProperty('Authorization');
  });

  it('keeps link keys out of request URLs and rechecks access if playback expires', async () => {
    const key = 'x'.repeat(43);
    const url = new URL(sharedEditUrl('film', key));
    expect(url.search).toBe('?watch=film');
    expect(url.hash).toBe(`#key=${key}`);
    let revoked = false;
    endpoints((route) => {
      if (route === '/shared/edits/film') return revoked ? reply({}, 401) : reply(playable);
    });
    await drive(url.search + url.hash);
    session(null);
    const video = await screen.findByLabelText(film.title);
    const [request, options] = fetchMock.mock.calls[0];
    expect(request).not.toContain(key);
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ token: key });
    revoked = true;
    fireEvent.error(video);
    await userEvent.click(screen.getByRole('button', { name: 'Reload film' }));
    expect(await screen.findByText('Access required')).toBeVisible();
    expect(screen.queryByText(film.title)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('restores only the invited film after OAuth without requesting library access', async () => {
    endpoints((route, params, options) => {
      if (route === '/shared/edits/film') {
        return options.headers.Authorization === 'Bearer invited' ? reply(playable) : reply({}, 401);
      }
    });
    const first = await drive('/?watch=film&video=clip');
    session(null);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
    expect(sessionStorage.getItem('media.returnSearch')).toBe('?watch=film');
    expect(auth.signInWithGoogle).toHaveBeenCalledWith(`${window.location.origin}/`);
    first.unmount();
    supabase.auth.onAuthStateChange.mockClear();
    await drive('/');
    session({ access_token: 'invited', user: { id: 'guest' } });
    expect(await screen.findByLabelText(film.title)).toHaveAttribute('src', playable.output_url);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Download MP4' })).toBeNull();
    session(null);
    expect(await screen.findByText('Access required')).toBeVisible();
    expect(screen.queryByLabelText(film.title)).toBeNull();
  });

  it('offers account switching on denied private invites and hides the title', async () => {
    endpoints((route) => route === '/shared/edits/film' ? reply({}, 403) : undefined);
    await drive('/?watch=film');
    session({ access_token: 'denied', user: { id: 'other', email: 'other@example.test' } });
    expect(await screen.findByText(/other@example\.test/)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(film.title)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(auth.signOut).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('restores a private video outside the first page after Google sign-in', async () => {
    const user = userEvent.setup();
    endpoints((route) => {
      if (route === '/assets') return reply({ assets: [], next_offset: null });
    });
    const signIn = await drive('/?video=clip&ignored=yes');
    session(null);
    await user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(auth.signInWithGoogle).toHaveBeenCalledWith(`${window.location.origin}/`);
    expect(fetchMock).not.toHaveBeenCalled();
    signIn.unmount();
    supabase.auth.onAuthStateChange.mockClear();
    await drive('/');
    session(owner);
    const dialog = await screen.findByRole('dialog', { name: video.filename });
    expect(window.location.pathname + window.location.search).toBe('/?video=clip');
    expect(sessionStorage.getItem('media.returnSearch')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe('https://drive.jasonkeung.com/?video=clip');
    await user.keyboard('{Escape}');
    expect(window.location.pathname + window.location.search).toBe('/');
  });

  it('replaces the viewer URL on next and supports browser Back and Forward', async () => {
    const user = userEvent.setup();
    await drive('/');
    session(owner);
    await user.click(await screen.findByRole('button', { name: /Coast.mp4/ }));
    expect(window.location.pathname + window.location.search).toBe('/?video=clip');
    await user.click(screen.getByRole('button', { name: 'Next item' }));
    expect(window.location.pathname + window.location.search).toBe('/?photo=photo');
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(window.location.pathname + window.location.search).toBe('/');
    window.history.forward();
    expect(await screen.findByRole('dialog', { name: photo.filename })).toBeVisible();
  });

  it('opens an unlisted edit directly and copies its page without the playback signature', async () => {
    const user = userEvent.setup();
    endpoints((route) => {
      if (route === '/edits') return reply({ edits: [] });
      if (route === '/edits/soup') return reply({
        id: 'soup', title: 'Broth Check', status: 'ready', output_url: `${storage}/cut.mp4?signature=private`,
      });
    });
    await drive('/?edit=soup');
    session(owner);
    const dialog = await screen.findByRole('dialog', { name: 'Broth Check' });
    expect(within(dialog).getByLabelText('Broth Check', { selector: 'video' })).toHaveAttribute('src', `${storage}/cut.mp4?signature=private`);
    await user.click(within(dialog).getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe('https://drive.jasonkeung.com/?edit=soup');
    await user.keyboard('{Escape}');
    expect(window.location.search).toBe('?tab=edits');
  });

  it('offers a way back when a linked video is missing', async () => {
    endpoints((route) => route === '/assets/gone' ? reply({}, 404) : undefined);
    await drive('/?video=gone');
    session(owner);
    expect(await screen.findByText('This item is unavailable.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    expect(window.location.pathname + window.location.search).toBe('/');
  });

  it('signs in at the exact Drive host root and uses the root-scoped manifest', async () => {
    window.history.replaceState(null, '', '/?not-a-redirect=yes');
    const user = userEvent.setup();
    render(<Site hostname="drive.jasonkeung.com" />);
    await waitFor(() => expect(supabase.auth.onAuthStateChange).toHaveBeenCalled());
    session(null);

    expect(screen.getByRole('heading', { name: 'Media' })).toBeInTheDocument();
    expect(document.head.querySelector('link[rel="manifest"]')).toHaveAttribute('href', '/assets/manifest-media-drive.json');
    await user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(auth.signInWithGoogle).toHaveBeenCalledWith(`${window.location.origin}/`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers sign-in on the Media route and keeps the return URL on that route', async () => {
    window.history.replaceState(null, '', '/media?not-a-redirect=yes');
    const user = userEvent.setup();
    render(<Site />);
    await waitFor(() => expect(supabase.auth.onAuthStateChange).toHaveBeenCalled());
    session(null);

    expect(screen.getByRole('heading', { name: 'Media' })).toBeInTheDocument();
    expect(document.title).toBe('Media');
    expect(document.head.querySelector('link[rel="manifest"]')).toHaveAttribute('href', '/assets/manifest-media.json');
    await user.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(auth.signInWithGoogle).toHaveBeenCalledWith(`${window.location.origin}/media`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the native sign-in result rather than opening OAuth in the WebView', async () => {
    const handoff = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' };
    const bridge = { signInWithGoogle: vi.fn().mockResolvedValue(handoff) };
    vi.stubGlobal('dummiMacBridge', bridge);
    render(<MemoryRouter><MediaApp /></MemoryRouter>);
    session(null);

    await userEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(bridge.signInWithGoogle).toHaveBeenCalledOnce();
    expect(supabase.auth.setSession).toHaveBeenCalledWith(handoff);
    expect(auth.signInWithGoogle).not.toHaveBeenCalled();
  });

  it('does not open the library or contact the Mac bridge for a rejected account', async () => {
    const bridge = { getStatus: vi.fn() };
    vi.stubGlobal('dummiMacBridge', bridge);
    endpoints((route) => route === '/devices' && reply({}, 403));
    render(<MemoryRouter><MediaApp /></MemoryRouter>);
    session(owner);

    expect(await screen.findByText(/This Google account does not have access/)).toHaveAttribute('role', 'alert');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(bridge.getStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('groups newest first, displays lazy thumbnails and location, and filters by type', async () => {
    const user = userEvent.setup();
    const { container } = render(<MemoryRouter><MediaApp /></MemoryRouter>);
    session(owner);
    await screen.findByText('Point Reyes');

    const dayRegions = screen.getAllByRole('region');
    expect(within(dayRegions[0]).getByRole('heading')).toHaveTextContent('November 22, 2026');
    expect(within(dayRegions[0]).getByText('1:23')).toBeVisible();
    expect(within(dayRegions[1]).getByText('Processing preview…')).toBeVisible();
    expect(container.querySelector('img')).toHaveAttribute('loading', 'lazy');
    expect(screen.queryByText('Memo.wav')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/media\/assets\?/), expect.objectContaining({
      credentials: 'omit', headers: { Authorization: 'Bearer synthetic-owner' },
    }));

    await user.click(screen.getByRole('button', { name: 'Photos' }));
    expect(await screen.findByText('Dunes.jpg')).toBeVisible();
    expect(screen.queryByText('Coast.mp4')).not.toBeInTheDocument();
    expect(fetchMock.mock.lastCall[0]).toContain('media_type=image');
  });

  it('loads the clip summary and saves a personal note from the viewer', async () => {
    const user = userEvent.setup();
    const clipNote = { title: 'The afternoon tide', auto_summary: 'Waves roll past the bluff.', user_note: 'Windy.' };
    endpoints((route, _query, options) => {
      if (route !== '/assets/clip/note') return;
      return reply(options.method === 'PATCH' ? { ...clipNote, ...JSON.parse(options.body) } : clipNote);
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const viewer = await screen.findByRole('dialog');
    expect(await within(viewer).findByText('The afternoon tide')).toBeVisible();
    expect(within(viewer).getByText('Waves roll past the bluff.')).toBeVisible();
    const editor = within(viewer).getByRole('textbox', { name: 'Your note' });
    expect(editor).toHaveValue('Windy.');
    await user.clear(editor);
    await user.type(editor, 'Film again at low tide.');
    await user.click(within(viewer).getByRole('button', { name: 'Save note' }));
    expect(await within(viewer).findByText('Note saved')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/assets\/clip\/note$/), expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ user_note: 'Film again at low tide.' }),
    }));
  });

  it('shows the day note under its heading and edits it inline', async () => {
    const user = userEvent.setup();
    const day = { day_date: '2026-11-22', auto_summary: 'Walked to the point.', user_note: 'Low tide trip.' };
    endpoints((route, _query, options) => {
      if (route === '/days/notes') return reply({ notes: [day] });
      if (route === '/days/2026-11-22/note') return reply({ ...day, ...JSON.parse(options.body) });
    });
    await start();
    const section = screen.getByRole('region', { name: /November 22, 2026/ });
    expect(await within(section).findByText('Walked to the point.')).toBeVisible();
    expect(within(section).getByText('Low tide trip.')).toBeVisible();
    await user.click(within(section).getByRole('button', { name: 'Edit note' }));
    const textbox = within(section).getByRole('textbox', { name: 'Day note' });
    expect(textbox).toHaveValue('Low tide trip.');
    const { createAgent } = await import('@jasonkeung/design-system/agent');
    const agent = createAgent();
    expect(agent.snapshot().filter((entry) => !entry.offPage).map((entry) => entry.label))
      .toEqual(expect.arrayContaining(['Edit note', 'Day note', 'Save note', 'Cancel']));
    const change = await waitFor(() => agent.act({
      steps: [{ ref: 'Day note', action: 'setValue', args: ['Back with Maya.'] }],
    }));
    expect(change.ok, change.error?.message).toBe(true);
    expect(textbox).toHaveValue('Back with Maya.');
    await user.click(within(section).getByRole('button', { name: 'Save note' }));
    expect(await within(section).findByText('Back with Maya.')).toBeVisible();
    expect(within(section).getByText('Note saved')).toBeVisible();
    expect(within(section).getByRole('button', { name: 'Edit note' })).toHaveFocus();
  });

  it('preloads one page at a time from a viewport sentinel and stops at the end', async () => {
    let finish;
    endpoints((route, query) => route === '/assets' && (query.get('offset') === '0'
      ? reply({ assets: [video], next_offset: 50 })
      : new Promise((resolve) => { finish = resolve; })));
    await start();
    await waitFor(() => expect(observers).toHaveLength(1));
    const [observer] = observers;
    expect(observer.options).toEqual({ rootMargin: '0px 0px 600px 0px' });
    expect(observer.target).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    act(() => observer.emit(false));
    expect(catalogCalls()).toHaveLength(1);
    act(() => { observer.emit(); observer.emit(); });
    expect(await screen.findByText('Loading more items…')).toHaveAttribute('role', 'status');
    expect(screen.getByText('Coast.mp4')).toBeVisible();
    expect(catalogCalls()).toHaveLength(2);
    expect(observer.disconnect).toHaveBeenCalledOnce();
    await act(async () => finish(reply({ assets: [video, photo], next_offset: null })));
    expect(await screen.findByText('Dunes.jpg')).toBeVisible();
    expect(screen.getAllByText('Coast.mp4')).toHaveLength(1);
    expect(screen.getByText('End of library')).toBeVisible();
    act(() => observer.emit());
    expect(catalogCalls()).toHaveLength(2);
    expect(observers).toHaveLength(1);
  });

  it('continues through a page without supported assets and stops on a non-advancing offset', async () => {
    endpoints((route, query) => route === '/assets' && (query.get('offset') === '0'
      ? reply({ assets: [{ id: 'audio', media_type: 'audio' }], next_offset: 50 })
      : reply({ assets: [photo], next_offset: 50 })));
    render(<MemoryRouter><MediaApp /></MemoryRouter>);
    session(owner);
    await waitFor(() => expect(observers).toHaveLength(1));
    expect(screen.queryByText('Your library is empty')).not.toBeInTheDocument();
    act(() => observers[0].emit());
    expect(await screen.findByText('Dunes.jpg')).toBeVisible();
    expect(screen.getByText('End of library')).toBeVisible();
    expect(observers).toHaveLength(1);
  });

  it('pauses on a failed filtered page and retries only that offset', async () => {
    let firstFailure = true;
    endpoints((route, query) => {
      if (route !== '/assets' || query.get('media_type') !== 'image') return;
      if (query.get('offset') === '0') return reply({ assets: [photo], next_offset: 50 });
      if (firstFailure) { firstFailure = false; return reply({}, 500); }
      return reply({ assets: [{ ...photo, id: 'ridge', filename: 'Ridge.jpg' }], next_offset: null });
    });
    await start();
    await userEvent.click(screen.getByRole('button', { name: 'Photos' }));
    await screen.findByText('Dunes.jpg');
    await waitFor(() => expect(observers).toHaveLength(1));
    const [observer] = observers;
    act(() => observer.emit());
    expect(await screen.findByText(/Could not load more items/)).toHaveAttribute('role', 'alert');
    act(() => observer.emit());
    expect(catalogCalls()).toHaveLength(3);
    expect(screen.getByText('Dunes.jpg')).toBeVisible();
    expect(screen.queryByText('End of library')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Ridge.jpg')).toBeVisible();
    expect(catalogCalls().slice(1).map(([url]) => new URL(url).search)).toEqual([
      '?limit=50&offset=0&media_type=image',
      '?limit=50&offset=50&media_type=image',
      '?limit=50&offset=50&media_type=image',
    ]);
  });

  it('aborts an outdated next page when changing filters and ignores its late response', async () => {
    let finish;
    let staleSignal;
    endpoints((route, query, options) => {
      if (route !== '/assets') return;
      if (query.get('media_type') === 'image') return reply({ assets: [], next_offset: null });
      if (query.get('offset') === '0') return reply({ assets: [video], next_offset: 50 });
      staleSignal = options.signal;
      return new Promise((resolve) => { finish = resolve; });
    });
    await start();
    await waitFor(() => expect(observers).toHaveLength(1));
    const [observer] = observers;
    act(() => observer.emit());
    await screen.findByText('Loading more items…');
    await userEvent.click(screen.getByRole('button', { name: 'Photos' }));
    expect(await screen.findByRole('heading', { name: 'No photos yet' })).toBeVisible();
    expect(staleSignal.aborted).toBe(true);
    await act(async () => finish(reply({ assets: [photo], next_offset: 100 })));
    act(() => observer.emit());
    expect(screen.queryByText('Dunes.jpg')).not.toBeInTheDocument();
    expect(catalogCalls()).toHaveLength(3);
  });

  it('renews an expired lazy thumbnail once without replacing the catalog page', async () => {
    const renewed = `${storage}/renewed-coast.jpg`;
    endpoints((route, query) => route === '/assets/clip/url' && query.get('kind') === 'thumbnail' && reply({ url: renewed }));
    await start();
    const tile = screen.getByRole('button', { name: /Coast.mp4/ });
    fireEvent.error(tile.querySelector('img'));
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', renewed));
    fireEvent.error(tile.querySelector('img'));
    expect(within(tile).getByText('Preview unavailable')).toBeVisible();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/assets/clip/url')).length).toBe(1);
    expect(screen.getByText('Dunes.jpg')).toBeVisible();
  });

  it('keeps the current player and seek position when the owner JWT refreshes', async () => {
    endpoints((route, _query, options) => route === '/assets/clip' && options.headers.Authorization === 'Bearer refreshed-owner' && reply({
      ...video,
      derivatives: { ...video.derivatives, proxy: { status: 'ready', url: `${storage}/resigned-proxy.mp4` } },
    }));
    await start();
    await userEvent.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const viewer = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    const player = await within(viewer).findByLabelText('Coast.mp4');
    player.currentTime = 23;
    await act(async () => {
      supabase.auth.onAuthStateChange.mock.lastCall[0]('TOKEN_REFRESHED', { ...owner, access_token: 'refreshed-owner' });
    });
    expect(within(viewer).getByLabelText('Coast.mp4')).toBe(player);
    expect(player.currentTime).toBe(23);
  });

  it('plays the proxy, downloads a freshly signed original, and navigates with the keyboard', async () => {
    const user = userEvent.setup();
    const downloaded = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloaded.push({ href: this.href, name: this.download }); });
    await start();
    const tile = screen.getByRole('button', { name: /Coast.mp4/ });
    await user.click(tile);

    const dialog = await screen.findByRole('dialog', { name: 'Coast.mp4' });
    expect(dialog.closest('.jk-design')).not.toBeNull();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Close viewer' })).toHaveFocus());
    const player = await within(dialog).findByLabelText('Coast.mp4');
    expect(player).toHaveAttribute('src', `${storage}/coast-proxy.mp4`);
    expect(player).toHaveAttribute('playsinline');
    expect(player).toHaveAttribute('controls');
    expect(within(dialog).getByText('3840 × 2160')).toBeVisible();
    expect(within(dialog).getByText('DJI Pocket')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Download original' }));
    await waitFor(() => expect(downloaded).toEqual([{ href: `${storage}/original.mp4`, name: 'Coast.mp4' }]));
    expect(fetchMock.mock.lastCall[0]).toContain('kind=original&download=1');

    fireEvent.keyDown(player, { key: 'ArrowRight' });
    expect(dialog).toHaveAccessibleName('Coast.mp4');
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(dialog).toHaveAccessibleName('Dunes.jpg');
    const original = await within(dialog).findByRole('button', { name: 'Open original' });
    expect(within(dialog).getByText('Processing preview…')).toBeVisible();
    await user.click(original);
    expect(await within(dialog).findByRole('img', { name: 'Dunes.jpg' })).toHaveAttribute('src', `${storage}/original.jpg`);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(tile).toHaveFocus();
  });

  it('shows progress and requires confirmation before clearing; readiness only follows native status', async () => {
    const user = userEvent.setup();
    let current = backingUp;
    const bridge = {
      getStatus: vi.fn(async () => current),
      clearVerified: vi.fn(async () => { current = { ...current, verifiedBytes: 0 }; }),
      prepareToUnplug: vi.fn(async () => { current = { ...current, state: 'ready' }; }),
    };
    vi.stubGlobal('dummiMacBridge', bridge);
    await start();
    const banner = screen.getByRole('region', { name: 'Connected camera' });
    expect(within(banner).getByText('Backing up DJI Pocket')).toBeVisible();
    expect(within(banner).getByText('14 of 38 items · 12.4 GB of 41.2 GB · ~8 min left')).toBeVisible();
    const free = within(banner).getByRole('button', { name: 'Free up 12.4 GB on camera' });
    await user.click(free);
    expect(bridge.clearVerified).not.toHaveBeenCalled();
    const confirmation = await screen.findByRole('alertdialog', { name: /Free up space on/ });
    await waitFor(() => expect(within(confirmation).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await user.keyboard('{Escape}');
    expect(confirmation).not.toBeInTheDocument();
    expect(bridge.clearVerified).not.toHaveBeenCalled();
    await user.click(free);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Free up space' }));
    expect(bridge.clearVerified).toHaveBeenCalledExactlyOnceWith('mount-1');
    await waitFor(() => expect(free).not.toBeInTheDocument());
    await user.click(within(banner).getByRole('button', { name: 'Prepare to unplug' }));
    expect(await within(banner).findByText('DJI Pocket is ready to unplug')).toBeVisible();
    expect(bridge.prepareToUnplug).toHaveBeenCalledExactlyOnceWith('mount-1');
    expect(within(banner).queryByRole('button')).not.toBeInTheDocument();
  });

  it('persists the per-camera switch and shows a newly issued token only once', async () => {
    const user = userEvent.setup();
    const token = { id: 'mac-token', name: 'My Mac', scopes: ['ingest:write'] };
    let issued = false;
    endpoints((route, _query, request) => {
      if (route === '/devices/pocket' && request.method === 'PATCH') return reply({ ...device, ...JSON.parse(request.body) });
      if (route === '/tokens' && request.method === 'POST') {
        expect(JSON.parse(request.body)).toEqual({ name: 'My Mac', scopes: ['ingest:write'] });
        issued = true;
        return reply({ ...token, token: 'dm_synthetic_example' }, 201);
      }
      if (route === '/tokens') return reply({ tokens: issued ? [token] : [] });
      if (route === '/tokens/mac-token' && request.method === 'DELETE') return reply(null, 204);
    });
    await start();
    await user.click(screen.getByRole('link', { name: 'Settings' }));
    const toggle = screen.getByRole('switch', { name: /Automatically free space/ });
    expect(toggle).not.toBeChecked();
    await user.click(screen.getByText(/Automatically free space/));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/devices\/pocket$/), expect.objectContaining({
      method: 'PATCH', body: '{"auto_clear_verified":true}',
    }));

    await user.type(await screen.findByRole('textbox', { name: 'Connection name' }), 'My Mac');
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    const disclosure = await screen.findByRole('dialog', { name: 'Your new connection token' });
    expect(within(disclosure).getByRole('textbox', { name: 'New token' })).toHaveValue('dm_synthetic_example');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByDisplayValue('dm_synthetic_example')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke My Mac' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke token' }));
    expect(await screen.findByText('No connections yet.')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Connection name' })).toHaveFocus());
  });

  it('keeps token revocation open while busy and shows failures inside the confirmation', async () => {
    const user = userEvent.setup();
    const token = { id: 'mac-token', name: 'My Mac', scopes: ['ingest:write'] };
    let finishRevoke;
    endpoints((route, _query, request) => {
      if (route === '/tokens') return reply({ tokens: [token] });
      if (route === '/tokens/mac-token' && request.method === 'DELETE') {
        return new Promise((resolve) => { finishRevoke = resolve; });
      }
    });

    await start();
    await user.click(screen.getByRole('link', { name: 'Settings' }));
    const trigger = await screen.findByRole('button', { name: 'Revoke My Mac' });
    await user.click(trigger);
    const dialog = await screen.findByRole('alertdialog', { name: 'Revoke My Mac?' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toHaveFocus());
    await user.click(within(dialog).getByRole('button', { name: 'Revoke token' }));
    expect(cancel).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(dialog).toBeVisible();

    finishRevoke(reply({}, 500));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not revoke the token. Try again.');
    expect(cancel).toBeEnabled();
    await user.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
