import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type {
  Agent, Channel, Message, Run, ThreadMessagePage, WorkerTask,
} from '../shared/domain.js';
import { tokenHash } from './auth.js';
import { BoatHarnessAdapter, FakeHarnessAdapter, type HarnessStatus } from './boat.js';
import { parseDelegationCommand, parseWatchOutcome, parseWorkerOutcome } from './harness.js';
import { createApp } from './main.js';
import { FileStore, localOwner, PostgresStore, type Store } from './store.js';
import { Workspace } from './workspace.js';

const ownerToken = 'm5-workspace-owner';
const cleanups: (() => Promise<unknown>)[] = [];
const past = new Date(Date.now() - 3_600_000).toISOString();
const reminder = { kind: 'reminder', audience: 'owner_only', title: 'Renew pass', instructions: 'Renew the museum pass.',
  requestKey: 'reminder', nextDueAt: past } as const;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'pa-m5-'));
  cleanups.push(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function setup({ store, fake, boat, env }: { store?: Store; fake?: FakeHarnessAdapter;
  boat?: BoatHarnessAdapter; env?: NodeJS.ProcessEnv } = {}) {
  const app = await createApp({
    store: store ?? await FileStore.open(await directory()),
    fake: fake ?? new FakeHarnessAdapter(0), boat, env: { PERSONAL_AGENT_AUTH_TOKEN: ownerToken, ...env },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Expected HTTP server port.');
  const url = `http://127.0.0.1:${address.port}/api`;
  async function stop() {
    await app.worker.stop();
    await app.voice.close();
    if (app.server.listening) {
      const closed = once(app.server, 'close');
      app.server.close();
      app.server.closeAllConnections();
      await closed;
    }
    await app.notifications.close();
  }
  cleanups.push(stop);

  function request(path: string, method = 'GET', body?: unknown, token = ownerToken, extra?: HeadersInit) {
    const headers = new Headers(extra);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(url + path, { method, headers, body: JSON.stringify(body) });
  }

  async function mcp(token = ownerToken) {
    const init = await request('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'milestone5', version: '1' },
    } }, token);
    expect(init.status).toBe(200);
    const sessionId = init.headers.get('mcp-session-id');
    if (!sessionId) throw new Error('Expected MCP session ID.');
    await init.json();
    return async (name: string, arguments_: unknown = {}) => {
      const result = await read<{ result: { isError?: boolean; content: { text: string }[]; structuredContent?: unknown } }>(
        await request('/mcp', 'POST', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: arguments_ } },
          token, { 'MCP-Session-Id': sessionId }));
      return result.result;
    };
  }

  return { ...app, request, mcp, stop };
}

async function read<T>(response: Response, status = 200): Promise<T> {
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(status);
  return result;
}

const fence = (outcome: unknown, name = 'pa-outcome') => '\x60\x60\x60' + name + '\n' + JSON.stringify(outcome) + '\n\x60\x60\x60';

it('validates structured fences, rejects duplicates, and requires a terminal delegation command', () => {
  const watch = fence({ kind: 'alert', summary: 'Tickets released.' });
  const worker = fence({ kind: 'result', summary: 'The museum opens Sunday.' });
  const command = fence({ recipe: 'research', brief: 'Find the opening hours.' }, 'pa-delegate');
  expect(parseWatchOutcome(watch)).toMatchObject({ kind: 'alert' });
  expect(parseWatchOutcome(watch + '\n' + watch)).toBeUndefined();
  expect(parseWatchOutcome(watch.replace('Tickets released.', ''))).toBeUndefined();
  expect(parseWatchOutcome(fence({ kind: 'no_change', extra: 1 }))).toBeUndefined();
  expect(parseWorkerOutcome(worker)).toMatchObject({ kind: 'result' });
  expect(parseWatchOutcome(worker)).toBeUndefined();
  expect(parseWorkerOutcome(watch)).toBeUndefined();
  expect(parseDelegationCommand('Intro\n' + command + '\n')).toMatchObject({ recipe: 'research' });
  expect(parseDelegationCommand(command + '\nTrailing text')).toBeUndefined();
  expect(parseDelegationCommand(fence({ recipe: 'unlisted', brief: 'Plan' }, 'pa-delegate'))).toBeUndefined();
});

