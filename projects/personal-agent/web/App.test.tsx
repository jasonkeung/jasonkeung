// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { App } from './App.js';

const getAnimations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  if (getAnimations) Object.defineProperty(Element.prototype, 'getAnimations', getAnimations);
  else Reflect.deleteProperty(Element.prototype, 'getAnimations');
});

it('loads channels and submits a prompt through the named controls', async () => {
  const timestamps = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const fields = { ...timestamps, instructions: '', surfaceType: 'doc', surfaceState: {} };
  const channels = [
    { ...fields, id: 'inbox', name: 'Inbox', slug: 'inbox', description: 'A place to start anything.' },
    { ...fields, id: 'research', name: 'Research', slug: 'research', description: 'Collect findings.' },
  ];
  let sent: Record<string, unknown> | undefined;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/channels') return Response.json(channels);
    if (path === '/api/targets') return Response.json([
      { id: 'main-personal-agent', name: 'Personal agent', enabled: true, harness: 'codex', adapter: 'fake' },
    ]);
    if (path === '/api/runs' && options?.method === 'POST') {
      sent = JSON.parse(String(options.body));
      return Response.json({ id: 'run' }, { status: 202 });
    }
    if (path === '/api/channels/research/messages' && sent) {
      return Response.json([
        { ...timestamps, id: 'prompt', runId: 'run', authorType: 'user', authorName: 'You', content: sent.input, uiBlocks: [] },
        { ...timestamps, id: 'answer', runId: 'run', authorType: 'agent', authorName: 'Personal agent', content: '**Local run complete**',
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
    channelId: 'research', targetId: 'main-personal-agent', input: 'Compare the sources',
    idempotencyKey: expect.any(String), newConversation: true,
  }));
  expect(await screen.findByText('Local run complete')).toBeVisible();
  expect(screen.getByText('Prompt received')).toBeVisible();
  expect(fresh).toHaveAttribute('aria-pressed', 'false');
});

it('signs in using the hash, persists across remounts, and signs out', async () => {
  const secret = 'phone+token/with=encoding';
  const channel = { id: 'inbox', name: 'Inbox', slug: 'inbox', surfaceType: 'none', surfaceState: {} };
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

it('navigates Home, Chat and Brain on mobile and sends with composer options', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(width < 768px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('CSS', { ...CSS, supports: (property: string, value: string) => property === 'field-sizing' && value === 'content' });
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] });
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const fields = { surfaceType: 'doc', surfaceState: {}, instructions: '' };
  const channels = [
    { ...fields, id: 'research', name: 'Research', slug: 'research', description: 'Collect findings.' },
    { ...fields, id: 'inbox', name: 'Inbox', slug: 'inbox', description: 'A place to start anything.' },
  ];
  const targets = [
    { id: 'main-personal-agent', name: 'Personal agent', enabled: true, harness: 'codex', adapter: 'fake' },
    { id: 'writer', name: 'Writer', enabled: true, harness: 'claude', adapter: 'boat' },
    { id: 'offline', name: 'Offline', enabled: false, harness: 'codex', adapter: 'boat' },
  ];
  let sent: Record<string, unknown> | undefined;
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/channels' && options?.method === 'POST') {
      const { name } = JSON.parse(String(options.body));
      const channel = { ...fields, id: 'project', slug: 'project', name, description: '' };
      channels.push(channel);
      return Response.json(channel, { status: 201 });
    }
    if (path === '/api/channels') return Response.json(channels);
    if (path === '/api/targets') return Response.json(targets);
    if (path === '/api/runs' && options?.method === 'POST') {
      sent = JSON.parse(String(options.body));
      return Response.json({ id: 'run' }, { status: 202 });
    }
    return Response.json([]);
  }));
  render(<App />);

  expect(await screen.findByRole('textbox', { name: 'Message Inbox' })).toHaveAttribute('rows', '1');
  expect(screen.queryByRole('navigation', { name: 'Workspace views' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back to channels' }));
  const home = screen.getByRole('navigation', { name: 'Workspace navigation' });
  const tabs = screen.getByRole('navigation', { name: 'Workspace views' });
  expect(within(tabs).getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  expect(within(home).getByRole('button', { name: 'Inbox' })).toHaveAccessibleDescription('A place to start anything.');
  expect(within(home).getByRole('button', { name: /Offline/ })).toBeDisabled();
  fireEvent.click(within(home).getByRole('button', { name: 'Research' }));
  await screen.findByRole('textbox', { name: 'Message Research' });

  fireEvent.click(screen.getByRole('button', { name: 'Open channel brain' }));
  expect(screen.getByRole('heading', { name: 'Research · Brain' })).toHaveFocus();
  expect(screen.getByRole('tab', { name: 'Live doc' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('tab', { name: 'Memory' }));
  expect(await screen.findByRole('textbox', { name: 'Channel instructions' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  expect(screen.getByRole('textbox', { name: 'Message Research' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Open channel brain' }));
  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
  fireEvent.click(screen.getByRole('button', { name: 'New channel' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Channel name' }), { target: { value: 'Project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create channel' }));

  const composer = await screen.findByRole('textbox', { name: 'Message Project' });
  const options = screen.getByRole('button', { name: 'Composer options' });
  fireEvent.click(options);
  let sheet = await screen.findByRole('dialog', { name: 'Composer options' });
  expect(sheet).toHaveAttribute('data-presentation', 'sheet');
  const writer = within(sheet).getByRole('button', { name: /Writer/ });
  fireEvent.click(writer);
  expect(writer).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(within(sheet).getByRole('button', { name: 'New conversation' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(options).toHaveTextContent('Writer · claude');
  expect(within(options).getByText('New')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Remove new conversation' }));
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
    channelId: 'project', targetId: 'writer', input: 'Draft a plan', newConversation: true,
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
      { id: 'inbox', name: 'Inbox', slug: 'inbox', surfaceType: 'none', surfaceState: {} },
    ]);
    if (path === '/api/runs') return Response.json([{ id: 'live', channelId: 'inbox', status: 'running' }]);
    if (path.startsWith('/api/runs/live/events')) return new Response('event: run-end\n\n');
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
