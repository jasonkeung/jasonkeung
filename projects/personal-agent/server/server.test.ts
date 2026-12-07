import { EventEmitter, once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as webPush from 'web-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Agent, Channel, Message, Notification, Run, RunEvent, ThreadMessagePage, ThreadSummary } from '../shared/domain.js';
import { BoatHarnessAdapter, FakeHarnessAdapter } from './boat.js';
import { createApp } from './main.js';
import { addEvent, RunService } from './runs.js';
import * as storeModule from './store.js';
import { FileStore, localOwner } from './store.js';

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
  await app.notifications.close();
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
    expect(await store.query(reader => reader.one('targets', { id: 'fake-local' }))).toMatchObject({ enabled: false });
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
    await store.atomic(async writer => {
      const target = await writer.one('targets', { id: 'main-dev' });
      if (!target) throw new Error('Missing development agent');
      await writer.save('targets', { ...target, enabled: false });
    });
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
    await store.atomic(async writer => {
      const current = { ...stalled, status: 'dispatching' } satisfies Run;
      await writer.save('runs', current);
      await addEvent(writer, current, 'dispatching', { correlationToken: current.correlationToken });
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
      id: expect.any(String), ownerId: 'local', workspaceId: 'default', slug: 'field-research',
      name: 'Field Research', description: 'Collect findings.', personalOnly: false, createdAt: expect.any(String), updatedAt: expect.any(String),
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
    const target = await store.query(reader => reader.one('targets', { id: 'main-dev' }));
    if (!target) throw new Error('Missing development agent');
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

describe('thread Board API', () => {
  const root = async (content: string, runId?: string) =>
    read<Message>(await request('/api/channels/inbox/threads', 'POST', { content, runId }), 201);
  const reply = async (threadId: string, content: string, runId?: string) =>
    read<Message>(await request(`/api/threads/${threadId}/messages`, 'POST', { content, runId }), 201);

  it('accepts fenced blocks and reopens threads with append-only widget interactions', async () => {
    const { worker, store } = await start();
    const post = [
      'Review the plan.', '', '```board-ui',
      JSON.stringify([{ type: 'checklist', title: 'Steps', items: [{ label: 'Inspect', done: false }] },
        { id: 'approval', type: 'approval_card', title: 'Release', detail: 'Proceed?', triggersMention: '@main' },
        { id: 'form', type: 'form_card', title: 'Form', triggersMention: 'main',
          fields: [{ name: 'priority', kind: 'number', label: 'Priority', required: true }] },
        { id: 'poll', type: 'poll', title: 'Pick', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }]),
      '```', '```board-html', '<!-- title: Chart -->', '<strong>Chart</strong>', '```', '', 'Thanks.',
    ].join('\n');
    const original = await root(post);
    const thread = `/api/threads/${original.threadId}`;
    const [checklist, , , , html] = original.uiBlocks;
    expect(original.content).toBe('Review the plan.\n\nThanks.');
    expect(checklist.id).toMatch(/^blk_/);
    expect(html).toMatchObject({ type: 'html_widget', title: 'Chart', html: '<strong>Chart</strong>' });
    await read(await request(`${thread}/resolve`, 'POST'));
    const interact = async (id: string | undefined, action: string, patch: unknown, status = 201, summary?: string) =>
      read<Message>(await request(`${thread}/widgets/${id}/interact`, 'POST', { action, patch, summary }), status);
    await interact(checklist.id, 'toggle_checklist', { itemId: '0' });
    const patches = await Promise.all([
      interact(html.id, 'patch_state', { chart: { x: 1 } }, 201, 'Added x'),
      interact(html.id, 'patch_state', { chart: { y: 2 } }),
    ]);
    expect(patches.map(event => event.widgetMeta?.version).sort()).toEqual([1, 2]);
    expect(patches.find(event => event.widgetMeta?.version === 2)?.widgetMeta?.state).toEqual({ chart: { x: 1, y: 2 } });
    expect(patches[0].content).toBe('Added x');
    await interact('poll', 'vote', { optionIds: ['invalid'] }, 400);
    await interact('poll', 'vote', { optionId: 'b' });
    const approval = await interact('approval', 'decide', { decision: 'approved' });
    expect(approval.dispatchedAgents).toMatchObject([{ handle: 'main', status: 'received' }]);
    await interact('approval', 'decide', { decision: 'rejected' }, 409);
    await worker.tick();
    const [dispatch] = approval.dispatchedAgents;
    const run = await read<Run>(await request(`/api/runs/${dispatch.runId}`));
    expect(run.dispatchPacket).toBeUndefined();
    const stored = await store.query(reader => reader.one('runs', { id: run.id }));
    expect(stored?.dispatchPacket).toContain('[widget_event]');
    expect(stored?.dispatchPacket).toContain('Current widget states:');
    expect(stored?.dispatchPacket).toContain('board-html');
    await interact('form', 'submit_form', { values: { priority: 'wrong' } }, 400);
    const form = await interact('form', 'submit_form', { values: { priority: 2 } });
    expect(form.dispatchedAgents).toMatchObject([{ runId: run.id, status: 'steered' }]);
    const page = await read<ThreadMessagePage>(await request(`${thread}/messages?before=${patches[0].id}&limit=1`));
    expect(page.hasMore).toBe(true);
    expect(page.widgetStates).toEqual(expect.arrayContaining([
      expect.objectContaining({ blockId: checklist.id, version: 1, state: { done: { 0: true } } }),
      expect.objectContaining({ blockId: html.id, version: 2, state: { chart: { x: 1, y: 2 } } }),
      expect.objectContaining({ blockId: 'poll', state: { votes: { local: ['b'] } } }),
      expect.objectContaining({ blockId: 'approval', state: expect.objectContaining({ decision: 'approved', decidedBy: 'local' }) }),
      expect.objectContaining({ blockId: 'form', state: expect.objectContaining({ values: { priority: 2 } }) }),
    ]));
    expect((await read<ThreadMessagePage>(await request(`${thread}/messages?root=1`))).messages).toEqual([original]);
    expect(await read(await request('/api/channels/inbox/threads?status=resolved'))).toEqual([]);
    await read(await request(`${thread}/messages`, 'POST', { uiBlocks: [{ id: 'poll', type: 'metric_grid',
      items: [{ label: 'Count', value: '1' }] }] }), 409);
    await read(await request(`${thread}/messages`, 'POST', { uiBlocks: [{ type: 'html_widget',
      title: 'Oversized', html: 'é'.repeat(32769) }] }), 400);
    await read(await request(`${thread}/messages`, 'POST', { content: '```board-ui\nno json\n```' }), 400);
  });

  it('routes roots and replies using participation and inherited mute levels, then marks notifications read', async () => {
    const { worker } = await start();
    const run = await read<Run>(await submit(), 202);
    await worker.tick();
    const announcement = await root('An agent announcement', run.id);
    const id = announcement.threadId;
    if (!id) throw new Error('Missing thread');
    await reply(id, 'Participant-only update', run.id);
    const list = (unread = false) => request('/api/notifications' + (unread ? '?unreadOnly=1' : '')).then(response => read<Notification[]>(response));
    expect(await list()).toMatchObject([{ kind: 'thread_root', messageId: announcement.id }]);
    await reply(id, 'Joining the conversation');
    await reply(id, 'An update for participants', run.id);
    await read(await request('/api/channels/inbox/prefs', 'PATCH', { muteLevel: 'mentions' }));
    await reply(id, 'Quiet update', run.id);
    const mention = await reply(id, 'Take a look, @owner', run.id);
    await read(await request(`/api/threads/${id}/prefs`, 'PATCH', { muteLevel: 'none' }));
    await reply(id, 'Still muted @owner', run.id);
    const rootMention = await root('Separate announcement @owner', run.id);
    await read(await request('/api/channels/inbox/prefs', 'PATCH', { muteLevel: 'none' }));
    await root('Muted root @owner', run.id);
    await read(await request(`/api/threads/${id}/prefs`, 'PATCH', { muteLevel: 'all' }));
    const overridden = await reply(id, 'Thread override', run.id);
    const unread = await list(true);
    expect(unread).toHaveLength(5);
    expect(unread).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'mention', messageId: mention.id }),
      expect.objectContaining({ kind: 'mention', messageId: rootMention.id }),
      expect.objectContaining({ kind: 'thread_reply', messageId: overridden.id }),
    ]));
    expect(await read(await request(`/api/notifications/${unread[0].id}/read`, 'POST'))).toEqual({ count: 1 });
    expect(await list(true)).toHaveLength(4);
    expect(await read(await request('/api/notifications/read-all', 'POST'))).toEqual({ count: 4 });
    expect(await list(true)).toEqual([]);
    expect(await list()).toHaveLength(5);
    await read(await request('/api/notifications/unknown/read', 'POST'), 404);
  });

  it('scopes push subscription CRUD and rejects unsupported endpoints', async () => {
    const keys = webPush.generateVAPIDKeys();
    const { store } = await start({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey });
    expect(await read(await request('/api/push/config'))).toEqual({ enabled: true, publicKey: keys.publicKey });
    const endpoint = 'https://fcm.googleapis.com/fcm/send/subscription';
    const subscription = { endpoint, keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: 'AAECAwQFBgcICQoLDA0ODw' } };
    await read(await request('/api/push/subscriptions', 'POST', { ...subscription, endpoint: 'https://example.com/push' }), 400);
    await read(await request('/api/push/subscriptions', 'POST', subscription), 201);
    await read(await request('/api/push/subscriptions', 'POST', subscription), 201);
    expect(await store.query(reader => reader.find('pushSubscriptions'))).toMatchObject([{ workspaceId: localOwner.workspaceId, userId: localOwner.ownerId, endpoint }]);
    await read(await request('/api/push/subscriptions', 'DELETE', { endpoint }));
    expect(await store.query(reader => reader.find('pushSubscriptions'))).toEqual([]);
  });

  it('creates human threads, ignores email mentions, steers directly, and renders one fallback reply', async () => {
    const { worker } = await start();
    const plain = await root('Send the notes to a@main.com. Then check @missing.');
    expect(plain).toMatchObject({ actorType: 'human', mentions: [], dispatchedAgents: [] });
    expect(await read(await request('/api/runs'))).toEqual([]);

    const first = await root('Review this, @MAIN and @main-personal-agent.');
    if (!first.threadId || !first.dispatchedAgents?.[0]) throw new Error('Missing root dispatch');
    const { threadId } = first;
    const runId = first.dispatchedAgents[0].runId;
    expect(first.dispatchedAgents).toEqual([expect.objectContaining({ handle: 'main', status: 'received' })]);
    const connecting = await reply(threadId, '@main more information');
    expect(connecting.dispatchedAgents).toEqual([expect.objectContaining({ runId, status: 'steer_failed' })]);
    await worker.tick();
    const steered = await reply(threadId, '@main use the second source');
    expect(steered.dispatchedAgents).toEqual([expect.objectContaining({ runId, status: 'steered' })]);
    await reply(threadId, 'Additional context after the first steer');
    await reply(threadId, '@main use the appendix');
    const timeline = await read<RunEvent[]>(await request(`/api/runs/${runId}/events`));
    const lastSteer = timeline.findLast(event => event.kind === 'steered');
    expect(lastSteer?.payload.message).toContain('Additional context after the first steer');
    expect(lastSteer?.payload.message).not.toContain('use the second source');
    expect(await read(await request(`/api/runs?threadId=${threadId}`))).toHaveLength(1);
    clock += 20;
    await worker.tick();
    const { messages } = await read<ThreadMessagePage>(await request(`/api/threads/${threadId}/messages`));
    expect(messages.map(message => message.id).slice(0, 3)).toEqual([first.id, connecting.id, steered.id]);
    expect(messages.at(-1)).toMatchObject({
      kind: 'agent_reply', runId, producingSessionId: expect.any(String),
      content: expect.stringContaining('use the second source'),
    });
  });

  it('records enabled external mentions without dispatching a Boat run', async () => {
    const { store } = await start();
    await store.atomic(async writer => {
      const current = await writer.one('targets', { id: 'main-dev' });
      if (!current) throw new Error('Missing development agent');
      await writer.save('targets', { ...current, actorKind: 'external_agent' });
    });
    const message = await root('Check with @Main-Dev.');
    expect(message).toMatchObject({ mentions: ['main-dev'], dispatchedAgents: [{ agentId: 'main-dev', status: 'queued_inbox' }] });
    expect(await read(await request('/api/runs'))).toEqual([]);
  });

  it('resolves and reopens threads, stores every mute level, and paginates replies', async () => {
    await start();
    const first = await root('First thread');
    const id = first.threadId;
    if (!id) throw new Error('Missing thread ID');
    const second = await root('Second thread');
    const threads = '/api/channels/inbox/threads';
    const thread = `/api/threads/${id}`;
    expect((await read<ThreadSummary[]>(await request(threads))).map(item => item.id)).toEqual([second.threadId, id]);
    await read(await request(`${thread}/resolve`, 'POST'));
    expect(await read(await request(`${threads}?status=resolved`))).toEqual([expect.objectContaining({ id, resolvedBy: 'local' })]);
    expect(await read(await request(`${threads}?status=open`))).toEqual([expect.objectContaining({ id: second.threadId })]);
    await read(await request(`${thread}/reopen`, 'POST'));
    await read(await request(`${thread}/resolve`, 'POST'));
    const response = await reply(id, 'The reply reopens the thread.');
    expect(response.parentMessageId).toBe(first.id);
    expect(await read(await request(`${threads}?status=resolved`))).toEqual([]);
    expect(await read(await request(`${thread}/messages?limit=1`))).toEqual({ messages: [response], hasMore: true, widgetStates: [] });
    expect(await read(await request(`${thread}/messages?before=${response.id}&limit=1`))).toEqual({ messages: [first], hasMore: false, widgetStates: [] });
    await read(await request(`${thread}/messages?before=${second.id}`), 400);
    for (const muteLevel of ['all', 'mentions', 'none']) {
      expect(await read(await request('/api/channels/inbox/prefs', 'PATCH', { muteLevel }))).toMatchObject({ muteLevel });
      expect(await read(await request(`${thread}/prefs`, 'PATCH', { muteLevel, lastReadAt: response.createdAt })))
        .toMatchObject({ muteLevel, participating: true, lastReadAt: response.createdAt });
      expect((await read<ThreadSummary[]>(await request(threads)))[0]).toMatchObject({ id, muteLevel, unread: false, replyCount: 1 });
    }
    await read(await request(`${thread}/prefs`, 'PATCH', { muteLevel: 'sometimes' }), 400);
  });

  it('binds a previously unbound run to its first agent root and suppresses duplicate fallbacks', async () => {
    const { worker } = await start();
    const legacy = await read<Run>(await submit(), 202);
    await worker.tick();
    const initial = await root('Initial status', legacy.id);
    const id = initial.threadId;
    if (!id) throw new Error('Missing thread ID');
    const newThread = await root('Separate announcement', legacy.id);
    const update = await reply(id, 'Intermediate status', legacy.id);
    const bound = await read<Run>(await request(`/api/runs/${legacy.id}`));
    expect(bound).toMatchObject({ threadId: id, sessionId: initial.producingSessionId });
    expect(newThread).toMatchObject({ actorType: 'internal_agent', actorId: bound.targetId });
    expect(newThread.producingSessionId).toBeUndefined();
    expect(update.producingSessionId).toBe(bound.sessionId);
    await read(await request(`/api/threads/${newThread.threadId}/messages`, 'POST', { content: 'Wrong thread', runId: legacy.id }), 409);
    clock += 20;
    await worker.tick();
    expect(await read(await request(`/api/threads/${id}/messages`))).toEqual({ messages: [initial, update], hasMore: false, widgetStates: [] });
    expect(await read(await request(`/api/threads/${newThread.threadId}/messages`))).toEqual({ messages: [newThread], hasMore: false, widgetStates: [] });
  });

  it('binds a root posted during submission and retains the binding when the remote handle arrives', async () => {
    const store = await FileStore.open(directory);
    const fake = new FakeHarnessAdapter(1000);
    const gates = new EventEmitter();
    const entered = once(gates, 'entered');
    const release = once(gates, 'release');
    const actualSubmit = fake.submit.bind(fake);
    vi.spyOn(fake, 'submit').mockImplementation(async (agent, input) => {
      gates.emit('entered');
      await release;
      return actualSubmit(agent, input);
    });
    const runs = new RunService(store, { fake, boat: fake });
    const initial = await runs.submitRun(localOwner, { channelId: 'inbox', input: 'Legacy dispatch' });
    const dispatch = runs.processRun(initial);
    try {
      await entered;
      const root = await runs.post(localOwner, { channelId: 'inbox', runId: initial.id, content: 'Posted during submission' });
      expect(root).toMatchObject({ producingSessionId: expect.any(String) });
      gates.emit('release');
      await dispatch;
      const running = await runs.get(localOwner, initial.id);
      expect(running).toMatchObject({ status: 'running', threadId: root.threadId, sessionId: root.producingSessionId });
      expect(await store.query(reader => reader.find('sessions'))).toMatchObject([
        { id: root.producingSessionId, state: 'opening', conversationId: running.remoteRun?.conversationId },
      ]);
    } finally {
      gates.emit('release');
      await dispatch;
    }
  });

  it('streams committed board changes and resumes after Last-Event-ID', async () => {
    await start();
    const first = await request('/api/events');
    expect(first.headers.get('content-type')).toContain('text/event-stream');
    const reader = first.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (!reader) throw new Error('Missing board stream');
    const ready = await reader.read();
    expect(ready.value).toContain('event: ready');
    const created = await root('Stream this');
    const frame = await reader.read();
    const cursor = /^id: (.+)$/m.exec(frame.value ?? '')?.[1];
    if (!cursor) throw new Error('Missing SSE event cursor');
    expect(frame.value).toContain('event: message.created');
    expect(frame.value).toContain(created.id);
    await reader.cancel();
    const resumed = await request('/api/events', 'GET', undefined, { 'Last-Event-ID': cursor });
    const tailReader = resumed.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (!tailReader) throw new Error('Missing resumed stream');
    try {
      let tail = '';
      while (!tail.includes('event: thread.updated')) tail += (await tailReader.read()).value;
      expect(tail).toContain(created.threadId);
      expect(tail).not.toContain(`id: ${cursor}\n`);
    } finally {
      await tailReader.cancel();
    }
  });
});
