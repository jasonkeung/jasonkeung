import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Channel, Message, Run, RunEvent } from '../shared/domain.js';
import { BoatHarnessAdapter, FakeHarnessAdapter } from './boat.js';
import { createApp } from './main.js';
import { appendEvent } from './store.js';

let directory: string;
let app: Awaited<ReturnType<typeof createApp>> | undefined;
let base: string;
let clock: number;

async function start(env: NodeJS.ProcessEnv = {}) {
  const instance = await createApp({
    env: { ...env, PERSONAL_AGENT_DATA_DIR: directory },
    fake: new FakeHarnessAdapter(20, () => clock),
  });
  app = instance;
  instance.server.listen(0, '127.0.0.1');
  await once(instance.server, 'listening');
  base = `http://127.0.0.1:${(instance.server.address() as AddressInfo).port}`;
  return instance;
}

async function stop() {
  if (!app) return;
  await app.worker.stop();
  const closed = once(app.server, 'close');
  app.server.close();
  app.server.closeAllConnections();
  await closed;
  app = undefined;
}

function request(path: string, method = 'GET', payload?: unknown, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method,
    headers: payload === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
}

async function read<T>(response: Response, status = 200): Promise<T> {
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(status);
  return data;
}

const submit = (fields: Record<string, unknown> = {}) =>
  request('/api/runs', 'POST', { channelId: 'inbox', input: 'Plan the next session', ...fields });

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'personal-agent-'));
  clock = Date.now();
});

afterEach(async () => {
  await stop();
  await rm(directory, { recursive: true, force: true });
});

