// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import type { UiBlock } from '../shared/domain.js';
import { App } from './App.js';

const getAnimations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
let reactMessages: unknown[][];

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] });
  vi.stubGlobal('CSS', { ...globalThis.CSS, supports: () => false });
  reactMessages = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => reactMessages.push(args));
  vi.spyOn(console, 'warn').mockImplementation((...args) => reactMessages.push(args));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  if (getAnimations) Object.defineProperty(Element.prototype, 'getAnimations', getAnimations);
  else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  vi.restoreAllMocks();
  expect(reactMessages).toEqual([]);
});

it('switches themes and restores the saved selection over the system preference', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(prefers-color-scheme: dark)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('fetch', vi.fn(async (path: string) => Response.json(
    path === '/api/auth/config' ? { mode: 'token' }
      : path === '/api/channels' ? [{ id: 'inbox', name: 'Inbox', slug: 'inbox' }] : [],
  )));
  const { unmount } = render(<StrictMode><meta name="theme-color" content="#F9F4EC" /><App /></StrictMode>);
  await screen.findByRole('textbox', { name: 'Start a new thread…' });
  const group = within(screen.getByRole('radiogroup', { name: 'Theme' }));
  const meta = document.querySelector('meta[name="theme-color"]');

  expect(group.getByRole('radio', { name: 'Dark' })).toBeChecked();
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  expect(meta).toHaveAttribute('content', '#02020A');

  for (const [label, theme, color] of [
    ['Light', 'light', '#F9F4EC'],
    ['Dark', 'dark', '#02020A'],
    ['Jaycee', 'jaycee', '#FCEEF6'],
  ]) {
    const option = group.getByRole('radio', { name: label });
    fireEvent.click(option);
    expect(option).toBeChecked();
    expect(document.documentElement).toHaveAttribute('data-theme', theme);
    expect(localStorage.getItem('personal-agent-theme')).toBe(theme);
    expect(meta).toHaveAttribute('content', color);
  }

  unmount();
  render(<><meta name="theme-color" content="#02020A" /><App /></>);
  await screen.findByRole('textbox', { name: 'Start a new thread…' });
  expect(screen.getByRole('radio', { name: 'Jaycee' })).toBeChecked();
  expect(document.documentElement).toHaveAttribute('data-theme', 'jaycee');
  expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#FCEEF6');
});

