import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LibraryTimeline from '../LibraryTimeline';
import MediaViewer from '../MediaViewer';
import PeopleView from '../PeopleView';

const fetchMock = vi.fn();
const storage = 'https://media.example.test';
const kai = { speaker_id: 'kai', name: 'Kai' };
const directory = [{ id: 'kai', name: 'Kai', asset_count: 2, visual_asset_count: 1, portrait_count: 1 }];
const photo = { id: 'photo', media_type: 'image', filename: 'Dinner.jpg', captured_at: '2026-11-18T15:00:00Z' };
const preview = { ...photo, derivatives: { thumbnail: { status: 'ready', url: `${storage}/dinner.jpg` } } };

function response(data, status = 200) {
  return { ok: status < 400, status, json: async () => data };
}

function endpoints(handle) {
  fetchMock.mockImplementation(async (url, options) => {
    const request = new URL(url);
    const path = request.pathname.replace('/api/media', '');
    const override = handle(path, options, request.searchParams);
    if (override) return override;
    if (path === '/speakers') return response({ speakers: directory });
    if (path === '/people/inbox') return response({ groups: [] });
    if (path === '/days/notes') return response({ notes: [] });
    if (path === '/assets') return response({ assets: [photo], next_offset: null });
    if (path === '/assets/photo') return response(preview);
    if (path === '/assets/photo/note') return response({ title: '', auto_summary: '', user_note: '' });
    if (path === '/collections') return response({ collections: [], next_offset: null });
    throw new Error(`Unexpected request ${path}`);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  const style = document.createElement('style');
  style.id = 'test-popovers';
  style.textContent = '[popover][data-open] { display: block; }';
  document.head.append(style);
  vi.stubEnv('VITE_API_URL', 'http://127.0.0.1:8000');
});

afterEach(() => {
  cleanup();
  document.getElementById('test-popovers')?.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uploads and removes a reference portrait and confirms or rejects visible suggestions', async () => {
  const user = userEvent.setup();
  const updates = [];
  let portraits = [{ id: 'old', status: 'ready', url: `${storage}/old.jpg` }];
  let suggestions = [
    { ...kai, asset_id: 'photo', frame_ms: 0, filename: 'Dinner.jpg', frame_url: `${storage}/frame.jpg` },
    { ...kai, asset_id: 'clip', frame_ms: 4500, filename: 'Toast.mp4' },
  ];
  endpoints((path, options) => {
    if (path === '/people/visual-inbox') return response({ suggestions, next_offset: null });
    if (path === '/speakers') return response({ speakers: [{ ...directory[0], portrait_count: portraits.length }] });
    if (path === '/speakers/kai/portraits' && options.method === 'POST') {
      expect(options.body).toBeInstanceOf(FormData);
      expect(options.body.get('file').name).toBe('kai.jpg');
      expect(options.headers['Content-Type']).toBeUndefined();
      const added = { id: 'new', status: 'pending' };
      portraits = [...portraits, added];
      return response(added, 201);
    }
    if (path === '/speakers/kai/portraits') return response({ portraits });
    if (path === '/speakers/kai/portraits/old' && options.method === 'DELETE') {
      portraits = portraits.filter(({ id }) => id !== 'old');
      return response(null, 204);
    }
    if (path.includes('/visible-people/') && options.method === 'PUT') {
      updates.push([path, JSON.parse(options.body).state]);
      suggestions = suggestions.filter((item) => !path.startsWith(`/assets/${item.asset_id}/`));
      return response({});
    }
  });
  render(<PeopleView token="owner" />);
  expect(await screen.findByText('Heard in 2 clips · Seen in 1 clip')).toBeVisible();
  expect(await screen.findByRole('img', { name: 'Reference portrait of Kai' })).toHaveAttribute('src', `${storage}/old.jpg`);
  const input = screen.getByLabelText('Add portrait for Kai');
  const picker = vi.spyOn(input, 'click');
  await user.click(screen.getByRole('button', { name: 'Add portrait' }));
  expect(picker).toHaveBeenCalledOnce();
  await user.upload(input, new File(['jpeg'], 'kai.jpg', { type: 'image/jpeg' }));
  expect(await screen.findByText('Processing…')).toBeVisible();
  await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
  await waitFor(() => expect(screen.queryByRole('img', { name: 'Reference portrait of Kai' })).toBeNull());

  const inbox = screen.getByRole('region', { name: 'Visible in frames' });
  expect(within(inbox).getByRole('img', { name: 'Frame from Dinner.jpg' })).toBeVisible();
  await user.click(within(inbox).getAllByRole('button', { name: 'Confirm' })[0]);
  await waitFor(() => expect(within(inbox).queryByText(/Dinner.jpg/)).toBeNull());
  await user.click(await within(inbox).findByRole('button', { name: 'Not them' }));
  expect(await within(inbox).findByText('No frames to review.')).toBeVisible();
  expect(updates).toEqual([
    ['/assets/photo/visible-people/0/kai', 'confirmed'],
    ['/assets/clip/visible-people/4500/kai', 'rejected'],
  ]);
});

it('shows the same person independently as visible and heard, and supports manual visual review', async () => {
  const user = userEvent.setup();
  let visible = [{ ...kai, frame_ms: 0, state: 'confirmed' }];
  const mutations = [];
  endpoints((path, options) => {
    if (path === '/assets/photo/people') return response({ visible, heard: [kai], suggestions: [] });
    if (path === '/assets/photo/visible-people/0/kai') {
      mutations.push(options.method);
      visible = options.method === 'DELETE' ? [] : [{ ...kai, frame_ms: 0, state: JSON.parse(options.body).state }];
      return response({}, options.method === 'DELETE' ? 204 : 200);
    }
  });
  render(<div id="media-app"><MediaViewer token="owner" asset={preview} devices={[]} close={() => {}} /></div>);
  const people = await screen.findByRole('region', { name: 'People in this clip' });
  expect(await within(people).findByRole('heading', { name: 'Visible in frame' })).toBeVisible();
  expect(within(people).getByRole('heading', { name: 'Heard speaking' })).toBeVisible();
  await waitFor(() => expect(within(people).getAllByText('Kai')).toHaveLength(2));
  await user.click(within(people).getByRole('button', { name: /Remove appearance of Kai/ }));
  expect(await within(people).findByText('No confirmed appearances.')).toBeVisible();
  expect(within(people).getByText('Kai')).toBeVisible();

  await user.click(within(people).getByRole('combobox', { name: 'Choose a person to tag' }));
  await user.click(await screen.findByRole('option', { name: 'Kai' }));
  await user.click(within(people).getByRole('button', { name: 'Tag as visible at 0:00' }));
  await waitFor(() => expect(within(people).getAllByText('Kai')).toHaveLength(2));
  expect(mutations).toEqual(['DELETE', 'PUT']);
});

it('loads the person filter on demand and keeps it across source changes', async () => {
  const user = userEvent.setup();
  const searches = [];
  endpoints((path, _options, params) => {
    if (path === '/search') {
      searches.push(Object.fromEntries(params));
      return response({ mode: 'keyword', results: [{
        id: 'moment', asset_id: photo.id, filename: photo.filename, start_ms: 0, end_ms: 1000,
        description: 'Dinner', source_kind: 'visual', visible_people: [kai], heard_people: [{ name: 'Jo' }],
      }] });
    }
  });
  render(<MemoryRouter><LibraryTimeline token="owner" devices={[]} /></MemoryRouter>);
  expect((await screen.findAllByText('Dinner.jpg')).length).toBeGreaterThan(0);
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/speakers'))).toBe(false);
  await user.click(screen.getByRole('combobox', { name: 'Person' }));
  await user.click(await screen.findByRole('option', { name: 'Kai' }));
  await user.click(screen.getByRole('combobox', { name: 'Presence' }));
  await user.click(await screen.findByRole('option', { name: 'Visible' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search library' }), 'dinner');
  await user.click(screen.getByRole('button', { name: 'Search', exact: true }));
  expect(await screen.findByText('Visible: Kai')).toBeVisible();
  expect(screen.getByText('Heard: Jo')).toBeVisible();
  expect(searches[0]).toMatchObject({ q: 'dinner', person_id: 'kai', presence: 'visible' });
  await user.click(within(screen.getByRole('group', { name: 'Search result source' })).getByRole('button', { name: 'Visual' }));
  await waitFor(() => expect(searches[1]).toMatchObject({ source_kind: 'visual', person_id: 'kai', presence: 'visible' }));
});
