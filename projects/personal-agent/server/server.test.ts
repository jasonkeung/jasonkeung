import { EventEmitter, once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Agent, Channel, Message, Run, RunEvent } from '../shared/domain.js';
import { BoatHarnessAdapter, FakeHarnessAdapter } from './boat.js';
import { createApp } from './main.js';
import { RunService } from './runs.js';
import * as storeModule from './store.js';
import { appendEvent, FileStore, localOwner } from './store.js';

let directory: string;
let app: Awaited<ReturnType<typeof createApp>> | undefined;
let base: string;
let clock: number;

async function start(env: NodeJS.ProcessEnv = {}, boat?: BoatHarnessAdapter) {
  const instance = await createApp({
    env: { ...env, PERSONAL_AGENT_DATA_DIR: directory },
    fake: new FakeHarnessAdapter(20, () => clock),
    boat,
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
  vi.restoreAllMocks();
  await stop();
  await rm(directory, { recursive: true, force: true });
});

describe('personal agent authentication', () => {
  it('rejects production startup without a token before opening the store or reconciling runs', async () => {
    const openStore = vi.spyOn(storeModule, 'createStore');
    const reconcile = vi.spyOn(RunService.prototype, 'reconcileInFlightRuns');
    await expect(createApp({ env: { NODE_ENV: 'production', PERSONAL_AGENT_DATA_DIR: directory } }))
      .rejects.toThrow('PERSONAL_AGENT_AUTH_TOKEN is required when NODE_ENV=production.');
    expect(openStore).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects production startup with a whitespace-only token', async () => {
    await expect(start({ NODE_ENV: 'production', PERSONAL_AGENT_AUTH_TOKEN: ' \t ' }))
      .rejects.toThrow('PERSONAL_AGENT_AUTH_TOKEN is required when NODE_ENV=production.');
  });

  it.each([
    ['explicitly opted-in production', {
      NODE_ENV: 'production', PERSONAL_AGENT_ALLOW_INSECURE_LOCAL_AUTH: '1', PERSONAL_AGENT_AUTH_TOKEN: ' \t ',
    }],
    ['default local development', {}],
  ])('allows unauthenticated access in %s', async (_mode, env) => {
    await start(env);
    await read(await request('/api/channels'));
  });

  it('requires a valid bearer token in production', async () => {
    await start({ NODE_ENV: 'production', PERSONAL_AGENT_AUTH_TOKEN: ' production-token ' });
    await read(await request('/api/channels'), 401);
    await read(await request('/api/channels', 'GET', undefined, { Authorization: 'Bearer production-token' }));
  });
});

describe('personal agent API and worker', () => {
  it('lists, creates, edits, and submits prompts with agents in fake mode', async () => {
    await start();
    const agents = await read<Agent[]>(await request('/api/agents'));
    expect(agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'fake-local', name: 'Local Agent', enabled: true }),
      expect.objectContaining({ id: 'main-personal-agent', name: 'Main', adapter: 'fake', enabled: true }),
    ]));
    expect(await read<Agent[]>(await request('/api/targets'))).toEqual(agents);
    await read(await request('/api/agents', 'POST', { name: ' ' }), 400);
    await read(await request('/api/agents', 'POST', { name: 'Scout', harness: 'unknown' }), 400);
    const created = await read<Agent>(await request('/api/agents', 'POST', { name: ' Scout ', model: 'quick' }), 201);
    expect(created).toMatchObject({ name: 'Scout', adapter: 'fake', harness: 'codex', enabled: true, config: { model: 'quick' } });
    expect(created.sandboxId).toBeUndefined();
    await read(await request('/api/agents', 'POST', { name: 'scout' }), 409);

    const run = await read<Run>(await submit({ agentId: created.id, targetId: 'main-personal-agent' }), 202);
    expect(run.targetId).toBe(created.id);
    const path = `/api/agents/${created.id}`;
    await read(await request(path, 'PATCH', { name: 'Main' }), 409);
    await read(await request(path, 'PATCH', { enabled: 'false' }), 400);
    await read(await request('/api/agents/missing', 'PATCH', { name: 'Missing' }), 404);
    const updated = await read<Agent>(await request(path, 'PATCH', {
      name: 'Research Scout', description: 'Collects sources', harness: 'claude', enabled: false,
      sandboxId: 'bx_test', config: { reasoningEffort: 'high' },
    }));
    expect(updated).toMatchObject({
      name: 'Research Scout', description: 'Collects sources', harness: 'claude', enabled: false,
      sandboxId: 'bx_test', config: { model: 'quick', reasoningEffort: 'high' },
    });
    expect(await read<Agent[]>(await request('/api/agents'))).toContainEqual(updated);
    expect((await read<Agent>(await request(path, 'PATCH', { config: { model: null } }))).config).toEqual({ reasoningEffort: 'high' });
    await read(await submit({ agentId: created.id }), 422);
  });

  it('provisions and attaches Boat agents while hiding the historical local agent', async () => {
    const apiKey = { BOAT_API_KEY: 'test-key' };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ sandbox: { id: 'bx_new' } }, { status: 201 }));
    const boat = new BoatHarnessAdapter(apiKey, { fetch: fetcher });
    const { store } = await start({
      ...apiKey, PERSONAL_AGENT_HARNESS: 'boat', BOAT_DEV_SANDBOX_ID: 'bx_dev',
    }, boat);
    const list = await request('/api/agents');
    expect(list.headers.get('X-Agent-Mode')).toBe('boat');
    expect(await read<Agent[]>(list)).toEqual([
      expect.objectContaining({ id: 'main-personal-agent', name: 'Main', enabled: false }),
      expect.objectContaining({ id: 'main-dev', name: 'Main Dev', enabled: true, sandboxId: 'bx_dev' }),
    ]);
    expect(await store.read(state => state.targets.find(agent => agent.id === 'fake-local'))).toMatchObject({ enabled: false });
    await read(await request('/api/agents/fake-local', 'PATCH', { enabled: true }), 404);
    await read(await submit({ agentId: 'fake-local' }), 422);
    expect((await read<Run>(await submit(), 202)).targetId).toBe('main-dev');
    await read(await request('/api/agents', 'POST', { name: 'Writer', sandboxMode: 'existing' }), 400);
    const attached = await read<Agent>(await request('/api/agents', 'POST', {
      name: 'Writer', harness: 'claude', sandboxMode: 'existing', sandboxId: ' bx_writer ',
    }), 201);
    expect(attached).toMatchObject({ adapter: 'boat', sandboxId: 'bx_writer', enabled: true, config: {} });
    expect(fetcher).not.toHaveBeenCalled();

    const concurrent = await Promise.all(['Scout', 'scout'].map(name =>
      request('/api/agents', 'POST', { name, machineType: 'small' }),
    ));
    expect(concurrent.map(response => response.status).sort()).toEqual([201, 409]);
    expect(await read<Agent>(concurrent.find(response => response.status === 201)!, 201)).toMatchObject({
      harness: 'codex', sandboxId: 'bx_new', adapter: 'boat', enabled: true,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://boat.dev/api/v1/sandboxes');
    expect(options?.method).toBe('POST');
    expect(JSON.parse(String(options?.body))).toEqual({ name: expect.stringMatching(/^scout$/i), type: 'small', ttlSeconds: 3600 });
    fetcher.mockResolvedValueOnce(Response.json({ error: 'Capacity unavailable' }, { status: 503 }));
    await read(await request('/api/agents', 'POST', { name: 'Unavailable' }), 502);
    expect(await read<Agent[]>(await request('/api/agents'))).not.toContainEqual(expect.objectContaining({ name: 'Unavailable' }));
  });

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