it('creates and edits an agent through workspace navigation', async () => {
  const agents = [
    { id: 'main-personal-agent', name: 'Main', enabled: true, harness: 'codex', adapter: 'fake', config: {}, description: '' },
  ];
  let finishCreation!: (response: Response) => void;
  const creation = new Promise<Response>(resolve => { finishCreation = resolve; });
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (path === '/api/channels') return Response.json([{ id: 'inbox', slug: 'inbox', name: 'Inbox' }]);
    if (path === '/api/agents' && options?.method === 'POST') return creation;
    if (path === '/api/agents/scout' && options?.method === 'PATCH') {
      Object.assign(agents[1], JSON.parse(String(options.body)));
      return Response.json(agents[1]);
    }
    if (path === '/api/agents') return Response.json(agents);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<StrictMode><App /></StrictMode>);
  await screen.findByRole('textbox', { name: 'Start a new thread…' });
  expect(screen.getByRole('heading', { name: 'Agents' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
  const form = within(screen.getByRole('form', { name: 'New agent' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Agent name' }), { target: { value: 'Scout' } });
  fireEvent.click(form.getByRole('button', { name: 'Create agent' }));
  expect(form.getByRole('button', { name: 'Creating agent…' })).toBeDisabled();
  const [create] = fetcher.mock.calls.filter(([path, options]) => path === '/api/agents' && options?.method === 'POST');
  expect(JSON.parse(String(create[1]?.body))).toEqual({ name: 'Scout', harness: 'codex' });

  agents.push({ ...agents[0], id: 'scout', name: 'Scout' });
  await act(async () => finishCreation(Response.json(agents[1], { status: 201 })));
  expect(await screen.findByRole('button', { name: 'Edit Scout' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Scout' }));
  const editor = within(screen.getByRole('form', { name: 'Edit agent' }));
  fireEvent.change(editor.getByRole('textbox', { name: 'Agent name' }), { target: { value: 'Research Scout' } });
  fireEvent.click(editor.getByRole('button', { name: 'Save agent' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Research Scout' }));
  const disableForm = within(screen.getByRole('form', { name: 'Edit agent' }));
  fireEvent.click(disableForm.getByRole('checkbox', { name: 'Enabled' }));
  fireEvent.click(disableForm.getByRole('button', { name: 'Save agent' }));
  await screen.findByText(/codex · Disabled/);
});

it('signs in using the hash, persists across remounts, and signs out', async () => {
  const secret = 'phone+token/with=encoding';
  const channel = { id: 'inbox', name: 'Inbox', slug: 'inbox' };
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (new Headers(options?.headers).get('authorization') !== `Bearer ${secret}`) return Response.json({}, { status: 401 });
    return Response.json(path === '/api/channels' ? [channel] : []);
  });
  vi.stubGlobal('fetch', fetcher);
  history.replaceState(null, '', `/?source=pwa#token=${encodeURIComponent(secret)}`);

  const first = render(<StrictMode><App /></StrictMode>);
  expect(window.location.hash).toBe('');
  expect(window.location.search).toBe('?source=pwa');
  expect(localStorage.getItem('personal-agent-token')).toBe(secret);
  await screen.findByRole('heading', { name: 'Inbox', level: 1 });
  const workspaceCalls = fetcher.mock.calls.filter(([path]) => path !== '/api/auth/config');
  expect(workspaceCalls.every(([, options]) => new Headers(options?.headers).has('Authorization'))).toBe(true);
  first.unmount();

  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('heading', { name: 'Unlock your workspace' })).toBeVisible();
  expect(localStorage.getItem('personal-agent-token')).toBeNull();

  fireEvent.change(screen.getByLabelText('Workspace token'), { target: { value: secret } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await screen.findByRole('button', { name: 'Sign out' });
  expect(localStorage.getItem('personal-agent-token')).toBe(secret);
});

function mockBoard(initialNotifications: { id: string; title: string; body: string; channelId: string; threadId: string;
  createdAt: string; readAt?: string }[] = [], widgets: UiBlock[] = [], milestone4 = false) {
  const timestamp = new Date().toISOString();
  const channel = { id: 'inbox', slug: 'inbox', name: 'Inbox' };
  const agents = [
    { id: 'main-personal-agent', name: 'Main', handle: 'main', enabled: true, harness: 'codex', actorKind: 'internal_agent', ownerUserId: 'local' },
    { id: 'offline', name: 'Offline', handle: 'offline', enabled: false, harness: 'claude' },
  ];
  const messages = [
    { id: 'root', authorType: 'user', actorType: 'human', actorId: 'local', ownerUserId: 'local', authorName: 'You', content: 'Compare the sources', uiBlocks: widgets, createdAt: timestamp, kind: 'message',
      dispatchedAgents: [{ agentId: agents[0].id, handle: 'main', runId: 'original', status: 'received' }] },
  ];
  const run = { id: 'original', targetId: agents[0].id, status: 'running', input: messages[0].content };
  const whiteboard = { id: 'board', title: 'Planning', kind: 'whiteboard', version: 1, state: { items: [] } };
  const previews = [{ id: 'preview', title: 'Prototype', kind: 'microrepo', version: 1,
    state: { url: 'https://preview.example.test/', branch: 'main' } }];
  let notifications = initialNotifications;
  let resolved = false;
  let threadExists = false;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/events') {
      const connection = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          options?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
        },
      });
      return new Response(connection, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    }
    if (path === '/api/notifications') return Response.json(notifications);
    if (path.startsWith('/api/notifications/') && options?.method === 'POST') {
      const id = path.split('/')[3];
      notifications = notifications.map(item => id === 'read-all' || item.id === id ? { ...item, readAt: timestamp } : item);
      return Response.json({ count: 1 });
    }
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (path === '/api/channels') return Response.json([channel]);
    if (path === '/api/agents') return Response.json(agents, { headers: { 'X-Workspace-User': 'local' } });
    if (milestone4 && path === '/api/voice/config') return Response.json({ enabled: true, model: 'test', provider: 'gemini_live' });
    if (milestone4 && path === '/api/channels/inbox/members') return Response.json({
      members: [{ userId: 'local', name: 'Jason' }], agentPolicies: [], invites: [],
    });
    if (milestone4 && path === '/api/channels/inbox/surfaces') return Response.json([whiteboard, ...previews]);
    if (milestone4 && path === '/api/channels/inbox/surfaces/board') {
      const fields = JSON.parse(String(options?.body));
      whiteboard.state.items = fields.patch.items;
      whiteboard.version++;
      return Response.json(whiteboard);
    }
    if (milestone4 && path === '/api/agents/main-personal-agent/computer') return Response.json({ state: 'idle', desktopAvailable: true });
    if (milestone4 && path === '/api/agents/main-personal-agent/computer/desktop') return Response.json({ url: 'https://desktop.example.test/' });
    if (milestone4 && path === '/api/voice/sessions') {
      threadExists = true;
      return Response.json({ call: { id: 'voice' }, threadId: 'thread', messageId: 'voice-log', wsPath: '/api/voice/ws?sessionId=voice&ticket=test' });
    }
    if (path === '/api/channels/inbox/prefs') return Response.json({ muteLevel: 'all' });
    if (path === '/api/channels/inbox/threads' && options?.method === 'POST') {
      threadExists = true;
      return Response.json({ ...messages[0], threadId: 'thread' }, { status: 201 });
    }
    if (path === '/api/channels/inbox/threads?status=all') return Response.json(threadExists ? [{
      id: 'thread', rootMessageId: 'root', rootSnippet: messages[0].content, lastActivityAt: timestamp,
      replyCount: messages.length - 1, activeRunCount: run.status === 'running' ? 1 : 0,
      muteLevel: 'all', participantIds: [agents[0].id], unread: false, resolvedAt: resolved ? timestamp : undefined,
    }] : []);
    if (path === '/api/threads/thread/resolve' || path === '/api/threads/thread/reopen') {
      resolved = path.endsWith('/resolve');
      return Response.json({});
    }
    if (path === '/api/threads/thread/messages' && options?.method === 'POST') {
      const { content } = JSON.parse(String(options.body));
      messages.push({
        ...messages[0], id: 'steer', content,
        dispatchedAgents: [{ ...messages[0].dispatchedAgents[0], status: 'steered' }],
      });
      return Response.json({ id: 'steer' }, { status: 201 });
    }
    if (path.startsWith('/api/threads/thread/messages?')) {
      const params = new URL(path, 'http://localhost').searchParams;
      if (params.has('root')) return Response.json({ messages: messages.slice(0, 1), hasMore: false, widgetStates: [] });
      const before = params.get('before');
      const end = before ? messages.findIndex(message => message.id === before) : messages.length;
      const limit = Number(params.get('limit'));
      return Response.json({ messages: messages.slice(Math.max(0, end - limit), end), hasMore: end > limit, widgetStates: [] });
    }
    if (path === '/api/runs?threadId=thread&active=1') return Response.json(run.status === 'running' ? [run] : []);
    if (path === '/api/runs/original') return Response.json(run);
    if (path === '/api/runs/original/events') return Response.json([
      { id: 'trace', seq: 1, kind: 'progress', payload: { message: 'Boat checked both sources' }, createdAt: timestamp },
    ]);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  return {
    fetcher,
    showThread() { threadExists = true; },
    appendWidgetActivity() {
      messages.push(...['Updated chart', 'Changed scale'].map((content, index) => ({
        ...messages[0], id: `event-${index}`, kind: 'widget_event', content, uiBlocks: [], dispatchedAgents: [],
      })));
    },
    appendReplies(first: number, last: number, minutesLater = 0) {
      const createdAt = new Date(Date.parse(timestamp) + minutesLater * 60_000).toISOString();
      for (let index = first; index <= last; index++) {
        messages.push({ ...messages[0], id: `reply-${index}`, content: `Reply ${index}`, createdAt, dispatchedAgents: [] });
      }
      stream?.enqueue(new TextEncoder().encode(`id: test:${last}\nevent: message.created\ndata: {}\n\n`));
    },
    finish(replyBlocks?: UiBlock[]) {
      const agentReply = {
        ...messages[0], id: 'answer', authorType: 'agent', authorName: 'Main', runId: run.id,
        content: '**Sources compared**', uiBlocks: replyBlocks ?? messages[0].uiBlocks, dispatchedAgents: [],
      };
      messages.push(agentReply);
      run.status = 'completed';
      stream?.enqueue(new TextEncoder().encode('id: test:1\nevent: message.created\ndata: {}\n\n'));
    },
  };
}

it('starts a thread using keyboard autocomplete, steers in place, and opens the exact live transcript', async () => {
  const { fetcher, finish } = mockBoard();
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  await screen.findByText('No open threads.');
  const composer = screen.getByRole('textbox', { name: 'Start a new thread…' });
  const send = screen.getByRole('button', { name: 'Start thread' });
  const call = screen.getByRole('button', { name: 'Call' });
  expect(send.textContent).toBe('');
  expect(call.textContent).toBe('');
  fireEvent.change(composer, { target: { value: 'Compare the sources @' } });
  expect(screen.getByRole('button', { name: '@main codex' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '@offline claude' })).not.toBeInTheDocument();
  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(composer).toHaveValue('Compare the sources @main ');
  const post = ['/api/channels/inbox/threads', expect.objectContaining({ method: 'POST' })];
  expect(fetcher.mock.calls).not.toContainEqual(post);
  expect(fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(composer, { key: 'Enter', isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })).toBe(true);
  expect(composer).toHaveValue('Compare the sources @main ');
  expect(fetcher.mock.calls).not.toContainEqual(post);
  fireEvent.keyDown(composer, { key: 'Enter' });
  const stopButton = await screen.findByRole('button', { name: 'Stop @main' });
  expect(stopButton).toBeVisible();
  expect(screen.queryByLabelText('Active agents')).not.toBeInTheDocument();
  expect(screen.queryByText('Received by @main')).not.toBeInTheDocument();
  expect(fetcher.mock.calls).toContainEqual(['/api/channels/inbox/threads', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ content: 'Compare the sources @main' }),
  })]);

  fireEvent.change(screen.getByRole('textbox', { name: 'Reply to this thread…' }), { target: { value: '@main Include the appendix' } });
  expect(screen.getByText('Steer @main')).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reply' })); });
  await waitFor(() => expect(fetcher.mock.calls).toContainEqual(['/api/threads/thread/messages', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ content: '@main Include the appendix' }),
  })]));
  expect(await screen.findByText('@main Include the appendix')).toBeVisible();
  expect(screen.queryByText('Steered @main')).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Stop @main' })).toHaveLength(1);

  await act(async () => finish());
  expect(await screen.findByText('Sources compared')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Stop @main' })).not.toBeInTheDocument();
  expect(screen.queryByText('Boat checked both sources')).not.toBeInTheDocument();
  const transcript = screen.getByRole('button', { name: 'Transcript' });
  fireEvent.click(transcript);
  const drawer = await screen.findByRole('dialog', { name: 'Run transcript' });
  expect(within(drawer).getAllByRole('button', { name: /^Close/ })).toHaveLength(1);
  expect(await within(drawer).findByText('Boat checked both sources')).toBeVisible();
  expect(fetcher.mock.calls.some(([path]) => path === '/api/runs/original/events')).toBe(true);
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close transcript' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Run transcript' })).not.toBeInTheDocument());
  await waitFor(() => expect(transcript).toHaveFocus());
});

