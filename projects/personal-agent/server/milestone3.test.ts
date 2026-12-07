import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Agent, AgentToken, ChannelAccess, InboxItem, Message, Notification, Run, WorkspaceUser } from '../shared/domain.js';
import { FakeHarnessAdapter } from './boat.js';
import { createApp } from './main.js';

const ownerToken = 'test-owner';
let directory: string;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pa-m3-'));
  app = await createApp({
    env: { NODE_ENV: 'production', PERSONAL_AGENT_AUTH_TOKEN: ownerToken, PERSONAL_AGENT_DATA_DIR: directory },
    fake: new FakeHarnessAdapter(1000),
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Expected HTTP server port.');
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await app.worker.stop();
  const closed = once(app.server, 'close');
  app.server.close();
  app.server.closeAllConnections();
  await closed;
  await app.notifications.close();
  await rm(directory, { recursive: true, force: true });
});

function request(path: string, method = 'GET', body?: unknown, token = ownerToken, headers: HeadersInit = {}) {
  const requestHeaders = new Headers(headers);
  if (token) requestHeaders.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) requestHeaders.set('Content-Type', 'application/json');
  return fetch(base + path, { method, headers: requestHeaders, body: JSON.stringify(body) });
}

async function read<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

const invitePath = (channel = 'inbox') => `/api/channels/${channel}/invites`;
const createInvite = async (channel = 'inbox', body = {}) =>
  read<{ code: string; invite: { id: string } }>(await request(invitePath(channel), 'POST', body), 201);
const accept = (code: string, name = 'Alex') => request('/api/invites/accept', 'POST', { code, name }, '');
const post = async (channelId: string, content: string, token = ownerToken) =>
  read<Message>(await request(`/api/channels/${channelId}/threads`, 'POST', { content }, token), 201);
const external = async (token: string, name = 'Ext Agent') =>
  read<Agent>(await request('/api/agents', 'POST', { name, actorKind: 'external_agent' }, token), 201);
const mint = async (owner: string, agentId: string, channels: string[]) =>
  read<{ token: string; record: AgentToken }>(await request(`/api/agents/${agentId}/tokens`, 'POST',
    { label: 'Claude', allowedChannelIds: channels }, owner), 201);

async function watch(token: string) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Expected event stream.');
  const decoder = new TextDecoder();
  let frames = '';
  const reading = (async () => {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      frames += decoder.decode(next.value, { stream: true });
    }
  })().catch(error => {
    if (!controller.signal.aborted) throw error;
  });
  return { frames: () => frames, close: async () => { controller.abort(); await reading; reader.releaseLock(); } };
}

