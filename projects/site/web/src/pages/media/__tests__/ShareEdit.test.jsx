import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAgent } from '@jasonkeung/design-system/agent';
import EditsView from '../EditsView';
import ShareEdit from '../ShareEdit';

const edit = { id: 'cut', title: 'The Eighth Floor · 八樓', status: 'ready', created_at: '2026-12-11T09:00:00Z' };
const viewerUrl = 'https://drive.jasonkeung.com/?watch=cut';
const ownerOnly = { mode: 'private', emails: [], token: null };
const fetchMock = vi.fn();

function reply(value, status = 200) {
  return { ok: status === 200, status, json: async () => value };
}

function request() {
  const [url, options] = fetchMock.mock.lastCall;
  expect(url).toBe('http://127.0.0.1:8000/api/media/edits/cut/sharing');
  expect(options.headers.Authorization).toBe('Bearer owner');
  expect(options.method).toBe('PUT');
  return JSON.parse(options.body);
}

async function start(initial) {
  const user = userEvent.setup();
  fetchMock.mockResolvedValueOnce(reply(initial));
  render(<div id="media-app"><ShareEdit edit={edit} token="owner" /></div>);
  expect(fetchMock).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: /Share The Eighth Floor/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Share edit' });
  await within(dialog).findByRole('radiogroup', { name: 'Who can watch' });
  return user;
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  vi.stubEnv('VITE_API_URL', 'http://127.0.0.1:8000');
  const style = document.createElement('style');
  style.id = 'test-sharing';
  style.textContent = '[popover][data-open] { display: block; }';
  document.head.append(style);
});