it('groups consecutive messages within five minutes and starts a fresh header after gaps or widget activity', async () => {
  const board = mockBoard();
  board.showThread();
  board.appendReplies(1, 1, 5);
  board.appendWidgetActivity();
  board.appendReplies(2, 2, 5);
  board.appendReplies(3, 3, 11);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Compare the sources/ }));
  const stream = within(await screen.findByRole('list', { name: 'Thread messages' }));
  const continuation = await stream.findByText('Reply 1');
  expect(continuation.closest('li')).toHaveAttribute('data-continuation', 'true');
  expect(continuation.closest('li')).not.toHaveTextContent('You');
  expect((await stream.findByText('Reply 2')).closest('li')).toHaveTextContent('You');
  expect((await stream.findByText('Reply 3')).closest('li')).toHaveTextContent('You');
});

const panelWidthsKey = 'personal-agent-panel-widths-v1';

function setDesktopWidth(width: number) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(min-width: 1280px)' && window.innerWidth >= 1280,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
}

it.each([
  { name: 'sidebar', panel: 'sidebar', property: 'sidebar-width', min: 180, max: 360, initial: 216, direction: 1 },
  { name: 'thread list', panel: 'threadList', property: 'thread-list-width', min: 220, max: 480, initial: 300, direction: 1 },
  { name: 'side panel', panel: 'sidePanel', property: 'side-panel-width', min: 280, max: 640, initial: 400, direction: -1 },
])('resizes and remembers the $name using the keyboard and pointer', async ({ name, panel, property, min, max, initial, direction }) => {
  setDesktopWidth(1920);
  mockBoard([], [], true).showThread();
  localStorage.setItem(panelWidthsKey, '{corrupt');
  const label = `Resize ${name}`;
  async function openThreadAndDock() {
    fireEvent.click(await screen.findByRole('button', { name: /Compare the sources/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Side panel' }));
    await screen.findByRole('complementary', { name: 'Channel surfaces' });
    return screen.getByRole('separator', { name: label });
  }

  const { unmount } = render(<App />);
  const handle = await openThreadAndDock();
  const workspace = handle.closest('.workspace');
  if (!(workspace instanceof HTMLElement)) throw new Error('Missing workspace');
  expect(handle).toHaveAttribute('aria-orientation', 'vertical');
  expect(handle).toHaveAttribute('aria-valuemin', String(min));
  expect(handle).toHaveAttribute('aria-valuemax', String(max));
  expect(handle).toHaveAttribute('aria-valuenow', String(initial));
  expect(document.getElementById(handle.getAttribute('aria-controls') ?? '')).toBeInTheDocument();

  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(handle).toHaveAttribute('aria-valuenow', String(initial + 16 * direction));
  fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
  expect(handle).toHaveAttribute('aria-valuenow', String(initial - 32 * direction));
  fireEvent.keyDown(handle, { key: 'End' });
  expect(handle).toHaveAttribute('aria-valuenow', String(max));
  fireEvent.keyDown(handle, { key: direction === 1 ? 'ArrowRight' : 'ArrowLeft' });
  expect(handle).toHaveAttribute('aria-valuenow', String(max));
  fireEvent.keyDown(handle, { key: 'Home' });
  expect(handle).toHaveAttribute('aria-valuenow', String(min));

  const setPointerCapture = vi.fn();
  Object.assign(handle, { setPointerCapture });
  fireEvent.pointerDown(handle, { pointerId: 7, button: 0, clientX: 500 });
  expect(setPointerCapture).toHaveBeenCalledWith(7);
  expect(document.documentElement).toHaveAttribute('data-resizing', 'true');
  fireEvent.pointerMove(handle, { pointerId: 7, clientX: 500 + 2000 * direction });
  expect(workspace.style.getPropertyValue(`--preview-${property}`)).toBe(`${max}px`);
  expect(workspace.style.getPropertyValue(`--${property}`)).toBe(`${min}px`);
  expect(JSON.parse(localStorage.getItem(panelWidthsKey) ?? '{}')).toEqual({ [panel]: min });
  fireEvent.pointerUp(handle, { pointerId: 7 });
  expect(document.documentElement).not.toHaveAttribute('data-resizing');
  expect(workspace.style.getPropertyValue(`--preview-${property}`)).toBe('');
  expect(workspace.style.getPropertyValue(`--${property}`)).toBe(`${max}px`);

  fireEvent.pointerDown(handle, { pointerId: 8, button: 0, clientX: 500 });
  fireEvent.pointerMove(handle, { pointerId: 8, clientX: 500 - 2000 * direction });
  fireEvent.pointerCancel(handle, { pointerId: 8 });
  expect(handle).toHaveAttribute('aria-valuenow', String(max));
  expect(document.documentElement).not.toHaveAttribute('data-resizing');
  expect(JSON.parse(localStorage.getItem(panelWidthsKey) ?? '{}')).toEqual({ [panel]: max });

  fireEvent.keyDown(handle, { key: 'End' });
  fireEvent.pointerDown(handle, { pointerId: 9, button: 0, clientX: 500 });
  fireEvent.pointerMove(handle, { pointerId: 9, clientX: 500 - 50 * direction });
  unmount();
  expect(document.documentElement).not.toHaveAttribute('data-resizing');
  expect(JSON.parse(localStorage.getItem(panelWidthsKey) ?? '{}')).toEqual({ [panel]: max });

  render(<App />);
  const restored = await openThreadAndDock();
  expect(restored).toHaveAttribute('aria-valuenow', String(max));
  fireEvent.doubleClick(restored);
  expect(restored).toHaveAttribute('aria-valuenow', String(initial));
  expect(localStorage.getItem(panelWidthsKey)).toBeNull();
});

it('clamps a docked layout as the viewport shrinks and restores the preferred widths as it grows', async () => {
  setDesktopWidth(1920);
  const preferred = { sidebar: 360, threadList: 480, sidePanel: 640 };
  localStorage.setItem(panelWidthsKey, JSON.stringify(preferred));
  mockBoard([], [], true).showThread();
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Compare the sources/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Side panel' }));
  const dock = await screen.findByRole('separator', { name: 'Resize side panel' });
  const list = screen.getByRole('separator', { name: 'Resize thread list' });

  vi.stubGlobal('innerWidth', 1280);
  fireEvent(window, new Event('resize'));
  expect(list).toHaveAttribute('aria-valuemax', '320');
  expect(list).toHaveAttribute('aria-valuenow', '320');
  expect(dock).toHaveAttribute('aria-valuemax', '280');
  expect(dock).toHaveAttribute('aria-valuenow', '280');
  expect(JSON.parse(localStorage.getItem(panelWidthsKey) ?? '{}')).toEqual(preferred);

  vi.stubGlobal('innerWidth', 1920);
  fireEvent(window, new Event('resize'));
  expect(list).toHaveAttribute('aria-valuenow', '480');
  expect(dock).toHaveAttribute('aria-valuenow', '640');
});

it('leaves room for the channel and the conversation at the smallest desktop width', async () => {
  setDesktopWidth(768);
  mockBoard().showThread();
  render(<App />);
  const row = await screen.findByRole('button', { name: /Compare the sources/ });
  const sidebar = screen.getByRole('separator', { name: 'Resize sidebar' });
  fireEvent.keyDown(sidebar, { key: 'End' });
  expect(sidebar).toHaveAttribute('aria-valuenow', '348');
  fireEvent.click(row);
  expect(sidebar).toHaveAttribute('aria-valuenow', '228');
  const list = screen.getByRole('separator', { name: 'Resize thread list' });
  expect(list).toHaveAttribute('aria-valuenow', '220');
  expect(list).toHaveAttribute('aria-valuemax', '220');
  await screen.findByRole('button', { name: 'Stop @main' });
  fireEvent.click(screen.getByRole('button', { name: 'Back to threads' }));
  expect(sidebar).toHaveAttribute('aria-valuenow', '348');
});

it.each(['channel', 'thread'])('shows a single side panel close control in the docked %s view', async view => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(min-width: 1280px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  mockBoard([], [], true).showThread();
  render(<App />);
  if (view === 'thread') fireEvent.click(await screen.findByRole('button', { name: /Compare the sources/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Side panel' }));
  const panel = await screen.findByRole('complementary', { name: 'Channel surfaces' });
  expect(screen.queryByRole('button', { name: 'Side panel' })).not.toBeInTheDocument();
  expect(within(panel).getByRole('separator', { name: 'Resize side panel' })).toBeVisible();
  const buttons = within(panel).getAllByRole('button', { name: /^Close/ });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]);
  const toggle = await screen.findByRole('button', { name: 'Side panel' });
  await waitFor(() => expect(toggle).toHaveFocus());
});

it('switches between a channel, its thread, and the resolved filter on mobile', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(width < 768px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('innerWidth', 767);
  mockBoard().showThread();
  render(<App />);
  const list = await screen.findByRole('list', { name: 'Channel threads' });
  fireEvent.click(await within(list).findByRole('button', { name: /Compare the sources/ }));
  expect(await screen.findByRole('list', { name: 'Thread messages' })).toBeVisible();
  expect(screen.queryByRole('separator', { name: /^Resize/ })).not.toBeInTheDocument();
  expect(list).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  expect(await screen.findByRole('button', { name: 'Reopen' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back to threads' }));
  expect(screen.getByText('No open threads.')).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: 'Resolved' }));
  expect(within(list).getByRole('button', { name: /Compare the sources/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back to channels' }));
  expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeVisible();
  expect(list).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Inbox' }));
  expect(list).toBeVisible();
});

it('merges a live refresh across multiple pages and keeps the oldest loaded reply cursor', async () => {
  const { fetcher, showThread, appendReplies } = mockBoard();
  showThread();
  appendReplies(1, 125);
  render(<App />);
  const threads = await screen.findByRole('list', { name: 'Channel threads' });
  fireEvent.click(await within(threads).findByRole('button', { name: /Compare the sources/ }));
  const messages = await screen.findByRole('list', { name: 'Thread messages' });
  await within(messages).findByText('Reply 125');
  expect(within(messages).queryByText('Reply 75')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Load earlier replies' }));
  await within(messages).findByText('Reply 26');
  await act(async () => appendReplies(126, 180));
  await within(messages).findByText('Reply 180');
  const contents = () => within(messages).getAllByRole('listitem').map(item => item.querySelector('.markdown')?.textContent);
  const repliesFrom = (start: number) => Array.from({ length: 181 - start }, (_, offset) => `Reply ${start + offset}`);
  expect(contents()).toEqual(['Compare the sources', ...repliesFrom(26)]);
  expect(fetcher.mock.calls.some(([path]) => path.endsWith('before=reply-131'))).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'Load earlier replies' }));
  await within(messages).findByText('Reply 1');
  expect(fetcher.mock.calls.some(([path]) => path.endsWith('before=reply-26'))).toBe(true);
  expect(contents()).toEqual(['Compare the sources', ...repliesFrom(1)]);
});

it('opens and cleans an initial thread deep link, and marks a notification read when reopening it', async () => {
  const item = { id: 'notice', title: 'Main replied', body: 'See the comparison.', channelId: 'inbox', threadId: 'thread',
    createdAt: new Date().toISOString() };
  history.replaceState(null, '', '/?channel=inbox&thread=thread&keep=1');
  const board = mockBoard([item]);
  board.showThread();
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  expect(await screen.findByRole('textbox', { name: 'Reply to this thread…' })).toBeVisible();
  expect(window.location.search).toBe('?keep=1');
  fireEvent.click(screen.getByRole('button', { name: 'Back to threads' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications (1 unread)' }));
  const panel = await screen.findByRole('dialog', { name: 'Notifications' });
  const link = within(panel).getByRole('link', { name: /Main replied/ });
  expect(link).toHaveAttribute('href', '/?channel=inbox&thread=thread');
  fireEvent.click(link);
  expect(await screen.findByRole('textbox', { name: 'Reply to this thread…' })).toBeVisible();
  expect(board.fetcher).toHaveBeenCalledWith('/api/notifications/notice/read', expect.objectContaining({ method: 'POST' }));
  expect(await screen.findByRole('button', { name: 'Notifications' })).toBeVisible();
});

it('marks all notifications read and updates the bell count', async () => {
  const item = { id: 'notice', title: 'Main replied', body: 'See the comparison.', channelId: 'inbox', threadId: 'thread',
    createdAt: new Date().toISOString() };
  const board = mockBoard([item, { ...item, id: 'notice-2' }]);
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications (2 unread)' }));
  const panel = await screen.findByRole('dialog', { name: 'Notifications' });
  fireEvent.click(within(panel).getByRole('button', { name: 'Mark all read' }));
  await waitFor(() => expect(within(panel).queryByText('Unread')).not.toBeInTheDocument());
  expect(board.fetcher).toHaveBeenCalledWith('/api/notifications/read-all', expect.objectContaining({ method: 'POST' }));
});

it('hides legacy tool cards, keeps authored checklists with the same title, and preserves original block indices', async () => {
  const { fetcher, showThread, finish } = mockBoard();
  showThread();
  finish([
    { type: 'checklist', title: 'Tools used', items: [{ label: 'Bash', done: true }] },
    { type: 'checklist', title: 'Trip checklist', items: [{ id: 'pack', label: 'Pack luggage', done: false }] },
    { id: 'authored-tools', type: 'checklist', title: 'Tools used', items: [{ id: 'hammer', label: 'Hammer', done: false }] },
  ]);
  const interaction = '/api/threads/thread/widgets/blk_answer_1/interact';
  const fetchWithWidget = vi.fn(async (path: string, options?: RequestInit) => path === interaction
    ? Response.json({ createdAt: new Date().toISOString(), widgetMeta: { version: 1, state: { done: { pack: true } } } })
    : fetcher(path, options));
  vi.stubGlobal('fetch', fetchWithWidget);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Compare the sources/ }));
  const checklist = await screen.findByRole('checkbox', { name: 'Pack luggage' });
  expect(screen.getByText('Trip checklist')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Hammer' })).toBeVisible();
  expect(screen.queryByRole('checkbox', { name: 'Bash' })).not.toBeInTheDocument();
  fireEvent.click(checklist);
  await waitFor(() => expect(checklist).toBeChecked());
  expect(fetchWithWidget).toHaveBeenCalledWith(interaction, expect.objectContaining({
    method: 'POST', body: JSON.stringify({ action: 'toggle_checklist', patch: { itemId: 'pack', done: true } }),
  }));
});

it('skips the widget placeholder when a message contains only legacy tool cards', async () => {
  const board = mockBoard();
  board.showThread();
  board.finish([{ type: 'checklist', title: 'Tools used', items: [{ label: 'Read', done: true }] }]);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Compare the sources/ }));
  const reply = await screen.findByText('Sources compared');
  expect(reply.closest('article')?.querySelector('.response-card, [role="status"]')).toBeNull();
  expect(screen.queryByText('Tools used')).not.toBeInTheDocument();
});

it('groups widget activity and expands HTML into the side panel', async () => {
  const board = mockBoard([], [{ type: 'html_widget', id: 'chart', title: 'Chart', html: '<p>Chart</p>' }]);
  board.showThread();
  board.appendWidgetActivity();
  history.replaceState(null, '', '/?channel=inbox&thread=thread');
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  const expand = await screen.findByRole('button', { name: 'Expand' });
  const updates = screen.getByText('2 widget updates');
  const summary = updates.closest('summary');
  expect(summary).toBeInTheDocument();
  if (!summary) throw new Error('Missing activity summary');
  fireEvent.click(summary);
  expect(screen.getByText(/Updated chart/)).toBeVisible();
  fireEvent.click(expand);
  const drawer = await screen.findByRole('dialog', { name: 'Chart' });
  expect(await within(drawer).findByTitle('Chart')).toHaveAttribute('sandbox', 'allow-scripts');
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close dialog' }));
  await waitFor(() => expect(expand).toHaveFocus());
});

it('registers and removes browser push from the notification panel', async () => {
  const data = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: 'public', auth: 'auth' } };
  const unsubscribe = vi.fn().mockResolvedValue(true);
  const subscription = { endpoint: data.endpoint, toJSON: () => data, unsubscribe };
  let subscribed = false;
  const subscribe = vi.fn(async () => { subscribed = true; return subscription; });
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('Notification', { requestPermission: vi.fn().mockResolvedValue('granted') });
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
    getRegistration: vi.fn().mockResolvedValue({ active: {}, pushManager: {
      getSubscription: () => Promise.resolve(subscribed ? subscription : null), subscribe,
    } }),
  } });
  try {
    const { fetcher } = mockBoard();
    vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/push/config') return Response.json({ enabled: true, publicKey: 'AQIDBA' });
      if (path === '/api/push/subscriptions') return Response.json({ subscribed: options?.method === 'POST' });
      return fetcher(path, options);
    }));
    render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    const push = await screen.findByRole('switch', { name: 'Push alerts' });
    expect(push).not.toBeChecked();
    fireEvent.click(push);
    await waitFor(() => expect(push).toBeChecked());
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3, 4]) });
    expect(fetch).toHaveBeenCalledWith('/api/push/subscriptions',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(data) }));
    fireEvent.click(push);
    await waitFor(() => expect(push).not.toBeChecked());
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith('/api/push/subscriptions',
      expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ endpoint: data.endpoint }) }));
  } finally {
    if (descriptor) Object.defineProperty(navigator, 'serviceWorker', descriptor);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('accepts a channel invite and opens the invited channel with the member token', async () => {
  history.replaceState(null, '', '/?invite=pa_inv_test');
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (path === '/api/invites/accept') return Response.json({ token: 'pa_usr_test', channelId: 'planning' }, { status: 201 });
    if (path === '/api/channels' && new Headers(options?.headers).get('Authorization') === 'Bearer pa_usr_test') {
      return Response.json([{ id: 'planning', slug: 'planning', name: 'Planning' }]);
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Join channel' })).toBeVisible();
  expect(fetcher.mock.calls.filter(([path]) => path !== '/api/auth/config')).toEqual([]);
  fireEvent.change(screen.getByRole('textbox', { name: 'Display name' }), { target: { value: 'Alex' } });
  fireEvent.click(screen.getByRole('button', { name: 'Join channel' }));
  expect(await screen.findByRole('heading', { name: 'Planning' })).toBeVisible();
  expect(fetcher.mock.calls).toContainEqual(['/api/invites/accept', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ code: 'pa_inv_test', name: 'Alex' }),
  })]);
  expect(localStorage.getItem('personal-agent-token')).toBe('pa_usr_test');
  expect(window.location.search).toBe('');
});