it('atomically accepts single-use invites and revokes member, agent, notification and SSE access', async () => {
  const { code } = await createInvite();
  const attempts = await Promise.all([accept(code), accept(code, 'Other')]);
  const success = attempts.find(response => response.status === 201);
  expect(attempts.map(response => response.status).sort()).toEqual([201, 404]);
  if (!success) throw new Error('Expected invite acceptance.');
  const { token, user, channelId } = await read<{ token: string; user: WorkspaceUser; channelId: string }>(success, 201);
  expect(token).toMatch(/^pa_usr_/);
  expect(channelId).toBe('inbox');
  expect(user).not.toHaveProperty('tokenHash');
  const { members, invites } = await read<ChannelAccess>(await request('/api/channels/inbox/members'));
  expect(members).toEqual(expect.arrayContaining([expect.objectContaining({ userId: 'local', role: 'owner' }),
    expect.objectContaining({ userId: user.id, role: 'member' })]));
  expect(invites).toEqual([]);
  expect(await read(await request('/api/channels', 'GET', undefined, token))).toEqual([expect.objectContaining({ id: channelId })]);
  expect((await request('/api/channels/research/threads', 'GET', undefined, token)).status).toBe(404);
  expect((await request('/api/channels/inbox/invites', 'POST', {}, token)).status).toBe(403);
  expect((await request('/api/channels/inbox/members/local', 'DELETE')).status).toBe(409);

  expect((await request('/api/agents', 'POST', { name: 'Boat', sandboxMode: 'existing', sandboxId: 'private' }, token)).status).toBe(403);
  const agent = await external(token);
  expect((await request(`/api/agents/${agent.id}/tokens`)).status).toBe(404);
  expect((await request(`/api/agents/${agent.id}/tokens`, 'POST', { allowedChannelIds: ['research'] }, token)).status).toBe(404);
  const agentGrant = await mint(token, agent.id, [channelId]);
  const humanEvents = await watch(token);
  const agentEvents = await watch(agentGrant.token);
  try {
    const friendPost = await post(channelId, 'Hello from a friend', token);
    expect(friendPost).toMatchObject({ actorId: user.id, authorName: user.name, actorType: 'human' });
    const root = await post(channelId, 'Hello @ext-agent');
    const hidden = await post('research', 'Private research');
    await vi.waitFor(() => {
      expect(humanEvents.frames()).toContain(root.id);
      expect(agentEvents.frames()).toContain(root.id);
    });
    expect(humanEvents.frames()).not.toContain(hidden.id);
    expect(agentEvents.frames()).not.toContain(hidden.id);
    expect((await request(`/api/threads/${hidden.threadId}/messages`, 'GET', undefined, token)).status).toBe(404);
    const alerts = await read<Notification[]>(await request('/api/notifications', 'GET', undefined, token));
    expect(alerts).toEqual([expect.objectContaining({ messageId: root.id, channelId })]);

    expect((await request(`/api/channels/inbox/members/${user.id}`, 'DELETE')).status).toBe(200);
    const afterRemoval = await post(channelId, 'After removal @ext-agent');
    expect(afterRemoval.dispatchedAgents).toEqual([]);
    await vi.waitFor(() => expect(humanEvents.frames()).toContain('"entityId":"access"'));
    for (const bearer of [token, agentGrant.token]) {
      expect((await request('/api/channels/inbox/threads', 'GET', undefined, bearer)).status).toBe(404);
      expect((await request(`/api/threads/${root.threadId}/messages`, 'POST', { content: 'No longer allowed' }, bearer)).status).toBe(404);
      expect(await read(await request('/api/inbox', 'GET', undefined, bearer))).toEqual([]);
      expect(await read(await request('/api/notifications', 'GET', undefined, bearer))).toEqual([]);
      expect((await request(`/api/notifications/${alerts[0].id}/read`, 'POST', undefined, bearer)).status).toBe(404);
    }
    expect(humanEvents.frames()).not.toContain(afterRemoval.id);
    expect(agentEvents.frames()).not.toContain(afterRemoval.id);
  } finally {
    await Promise.all([humanEvents.close(), agentEvents.close()]);
  }
});

it('rejects expired and revoked invite links and rate-limits unauthenticated acceptance', async () => {
  const revoked = await createInvite();
  await request(`${invitePath()}/${revoked.invite.id}`, 'DELETE');
  expect((await accept(revoked.code)).status).toBe(404);
  const expired = await createInvite('inbox', { expiresInHours: 0.0000001 });
  expect((await accept(expired.code)).status).toBe(404);
  const attempts = await Promise.all(Array.from({ length: 19 }, () => accept('wrong')));
  expect(attempts.filter(response => response.status === 429)).toHaveLength(1);
});

it('applies channel invocation policy to mentions, direct submissions and steering', async () => {
  const { code } = await createInvite();
  const { token } = await read<{ token: string }>(await accept(code), 201);
  const blocked = await post('inbox', 'Ask @main', token);
  expect(blocked.dispatchedAgents).toEqual([expect.objectContaining({
    agentId: 'main-personal-agent', status: 'forbidden', error: 'Only the agent owner can invoke this agent in this channel.',
  })]);
  expect(await read(await request('/api/runs'))).toEqual([]);
  const policy = '/api/channels/inbox/agents/main-personal-agent/policy';
  expect((await request(policy, 'PUT', { invokePolicy: 'channel_members' }, token)).status).toBe(403);
  expect((await request('/api/runs', 'POST', { channelId: 'inbox', agentId: 'main-personal-agent', input: 'Start run' }, token)).status).toBe(403);
  expect((await request(policy, 'PUT', { invokePolicy: 'channel_members' })).status).toBe(200);
  const permitted = await post('inbox', 'Ask @main again', token);
  const runId = permitted.dispatchedAgents[0]?.runId;
  expect(permitted.dispatchedAgents[0]?.status).toBe('received');
  expect(runId).toBeTruthy();
  await vi.waitFor(async () => {
    const run = await read<Run>(await request(`/api/runs/${runId}`, 'GET', undefined, token));
    expect(run.status).toBe('running');
  });
  expect((await request(`/api/runs/${runId}/steer`, 'POST', { message: 'Keep going' }, token)).status).toBe(200);
  expect((await request(policy, 'PUT', { invokePolicy: 'owner_only' })).status).toBe(200);
  expect((await request(`/api/runs/${runId}/steer`, 'POST', { message: 'Blocked now' }, token)).status).toBe(403);
});