afterEach(() => {
  cleanup();
  document.getElementById('test-sharing')?.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it('grants access before offering individual invitations and supports revocation', async () => {
  const user = await start(ownerOnly);
  expect(screen.getByRole('radio', { name: /^Private/ })).toBeChecked();
  const agent = createAgent();
  expect(agent.snapshot().filter((entry) => !entry.offPage).map((entry) => entry.label))
    .toEqual(expect.arrayContaining(['Who can watch', 'Google account email', 'Add']));
  const email = screen.getByRole('textbox', { name: 'Google account email' });
  await user.type(email, 'Dad+Family@Example.com{Enter}');
  expect(screen.getByText('dad+family@example.com')).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy viewer link' })).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);

  fetchMock.mockResolvedValueOnce(reply({ ...ownerOnly, emails: ['dad+family@example.com'] }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(request()).toEqual({ mode: 'private', emails: ['dad+family@example.com'] });
  const invite = await screen.findByRole('link', { name: 'Email invite to dad+family@example.com' });
  const draft = new URL(invite.href);
  expect(draft.protocol).toBe('mailto:');
  expect(decodeURIComponent(draft.pathname)).toBe('dad+family@example.com');
  expect(draft.searchParams.get('subject')).toContain(edit.title);
  expect(draft.searchParams.get('body')).toContain(viewerUrl);
  await user.click(screen.getByRole('button', { name: 'Copy viewer link' }));
  expect(await navigator.clipboard.readText()).toBe(viewerUrl);

  await user.click(screen.getByRole('button', { name: 'Remove dad+family@example.com' }));
  fetchMock.mockResolvedValueOnce(reply(ownerOnly));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(request()).toEqual({ mode: 'private', emails: [] });
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy viewer link' })).toBeNull();
});

it('copies a saved viewer key and resets it only after confirmation', async () => {
  const user = await start({ ...ownerOnly, emails: ['viewer@example.com'] });
  await user.click(screen.getByRole('radio', { name: /^Anyone with the link/ }));
  expect(screen.getByText(/Saving removes the private invite list/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Copy viewer link' })).toBeNull();
  fetchMock.mockResolvedValueOnce(reply({ mode: 'link', emails: [], token: 'first' }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(request()).toEqual({ mode: 'link', emails: [] });
  await user.click(await screen.findByRole('button', { name: 'Copy viewer link' }));
  expect(await navigator.clipboard.readText()).toBe(`${viewerUrl}#key=first`);
  await user.click(screen.getByRole('button', { name: 'Reset link' }));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: 'Copy viewer link' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Keep current link' }));
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Reset link' }));
  fetchMock.mockResolvedValueOnce(reply({ mode: 'link', emails: [], token: 'second' }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(request()).toEqual({ mode: 'link', emails: [], rotate: true });
  await user.click(await screen.findByRole('button', { name: 'Copy viewer link' }));
  expect(await navigator.clipboard.readText()).toBe(`${viewerUrl}#key=second`);
});

it('keeps unsaved public changes visible on failure and copies a public link after retry', async () => {
  const user = await start({ mode: 'link', emails: [], token: 'key' });
  await user.click(screen.getByRole('radio', { name: /^Public/ }));
  expect(screen.getByText(/Saving invalidates/)).toBeVisible();
  fetchMock.mockResolvedValueOnce(reply({}, 503));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(request()).toEqual({ mode: 'public', emails: [] });
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
  expect(screen.queryByRole('button', { name: 'Copy viewer link' })).toBeNull();
  fetchMock.mockResolvedValueOnce(reply({ mode: 'public', emails: [], token: null }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await user.click(await screen.findByRole('button', { name: 'Copy viewer link' }));
  expect(await navigator.clipboard.readText()).toBe(viewerUrl);
});

it('opens sharing only for ready edits and returns from a nested dialog to the player', async () => {
  const user = userEvent.setup();
  fetchMock.mockImplementation(async (url) => {
    if (url.endsWith('/edits')) return reply({ edits: [edit, { ...edit, id: 'failed', status: 'failed' }] });
    if (url.endsWith('/edits/cut')) return reply({ ...edit, output_url: 'https://example.test/output.mp4' });
    if (url.endsWith('/edits/cut/sharing')) return reply(ownerOnly);
    throw new Error('Unexpected request');
  });
  render(<MemoryRouter initialEntries={['/?tab=edits']}><div id="media-app"><EditsView token="owner" /></div></MemoryRouter>);
  expect(await screen.findAllByRole('button', { name: /Share The Eighth Floor/ })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Play' }));
  const player = await screen.findByRole('dialog', { name: edit.title });
  const trigger = within(player).getByRole('button', { name: /Share The Eighth Floor/ });
  await user.click(trigger);
  await screen.findByRole('radio', { name: /^Private/ });
  await user.click(screen.getByRole('radio', { name: /^Public/ }));
  fetchMock.mockResolvedValueOnce(reply({ mode: 'public', emails: [], token: null }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByRole('button', { name: 'Copy viewer link' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(player).toBeVisible();
  await user.keyboard('{Escape}');
  expect(await screen.findByText('Public')).toBeVisible();
});

it('retries a failed load and discards an unsaved change on cancel', async () => {
  const user = userEvent.setup();
  fetchMock.mockResolvedValueOnce(reply({}, 503)).mockResolvedValueOnce(reply(ownerOnly));
  render(<div id="media-app"><ShareEdit edit={edit} token="owner" /></div>);
  const trigger = screen.getByRole('button', { name: /Share The Eighth Floor/ });
  await user.click(trigger);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await user.click(await screen.findByRole('radio', { name: /^Public/ }));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls.every(([, options]) => options.method === 'GET')).toBe(true);
});

it('offers a selectable link when clipboard access is denied', async () => {
  const user = await start({ mode: 'link', emails: [], token: 'copy-fallback' });
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Denied'));
  await user.click(screen.getByRole('button', { name: 'Copy viewer link' }));
  expect(await screen.findByRole('textbox', { name: 'Viewer link' })).toHaveValue(`${viewerUrl}#key=copy-fallback`);
  await user.click(screen.getByRole('radio', { name: /^Private/ }));
  expect(screen.queryByRole('textbox', { name: 'Viewer link' })).toBeNull();
});