it('opens channel access, shares and revokes an invite, and removes a member', async () => {
  const members = [
    { userId: 'local', name: 'Jason', handle: 'owner', role: 'owner' },
    { userId: 'alex', name: 'Alex', handle: 'alex', role: 'member' },
  ];
  let invites: { id: string; maxUses: number; uses: number }[] = [];
  const clipboard = vi.fn(async (_value: string) => undefined);
  vi.stubGlobal('navigator', new Proxy(navigator, { get: (target, key) => key === 'clipboard' ? { writeText: clipboard } : Reflect.get(target, key, target) }));
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (path === '/api/channels') return Response.json([{ id: 'inbox', slug: 'inbox', name: 'Inbox' }]);
    if (path === '/api/channels/inbox/members') return Response.json({
      members, invites, canManage: true, agentPolicies: [{ targetId: 'main', name: 'Main', invokePolicy: 'owner_only', canEdit: true }],
    });
    if (path === '/api/channels/inbox/invites' && options?.method === 'POST') {
      const invite = { id: 'invite-1', maxUses: 1, uses: 0 };
      invites = [invite];
      return Response.json({ code: 'pa_inv_new', invite }, { status: 201 });
    }
    if (path === '/api/channels/inbox/invites/invite-1' && options?.method === 'DELETE') invites = [];
    if (path === '/api/channels/inbox/members/alex' && options?.method === 'DELETE') members.pop();
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  fireEvent.click(await screen.findByRole('button', { name: 'Channel access' }));
  const modal = within(await screen.findByRole('dialog', { name: 'Channel access' }));
  expect(await modal.findByText('Jason')).toBeVisible();
  expect(modal.getByText('Alex')).toBeVisible();
  expect(modal.getByRole('combobox', { name: 'Invocation policy for Main' })).toHaveTextContent('Owner only');
  fireEvent.click(modal.getByRole('button', { name: 'Create invite link' }));
  const link = `${window.location.origin}/?invite=pa_inv_new`;
  expect(await modal.findByRole('textbox', { name: 'Invite link' })).toHaveValue(link);
  fireEvent.click(modal.getByRole('button', { name: 'Copy invite link' }));
  expect(await modal.findByText('Invite link copied.')).toBeVisible();
  expect(clipboard).toHaveBeenCalledWith(link);
  fireEvent.click(await modal.findByRole('button', { name: 'Revoke invite' }));
  expect(await modal.findByText('No active invites.')).toBeVisible();
  fireEvent.click(modal.getByRole('button', { name: 'Remove Alex' }));
  fireEvent.click(modal.getByRole('button', { name: 'Confirm removal' }));
  await waitFor(() => expect(modal.queryByText('Alex')).not.toBeInTheDocument());
});