async function mcp(token: string) {
  const headers = { Accept: 'application/json, text/event-stream' };
  const init = await request('/api/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Milestone test', version: '1' },
  } }, token, headers);
  expect(await read(init)).toMatchObject({ id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } });
  const sessionId = init.headers.get('MCP-Session-Id');
  if (!sessionId) throw new Error('Expected an MCP session.');
  const sessionHeaders = { ...headers, 'MCP-Session-Id': sessionId, 'MCP-Protocol-Version': '2025-11-25' };
  const initialized = await request('/api/mcp', 'POST', { jsonrpc: '2.0', method: 'notifications/initialized' }, token, sessionHeaders);
  expect(initialized.status).toBe(202);
  expect(await initialized.text()).toBe('');
  let id = 1;
  const rpc = (method: string, params?: unknown) =>
    request('/api/mcp', 'POST', { jsonrpc: '2.0', id: ++id, method, params }, token, sessionHeaders);
  return {
    rpc, headers: sessionHeaders,
    async invoke<T>(name: string, args: unknown = {}, error = false): Promise<T> {
      const { result } = await read<{ result: { isError?: boolean; content: [{ text: string }] } }>(
        await rpc('tools/call', { name, arguments: args }));
      expect(Boolean(result.isError)).toBe(error);
      return JSON.parse(error ? JSON.stringify(result.content[0].text) : result.content[0].text);
    },
  };
}

it('uses a scoped agent token for MCP inbox pickup, attributed replies and widget interactions', async () => {
  const { code } = await createInvite();
  const { token: member, user } = await read<{ token: string; user: WorkspaceUser }>(await accept(code), 201);
  const agent = await external(member);
  expect(agent).toMatchObject({ adapter: 'external', harness: 'mcp', ownerUserId: user.id });
  expect(agent).not.toHaveProperty('sandboxId');
  const { token, record } = await mint(member, agent.id, ['inbox']);
  expect(token).toMatch(/^pa_agt_/);
  expect(record).not.toHaveProperty('tokenHash');
  const sibling = await external(member, 'Other Agent');
  const root = await post('inbox', '@ext-agent @other-agent please review');
  const hidden = await post('research', '@ext-agent private');
  expect(root.dispatchedAgents).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: agent.id, status: 'queued_inbox' })]));
  expect(hidden.dispatchedAgents).toEqual([]);
  expect(await read(await request('/.well-known/oauth-protected-resource', 'GET', undefined, '')))
    .toMatchObject({ resource: `${base}/api/mcp`, bearer_methods_supported: ['header'] });
  expect((await request('/api/mcp', 'GET', undefined, '')).status).toBe(401);
  expect((await request('/api/mcp', 'GET', undefined, token, { Origin: 'https://other.invalid' })).status).toBe(403);
  const client = await mcp(token);
  const human = await mcp(member);
  expect(await human.invoke('board_whoami')).toMatchObject({ actorId: user.id, actorType: 'human' });
  const owner = await mcp(ownerToken);
  expect(await owner.invoke('board_whoami')).toMatchObject({ actorId: 'local', role: 'owner' });
  expect((await request('/api/mcp', 'GET', undefined, token, client.headers)).status).toBe(405);
  expect((await request('/api/mcp', 'GET', undefined, member, client.headers)).status).toBe(404);
  expect(await read(await client.rpc('ping'))).toMatchObject({ result: {} });
  const listed = await read<{ result: { tools: { name: string; inputSchema: unknown }[] } }>(await client.rpc('tools/list'));
  expect(listed.result.tools.filter(tool => tool.name.startsWith('board_'))).toHaveLength(12);
  expect(listed.result.tools.every(tool => tool.inputSchema)).toBe(true);
  expect(await client.invoke('board_whoami')).toMatchObject({ allowedChannelIds: ['inbox'], actorId: agent.id, ownerId: user.id });
  expect(await client.invoke('board_list_channels')).toEqual([expect.objectContaining({ id: 'inbox' })]);
  expect(await client.invoke('board_list_threads', { channelId: 'inbox' })).toEqual([expect.objectContaining({ id: root.threadId })]);
  expect(await client.invoke('board_read_thread', { threadId: hidden.threadId }, true)).toContain('Channel not found');
  const [item] = await client.invoke<InboxItem[]>('board_get_inbox');
  expect(item).toMatchObject({ targetId: agent.id, status: 'pending', messageId: root.id, mentionedBy: 'local' });
  expect(await client.invoke('board_get_inbox', { agentId: sibling.id }, true)).toContain('Agent not found');
  expect(await read(await request('/api/inbox', 'GET', undefined, token))).toEqual([item]);
  expect(await client.invoke('board_read_thread', { threadId: root.threadId, limit: 1 }))
    .toMatchObject({ root: { id: root.id }, widgetStates: [], replies: [] });
  const created = await client.invoke<Message>('board_post_message', { channelId: 'inbox', content: 'Agent started a thread' });
  expect(created).toMatchObject({ actorType: 'external_agent', actorId: agent.id, authorName: 'Ext Agent (via Alex)' });
  const reply = await client.invoke<Message>('board_post_reply', {
    threadId: root.threadId, content: 'Review complete', uiBlocks: [{ id: 'checks', type: 'checklist', title: 'Review',
      items: [{ id: 'done', label: 'Reviewed', done: false }] }],
  });
  expect(reply).toMatchObject({ actorType: 'external_agent', ownerUserId: user.id, uiBlocks: [{ id: 'checks' }] });
  expect(await client.invoke('board_interact_widget', {
    threadId: root.threadId, blockId: 'checks', action: 'toggle_checklist', patch: { itemId: 'unknown' },
  }, true)).toContain('Checklist item not found');
  await client.invoke('board_interact_widget', {
    threadId: root.threadId, blockId: 'checks', action: 'toggle_checklist', patch: { itemId: 'done' },
  });
  expect(await client.invoke('board_read_thread', { threadId: root.threadId })).toMatchObject({
    replies: [expect.objectContaining({ id: reply.id }), expect.objectContaining({ kind: 'widget_event' })],
    widgetStates: [{ blockId: 'checks', version: 1, state: { done: { done: true } } }],
  });
  expect(await client.invoke('board_resolve_thread', { threadId: root.threadId, resolved: true })).toMatchObject({ resolvedBy: agent.id });
  expect(await client.invoke('board_ack_inbox', { inboxId: item.id })).toMatchObject({ status: 'acked' });
  expect(await client.invoke('board_get_inbox')).toEqual([]);
  expect(await read(await request(`/api/inbox/${item.id}/ack`, 'POST', undefined, token))).toMatchObject({ status: 'acked' });
  expect((await request('/api/mcp', 'DELETE', undefined, token, client.headers)).status).toBe(204);
  expect((await client.rpc('ping')).status).toBe(404);
  expect((await request(`/api/agents/${agent.id}/tokens/${record.id}`, 'DELETE', undefined, member)).status).toBe(200);
  expect((await request('/api/channels', 'GET', undefined, token)).status).toBe(401);
});