describe('personal agent API and worker', () => {
  it('persists queued submissions, streams completion, and preserves results after restart', async () => {
    const { worker } = await start();
    const queued = await read<Run>(await submit({ idempotencyKey: 'session' }), 202);
    expect(queued.status).toBe('queued');

    const response = await request(`/api/runs/${queued.id}/events`, 'GET', undefined, { Accept: 'text/event-stream' });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const stream = response.text();

    await worker.tick();
    const running = await read<Run>(await request(`/api/runs/${queued.id}`));
    expect(running).toMatchObject({
      status: 'running',
      remoteRun: { sandboxId: expect.any(String), conversationId: expect.any(String), promptId: expect.any(String) },
    });
    clock += 10;
    await worker.tick();
    clock += 10;
    await worker.tick();
    expect(await stream).toContain('event: run-end');

    const events = await read<RunEvent[]>(await request(`/api/runs/${queued.id}/events`));
    expect(events.map(event => event.kind)).toEqual(['queued', 'dispatching', 'running', 'progress', 'progress', 'completed']);
    expect(events[1].payload.correlationToken).toBe(queued.correlationToken);
    expect(events.map(event => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);

    await stop();
    await start();
    const messages = await read<Message[]>(await request('/api/channels/inbox/messages'));
    expect(messages.map(message => message.authorType)).toEqual(['user', 'agent']);
    expect(messages[1].uiBlocks[0].type).toBe('checklist');
    expect((await read<Run>(await request(`/api/runs/${queued.id}`))).status).toBe('completed');
    const resumed = await request(`/api/runs/${queued.id}/events?stream=1`, 'GET', undefined, { 'Last-Event-ID': '5' });
    const tail = await resumed.text();
    expect(tail).toContain('id: 6');
    expect(tail).not.toContain('id: 5');
    expect(await readdir(directory)).toEqual(['state.json']);
  });

  it('deduplicates concurrent submissions and rejects mismatched retries', async () => {
    await start();
    const results = await Promise.all(Array.from({ length: 5 }, () => submit({ idempotencyKey: 'same' })));
    const same = await Promise.all(results.map(async response => read<Run>(response, 202)));
    expect(new Set(same.map(run => run.id)).size).toBe(1);
    expect(await read<Message[]>(await request('/api/channels/inbox/messages'))).toHaveLength(1);
    await read(await submit({ idempotencyKey: 'same', input: 'Different prompt' }), 409);
    await stop();
    await start();
    expect((await read<Run>(await submit({ idempotencyKey: 'same' }), 202)).id).toBe(same[0].id);
  });

  it('validates enabled targets and enforces child depth', async () => {
    const { store } = await start();
    const parent = await read<Run>(await submit(), 202);
    const child = await read<Run>(await submit({ parentRunId: parent.id }), 202);
    const grandchild = await read<Run>(await submit({ parentRunId: child.id }), 202);
    expect([parent.depth, child.depth, grandchild.depth]).toEqual([0, 1, 2]);
    await read(await submit({ parentRunId: grandchild.id }), 422);
    expect(await read<Run[]>(await request(`/api/runs?parentRunId=${parent.id}`))).toEqual([child]);
    await store.transact(state => { state.targets.find(target => target.id === 'main-dev')!.enabled = false; });
    await read(await submit({ targetId: 'main-dev' }), 422);
    await read(await submit({ targetId: 'missing' }), 422);
  });

  it('steers a targeted conversation and cancels queued and running work', async () => {
    const { worker } = await start();
    const steered = await read<Run>(await submit(), 202);
    const cancelled = await read<Run>(await submit({ input: 'Cancel while running' }), 202);
    const queued = await read<Run>(await submit({ input: 'Cancel before dispatch' }), 202);
    const action = (run: Run, verb: string, payload?: unknown) => request(`/api/runs/${run.id}/${verb}`, 'POST', payload);

    await read(await action(queued, 'steer', { message: 'Too early' }), 409);
    expect((await read<Run>(await action(queued, 'cancel'))).remoteRun).toBeUndefined();
    await worker.tick();
    expect((await read<Run>(await action(steered, 'steer', { message: 'Keep it brief' }))).status).toBe('running');
    expect((await read<Run>(await action(cancelled, 'cancel'))).status).toBe('cancelled');
    clock += 20;
    await worker.tick();
    const final = await read<Run>(await request(`/api/runs/${steered.id}`));
    expect(final.output).toContain('Keep it brief');
    expect((await read<Run>(await request(`/api/runs/${cancelled.id}`))).status).toBe('cancelled');
  });

  it('resumes saved running handles and marks ambiguous dispatches indeterminate', async () => {
    const { worker, store } = await start();
    const running = await read<Run>(await submit(), 202);
    await worker.tick();
    await read(await request(`/api/runs/${running.id}/steer`, 'POST', { message: 'Preserve steering' }));
    const stalled = await read<Run>(await submit({ input: 'Interrupted dispatch' }), 202);
    await store.transact(state => {
      const current = state.runs.find(run => run.id === stalled.id)!;
      current.status = 'dispatching';
      appendEvent(state, current, 'dispatching', { correlationToken: current.correlationToken });
    });
    await stop();
    const resumed = await start();
    const timeline = await read<RunEvent[]>(await request(`/api/runs/${running.id}/events`));
    const started = timeline.find(event => event.kind === 'running')!;
    clock = Date.parse(started.createdAt) + 20;
    await resumed.worker.tick();
    expect(await read<Run>(await request(`/api/runs/${stalled.id}`))).toMatchObject({ status: 'indeterminate' });
    expect((await read<Run>(await request(`/api/runs/${running.id}`))).output).toContain('Preserve steering');
    expect((await read<RunEvent[]>(await request(`/api/runs/${stalled.id}/events`))).map(event => event.kind))
      .toEqual(['queued', 'dispatching', 'indeterminate']);
  });

  it('creates and persists channels and rejects routes for retired features', async () => {
    await start();
    const channel = await read<Channel>(await request('/api/channels', 'POST', {
      name: 'Field Research', description: 'Collect findings.',
    }), 201);
    expect(channel).toEqual({
      id: expect.any(String), ownerId: 'owner', workspaceId: 'local', slug: 'field-research',
      name: 'Field Research', description: 'Collect findings.', createdAt: expect.any(String), updatedAt: expect.any(String),
    });
    const minimal = await read<Channel>(await request('/api/channels', 'POST', { name: 'Minimal' }), 201);
    expect(minimal).toMatchObject({ slug: 'minimal', description: '' });
    await read(await request('/api/channels', 'POST', { name: 'field research' }), 409);
    expect(await read(await request(`/api/channels/${channel.id}/messages`))).toEqual([]);
    await read(await request(`/api/channels/${channel.id}`, 'PATCH', { instructions: 'Be brief.' }), 404);
    await read(await request('/api/notes'), 404);
    await read(await request('/api/notes', 'POST', { title: 'Preferences' }), 404);
    await read(await request('/api/notes/old-note', 'PATCH', { body: 'Old content' }), 404);

    await stop();
    await start();
    expect(await read(await request('/api/channels'))).toContainEqual(channel);
  });

  it('protects API routes with a bearer token and leaves health public', async () => {
    await start({ PERSONAL_AGENT_AUTH_TOKEN: 'test-token' });
    expect(await read(await request('/healthz'))).toEqual({
      ok: true, service: 'personal-agent', harness: 'fake', store: 'file',
    });
    await read(await request('/api/channels'), 401);
    await read(await request('/api/runs/missing/events?stream=1', 'GET', undefined, { Authorization: 'Bearer wrong-token' }), 401);
    const channels = await read<Channel[]>(await request('/api/channels', 'GET', undefined, { Authorization: 'Bearer test-token' }));
    expect(channels.map(channel => channel.slug)).toEqual(['inbox', 'research']);
  });
});

describe('Boat configuration', () => {
  it('requires a key, a sandbox, and conversation IDs before control operations', async () => {
    const { store } = await start();
    const target = await store.read(state => state.targets.find(item => item.id === 'main-dev')!);
    await expect(new BoatHarnessAdapter({}).ensureReady(target)).rejects.toThrow('BOAT_API_KEY');
    const adapter = new BoatHarnessAdapter({ BOAT_API_KEY: 'test-key' });
    await expect(adapter.ensureReady(target)).rejects.toThrow('sandboxId');
    const handle = { sandboxId: 'box', promptId: 'prompt', conversationId: '' };
    await expect(adapter.steer(handle, 'test')).rejects.toThrow('conversationId');
    await expect(adapter.interrupt(handle)).rejects.toThrow('conversationId');
  });
});