it('creates an external agent, mints a channel-scoped MCP token and shows pending mentions', async () => {
  const agent = { id: 'claude', name: 'Claude', actorKind: 'external_agent', adapter: 'external', harness: 'mcp',
    description: '', enabled: true, config: {} };
  let created = false;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (path === '/api/channels') return Response.json([
      { id: 'inbox', slug: 'inbox', name: 'Inbox' }, { id: 'research', slug: 'research', name: 'Research' },
    ]);
    if (path === '/api/agents' && options?.method === 'POST') {
      created = true;
      return Response.json(agent, { status: 201 });
    }
    if (path === '/api/agents') return Response.json(created ? [agent] : []);
    if (path === '/api/agents/claude/tokens' && options?.method === 'POST') {
      return Response.json({ token: 'pa_agt_test', record: { id: 'grant', label: 'Claude desktop', allowedChannelIds: ['inbox'] } }, { status: 201 });
    }
    if (path === '/api/inbox?agentId=claude') return Response.json([
      { id: 'mention', channelId: 'inbox', threadId: 'thread', excerpt: '@claude Please review' },
    ]);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  await screen.findByRole('textbox', { name: 'Start a new thread…' });
  fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
  const form = within(screen.getByRole('form', { name: 'New agent' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Agent name' }), { target: { value: 'Claude' } });
  fireEvent.click(form.getByRole('combobox', { name: 'Agent type' }));
  fireEvent.click(await screen.findByRole('option', { name: 'External agent (ChatGPT / Claude / MCP)' }));
  expect(form.queryByRole('combobox', { name: 'Harness' })).not.toBeInTheDocument();
  fireEvent.click(form.getByRole('button', { name: 'Create agent' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Claude' }));
  const settings = within(screen.getByRole('region', { name: 'External agent settings' }));
  expect(await settings.findByRole('link', { name: '@claude Please review' })).toHaveAttribute('href', '/?channel=inbox&thread=thread');
  fireEvent.click(settings.getByRole('checkbox', { name: 'Research' }));
  fireEvent.change(settings.getByRole('textbox', { name: /Token label/ }), { target: { value: 'Claude desktop' } });
  fireEvent.click(settings.getByRole('button', { name: 'Mint MCP token' }));
  const config = await settings.findByRole('textbox', { name: 'MCP configuration' });
  expect(config).toHaveValue(JSON.stringify({ url: `${window.location.origin}/api/mcp`, headers: { Authorization: 'Bearer pa_agt_test' } }, null, 2));
  expect(fetcher.mock.calls).toContainEqual(['/api/agents', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ name: 'Claude', actorKind: 'external_agent' }),
  })]);
  expect(fetcher.mock.calls).toContainEqual(['/api/agents/claude/tokens', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ label: 'Claude desktop', allowedChannelIds: ['inbox'] }),
  })]);
  fireEvent.click(settings.getByRole('button', { name: 'Revoke Claude desktop' }));
  expect(await settings.findByText('Token revoked.')).toBeVisible();
});