it('isolates Personal channels from invitations, members and agent tokens', async () => {
  const app = await setup();
  const { request } = app;
  const { code } = await read<{ code: string }>(await request('/channels/inbox/invites', 'POST', {}), 201);
  const member = await read<{ token: string }>(await request('/invites/accept', 'POST', { code, name: 'Alex' }, ''), 201);
  const external = await read<Agent>(await request('/agents', 'POST', { name: 'External', actorKind: 'external_agent' }), 201);
  const minted = await read<{ token: string }>(await request(`/agents/${external.id}/tokens`, 'POST', { label: 'external' }), 201);
  const [personal, again] = await Promise.all([request('/channels/personal', 'POST').then(result => read<Channel>(result)),
    request('/channels/personal', 'POST').then(result => read<Channel>(result))]);
  expect(personal).toMatchObject({ id: again.id, name: 'Personal', slug: 'personal', personalOnly: true });
  await read(await request(`/channels/${personal.id}/invites`, 'POST', {}), 403);
  await read(await request(`/channels/${personal.id}/members`, 'POST', {}), 403);
  const staleCode = 'stale-private-invite';
  await app.store.atomic(writer => writer.save('channelInvites', {
    id: 'legacy-invite', workspaceId: localOwner.workspaceId, channelId: personal.id, createdBy: localOwner.ownerId,
    codeHash: tokenHash(staleCode), role: 'member', maxUses: 2, uses: 0, createdAt: past,
  }));
  await read(await request('/invites/accept', 'POST', { code: staleCode }, member.token), 403);
  await read(await request(`/channels/${personal.id}/threads`, 'GET', undefined, minted.token), 403);
  await read(await request(`/agents/${external.id}/tokens`, 'POST', { label: 'private', allowedChannelIds: [personal.id] }), 403);

  const memberChannels = await read<Channel[]>(await request('/channels', 'GET', undefined, member.token));
  expect(memberChannels.map(channel => channel.id)).not.toContain(personal.id);
  const ownerChannels = await read<Channel[]>(await request('/channels'));
  expect(ownerChannels).toContainEqual(expect.objectContaining({ id: personal.id, personalOnly: true }));
});