describe('dispatch leases', () => {
  const dispatchLeaseMs = 45_000;

  async function pauseDispatch() {
    const store = await FileStore.open(directory);
    const fake = new FakeHarnessAdapter(0, () => clock);
    const submit = fake.submit.bind(fake);
    const gate = new EventEmitter();
    const entered = once(gate, 'entered');
    const release = once(gate, 'release');
    const pausedSubmit = vi.spyOn(fake, 'submit').mockImplementation(async (agent, input) => {
      gate.emit('entered');
      await release;
      return submit(agent, input);
    });
    const service = new RunService(store, { fake, boat: fake }, 'fake', {
      ownerId: 'original', dispatchLeaseMs, clock: () => clock,
    });
    const run = await service.submitRun(localOwner, { channelId: 'inbox', input: 'Dispatch once' });
    const dispatch = service.processRun(run);
    await Promise.race([
      entered,
      dispatch.then(() => { throw new Error('Dispatch finished without entering submit.'); }),
    ]);
    return {
      store, service, run, pausedSubmit,
      async releaseDispatch() {
        gate.emit('release');
        await dispatch;
      },
    };
  }

  it('keeps a live dispatch intact during startup and worker reconciliation', async () => {
    const { store, service, run, pausedSubmit, releaseDispatch } = await pauseDispatch();
    const reconcile = vi.fn(async () => undefined);
    const replacementAdapter = Object.assign(new FakeHarnessAdapter(), { reconcile });
    const replacement = new RunService(store, { fake: replacementAdapter, boat: replacementAdapter }, 'fake', {
      clock: () => clock,
    });
    try {
      await replacement.reconcileInFlightRuns();
      await replacement.processRun(run);
      expect(await replacement.get(localOwner, run.id)).toMatchObject({
        status: 'dispatching',
        dispatchOwner: 'original',
        dispatchLeaseExpiresAt: new Date(clock + dispatchLeaseMs).toISOString(),
      });
      expect(reconcile).not.toHaveBeenCalled();
    } finally {
      await releaseDispatch();
    }

    const running = await service.get(localOwner, run.id);
    expect(running).toMatchObject({ status: 'running', remoteRun: await pausedSubmit.mock.results[0].value });
    expect(running).not.toHaveProperty('dispatchOwner');
    expect(running).not.toHaveProperty('dispatchLeaseExpiresAt');
    await service.processRun(run);
    expect(await service.get(localOwner, run.id)).toMatchObject({ status: 'completed', output: expect.stringContaining(run.input) });
    expect(pausedSubmit).toHaveBeenCalledTimes(1);
  });

  it.each([
    { path: 'worker', found: true },
    { path: 'worker', found: false },
    { path: 'startup', found: true },
    { path: 'startup', found: false },
  ])('recovers an expired lease through $path (remote handle found: $found)', async ({ path, found }) => {
    const { store, run, pausedSubmit, releaseDispatch } = await pauseDispatch();
    const handle = { sandboxId: 'fake-main-personal-agent', conversationId: 'recovered', promptId: 'recovered' };
    const reconcile = vi.fn(async () => found ? handle : undefined);
    const fake = Object.assign(new FakeHarnessAdapter(), { reconcile });
    const replacement = new RunService(store, { fake, boat: fake }, 'fake', { clock: () => clock });

    try {
      await replacement.reconcileInFlightRuns();
      expect(reconcile).not.toHaveBeenCalled();
      clock += dispatchLeaseMs;
      if (path === 'worker') await replacement.processRun(run);
      else await replacement.reconcileInFlightRuns();

      expect(reconcile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sandboxId: handle.sandboxId }), run.correlationToken,
      );
      const recovered = await replacement.events(localOwner, run.id);
      const status = found ? 'running' : 'indeterminate';
      expect(recovered.run.status).toBe(status);
      expect(recovered.run.remoteRun).toEqual(found ? handle : undefined);
      expect(recovered.run).not.toHaveProperty('dispatchOwner');
      expect(recovered.run).not.toHaveProperty('dispatchLeaseExpiresAt');
      expect(recovered.events.map(event => event.kind)).toEqual(['queued', 'dispatching', status]);

      await releaseDispatch();
      expect(await pausedSubmit.mock.results[0].value).not.toEqual(handle);
      expect(await replacement.events(localOwner, run.id)).toEqual(recovered);
    } finally {
      await releaseDispatch();
    }
  });
});