it('switches the side panel between a collaborative whiteboard, HTTPS previews and the agent computer', async () => {
  mockBoard([], [], true);
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
  fireEvent.click(await screen.findByRole('button', { name: 'Side panel' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Channel surfaces' }));
  fireEvent.click(panel.getByRole('tab', { name: 'Whiteboard' }));
  expect(await panel.findByRole('img', { name: 'Whiteboard drawing' })).toBeVisible();
  fireEvent.change(panel.getByRole('textbox', { name: 'Sticky note' }), { target: { value: 'Ship the prototype' } });
  fireEvent.click(panel.getByRole('button', { name: 'Add note' }));
  expect(await panel.findByText('Ship the prototype', { selector: '.whiteboard-note' })).toBeVisible();

  fireEvent.click(panel.getByRole('tab', { name: 'Apps & previews' }));
  expect(await panel.findByTitle('Prototype')).toHaveAttribute('sandbox', 'allow-scripts');
  expect(panel.getByRole('link', { name: 'Open preview' })).toHaveAttribute('href', 'https://preview.example.test/');
  expect(panel.getByText('main')).toBeVisible();

  fireEvent.click(panel.getByRole('tab', { name: 'Computer' }));
  fireEvent.click(await panel.findByRole('button', { name: 'Open desktop' }));
  expect(await panel.findByRole('link', { name: 'Launch desktop' })).toHaveAttribute('href', 'https://desktop.example.test/');
  expect(panel.getByRole('form', { name: 'Expose port' })).toBeVisible();
});

it('starts calls from both composers and renders live captions, mute and text nudge controls', async () => {
  const { fetcher } = mockBoard([], [], true);
  const sockets: TestSocket[] = [];
  class TestSocket {
    static OPEN = 1;
    readyState = TestSocket.OPEN;
    bufferedAmount = 0;
    onmessage?: (message: { data: string }) => void;
    send = vi.fn();
    close = vi.fn();
    constructor() { sockets.push(this); }
    receive(payload: unknown) { this.onmessage?.({ data: JSON.stringify(payload) }); }
  }
  class TestAudio {
    state = 'running';
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => undefined) };
    createMediaStreamSource() { return { connect: vi.fn() }; }
    async close() {}
    async resume() {}
  }
  class Worklet {
    port = {};
    connect() {}
    disconnect() {}
  }
  const track = { stop: vi.fn(), enabled: true };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  vi.stubGlobal('WebSocket', TestSocket);
  vi.stubGlobal('AudioContext', TestAudio);
  vi.stubGlobal('AudioWorkletNode', Worklet);
  try {
    render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);
    const composer = (label: string) => {
      const form = screen.getByRole('textbox', { name: label }).closest('form');
      if (!form) throw new Error('Expected composer form.');
      return within(form);
    };
    await screen.findByRole('textbox', { name: 'Start a new thread…' });
    const button = composer('Start a new thread…').getByRole('button', { name: 'Call' });
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Call with Main' }));

    await screen.findByRole('textbox', { name: 'Reply to this thread…' });
    const bar = within(await screen.findByRole('region', { name: 'Live voice call' }));
    expect(bar.getByText('Connecting')).toBeVisible();
    await act(async () => {
      sockets[0].receive({ type: 'ready' });
      sockets[0].receive({ type: 'transcript', line: { at: 'now', speaker: 'agent', text: 'Ready to talk.' } });
    });
    expect(bar.getByText('Listening')).toBeVisible();
    expect(bar.getByText('Main: Ready to talk.')).toBeVisible();
    await act(async () => {
      sockets[0].receive({ type: 'tool', name: 'run_task', status: 'running' });
      sockets[0].receive({ type: 'tool', name: 'post_thread_reply', status: 'completed' });
      sockets[0].receive({ type: 'tool', name: 'run_task', status: 'completed', pending: true });
    });
    expect(bar.getByText('Working on task')).toBeVisible();
    await act(async () => sockets[0].receive({ type: 'tool', name: 'run_task', status: 'completed' }));
    expect(bar.getByText('Task completed')).toBeVisible();
    expect(bar.queryByText('Working on task')).not.toBeInTheDocument();
    fireEvent.click(bar.getByRole('button', { name: 'Mute mic' }));
    expect(track.enabled).toBe(false);
    fireEvent.change(bar.getByRole('textbox', { name: 'Text nudge' }), { target: { value: 'Check the preview' } });
    fireEvent.click(bar.getByRole('button', { name: 'Send' }));
    expect(sockets[0].send).toHaveBeenCalledWith(JSON.stringify({ type: 'text', text: 'Check the preview' }));
    fireEvent.click(bar.getByRole('button', { name: 'End call' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Live voice call' })).not.toBeInTheDocument());

    fireEvent.click(composer('Reply to this thread…').getByRole('button', { name: 'Call' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Call with Main' }));
    await screen.findByRole('region', { name: 'Live voice call' });
    expect(fetcher.mock.calls.flatMap(([path, options]) => path === '/api/voice/sessions' ? [JSON.parse(String(options?.body))] : []))
      .toEqual([{ agentId: 'main-personal-agent', channelId: 'inbox' }, { agentId: 'main-personal-agent', channelId: 'inbox', threadId: 'thread' }]);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  } finally {
    if (descriptor) Object.defineProperty(navigator, 'mediaDevices', descriptor);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
});


function mockWatch() {
  const createdAt = new Date().toISOString();
  const thread = { id: 'thread', title: 'Museum tickets', rootMessageId: 'root', lastActivityAt: createdAt,
    rootSnippet: 'Museum plans', replyCount: 1, activeRunCount: 0, participantIds: [], unread: false };
  const root = { id: 'root', content: 'Museum plans', createdAt, authorType: 'user', authorName: 'You',
    kind: 'message', uiBlocks: [], dispatchedAgents: [] };
  let stopped = false;
  const reply = () => ({
    id: 'alert', content: 'Two tickets are available.', createdAt, authorType: 'agent', authorName: 'Main',
    actorType: 'internal_agent', actorId: 'main-personal-agent', kind: 'agent_reply', dispatchedAgents: [],
    uiBlocks: [{ type: 'stop_watching', label: 'Stop watching', state: { stopped } }],
  });
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json({ mode: 'token' });
    if (path === '/api/channels') return Response.json([
      { id: 'inbox', slug: 'inbox', name: 'Inbox' },
      { id: 'personal', slug: 'personal', name: 'Personal', personalOnly: true },
    ]);
    if (path === '/api/agents') return Response.json([{ id: 'main-personal-agent', name: 'Main', handle: 'main', harness: 'pi' }],
      { headers: { 'X-Workspace-User': 'local', 'X-Workspace-Role': 'owner', 'X-Workspace-Actor': 'human' } });
    if (path === '/api/channels/inbox/threads?status=all') return Response.json([thread]);
    if (path === '/api/channels/inbox/prefs') return Response.json({ muteLevel: 'all' });
    if (path.startsWith('/api/threads/thread/messages')) return Response.json({
      messages: path.includes('root=1') ? [root] : [root, reply()], hasMore: false, widgetStates: [],
    });
    if (path === '/api/threads/thread/widgets/blk_alert_0/interact') {
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toEqual({ action: 'stop_watching', patch: {} });
      stopped = true;
      return Response.json(reply());
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('keeps memory and subscriptions out of the sidebar and labels Personal as private', async () => {
  mockWatch();
  render(<App />);
  await screen.findByRole('button', { name: /Personal/ });
  expect(screen.getByText('Private')).toBeVisible();
  expect(screen.queryByRole('button', { name: /^(Brain|Commitments)$/ })).toBeNull();
});

it('renders a proactive Main reply and restores the stopped watch state after mounting again', async () => {
  const fetcher = mockWatch();
  const first = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Museum tickets/ }));
  expect(await screen.findByText('Two tickets are available.')).toBeVisible();
  expect(screen.getAllByText('Main').length).toBeGreaterThan(1);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop watching' }));
  expect(await screen.findByText('Watching stopped')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Stop watching' })).toBeNull();
  first.unmount();
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Museum tickets/ }));
  expect(await screen.findByText('Watching stopped')).toBeVisible();
  expect(fetcher.mock.calls.filter(([path]) => path.endsWith('/interact'))).toHaveLength(1);
});

const google = vi.hoisted(() => ({
  createClient: vi.fn(),
  dispose: vi.fn(),
  signInWithOAuth: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => {
    google.createClient(...args);
    return { auth: google };
  },
}));

const googleSession = {
  access_token: 'google-access-token', user: { id: 'auth-user-id', email: 'account@example.com' },
};
const googleConfig = { mode: 'supabase', supabaseUrl: 'https://auth.example', supabaseAnonKey: 'sb_publishable_test_key' };

function setupGoogle(session: typeof googleSession | null, status = 200) {
  Object.values(google).forEach(mock => mock.mockReset());
  google.getSession.mockResolvedValue({ data: { session }, error: null });
  google.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  google.signInWithOAuth.mockResolvedValue({ error: null });
  google.signOut.mockResolvedValue({ error: null });
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/auth/config') return Response.json(googleConfig);
    if (status !== 200 || (options && new Headers(options.headers).get('authorization') === 'Bearer expired')) {
      const code = status !== 200 ? status : 401;
      return Response.json({ error: 'Auth rejected' }, { status: code });
    }
    if (path === '/api/invites/accept') return Response.json({ channelId: 'shared' }, { status: 201 });
    return Response.json(path === '/api/channels' ? [{ id: 'inbox', slug: 'inbox', name: 'Inbox' }] : []);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('opens Google OAuth with PKCE from the signed-out gate and consumes OAuth errors', async () => {
  setupGoogle(null);
  history.replaceState(null, '', '/?error_description=Try+again&error=access_denied&error_code=denied&keep=1');
  render(<StrictMode><App /></StrictMode>);
  expect(screen.getByRole('status')).toHaveTextContent('Opening workspace…');
  expect(screen.queryByRole('button', { name: 'Sign in with Google' })).toBeNull();
  const button = await screen.findByRole('button', { name: 'Sign in with Google' });
  expect(google.createClient).toHaveBeenCalledWith(googleConfig.supabaseUrl, googleConfig.supabaseAnonKey, { auth: { flowType: 'pkce' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Try again');
  expect(screen.queryByLabelText('Workspace token')).toBeNull();
  expect(window.location.search).toBe('?keep=1');
  await act(async () => fireEvent.click(button));
  expect(google.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
    provider: 'google', options: { redirectTo: window.location.origin + '/?keep=1' },
  });
});

it('loads the workspace with the Supabase session and follows silent token changes', async () => {
  const fetcher = setupGoogle(googleSession);
  render(<App />);
  const composer = await screen.findByRole('textbox', { name: 'Start a new thread…' });
  const authorizationFor = (path: string) => fetcher.mock.calls
    .filter(([url]) => url === path)
    .map(([, options]) => new Headers(options?.headers).get('authorization'));
  expect(authorizationFor('/api/channels')).toContain('Bearer google-access-token');
  expect(authorizationFor('/api/agents')).toContain('Bearer google-access-token');
  expect(localStorage.getItem('personal-agent-token')).toBeNull();
  await act(async () => google.onAuthStateChange.mock.calls[0][0]('TOKEN_REFRESHED', { ...googleSession, access_token: 'renewed' }));
  fireEvent.change(composer, { target: { value: 'hello' } });
  fireEvent.submit(composer.closest('form')!);
  await waitFor(() => expect(authorizationFor('/api/channels/inbox/threads')).toContain('Bearer renewed'));
});

it('accepts an invite as the signed-in owner instead of showing the anonymous join form', async () => {
  const fetcher = setupGoogle(googleSession);
  history.replaceState(null, '', '/?invite=share-code');
  render(<App />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/invites/accept', expect.objectContaining({
    method: 'POST',
    headers: expect.objectContaining({ Authorization: 'Bearer google-access-token' }),
  })));
  expect(screen.queryByRole('heading', { name: 'Join channel' })).toBeNull();
  expect(localStorage.getItem('personal-agent-token')).toBeNull();
});

it('shows a retryable error instead of falling back to token mode when auth config fails', async () => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/api/auth/config') return new Response('upstream error', { status: 503 });
    return Response.json([]);
  }));
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load workspace sign-in settings (503).');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(screen.queryByLabelText('Workspace token')).toBeNull();
});

