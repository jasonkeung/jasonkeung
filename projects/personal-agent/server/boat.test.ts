import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { Agent } from '../shared/domain.js';
import { BoatHarnessAdapter, FakeHarnessAdapter, type HarnessInput } from './boat.js';
import { RunService } from './runs.js';
import { appendEvent, FileStore, localOwner } from './store.js';

type Call = { method: string; url: URL; body?: Record<string, unknown>; authorization?: string };
type Reply = { status?: number; body?: unknown };
const cleanups: (() => Promise<unknown>)[] = [];
const handle = { sandboxId: 'bx_test', conversationId: 'conv / ?&', promptId: 'prompt-2' };
const target: Agent = {
  id: 'main-personal-agent', workspaceId: 'local', name: 'Main', description: '',
  adapter: 'boat', harness: 'codex', sandboxId: handle.sandboxId, maxDepth: 2, enabled: true,
  config: {}, createdAt: '', updatedAt: '',
};
const path = `/api/v1/sandboxes/${handle.sandboxId}`;
const input: HarnessInput = {
  prompt: 'Summarize the tests.',
  correlationToken: 'lookup-token',
};
const event = (type: string, taskId: string | null, data: object, id?: string) =>
  ({ id, type, taskId, data, conversationId: handle.conversationId });