it('delegates through the harness, REST and MCP with fresh worker sessions and a single Main Agent return', async () => {
  let workerOutput = fence({ kind: 'result', summary: 'Worker result canary' });
  let holdParent = false;
  const adapter = new FakeHarnessAdapter(0, Date.now, (prompt): HarnessStatus => {
    if (prompt.includes('Worker assignment:')) return { state: 'completed', output: workerOutput };
    if (prompt.includes('Worker outcome:')) return { state: 'completed', output: 'The museum opens Sunday.' };
    if (holdParent) return { state: 'running' };
    return { state: 'completed', output: fence({ recipe: 'research', brief: 'Find the museum hours.' }, 'pa-delegate') };
  });
  const submit = vi.spyOn(adapter, 'submit');
  const app = await setup({ fake: adapter });
  const rpc = await app.mcp();
  const tasks = () => app.store.query(reader => reader.find('workerTasks'));
  async function post(text: string) {
    return read<Message>(await app.request('/channels/inbox/threads', 'POST', { content: `@main ${text}` }), 201);
  }
  const original = await post('Find the museum hours.');
  await app.worker.tick();
  await vi.waitFor(async () => expect(await tasks()).toHaveLength(1));
  const [task] = await tasks();
  expect(await read(await app.request('/notifications'))).toEqual([]);
  const threadMessages = async (message: Message) => (await read<ThreadMessagePage>(
    await app.request(`/threads/${message.threadId}/messages`))).messages;
  expect(await threadMessages(original)).toHaveLength(1);
  await app.worker.tick();
  await app.worker.tick();
  expect(await threadMessages(original)).toHaveLength(1);
  expect(await read(await app.request('/notifications'))).toEqual([]);
  expect(await read(await app.request(`/runs/${task.workerRunId}`), 404)).toMatchObject({ error: expect.any(String) });
  const returned = await read<WorkerTask>(await app.request(`/workers/tasks/${task.id}`));
  expect(returned).toMatchObject({ outcome: { kind: 'result', summary: 'Worker result canary' }, returnedAt: expect.any(String) });
  expect(submit.mock.calls.find(([, input]) => input.prompt.includes('Worker assignment:'))?.[1].conversationId).toBeUndefined();
  const runs = await read<Run[]>(await app.request('/runs'));
  expect(runs.map(run => run.purpose)).toEqual(['interactive', 'worker_return']);
  expect(JSON.stringify(runs)).not.toContain('Worker result canary');
  for (let tick = 0; tick < 3; tick++) await app.worker.tick();
  expect(await threadMessages(original)).toMatchObject([{ kind: 'message' }, { content: 'The museum opens Sunday.' }]);
  const workerReturn = submit.mock.calls.find(([, input]) => input.prompt.includes('Worker outcome:'));
  expect(workerReturn?.[1].conversationId).toBeTruthy();
  expect(workerReturn?.[1].prompt).toContain('"summary":"Worker result canary"');
  expect(await app.store.query(reader => reader.find('sessions'))).toHaveLength(1);

  holdParent = true;
  workerOutput = 'unstructured worker output';
  const second = await post('Delegate from the API.');
  const parentRunId = second.dispatchedAgents[0]?.runId;
  const input = { parentRunId, requestKey: 'api', recipe: 'draft', brief: 'Draft a short recap.' };
  const delegated = await read<WorkerTask>(await app.request('/workers/delegate', 'POST', input), 202);
  const duplicate = await rpc('worker_delegate', input);
  expect(JSON.parse(duplicate.content[0].text)).toMatchObject({ id: delegated.id });
  for (let tick = 0; tick < 3; tick++) await app.worker.tick();
  const waiting = await read<WorkerTask>(await app.request(`/workers/tasks/${delegated.id}`));
  expect(waiting.outcome).toMatchObject({ kind: 'could_not_verify', failure: { kind: 'lookup_failed' } });
  expect((await read<Run>(await app.request(`/runs/${waiting.wakeRunId}`))).status).toBe('queued');
  holdParent = false;
  for (let tick = 0; tick < 4; tick++) await app.worker.tick();
  expect(await threadMessages(second)).toMatchObject([{ kind: 'message' }, { content: 'The museum opens Sunday.' }]);
  expect((await read<WorkerTask>(await app.request(`/workers/tasks/${delegated.id}`))).wakeRunId).toBe(waiting.wakeRunId);

  holdParent = true;
  const third = await post('Check depth.');
  const thirdId = third.dispatchedAgents[0]?.runId;
  await app.store.atomic(async writer => {
    const run = await writer.one('runs', { id: thirdId });
    if (!run) throw new Error('Expected parent run.');
    await writer.save('runs', { ...run, depth: 2 });
  });
  await read(await app.request('/workers/delegate', 'POST', { ...input, parentRunId: thirdId }), 422);
  await read(await app.request('/workers/delegate', 'POST', { ...input, parentRunId: waiting.wakeRunId }), 422);
}, 15_000);

