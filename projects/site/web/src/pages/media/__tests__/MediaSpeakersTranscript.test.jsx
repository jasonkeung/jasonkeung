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

const speakers = [
  { id: 'sp-mom', name: 'Mom', is_recurring: true, created_at: '2026-11-22T12:00:00Z' },
];
const utterances = [
  { id: 'u1', start_ms: 0, end_ms: 2000, text: 'first words', diarization_label: 'SPEAKER_00', speaker_id: null, is_background: false, speaker: 'SPEAKER_00' },
  { id: 'u2', start_ms: 5000, end_ms: 7000, text: 'second sentence', diarization_label: 'SPEAKER_00', speaker_id: null, is_background: false, speaker: 'SPEAKER_00' },
];

function voiceCluster(lines = utterances) {
  const ids = [...new Set(lines.map((line) => line.speaker_id).filter(Boolean))];
  return {
    diarization_label: 'SPEAKER_00', display_label: 'Voice 1', utterance_count: lines.length,
    speaker_id: ids.length === 1 ? ids[0] : null, mixed: ids.length > 1,
    previews: lines.slice(0, 2).map((line) => ({
      ...line, utterance_id: line.id, text: `${line.text} (preview)`,
    })),
  };
}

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
    if (route === '/assets') return reply({ assets: [video], next_offset: null });
    if (route === '/assets/clip') return reply(video);
    if (route === '/assets/clip/url') return reply({ url: `${storage}/original.mp4` });
    if (route === '/assets/clip/captions') return reply({ asset_id: 'clip', language: request.searchParams.get('language'), format: 'vtt', content: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello' });
    if (route === '/assets/clip/transcript') return reply({ asset_id: 'clip', utterances });
    if (route === '/assets/clip/speaker-clusters') return reply({ clusters: [voiceCluster()] });
    if (route === '/speakers') return reply({ speakers });
    if (route === '/people/inbox') return reply({ groups: [] });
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

  it('labels a voice, previews its clips, and refreshes the transcript', async () => {
    const user = userEvent.setup();
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    let lines = [{ ...utterances[0], speaker_id: 'sp-mom', speaker: 'Mom' }, utterances[1]];
    endpoints((route, _query, options) => {
      if (route === '/assets/clip/transcript') return reply({ utterances: lines });
      if (route === '/assets/clip/speaker-clusters') {
        if (options.method === 'PATCH') {
          const body = JSON.parse(options.body);
          lines = lines.map((line) => ({ ...line, speaker_id: body.speaker_id, speaker: 'Mom' }));
          return reply({ updated_count: 2, protected_count: 0 });
        }
        return reply({ clusters: [voiceCluster(lines)] });
      }
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Coast.mp4' }));
    const player = dialog.getByLabelText('Coast.mp4');
    await user.click(dialog.getByText('Transcript'));
    expect(await dialog.findByRole('heading', { name: 'Voices in this video' })).toBeVisible();
    expect(dialog.getByText('Voice 1 · 2 lines')).toBeVisible();
    expect(dialog.queryByRole('combobox', { name: 'Person speaking at 0:00' })).toBeNull();

    vi.useFakeTimers();
    try {
      fireEvent.click(dialog.getByRole('button', { name: 'Play Voice 1 preview' }));
      act(() => vi.advanceTimersByTime(2299));
      expect(pause).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(pause).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    await user.click(dialog.getByRole('button', { name: 'Play Voice 1 preview' }));
    expect(player.currentTime).toBe(0);
    expect(play).toHaveBeenCalledTimes(2);
    await user.click(dialog.getByRole('button', { name: 'Next clip for Voice 1' }));
    expect(player.currentTime).toBe(5);
    expect(play).toHaveBeenCalledTimes(3);
    expect(pause).toHaveBeenCalledTimes(2);
    expect(dialog.getByText('“second sentence (preview)”')).toBeVisible();

    const person = dialog.getByRole('combobox', { name: 'Person for Voice 1' });
    expect(person).toHaveTextContent('Some lines unassigned');
    await user.click(person);
    await user.click(await screen.findByRole('option', { name: 'Mom' }));
    await waitFor(() => expect(dialog.getAllByText('Mom')).toHaveLength(3));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/assets\/clip\/speaker-clusters$/),
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ diarization_label: 'SPEAKER_00', speaker_id: 'sp-mom' }) }),
    );

    await user.click(dialog.getByText('Transcript'));
    await waitFor(() => expect(dialog.queryByRole('heading', { name: 'Voices in this video' })).toBeNull());
    expect(pause).toHaveBeenCalledTimes(3);
  });

  it('tucks away the line editor and can add a new person from it', async () => {
    const user = userEvent.setup();
    const created = { id: 'sp-dad', name: 'Dad' };
    let people = speakers;
    let lines = utterances;
    endpoints((route, _query, options) => {
      if (route === '/speakers' && options.method === 'POST') {
        people = [...people, created];
        return reply(created, 201);
      }
      if (route === '/speakers') return reply({ speakers: people });
      if (route === '/assets/clip/transcript') return reply({ utterances: lines });
      if (route === '/assets/clip/speaker-clusters') return reply({ clusters: [voiceCluster(lines)] });
      if (route === '/utterances/u1' && options.method === 'PATCH') {
        lines = [{ ...lines[0], ...JSON.parse(options.body), speaker: 'Dad' }, lines[1]];
        return reply(lines[0]);
      }
    });
    await start();
    await user.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Coast.mp4' }));
    await user.click(dialog.getByText('Transcript'));
    await dialog.findByText('first words');

    const edit = dialog.getByRole('button', { name: 'Edit speaker at 0:00' });
    expect(edit).toHaveAttribute('aria-expanded', 'false');
    await user.click(edit);
    await user.click(dialog.getByRole('combobox', { name: 'Person speaking at 0:00' }));
    await user.click(await screen.findByRole('option', { name: '+ New person' }));
    await user.type(dialog.getByLabelText('New person name'), 'Dad');
    await user.click(dialog.getByRole('button', { name: 'Add and assign' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/speakers$/),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Dad' }) }),
    ));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/media\/utterances\/u1$/),
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ speaker_id: 'sp-dad' }) }),
    ));
    expect(dialog.getByRole('combobox', { name: 'Person speaking at 0:00' })).toHaveTextContent('Dad');
    await user.click(edit);
    expect(dialog.queryByRole('combobox', { name: 'Person speaking at 0:00' })).toBeNull();
  });

  it('toggles an utterance between background and main voice', async () => {
    const user = userEvent.setup();
    let lines = utterances;
    endpoints((route, _query, options) => {
      if (route === '/assets/clip/transcript') return reply({ utterances: lines });
      if (route === '/utterances/u1' && options.method === 'PATCH') {
        lines = [{ ...lines[0], ...JSON.parse(options.body) }, lines[1]];
        return reply(lines[0]);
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

  it('opens People and creates, edits, and deletes a profile', async () => {
    const user = userEvent.setup();
    let created;
    endpoints((route, _query, options) => {
      if (route === '/speakers' && options.method === 'POST') {
        created = { id: 'ada', asset_count: 2, ...JSON.parse(options.body) };
        return reply(created, 201);
      }
      if (route === '/speakers/ada' && options.method === 'PATCH') {
        return reply({ ...created, ...JSON.parse(options.body) });
      }
      if (route === '/speakers/ada' && options.method === 'DELETE') return reply(null, 204);
    });
    await start();
    await user.click(screen.getByRole('link', { name: 'People' }));
    expect(await screen.findByRole('heading', { name: 'People' })).toBeVisible();
    const add = within(await screen.findByRole('form', { name: 'Add a person' }));
    expect(add.getByRole('button', { name: 'Add person' })).toBeDisabled();
    const fields = { Name: 'Ada', Aliases: 'A, Dee', Relationship: 'Friend', Notes: 'Usually behind the camera' };
    const { createAgent } = await import('@jasonkeung/design-system/agent');
    const agent = createAgent();
    const labels = agent.snapshot().filter((entry) => !entry.offPage).map((entry) => entry.label);
    expect(labels).toEqual(expect.arrayContaining([...Object.keys(fields), 'Add person']));
    const result = await waitFor(() => agent.act({
      steps: Object.entries(fields).map(([ref, value]) => ({ ref, action: 'setValue', args: [value] })),
    }));
    expect(result.ok, result.error?.message).toBe(true);
    for (const [label, value] of Object.entries(fields)) {
      expect(add.getByLabelText(label)).toHaveValue(value);
    }
    await user.click(add.getByRole('button', { name: 'Add person' }));
    expect(await screen.findByRole('heading', { name: 'Ada' })).toBeVisible();
    expect(screen.getByText('Heard in 2 clips · Seen in 0 clips')).toBeVisible();
    expect(screen.getByText('Friend')).toBeVisible();
    expect(screen.getByText('Usually behind the camera')).toBeVisible();
    expect(within(screen.getByRole('list', { name: 'Aliases' })).getByText('Dee')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Edit Ada' }));
    const edit = within(screen.getByRole('form', { name: 'Edit Ada' }));
    await user.clear(edit.getByLabelText('Name'));
    await user.type(edit.getByLabelText('Name'), 'Adeline');
    await user.click(edit.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('heading', { name: 'Adeline' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Delete Adeline' }));
    let confirm = within(await screen.findByRole('alertdialog', { name: 'Delete Adeline?' }));
    await user.click(confirm.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Adeline' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Delete Adeline' }));
    confirm = within(await screen.findByRole('alertdialog', { name: 'Delete Adeline?' }));
    await user.click(confirm.getByRole('button', { name: 'Delete person' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Adeline' })).toBeNull());
  });
});

describe('People Inbox', () => {
  const group = {
    group_id: 'pair', sample_ids: ['sample-a', 'sample-b'], asset_count: 2, utterance_count: 2,
    suggested_speaker: { id: 'sp-mom', name: 'Mom', confidence: 0.81 },
    previews: [{
      sample_id: 'sample-a', filename: 'Coast.mp4', proxy_url: video.derivatives.proxy.url,
      start_ms: 5000, end_ms: 11000, text: 'this part sounds like Mom',
    }],
  };

  async function openInbox() {
    await start();
    await userEvent.click(screen.getByRole('link', { name: 'People' }));
    return within(await screen.findByRole('region', { name: 'Recurring voices' }));
  }

  it('previews a bounded clip, assigns the suggestion, and undoes the assignment', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    let groups = [group];
    endpoints((route, _query, options) => {
      if (route === '/people/inbox') return reply({ groups });
      if (route === '/people/inbox/resolve') {
        expect(JSON.parse(options.body)).toEqual({
          action: 'assign', sample_ids: group.sample_ids, preview_sample_ids: ['sample-a'], speaker_id: 'sp-mom',
        });
        groups = [];
        return reply({ operation_id: 'operation', speaker: speakers[0], updated_assets: 2 });
      }
      if (route === '/people/inbox/undo/operation') {
        expect(options.method).toBe('POST');
        groups = [group];
        return reply({ reverted_assets: 2, reverted_utterances: 2 });
      }
    });
    const inbox = await openInbox();
    expect(inbox.getByRole('heading', { name: 'Same voice in 2 videos' })).toBeVisible();
    expect(inbox.getByText('“this part sounds like Mom”')).toBeVisible();
    await userEvent.click(inbox.getByRole('button', { name: 'Play preview from Coast.mp4' }));
    expect(play.mock.contexts[0].src).toBe(`${video.derivatives.proxy.url}#t=5,9`);
    await userEvent.click(inbox.getByRole('button', { name: 'Assign to Mom' }));
    expect(await inbox.findByText('Assigned to Mom across 2 videos.')).toBeVisible();
    expect(inbox.queryByRole('heading', { name: 'Same voice in 2 videos' })).toBeNull();
    await userEvent.click(inbox.getByRole('button', { name: 'Undo' }));
    expect(await inbox.findByText('Assignment undone.')).toBeVisible();
    expect(await inbox.findByRole('heading', { name: 'Same voice in 2 videos' })).toBeVisible();
  });

  it.each([['Ignore', 'ignore'], ['Different people', 'split']])('sends %s for the selected group', async (label, action) => {
    let groups = [group];
    endpoints((route, _query, options) => {
      if (route === '/people/inbox') return reply({ groups });
      if (route === '/people/inbox/resolve') {
        expect(JSON.parse(options.body)).toMatchObject({ action, sample_ids: group.sample_ids });
        groups = [];
        return reply({});
      }
    });
    const inbox = await openInbox();
    await userEvent.click(inbox.getByRole('button', { name: label }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Same voice in 2 videos' })).toBeNull());
  });

  it('offers one-click confirmation in the transcript panel', async () => {
    let lines = utterances;
    endpoints((route, _query, options) => {
      if (route === '/assets/clip/transcript') return reply({ utterances: lines });
      if (route === '/assets/clip/speaker-clusters') {
        if (options.method === 'PATCH') {
          expect(JSON.parse(options.body)).toEqual({ diarization_label: 'SPEAKER_00', speaker_id: 'sp-mom' });
          lines = lines.map((line) => ({ ...line, speaker_id: 'sp-mom', speaker: 'Mom' }));
          return reply({ updated_count: 2 });
        }
        return reply({ clusters: [{ ...voiceCluster(lines), suggested_speaker: group.suggested_speaker }] });
      }
    });
    await start();
    await userEvent.click(screen.getByRole('button', { name: /Coast.mp4/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Coast.mp4' }));
    await userEvent.click(dialog.getByText('Transcript'));
    await userEvent.click(await dialog.findByRole('button', { name: 'Confirm Mom' }));
    await waitFor(() => expect(dialog.getByRole('combobox', { name: 'Person for Voice 1' })).toHaveTextContent('Mom'));
    expect(dialog.queryByRole('button', { name: 'Confirm Mom' })).toBeNull();
  });
});
