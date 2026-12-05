// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { App } from './App.js';

const getAnimations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
let reactMessages: unknown[][];

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] });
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
  await screen.findByRole('textbox', { name: 'Message Inbox' });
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
  await screen.findByRole('textbox', { name: 'Message Inbox' });
  expect(screen.getByRole('radio', { name: 'Jaycee' })).toBeChecked();
  expect(document.documentElement).toHaveAttribute('data-theme', 'jaycee');
  expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute('content', '#FCEEF6');
});

it('creates and edits an agent, selects it, and sends a prompt to it', async () => {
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
    if (path === '/api/runs' && options?.method === 'POST') return Response.json({ id: 'run' }, { status: 202 });
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByRole('combobox', { name: 'Agent' })).toHaveTextContent('Main · codex');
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
  expect(await screen.findByRole('button', { name: 'Scout' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Edit Scout' }));
  const editor = within(screen.getByRole('form', { name: 'Edit agent' }));
  fireEvent.change(editor.getByRole('textbox', { name: 'Agent name' }), { target: { value: 'Research Scout' } });
  fireEvent.click(editor.getByRole('button', { name: 'Save agent' }));
  const scout = await screen.findByRole('button', { name: 'Research Scout' });
  fireEvent.click(screen.getByRole('button', { name: 'Main' }));
  fireEvent.click(scout);
  expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveTextContent('Research Scout · codex');
  fireEvent.input(screen.getByRole('textbox', { name: 'Message Inbox' }), { target: { value: 'Find the sources' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
  await waitFor(() => {
    const submission = fetcher.mock.calls.find(([path, options]) => path === '/api/runs' && options?.method === 'POST');
    expect(JSON.parse(String(submission?.[1]?.body))).toMatchObject({ agentId: 'scout', input: 'Find the sources' });
  });
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message Inbox' })).toHaveValue(''));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Research Scout' }));
  const disableForm = within(screen.getByRole('form', { name: 'Edit agent' }));
  fireEvent.click(disableForm.getByRole('checkbox', { name: 'Enabled' }));
  fireEvent.click(disableForm.getByRole('button', { name: 'Save agent' }));
  await waitFor(() => expect(scout).toBeDisabled());
  expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveTextContent('Main · codex');
});

it('loads channels and submits a prompt through the named controls', async () => {
  const timestamps = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const channels = [
    { ...timestamps, id: 'inbox', name: 'Inbox', slug: 'inbox', description: 'A place to start anything.' },
    { ...timestamps, id: 'research', name: 'Research', slug: 'research', description: 'Collect findings.' },
  ];
  let sent: Record<string, unknown> | undefined;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/channels') return Response.json(channels);
    if (path === '/api/agents') return Response.json([
      { id: 'main-personal-agent', name: 'Main', enabled: true, harness: 'codex', adapter: 'fake' },
    ]);
    if (path === '/api/runs' && options?.method === 'POST') {
      sent = JSON.parse(String(options.body));
      return Response.json({ id: 'run' }, { status: 202 });
    }
    if (path === '/api/channels/research/messages' && sent) {
      return Response.json([
        { ...timestamps, id: 'prompt', runId: 'run', authorType: 'user', authorName: 'You', content: sent.input, uiBlocks: [] },
        { ...timestamps, id: 'answer', runId: 'run', authorType: 'agent', authorName: 'Main', content: '**Local run complete**',
          uiBlocks: [{ type: 'checklist', title: 'Run summary', items: [{ label: 'Prompt received', done: true }] }] },
      ]);
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<App />);
  const navigation = await screen.findByRole('navigation', { name: 'Workspace navigation' });
  expect(within(navigation).getByRole('button', { name: 'Inbox' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(within(navigation).getByRole('button', { name: 'Research' }));
  const composer = await screen.findByRole('textbox', { name: 'Message Research' });
  const button = screen.getByRole('button', { name: 'Send prompt' });
  expect(button).toBeDisabled();
  const fresh = screen.getByRole('button', { name: 'New conversation' });
  expect(fresh).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(fresh);
  expect(fresh).toHaveAttribute('aria-pressed', 'true');
  fireEvent.input(composer, { target: { value: 'Compare the sources' } });
  fireEvent.click(button);
  await waitFor(() => expect(sent).toMatchObject({
    channelId: 'research', agentId: 'main-personal-agent', input: 'Compare the sources',
    idempotencyKey: expect.any(String), newConversation: true,
  }));
  expect(await screen.findByText('Local run complete')).toBeVisible();
  expect(screen.getByText('Prompt received')).toBeVisible();
  expect(fresh).toHaveAttribute('aria-pressed', 'false');
  const panel = screen.getByRole('complementary', { name: 'Channel runs' });
  fireEvent.click(within(panel).getByRole('button', { name: 'Hide runs' }));
  expect(panel).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Open runs' }));
  expect(panel).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Toggle runs panel' }));
  expect(panel).not.toBeVisible();
  expect(fetcher.mock.calls.every(([path]) => !path.startsWith('/api/notes'))).toBe(true);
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

it('navigates Home, Chat and Runs on mobile and sends with composer options', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(width < 768px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('CSS', { ...CSS, supports: (property: string, value: string) => property === 'field-sizing' && value === 'content' });
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const channels = [
    { id: 'research', name: 'Research', slug: 'research', description: 'Collect findings.' },
    { id: 'inbox', name: 'Inbox', slug: 'inbox', description: 'A place to start anything.' },
  ];
  const agents = [
    { id: 'main-personal-agent', name: 'Main', enabled: true, harness: 'codex', adapter: 'boat' },
    { id: 'writer', name: 'Writer', enabled: true, harness: 'claude', adapter: 'boat' },
    { id: 'offline', name: 'Offline', enabled: false, harness: 'codex', adapter: 'boat' },
  ];
  const timestamp = new Date().toISOString();
  const runFields = { status: 'completed', targetId: 'writer', harness: 'claude', createdAt: timestamp, updatedAt: timestamp };
  const runs = [
    { ...runFields, id: 'parent', channelId: 'research', input: 'Collect sources', depth: 0 },
    { ...runFields, id: 'child', channelId: 'research', input: 'Compare findings', depth: 1, parentRunId: 'parent',
      remoteRun: { conversationId: 'remote-conversation' } },
    { ...runFields, id: 'unrelated', channelId: 'inbox', input: 'Inbox prompt', depth: 0 },
  ];
  let sent: Record<string, unknown> | undefined;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/channels' && options?.method === 'POST') {
      const { name } = JSON.parse(String(options.body));
      const channel = { id: 'project', slug: 'project', name, description: '' };
      channels.push(channel);
      return Response.json(channel, { status: 201 });
    }
    if (path === '/api/channels') return Response.json(channels);
    if (path === '/api/agents' && options?.method === 'POST') {
      const { name, harness, sandboxId } = JSON.parse(String(options.body));
      const agent = { id: 'scout', name, harness, sandboxId, enabled: true, adapter: 'boat' };
      agents.push(agent);
      return Response.json(agent, { status: 201 });
    }
    if (path === '/api/agents') return Response.json(agents, { headers: { 'X-Agent-Mode': 'boat' } });
    if (path === '/api/runs' && options?.method === 'POST') {
      sent = JSON.parse(String(options.body));
      return Response.json({ id: 'run' }, { status: 202 });
    }
    if (path === '/api/runs') return Response.json(runs);
    if (path === '/api/runs/child/events') return Response.json([
      { id: 'child-event', seq: 1, kind: 'progress', payload: { message: 'Sources compared' }, createdAt: timestamp },
    ]);
    if (path === '/api/runs/parent/events') return Response.json([
      { id: 'parent-event', seq: 1, kind: 'progress', payload: { message: 'Sources collected' }, createdAt: timestamp },
    ]);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  // jsdom keeps native popovers hidden even after the UI SDK opens them.
  render(<><style>{'[popover][data-open] { display: block !important }'}</style><App /></>);

  expect(await screen.findByRole('textbox', { name: 'Message Inbox' })).toHaveAttribute('rows', '1');
  expect(within(screen.getByRole('banner')).getByText('Main ·', { selector: 'p' })).toHaveTextContent('Main · codex');
  const tabs = screen.getByRole('navigation', { name: 'Workspace views' });
  const tab = (name: string) => within(tabs).getByRole('button', { name });
  expect(within(tabs).getAllByRole('button')).toHaveLength(3);
  expect(tab('Chat')).toHaveAttribute('aria-current', 'page');
  fireEvent.click(tab('Home'));
  const home = screen.getByRole('navigation', { name: 'Workspace navigation' });
  expect(tab('Home')).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();
  expect(within(home).getByRole('heading', { name: 'Agents' })).toBeVisible();
  fireEvent.click(within(home).getByRole('button', { name: 'New agent' }));
  const form = within(screen.getByRole('form', { name: 'New agent' }));
  const sandbox = form.getByRole('combobox', { name: 'Sandbox' });
  expect(sandbox).toHaveTextContent('Create new Boat box');
  expect(form.queryByRole('textbox', { name: 'Boat box ID' })).not.toBeInTheDocument();
  fireEvent.keyDown(sandbox, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'Use existing box ID' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Boat box ID' }), { target: { value: 'bx_scout' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Agent name' }), { target: { value: 'Scout' } });
  fireEvent.click(form.getByRole('button', { name: 'Create agent' }));
  const scout = await within(home).findByRole('button', { name: 'Scout' });
  expect(scout).toHaveAccessibleDescription('codex · bx_scout');
  expect(scout).toHaveAttribute('aria-pressed', 'true');
  const [, attachRequest] = fetcher.mock.calls.find(([path, options]) => path === '/api/agents' && options?.method === 'POST')!;
  expect(JSON.parse(String(attachRequest?.body))).toEqual({
    name: 'Scout', harness: 'codex', sandboxMode: 'existing', sandboxId: 'bx_scout',
  });
  expect(within(home).getByRole('button', { name: 'Inbox' })).toHaveAccessibleDescription('A place to start anything.');
  expect(within(home).getByRole('button', { name: 'Offline' })).toBeDisabled();
  fireEvent.click(within(home).getByRole('button', { name: 'Research' }));
  await screen.findByRole('textbox', { name: 'Message Research' });

  fireEvent.click(screen.getByRole('button', { name: 'Open runs' }));
  expect(screen.getByRole('heading', { name: 'Research · Runs' })).toHaveFocus();
  expect(tab('Runs')).toHaveAttribute('aria-current', 'page');
  const panel = within(screen.getByRole('complementary', { name: 'Channel runs' }));
  const selector = panel.getByRole('combobox', { name: 'Inspect run' });
  expect(selector).toHaveTextContent('Compare findings');
  expect(panel.getByText('completed')).toBeVisible();
  expect(panel.getByText('Agent', { selector: 'dt' })).toBeVisible();
  expect(panel.getByText('Writer')).toBeVisible();
  expect(panel.getByText('claude')).toBeVisible();
  expect(panel.getByText('1')).toBeVisible();
  expect(panel.getByText('child', { selector: 'code' })).toBeVisible();
  expect(panel.getByText('remote-conversation')).toBeVisible();
  expect(await panel.findByText('Sources compared')).toBeVisible();

  fireEvent.click(panel.getByRole('button', { name: 'Collect sources' }));
  expect(selector).toHaveTextContent('Collect sources');
  expect(await panel.findByText('Sources collected')).toBeVisible();
  expect(panel.queryByText('Sources compared')).not.toBeInTheDocument();
  fireEvent.click(panel.getByRole('button', { name: 'Compare findings' }));
  expect(await panel.findByText('Sources compared')).toBeVisible();

  fireEvent.keyDown(selector, { key: 'ArrowDown' });
  const picker = await screen.findByRole('listbox');
  expect(within(picker).getAllByRole('option')).toHaveLength(2);
  fireEvent.click(within(picker).getByRole('option', { name: 'Collect sources' }));
  await waitFor(() => expect(selector).toHaveTextContent('Collect sources'));

  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  expect(screen.getByRole('textbox', { name: 'Message Research' })).toBeVisible();
  fireEvent.click(tab('Runs'));
  expect(screen.getByRole('heading', { name: 'Research · Runs' })).toBeVisible();
  fireEvent.click(tab('Chat'));
  expect(screen.getByRole('textbox', { name: 'Message Research' })).toBeVisible();
  fireEvent.click(tab('Home'));
  fireEvent.click(screen.getByRole('button', { name: 'New channel' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Channel name' }), { target: { value: 'Project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create channel' }));

  const composer = await screen.findByRole('textbox', { name: 'Message Project' });
  const [, createRequest] = fetcher.mock.calls.find(([path, options]) => path === '/api/channels' && options?.method === 'POST')!;
  expect(JSON.parse(String(createRequest?.body))).toEqual({ name: 'Project' });
  const options = screen.getByRole('button', { name: 'Composer options' });
  fireEvent.click(options);
  let sheet = await screen.findByRole('dialog', { name: 'Composer options' });
  expect(sheet).toHaveAttribute('data-presentation', 'sheet');
  expect(within(sheet).getByRole('heading', { name: 'Agent' })).toBeVisible();
  expect(within(sheet).queryByRole('button', { name: /Offline/ })).not.toBeInTheDocument();
  const writer = within(sheet).getByRole('button', { name: /Writer/ });
  fireEvent.click(writer);
  expect(writer).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(within(sheet).getByRole('button', { name: 'New conversation' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(within(options).getByText('Writer · claude').closest('[data-slot="badge"]')).toBeVisible();
  expect(within(options).getByText('New')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Remove new conversation' }));
  expect(options).toHaveFocus();
  expect(within(options).queryByText('New')).not.toBeInTheDocument();
  fireEvent.click(options);
  sheet = await screen.findByRole('dialog', { name: 'Composer options' });
  const fresh = within(sheet).getByRole('button', { name: 'New conversation' });
  expect(fresh).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(fresh);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.input(composer, { target: { value: 'Draft a plan' } });
  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(sent).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
  await waitFor(() => expect(sent).toMatchObject({
    channelId: 'project', agentId: 'writer', input: 'Draft a plan', newConversation: true,
  }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove new conversation' })).not.toBeInTheDocument());
});

it('groups adjacent messages within five minutes and separates dates and active runs', async () => {
  const today = new Date();
  today.setHours(0, 1, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const older = new Date(today);
  older.setDate(older.getDate() - 2);

  const markdown = '| Topic | Details |\n| --- | --- |\n| Notes | Collected |';
  function message(content: string, date: Date, minutes = 0, runId = '', authorType = 'user') {
    return { id: content, authorType, authorName: 'Alex', runId, content, uiBlocks: [],
      createdAt: new Date(date.getTime() + minutes * 60_000).toISOString() };
  }
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/api/channels') return Response.json([
      { id: 'inbox', name: 'Inbox', slug: 'inbox' },
    ]);
    if (path === '/api/runs') return Response.json([{ id: 'live', channelId: 'inbox', status: 'running', input: 'With run' }]);
    if (path === '/api/runs/live/events') return Response.json([]);
    if (path.startsWith('/api/runs/live/events?')) return new Response('event: run-end\n\n');
    if (path === '/api/channels/inbox/messages') return Response.json([
      message('Older', older), message('Just before midnight', yesterday, 23 * 60 + 58), message('First today', today),
      message('Grouped', today, 5), message('Gap', today, 11),
      message('With run', today, 12, 'live'), message('After run', today, 13), message(markdown, today, 14, '', 'agent'),
    ]);
    return Response.json([]);
  }));
  render(<App />);

  const thread = await screen.findByRole('region', { name: 'Channel thread' });
  const days = within(thread).getAllByRole('heading', { level: 2 });
  expect(days.map(day => day.textContent)).toEqual([
    new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(older), 'Yesterday', 'Today',
  ]);
  const articles = within(thread).getAllByRole('article');
  expect(articles).toHaveLength(8);
  expect(articles.map(article => article.getAttribute('data-grouped'))).toEqual([
    'false', 'false', 'false', 'true', 'false', 'false', 'false', 'false',
  ]);
  expect(within(articles[3]).queryByText('Alex')).not.toBeInTheDocument();
  expect(articles[3]).toHaveAccessibleName(/^Alex,/);
  expect(within(articles[5]).getByRole('button', { name: 'Steer' })).toBeVisible();
  expect(within(articles[7]).getByRole('table').parentElement).toHaveClass('markdown-table');
});