it('hardens run submission projection, worker owner auth, and cancelled parents', async () => {
  let holdParent = false;
  const adapter = new FakeHarnessAdapter(0, Date.now, (prompt): HarnessStatus => {
    if (prompt.includes('Worker assignment:')) return { state: 'completed', output: fence({ kind: 'result', summary: 'Late worker output' }) };
    if (holdParent) return { state: 'running' };
    return { state: 'completed', output: 'Done.' };
  });
  const submit = vi.spyOn(adapter, 'submit');
  const app = await setup({ fake: adapter });
  const { request } = app;

  const runBody = { channelId: 'inbox', input: 'Ping', idempotencyKey: 'retry-check' };
  const submitted = await read<Run>(await request('/runs', 'POST', runBody), 202);
  await app.worker.tick();
  const retried = await read<Run>(await request('/runs', 'POST', runBody), 202);
  expect(submitted.id).toBe(retried.id);
  expect(retried).not.toHaveProperty('dispatchPacket');

  const { code } = await read<{ code: string }>(await request('/channels/inbox/invites', 'POST', {}), 201);
  const member = await read<{ token: string; user: { id: string } }>(await request('/invites/accept', 'POST', { code, name: 'Sam' }, ''), 201);
  await read(await request('/channels/inbox/agents/main-personal-agent/policy', 'PUT', { invokePolicy: 'channel_members' }));
  holdParent = true;
  const memberTrigger = await read<Message>(await request('/channels/inbox/threads', 'POST', { content: '@main help' }, member.token), 201);
  const memberParentId = memberTrigger.dispatchedAgents[0]?.runId;
  await read(await request('/workers/delegate', 'POST', {
    parentRunId: memberParentId, requestKey: 'member-try', recipe: 'research', brief: 'Leak',
  }, member.token), 403);

  const cancelRoot = await read<Message>(await request('/channels/inbox/threads', 'POST', { content: '@main cancel me' }), 201);
  const cancelParentId = cancelRoot.dispatchedAgents[0]?.runId;
  const task = await read<WorkerTask>(await request('/workers/delegate', 'POST', {
    parentRunId: cancelParentId, requestKey: 'cancelled-parent', recipe: 'research', brief: 'Look up hours',
  }), 202);
  await read(await request(`/runs/${cancelParentId}/cancel`, 'POST'));
  for (let tick = 0; tick < 4; tick++) await app.worker.tick();
  const settledTask = await read<WorkerTask>(await request(`/workers/tasks/${task.id}`));
  expect(settledTask.outcome).toMatchObject({ kind: 'result', summary: 'Late worker output' });
  expect(settledTask.wakeRunId).toBeUndefined();
  expect(settledTask.returnedAt).toEqual(expect.any(String));
  expect((await read<ThreadMessagePage>(await request(`/threads/${cancelRoot.threadId}/messages`))).messages).toHaveLength(1);
  expect(submit).toHaveBeenCalled();
}, 15_000);