it('notifies channel members on roots and only thread participants on replies and widgets', async () => {
  const { code } = await createInvite('inbox', { maxUses: 2 });
  const alex = await read<{ token: string }>(await accept(code, 'Alex'), 201);
  const beth = await read<{ token: string }>(await accept(code, 'Beth'), 201);
  const message = await read<Message>(await request('/api/channels/inbox/threads', 'POST', {
    content: 'Checklist for review', uiBlocks: [{ id: 'check', type: 'checklist', title: 'Review',
      items: [{ label: 'Read the draft', done: false }] }],
  }), 201);
  const path = `/api/threads/${message.threadId}`;
  const alerts = async (token: string) => read<Notification[]>(await request('/api/notifications', 'GET', undefined, token));
  expect(await alerts(alex.token)).toMatchObject([{ kind: 'thread_root' }]);
  expect(await alerts(beth.token)).toMatchObject([{ kind: 'thread_root' }]);
  expect(await alerts(ownerToken)).toEqual([]);
  await read(await request(`${path}/messages`, 'POST', { content: 'I can review' }, alex.token), 201);
  expect(await alerts(ownerToken)).toMatchObject([{ kind: 'thread_reply' }]);
  expect(await alerts(beth.token)).toHaveLength(1);
  await read(await request(`${path}/widgets/check/interact`, 'POST',
    { action: 'toggle_checklist', patch: { itemId: '0' } }), 201);
  expect(await alerts(alex.token)).toMatchObject([{ kind: 'widget_event' }, { kind: 'thread_root' }]);
  expect(await alerts(beth.token)).toHaveLength(1);
  await read(await request(`${path}/messages`, 'POST', { content: 'What do you think, @beth?' }), 201);
  expect(await alerts(beth.token)).toMatchObject([{ kind: 'mention' }, { kind: 'thread_root' }]);
});