it('shows the signed-in non-owner an access-denied gate with sign-out', async () => {
  setupGoogle(googleSession, 403);
  render(<App />);
  expect(await screen.findByText('This Google account does not have access to this workspace.')).toBeVisible();
  expect(screen.getByText('account@example.com')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  expect(google.signOut).toHaveBeenCalledOnce();
});

it('shares a refresh across concurrent API and SSE 401s and retries with the new token', async () => {
  const fetcher = setupGoogle({ ...googleSession, access_token: 'expired' });
  google.refreshSession.mockResolvedValue({ data: { session: googleSession }, error: null });
  render(<App />);
  await screen.findByRole('textbox', { name: 'Start a new thread…' });
  expect(google.refreshSession).toHaveBeenCalledOnce();
  expect(google.signOut).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/events')
    .map(([, options]) => new Headers(options?.headers).get('authorization'))).toEqual([
      'Bearer expired', 'Bearer google-access-token',
    ]);
});

it('returns to Google sign-in when a rejected session cannot be refreshed', async () => {
  setupGoogle(googleSession, 401);
  google.refreshSession.mockResolvedValue({ data: { session: null }, error: new Error('Rejected') });
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  expect(google.refreshSession).toHaveBeenCalledOnce();
  expect(google.signOut).toHaveBeenCalledOnce();
});
