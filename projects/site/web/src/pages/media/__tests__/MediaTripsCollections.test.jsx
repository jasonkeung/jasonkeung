import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LibraryTimeline from '../LibraryTimeline';
import MediaViewer from '../MediaViewer';

const clip = { id: 'clip', filename: 'Kyoto.jpg', media_type: 'image', captured_at: '2026-11-18T15:00:00Z' };
const secondClip = { ...clip, id: 'clip-2', filename: 'Train.jpg' };
const dates = { start_date: '2026-11-18', end_date: '2026-11-20', locations: ['Kyoto, Japan'], item_count: 3 };
const suggestion = { ...dates, key: 'v1:clip', revision: 'revision', name: 'Kyoto, Japan' };
const trip = { ...dates, id: 'saved', kind: 'trip', name: 'Summer trip' };
const collection = { id: 'favorites', kind: 'collection', name: 'Favorites', description: 'First cuts', item_count: 2 };

function reply(body, status = 200) {
  return { ok: status < 300, status, json: async () => body };
}

function mockServer() {
  let collections = [trip, collection];
  let suggestions = [suggestion];
  let members = [clip, secondClip];
  const calls = vi.fn(async (url, options) => {
    const route = new URL(url).pathname.replace('/api/media', '');
    const { method } = options;
    const body = options.body && JSON.parse(options.body);
    if (route === '/assets') return reply({ assets: [clip], next_offset: null });
    if (route === '/assets/clip' || route === '/assets/clip-2') return reply(route.endsWith('-2') ? secondClip : clip);
    if (/^\/assets\/clip(?:-2)?\/note$/.test(route)) return reply({ title: '', auto_summary: '', user_note: '' });
    if (route === '/days/notes') return reply({ notes: [] });
    if (route === '/trips/suggestions') return reply({ suggestions });
    if (route === '/trips/suggestions/save') {
      expect(body).toEqual({ key: suggestion.key, revision: suggestion.revision, name: suggestion.name });
      const saved = { ...suggestion, id: 'kyoto', kind: 'trip' };
      collections = [...collections, saved];
      suggestions = [];
      return reply(saved, 201);
    }
    if (route === '/collections' && method === 'POST') {
      const created = { ...body, id: 'new', kind: 'collection', item_count: body.asset_ids?.length ?? 0 };
      collections = [...collections, created];
      return reply(created, 201);
    }
    if (route === '/collections') return reply({ collections, next_offset: null });
    if (route.startsWith('/collections/favorites/items/')) {
      const assetId = route.split('/').at(-1);
      if (method === 'DELETE') members = members.filter(({ id }) => id !== assetId);
      return reply(null, 204);
    }
    const id = route.split('/').at(-1);
    const item = collections.find((row) => row.id === id);
    if (item && method === 'PATCH') {
      Object.assign(item, body);
      return reply(item);
    }
    if (item && method === 'DELETE') {
      collections = collections.filter((row) => row !== item);
      return reply(null, 204);
    }
    if (item) return reply({ ...item, assets: id === 'favorites' ? members : [], next_offset: null });
    return reply({}, 404);
  });
  vi.stubGlobal('fetch', calls);
  return calls;
}

beforeEach(() => {
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  const style = document.createElement('style');
  style.id = 'test-popovers';
  style.textContent = '[popover][data-open] { display: block; }';
  document.head.append(style);
});

afterEach(() => {
  cleanup();
  document.getElementById('test-popovers')?.remove();
  vi.unstubAllGlobals();
});

it('switches from the timeline, saves a trip, and manages a collection', async () => {
  mockServer();
  const user = userEvent.setup();
  render(<div id="media-app"><MemoryRouter><LibraryTimeline token="owner" devices={[]} /></MemoryRouter></div>);

  const trips = screen.getByRole('button', { name: 'Trips' });
  expect(trips).toBeEnabled();
  await user.click(trips);
  expect(trips).toHaveAttribute('aria-pressed', 'true');
  await screen.findByRole('heading', { name: 'Suggested trips' });
  expect(screen.getByRole('heading', { name: 'Saved trips' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Collections' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Save trip' }));
  expect(await screen.findByText('Trip saved.')).toBeVisible();
  expect(await screen.findByRole('button', { name: suggestion.name })).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'New collection' }));
  await user.type(screen.getByLabelText('Name', { exact: true }), 'Train rides');
  await user.click(screen.getByRole('button', { name: 'Create collection' }));
  await user.click(await screen.findByRole('button', { name: 'Train rides' }));
  expect(await screen.findByRole('heading', { name: 'Train rides' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Edit', exact: true }));
  await user.type(screen.getByLabelText('Description (optional)'), 'Window seats');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Window seats')).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'Delete', exact: true }));
  const confirm = await screen.findByRole('alertdialog');
  await user.click(within(confirm).getByRole('button', { name: 'Delete collection' }));
  expect(await screen.findByText('Collection deleted.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Train rides' })).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Favorites' }));
  await user.click(await screen.findByRole('button', { name: 'Kyoto.jpg' }));
  const viewer = await screen.findByRole('dialog');
  expect(viewer).toHaveAccessibleName('Kyoto.jpg');
  await user.click(within(viewer).getByRole('button', { name: 'Next item' }));
  expect(viewer).toHaveAccessibleName('Train.jpg');
  await user.click(within(viewer).getByRole('button', { name: 'Previous item' }));
  expect(viewer).toHaveAccessibleName('Kyoto.jpg');
  await user.click(within(viewer).getByRole('button', { name: 'Close viewer' }));
  await user.click(await screen.findByRole('button', { name: 'Remove Kyoto.jpg' }));
  expect(await screen.findByRole('button', { name: 'Train.jpg' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Kyoto.jpg' })).not.toBeInTheDocument();
});

it('adds and removes a clip, creates a collection, and restores picker focus', async () => {
  const calls = mockServer();
  const user = userEvent.setup();
  render(<div id="media-app"><MediaViewer token="owner" asset={clip} devices={[]} close={() => {}} /></div>);
  const picker = await screen.findByRole('button', { name: 'Add to collection' });
  await user.click(picker);
  expect(picker).toHaveAttribute('aria-expanded', 'true');
  await user.click(await screen.findByRole('button', { name: 'Add to Favorites' }));
  expect(await screen.findByText('Added to Favorites.')).toHaveAttribute('role', 'status');
  await user.click(screen.getByRole('button', { name: 'Remove from Favorites' }));
  expect(await screen.findByText('Removed from Favorites.')).toBeVisible();
  await user.type(screen.getByLabelText('New collection name'), 'Weekend');
  await user.click(screen.getByRole('button', { name: 'Create and add' }));
  expect(await screen.findByText('Created Weekend and added this clip.')).toBeVisible();
  const create = calls.mock.calls.find(([url, options]) => url.endsWith('/collections') && options.method === 'POST');
  expect(JSON.parse(create[1].body)).toEqual({ name: 'Weekend', asset_ids: ['clip'] });
  await user.click(screen.getByRole('button', { name: 'Done' }));
  expect(picker).toHaveFocus();
  expect(picker).toHaveAttribute('aria-expanded', 'false');
});