async function mockBoat(reply: (call: Call) => Reply) {
  const calls: Call[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const call: Call = {
      url: new URL(request.url!, 'http://localhost'), method: request.method!,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
      authorization: request.headers.authorization,
    };
    calls.push(call);
    const { status = 200, body } = reply(call);
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const env = {
    BOAT_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/`,
    BOAT_API_KEY: 'test-key',
  };
  return { calls, env };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it('creates Boat sandboxes with default and explicit provisioning options', async () => {
  const { calls, env } = await mockBoat(({ body }) => body?.name === 'Scout'
    ? { status: 201, body: { sandbox: { id: 'bx_scout' } } }
    : { status: 202, body: { id: 'bx_writer' } });
  const boat = new BoatHarnessAdapter(env);
  await expect(boat.createSandbox({ name: 'Scout' })).resolves.toEqual({ sandboxId: 'bx_scout' });
  await expect(boat.createSandbox({ name: 'Writer', type: 'large', ttlSeconds: 2400 })).resolves.toEqual({ sandboxId: 'bx_writer' });
  expect(calls.map(call => [call.method, call.url.pathname, call.authorization, call.body])).toEqual([
    ['POST', '/api/v1/sandboxes', 'Bearer test-key', { name: 'Scout', type: 'default', ttlSeconds: 3600 }],
    ['POST', '/api/v1/sandboxes', 'Bearer test-key', { name: 'Writer', type: 'large', ttlSeconds: 2400 }],
  ]);
});

it('resumes once after archiving and polls through provisioning', async () => {
  const states = ['archiving', 'archived', 'archived', 'provisioning', 'idle'];
  const { calls, env } = await mockBoat(({ method }) => method === 'POST'
    ? { status: 202, body: {} }
    : { body: { sandbox: { state: states.shift() } } });
  const fetcher = vi.fn(fetch);
  const adapter = new BoatHarnessAdapter(env, { fetch: fetcher, pollIntervalMs: 1 });
  expect(new BoatHarnessAdapter({}).apiUrl).toBe('https://boat.dev/api/v1');
  await expect(adapter.ensureReady(target)).resolves.toEqual({ sandboxId: handle.sandboxId });
  expect(calls.map(call => [call.method, call.url.pathname])).toEqual([
    ['GET', path], ['GET', path], ['POST', `${path}/resume`], ['GET', path], ['GET', path], ['GET', path],
  ]);
  expect(calls[2].body).toEqual({});
  expect(calls.every(call => call.authorization === 'Bearer test-key')).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it('surfaces sandbox failures and bounds readiness polling', async () => {
  let sandbox: object = { state: 'cancelled', error: { message: 'Provisioning stopped' } };
  const { env } = await mockBoat(() => ({ body: { sandbox } }));
  await expect(new BoatHarnessAdapter(env).ensureReady(target)).rejects.toThrow('Provisioning stopped');
  sandbox = { state: 'cloning' };
  await expect(new BoatHarnessAdapter(env, { pollIntervalMs: 1, readyTimeoutMs: 40 }).ensureReady(target))
    .rejects.toThrow('Timed out waiting for Boat sandbox');
});

it('starts or continues a conversation with model defaults and a correlated prompt', async () => {
  const { env, calls } = await mockBoat(() => ({
    status: 202, body: { promptId: handle.promptId, conversationId: handle.conversationId, promptRun: { done: false } },
  }));
  const adapter = new BoatHarnessAdapter({ ...env, BOAT_DEFAULT_MODEL: 'default-model', BOAT_DEFAULT_REASONING_EFFORT: 'high' });
  await expect(adapter.submit({ ...target, config: { model: 'target-model' } }, input)).resolves.toEqual(handle);
  await adapter.submit(target, { ...input, conversationId: handle.conversationId });
  await new BoatHarnessAdapter(env).submit(target, input);
  expect(calls.map(call => call.url.pathname)).toEqual(Array(3).fill(`${path}/prompt`));
  expect(calls[0].body).toEqual({
    provider: 'codex', model: 'target-model', reasoningEffort: 'high', new: true,
    prompt: '[pa-run:lookup-token]\n\nSummarize the tests.',
  });
  expect(calls[1].body).toMatchObject({ model: 'default-model', conversationId: handle.conversationId });
  expect(calls[1].body).not.toHaveProperty('new');
  expect(calls[2].body).toEqual({ provider: 'codex', new: true, prompt: '[pa-run:lookup-token]\n\nSummarize the tests.' });
});

it('polls prompt status and progress and builds the completed tool checklist', async () => {
  let status = 'running';
  let timeline = [
    event('response', 'previous', { content: 'Old reply' }),
    event('prompt', null, { prompt: 'Current prompt' }, handle.promptId),
    event('response', null, { content: 'Working on it', is_streaming: true }),
    event('response', handle.promptId, { tools: [{ use: { id: 'one', name: 'Bash' } }] }),
  ];
  const { calls, env } = await mockBoat(({ url }) =>
    url.pathname.endsWith('/events')
      ? { body: url.searchParams.has('cursor')
        ? { events: timeline.slice(2) }
        : { events: timeline.slice(0, 2), pageInfo: { nextCursor: 'second' } } }
      : { body: { promptRun: { status, done: status !== 'running' } } });
  const adapter = new BoatHarnessAdapter(env);
  expect(await adapter.status(handle)).toEqual({ state: 'running' });
  expect(calls[0].url.pathname).toBe(`${path}/prompts/${handle.promptId}`);
  const first = await adapter.events(handle);
  expect(first.nextCursor).toBe(3);
  expect(first.events.map(item => item.payload.message)).toEqual(['Prompt received by Boat', 'Working on it', 'Tools: Bash']);
  expect(Object.fromEntries(calls[1].url.searchParams)).toEqual({
    conversation: handle.conversationId, sort: 'asc', limit: '200', tools: 'names',
  });
  timeline = [...timeline,
    event('response', handle.promptId, { tools: [
      { use: { id: 'one', name: 'Bash' }, result: { is_error: false } },
      { use: { id: 'two', name: 'Read' }, result: { is_error: true } },
    ] }),
    event('response', handle.promptId, { content: 'Tests passed.' }),
    event('prompt', 'later', { prompt: 'Next task' }),
    event('response', null, { content: 'Unrelated reply' }),
  ];
  status = 'finished';
  expect(await adapter.status(handle)).toEqual({
    state: 'completed', output: 'Tests passed.',
    uiBlocks: [{ type: 'checklist', title: 'Tools used', items: [{ label: 'Bash', done: true }, { label: 'Read', done: false }] }],
  });
  const next = await adapter.events(handle, first.nextCursor);
  expect(next.events.map(item => item.payload.message)).toEqual(['Tools: Bash, Read', 'Tests passed.']);
  expect(await adapter.events(handle, next.nextCursor)).toEqual({ events: [], nextCursor: 5 });

  status = 'interrupted';
  expect(await adapter.status(handle)).toEqual({ state: 'cancelled' });
  status = 'failed';
  timeline.push(event('error', handle.promptId, { message: 'Agent credentials expired' }));
  expect(await adapter.status(handle)).toEqual({ state: 'failed', error: 'Agent credentials expired' });
});

it('keeps a textless follow-up from reusing an earlier prompt response', async () => {
  const { env } = await mockBoat(({ url }) => url.pathname.endsWith('/events')
    ? { body: { events: [
      event('prompt', 'prompt-1', { prompt: 'First prompt' }),
      event('response', 'prompt-1', { content: 'answer to first prompt' }),
      event('prompt', handle.promptId, { prompt: 'Follow-up prompt' }),
    ] } }
    : { body: { promptRun: { status: 'finished', done: true } } });
  const adapter = new BoatHarnessAdapter(env);

  await expect(adapter.status({ ...handle, promptId: 'prompt-1' })).resolves.toEqual({
    state: 'completed', output: 'answer to first prompt', uiBlocks: [],
  });
  await expect(adapter.status(handle)).resolves.toEqual({
    state: 'completed', output: undefined, uiBlocks: [],
  });
});

it('rejects a prompt run response without a boolean done field', async () => {
  const { env } = await mockBoat(() => ({ body: { promptRun: { status: 'finished' } } }));
  await expect(new BoatHarnessAdapter(env).status(handle)).rejects.toThrow(/promptRun.*boolean done/);
});

it.each([
  ['non-array events', { events: {} }, /event page.*events array/],
  ['invalid event record', { events: [null] }, /event record.*string type/],
  ['invalid next cursor', { events: [], pageInfo: { nextCursor: 123 } }, /nextCursor.*string or null/],
])('rejects a Boat event page with %s', async (_name, body, error) => {
  const { env } = await mockBoat(() => ({ body }));
  await expect(new BoatHarnessAdapter(env).events(handle)).rejects.toThrow(error);
});

it('targets all controls using the encoded conversation and recovers only unique prompts', async () => {
  let count = 1;
  const { calls, env } = await mockBoat(({ method }) => method === 'POST' ? { status: 204 } : {
    body: { events: Array.from({ length: count }, () =>
      event('prompt', null, { prompt: '[pa-run:lookup-token]\n\nSummarize the tests.' }, handle.promptId)) },
  });
  const adapter = new BoatHarnessAdapter(env);
  await adapter.steer(handle, 'Check the transcript');
  await adapter.interrupt(handle);
  expect(calls.slice(0, 2).map(call => [call.url.pathname, call.url.search, call.body])).toEqual([
    [`${path}/steer`, `?conversation=${encodeURIComponent(handle.conversationId)}`, { conversation: handle.conversationId, message: 'Check the transcript' }],
    [`${path}/interrupt`, `?conversation=${encodeURIComponent(handle.conversationId)}`, { conversation: handle.conversationId }],
  ]);
  await expect(adapter.reconcile(target, 'lookup-token')).resolves.toEqual(handle);
  expect(calls[2].url.search).toBe('?type=prompt&limit=50&sort=desc');
  await expect(adapter.reconcile(target, 'missing')).resolves.toBeUndefined();
  count = 2;
  await expect(adapter.reconcile(target, 'lookup-token')).resolves.toBeUndefined();
});

it('restores a dispatch after restart and uses the completed conversation for scoped follow-ups', async () => {
  let crashedToken = '';
  let sequence = 2;
  const { env, calls } = await mockBoat(({ url, body }) => {
    if (url.pathname.endsWith('/events')) return { body: { events: [
      event('prompt', handle.promptId, { prompt: `[pa-run:${crashedToken}]` }),
      event('response', handle.promptId, { content: 'Recovered output' }),
    ] } };
    if (url.pathname.endsWith('/prompt')) return { status: 202, body: {
      promptId: `prompt-${++sequence}`,
      conversationId: body?.conversationId ?? `new-${sequence}`,
    } };
    if (url.pathname.includes('/prompts/')) return { body: { promptRun: { status: 'finished', done: true } } };
    return { body: { sandbox: { state: 'ready' } } };
  });
  const directory = await mkdtemp(join(tmpdir(), 'pa-boat-test-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const open = () => FileStore.open(directory, 'boat', { [target.id]: handle.sandboxId }, env);
  const adapters = () => ({ boat: new BoatHarnessAdapter(env), fake: new FakeHarnessAdapter() });
  const store = await open();
  const runs = new RunService(store, adapters());
  const stalled = await runs.submitRun(localOwner, { channelId: 'inbox', input: 'Pre-crash submission' });
  crashedToken = stalled.correlationToken;
  await store.transact(state => {
    const run = state.runs.find(item => item.id === stalled.id)!;
    run.status = 'dispatching';
    appendEvent(state, run, 'dispatching', { sandboxId: handle.sandboxId });
  });

  const restarted = new RunService(await open(), adapters());
  await restarted.reconcileInFlightRuns();
  const recovered = await restarted.get(localOwner, stalled.id);
  expect(recovered).toMatchObject({ status: 'running', remoteRun: handle });
  await restarted.processRun(recovered);
  expect(await restarted.get(localOwner, stalled.id)).toMatchObject({ status: 'completed', output: 'Recovered output' });

  const followup = await restarted.submitRun(localOwner, { channelId: 'inbox', input: 'Follow up', idempotencyKey: 'followup' });
  await expect(restarted.submitRun(localOwner, {
    channelId: 'inbox', input: 'Follow up', idempotencyKey: 'followup', newConversation: true,
  })).rejects.toThrow('Idempotency key');
  await restarted.processRun(followup);
  const waiting = await restarted.submitRun(localOwner, { channelId: 'inbox', input: 'Wait for the current turn' });
  await restarted.processRun(waiting);
  expect((await restarted.get(localOwner, waiting.id)).status).toBe('queued');

  for (const fields of [{ channelId: 'research' }, { channelId: 'inbox', newConversation: true }]) {
    const run = await restarted.submitRun(localOwner, { input: 'Start here', ...fields });
    await restarted.processRun(run);
  }
  const submissions = calls.filter(call => call.url.pathname.endsWith('/prompt'));
  expect(submissions[0].body).toMatchObject({
    conversationId: handle.conversationId,
    prompt: `[pa-run:${followup.correlationToken}]\n\nFollow up`,
  });
  expect(submissions.slice(1).map(call => call.body?.new)).toEqual([true, true]);

  const changedSandbox = new RunService(await FileStore.open(directory, 'boat', { [target.id]: 'other-box' }, env), adapters());
  const reset = await changedSandbox.submitRun(localOwner, { channelId: 'inbox', input: 'New sandbox' });
  for (const run of await changedSandbox.activeRuns()) {
    if (run.status === 'running') await changedSandbox.processRun(run);
  }
  await changedSandbox.processRun(reset);
  expect(calls.at(-1)).toMatchObject({
    url: expect.objectContaining({ pathname: '/api/v1/sandboxes/other-box/prompt' }),
    body: expect.objectContaining({ new: true }),
  });
});