it('dispatches pi watch and worker turns as fresh Boat conversations without widget instructions', async () => {
  const path = await directory();
  const ids = { 'main-personal-agent': 'box', 'main-dev': 'dev-box' };
  const env = {
    PERSONAL_AGENT_HARNESS: 'boat', BOAT_API_KEY: 'test', BOAT_DEV_HARNESS: 'claude',
    BOAT_WORKER_SANDBOX_ID: 'worker-box', BOAT_WORKER_MODEL: 'worker-model', BOAT_WORKER_HARNESS: 'claude',
  };
  await FileStore.open(path, 'fake', {}, {});
  const store = await FileStore.open(path, 'boat', ids, env);
  const agents = await new Workspace(store, 'boat').agents(localOwner);
  expect(agents).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'main-personal-agent', harness: 'pi' }),
    expect.objectContaining({ id: 'main-dev', harness: 'claude' }),
  ]));
  const bodySchema = z.object({ provider: z.string(), new: z.boolean().optional(), prompt: z.string(), model: z.string().optional() });
  const prompts: (z.infer<typeof bodySchema> & { url: string })[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/prompt')) {
      prompts.push({ ...bodySchema.parse(JSON.parse(String(init?.body))), url });
      return Response.json({ promptId: `prompt-${prompts.length}`, conversationId: `conversation-${prompts.length}` });
    }
    if (url.includes('/prompts/')) return Response.json({ promptRun: { done: false } });
    if (url.includes('/events')) return Response.json({ events: [] });
    return Response.json({ sandbox: { state: 'ready' } });
  };
  const app = await setup({ store, boat: new BoatHarnessAdapter(env, { fetch: fetcher }), env });
  const parent = await read<Message>(await app.request('/channels/inbox/threads', 'POST', { content: '@main coordinate.' }), 201);
  await read(await app.request('/workers/delegate', 'POST', {
    parentRunId: parent.dispatchedAgents[0]?.runId, requestKey: 'boat-child', recipe: 'draft', brief: 'Write a recap.',
  }), 202);
  await app.commitments.create(localOwner, { ...reminder, kind: 'watch', intervalSeconds: 600 });
  await app.commitments.processDue();
  await app.worker.tick();
  expect(prompts).toHaveLength(3);
  const isolated = prompts.filter(input => input.prompt.includes('pa-outcome'));
  expect(isolated).toHaveLength(2);
  for (const prompt of isolated) {
    expect(prompt).toMatchObject({ provider: 'pi', new: true });
    expect(prompt.prompt).not.toContain('UI blocks');
    expect(prompt.prompt).not.toContain('ui-blocks');
  }
  expect(await store.query(reader => reader.find('sessions'))).toHaveLength(1);
  const rpc = await app.mcp();
  expect(await rpc('subscription_create', { subscription: {
    audience: 'owner_only', scheduleKind: 'interval', nextDueAt: past, intervalSeconds: 300,
    action: { kind: 'run_worker', recipe: 'browse', instructions: 'Check the schedule' },
  } })).toMatchObject({ content: [{ text: expect.stringContaining('run_worker') }] });
  await app.worker.tick();
  expect(prompts).toHaveLength(4);
  expect(prompts.at(-1)).toMatchObject({
    provider: 'claude', model: 'worker-model', new: true, url: expect.stringContaining('/worker-box/'),
  });
  expect(await store.query(reader => reader.find('sessions'))).toHaveLength(1);

  await app.stop();
  const override = await FileStore.open(path, 'boat', ids, { ...env, BOAT_PERSONAL_HARNESS: 'opencode' });
  expect((await new Workspace(override, 'boat').agents(localOwner)).find(agent => agent.id === 'main-personal-agent'))
    .toMatchObject({ harness: 'opencode' });
});

const databaseUrl = process.env.PERSONAL_AGENT_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
it.skipIf(!databaseUrl)('claims PostgreSQL occurrences once across pools and persists Brain and worker rows', async () => {
  if (!databaseUrl) return;
  const schema = 'pa_m5_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  await pool.query(`CREATE SCHEMA "${schema}"`);
  cleanups.push(async () => {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pool.end();
  });
  const left = await PostgresStore.open(isolated.href);
  cleanups.push(() => left.close());
  const right = await PostgresStore.open(isolated.href);
  cleanups.push(() => right.close());
  const app = await setup({ store: left });
  const another = await setup({ store: right });
  const item = await app.commitments.create(localOwner, reminder);
  const timestamp = new Date().toISOString();
  await Promise.all([app.commitments.processDue(timestamp), another.commitments.processDue(timestamp)]);
  expect(await right.query(reader => reader.find('commitmentOccurrences', { commitmentId: item.id }))).toMatchObject([{ state: 'settled' }]);
  expect(await right.query(reader => reader.find('notifications'))).toHaveLength(1);
  await app.brain.update(localOwner, 'MEMORY.md', { content: 'Postgres memory', expectedVersion: 1, audience: 'owner_only' });
  expect(await another.brain.get(localOwner, 'MEMORY.md')).toMatchObject({ content: 'Postgres memory', version: 2 });
  const parent = await read<Message>(await app.request('/channels/inbox/threads', 'POST', { content: '@main plan.' }), 201);
  const task = await read<WorkerTask>(await app.request('/workers/delegate', 'POST', {
    parentRunId: parent.dispatchedAgents[0]?.runId, recipe: 'draft', brief: 'Make a plan.',
  }), 202);
  expect(await another.workers.getTask(localOwner, task.id)).toMatchObject({ recipe: 'draft' });
});
