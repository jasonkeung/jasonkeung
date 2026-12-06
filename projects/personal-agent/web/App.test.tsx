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
    path === '/api/channels' ? [{ id: 'inbox', name: 'Inbox', slug: 'inbox' }] : [],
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
  expect(fetcher.mock.calls.every(([, options]) => new Headers(options?.headers).has('Authorization'))).toBe(true);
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
  createdAt: string; readAt?: string }[] = [], widgets: UiBlock[] = []) {
  const timestamp = new Date().toISOString();
  const channel = { id: 'inbox', slug: 'inbox', name: 'Inbox' };
  const agents = [
    { id: 'main-personal-agent', name: 'Main', handle: 'main', enabled: true, harness: 'codex' },
    { id: 'offline', name: 'Offline', handle: 'offline', enabled: false, harness: 'claude' },
  ];
  const messages = [
    { id: 'root', authorType: 'user', authorName: 'You', content: 'Compare the sources', uiBlocks: widgets, createdAt: timestamp, kind: 'message',
      dispatchedAgents: [{ agentId: agents[0].id, handle: 'main', runId: 'original', status: 'received' }] },
  ];
  const run = { id: 'original', targetId: agents[0].id, status: 'running', input: messages[0].content };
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
    if (path === '/api/channels') return Response.json([channel]);
    if (path === '/api/agents') return Response.json(agents);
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
    appendReplies(first: number, last: number) {
      for (let index = first; index <= last; index++) {
        messages.push({ ...messages[0], id: `reply-${index}`, content: `Reply ${index}`, dispatchedAgents: [] });
      }
      stream?.enqueue(new TextEncoder().encode(`id: test:${last}\nevent: message.created\ndata: {}\n\n`));
    },
    finish() {
      const agentReply = {
        ...messages[0], id: 'answer', authorType: 'agent', authorName: 'Main', runId: run.id,
        content: '**Sources compared**', dispatchedAgents: [],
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
  fireEvent.change(composer, { target: { value: 'Compare the sources @' } });
  expect(screen.getByRole('button', { name: '@main codex' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '@offline claude' })).not.toBeInTheDocument();
  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(composer).toHaveValue('Compare the sources @main ');
  fireEvent.click(screen.getByRole('button', { name: 'Start thread' }));
  expect(await screen.findByText('Received by @main')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Stop @main' })).toBeVisible();
  expect(fetcher.mock.calls).toContainEqual(['/api/channels/inbox/threads', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ content: 'Compare the sources @main' }),
  })]);

  fireEvent.change(screen.getByRole('textbox', { name: 'Reply to this thread…' }), { target: { value: '@main Include the appendix' } });
  expect(screen.getByText('Steer @main')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  expect(await screen.findByText('Steered @main')).toBeVisible();

  await act(async () => finish());
  expect(await screen.findByText('Sources compared')).toBeVisible();
  expect(screen.queryByText('Boat checked both sources')).not.toBeInTheDocument();
  const transcript = screen.getByRole('button', { name: 'Transcript' });
  fireEvent.click(transcript);
  const drawer = await screen.findByRole('dialog', { name: 'Run transcript' });
  expect(await within(drawer).findByText('Boat checked both sources')).toBeVisible();
  expect(fetcher.mock.calls.some(([path]) => path === '/api/runs/original/events')).toBe(true);
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close transcript' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Run transcript' })).not.toBeInTheDocument());
  await waitFor(() => expect(transcript).toHaveFocus());
});

it('switches between a channel, its thread, and the resolved filter on mobile', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(width < 768px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  mockBoard().showThread();
  render(<App />);
  const list = await screen.findByRole('list', { name: 'Channel threads' });
  fireEvent.click(await within(list).findByRole('button', { name: /Compare the sources/ }));
  expect(await screen.findByRole('list', { name: 'Thread messages' })).toBeVisible();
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
    if (path === '/api/invites/accept') return Response.json({ token: 'pa_usr_test', channelId: 'planning' }, { status: 201 });
    if (path === '/api/channels' && new Headers(options?.headers).get('Authorization') === 'Bearer pa_usr_test') {
      return Response.json([{ id: 'planning', slug: 'planning', name: 'Planning' }]);
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Join channel' })).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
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
