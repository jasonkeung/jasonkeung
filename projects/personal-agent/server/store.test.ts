import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import type { Message } from '../shared/domain.js';
import { Board, requireChannel } from './board.js';
import { FakeHarnessAdapter } from './boat.js';
import { Multiplayer } from './multiplayer.js';
import { migrations } from './migrate.mjs';
import { RunService } from './runs.js';
import { FileStore, localOwner, PostgresStore, type Store } from './store.js';
import { Workspace } from './workspace.js';
import { SurfaceService } from './surfaces.js';
import { VoiceService } from './voice.js';

function dispatchedRunId(message: Message) {
  const id = message.dispatchedAgents[0]?.runId;
  if (!id) throw new Error('Expected a dispatched run.');
  return id;
}

it('lists every SQL migration exactly once in filename order', async () => {
  const files = await readdir(new URL('../migrations/', import.meta.url));
  expect(migrations).toEqual(files.filter(file => file.endsWith('.sql')).sort());
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function targets(store: Store) {
  return store.query(async reader => Object.fromEntries((await reader.find('targets')).map(target => [target.id, target])));
}

it('syncs seeded sandbox IDs and preserves FileStore agent edits across restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-store-test-'));
  try {
    const ids = { 'main-personal-agent': 'box1' };
    const unconfigured = await FileStore.open(directory, 'boat', ids, {});
    expect(await targets(unconfigured)).toMatchObject({
      'fake-local': { name: 'Local Agent', adapter: 'fake', enabled: false },
      'main-personal-agent': { name: 'Main', adapter: 'boat', sandboxId: 'box1', enabled: false },
      'main-dev': { name: 'Main Dev', adapter: 'boat', enabled: false },
    });
    await unconfigured.atomic(async writer => {
      for (const [id, name] of [['main-personal-agent', 'Personal agent'], ['main-dev', 'Development']]) {
        const agent = await writer.one('targets', { id });
        if (!agent) throw new Error(`Missing target ${id}`);
        await writer.save('targets', { ...agent, name });
      }
    });
    const workspace = new Workspace(unconfigured, 'boat');
    const created = await workspace.createAgent(localOwner, {
      name: 'Scout', harness: 'pi', sandboxMode: 'existing', sandboxId: 'bx_scout', model: 'scout-model',
    });
    const updated = await workspace.updateAgent(localOwner, 'main-personal-agent', {
      name: 'Research', harness: 'claude', enabled: false, config: { model: 'custom', reasoningEffort: 'low' },
    });
    const boat = await FileStore.open(directory, 'boat', { 'main-personal-agent': 'box2', 'main-dev': 'dev-box' }, {
      BOAT_API_KEY: 'test-key', BOAT_PERSONAL_HARNESS: 'codex',
      BOAT_DEFAULT_MODEL: 'test-model', BOAT_DEFAULT_REASONING_EFFORT: 'high',
    });
    const agents = await new Workspace(boat, 'boat').agents(localOwner);
    expect(agents).toContainEqual(created);
    expect(agents.find(agent => agent.id === updated.id)).toMatchObject({ ...updated, sandboxId: 'box2', updatedAt: expect.any(String) });
    expect(agents.find(agent => agent.id === 'main-dev')).toMatchObject({ name: 'Main Dev', enabled: true, sandboxId: 'dev-box' });
    const local = await FileStore.open(directory, 'fake', {}, {});
    expect(await targets(local)).toMatchObject({
      'fake-local': { adapter: 'fake', enabled: true },
      'main-personal-agent': { adapter: 'fake', name: 'Research', harness: 'claude', enabled: false },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('removes legacy channel fields and notes from an existing FileStore', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-store-test-'));
  try {
    const store = await FileStore.open(directory);
    const workspace = new Workspace(store);
    const channel = await workspace.createChannel(localOwner, 'test', { name: 'Test', description: 'Existing channel' });
    const fake = new FakeHarnessAdapter(0);
    const runs = new RunService(store, { fake, boat: fake });
    const run = await runs.submitRun(localOwner, { channelId: channel.id, input: 'Keep this run' });
    await runs.processRun(run);
    const file = join(directory, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8')) as import('./store.js').State;
    const legacy = {
      ...state,
      channels: state.channels.map(item => ({
        ...item, instructions: 'Old instructions', surfaceType: 'doc', surfaceState: { text: 'Old document' },
      })),
      notes: [{ id: 'legacy-note', channelId: channel.id, title: 'Old note', body: 'Old content' }],
    };
    await writeFile(file, JSON.stringify(legacy));

    await FileStore.open(directory);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(state);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const databaseUrl = process.env.PERSONAL_AGENT_TEST_DATABASE_URL ?? process.env.DATABASE_URL;

it.skipIf(!databaseUrl)('auto-migrates PostgreSQL and preserves channels, runs, and serialized writes across pools', async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_test_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl!);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const stores = new Set<PostgresStore>();
  const open = async (harness: 'fake' | 'boat' = 'fake', sandboxIds = {}, env = {}) => {
    const store = await PostgresStore.open(isolated.href, harness, sandboxIds, env);
    stores.add(store);
    return store;
  };

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const legacy = new pg.Pool({ connectionString: isolated.href });
    try {
      await legacy.query(await readFile(new URL('../migrations/001_initial.sql', import.meta.url), 'utf8'));
      await legacy.query(await readFile(new URL('../migrations/002_new_conversation.sql', import.meta.url), 'utf8'));
      await legacy.query('CREATE TABLE personal_agent_migrations (version integer PRIMARY KEY)');
      await legacy.query('INSERT INTO personal_agent_migrations VALUES (1), (2)');
      await legacy.query(`
        INSERT INTO targets (id, workspace_id, name, adapter, harness, max_depth) VALUES
          ('fake-local', 'local', 'Fake local', 'fake', 'fake', 2),
          ('main-personal-agent', 'local', 'Personal agent', 'boat', 'codex', 2),
          ('main-dev', 'local', 'Development', 'boat', 'codex', 2),
          ('alias-owner', 'local', 'Alias owner', 'fake', 'fake', 2),
          ('alias-owner-2', 'local', 'Other alias', 'fake', 'fake', 2),
          ('scout-a', 'local', 'Scout!', 'fake', 'fake', 2),
          ('scout-b', 'local', 'Scout?', 'fake', 'fake', 2),
          ('alias-test', 'local', 'Alias Owner.', 'fake', 'fake', 2),
          ('scout-c', 'elsewhere', 'Scout?', 'fake', 'fake', 2);
        INSERT INTO channels (id, workspace_id, owner_id, slug, name)
          VALUES ('inbox', 'local', 'owner', 'inbox', 'Inbox');
        INSERT INTO runs (id, workspace_id, owner_id, channel_id, correlation_token, target_id, adapter, harness, status, input)
          VALUES ('legacy-run', 'local', 'owner', 'inbox', 'legacy-run', 'fake-local', 'fake', 'fake', 'completed', 'Legacy prompt');
        INSERT INTO messages (id, channel_id, run_id, author_type, author_name, content, created_at) VALUES
          ('legacy-root', 'inbox', 'legacy-run', 'user', 'You', 'Legacy prompt', '2025-01-01T12:00:00.000001Z'),
          ('legacy-reply', 'inbox', 'legacy-run', 'agent', 'Local Agent', 'Legacy answer', '2025-01-01T12:00:00.000002Z');
      `);
    } finally {
      await legacy.end();
    }
    const first = await open();
    const workspace = new Workspace(first);
    expect((await workspace.channels(localOwner)).map(channel => channel.slug)).toEqual(['inbox', 'research']);
    expect(await targets(first)).toMatchObject({
      'fake-local': { name: 'Local Agent' },
      'main-personal-agent': { name: 'Main' },
      'main-dev': { name: 'Main Dev' },
      'scout-a': { handle: 'scout' },
      'scout-b': { handle: 'scout-2' },
      'scout-c': { handle: 'scout' },
      'alias-test': { handle: 'alias-owner-3' },
    });
    const created = await workspace.createAgent(localOwner, { name: 'Scout', harness: 'pi', model: 'quick' });
    await workspace.updateAgent(localOwner, 'main-personal-agent', {
      name: 'Writer', enabled: false, harness: 'claude', config: { model: 'custom' },
    });
    const channel = await workspace.createChannel(localOwner, 'test', { name: 'Test', description: '' });
    const legacyChannel = await admin.query(
      `UPDATE "${schema}".channels
       SET instructions = 'Old instructions', surface_type = 'doc', surface_state = '{"text":"Old document"}'
       WHERE id = $1 AND instructions = '' AND surface_type = 'none' AND surface_state = '{}'
       RETURNING id`,
      [channel.id],
    );
    expect(legacyChannel.rows).toEqual([{ id: channel.id }]);
    await admin.query(
      `INSERT INTO "${schema}".notes (id, workspace_id, owner_id, channel_id, title, version)
       VALUES ('legacy-note', $1, $2, $3, 'Old note', 1)`,
      [localOwner.workspaceId, localOwner.ownerId, channel.id],
    );
    expect(await workspace.channels(localOwner)).toContainEqual(channel);

    const board = new Board(first);
    expect(await board.threads(localOwner, 'inbox', 'open')).toEqual([expect.objectContaining({
      id: 'legacy:inbox', rootMessageId: 'legacy-root', rootSnippet: 'Legacy prompt', replyCount: 1,
      lastActivityAt: '2025-01-01T12:00:00.000002Z', participantIds: ['fake-local', 'local'],
    })]);
    expect((await board.messages(localOwner, 'legacy:inbox')).messages).toMatchObject([
      { id: 'legacy-root', actorType: 'human' }, { id: 'legacy-reply', actorType: 'internal_agent', parentMessageId: 'legacy-root' },
    ]);
    const other = await open();
    expect(created.handle).toBe('scout-3');
    const allocated = await Promise.all([
      workspace.createAgent(localOwner, { name: 'Scout.' }),
      new Workspace(other).createAgent(localOwner, { name: 'Scout#' }),
    ]);
    expect(allocated.map(agent => agent.handle).sort()).toEqual(['scout-4', 'scout-5']);
    const update = await workspace.createAgent(localOwner, { name: 'Reviewer' });
    expect(await other.atomic(writer => writer.save('targets', { ...update, handle: 'scout' })))
      .toMatchObject({ handle: 'scout-6' });
    const extendDescription = (store: Store) => store.atomic(async writer => {
      const current = await requireChannel(writer, localOwner, channel.id, true);
      await writer.save('channels', { ...current, description: current.description + '!' });
    });
    await Promise.all(Array.from({ length: 20 }, (_, index) => extendDescription(index % 2 ? first : other)));
    expect(await workspace.channels(localOwner)).toContainEqual({ ...channel, description: '!'.repeat(20) });
    await expect(first.atomic(async writer => {
      const current = await requireChannel(writer, localOwner, channel.id, true);
      await writer.save('channels', { ...current, name: 'Rolled back' });
      throw new Error('transaction rejected');
    })).rejects.toThrow('transaction rejected');
    await expect(first.atomic(async writer => {
      const current = await requireChannel(writer, localOwner, channel.id, true);
      const target = await writer.one('targets', { id: 'fake-local' }, { lock: true });
      if (!target) throw new Error('Missing local agent');
      await writer.save('channels', { ...current, name: 'Rolled back' });
      await writer.save('targets', { ...target, maxDepth: -1 });
    })).rejects.toThrow('check constraint');
    expect((await workspace.channels(localOwner)).find(item => item.id === channel.id)?.name).toBe('Test');

    const fake = new FakeHarnessAdapter(0);
    const runs = new RunService(first, { fake, boat: fake });
    const run = await runs.submitRun(localOwner, { channelId: channel.id, agentId: 'fake-local', input: 'Persist a run', newConversation: true });
    await runs.processRun(run);
    await runs.processRun(run);
    await first.close();
    stores.delete(first);

    const restarted = await open('boat', { 'main-personal-agent': 'configured-box' }, {
      BOAT_API_KEY: 'test-key', BOAT_PERSONAL_HARNESS: 'claude', BOAT_DEFAULT_MODEL: 'model',
    });
    const reopened = new Workspace(restarted, 'boat');
    expect(await reopened.channels(localOwner)).toHaveLength(3);
    expect(await reopened.channels(localOwner)).toContainEqual({ ...channel, description: '!'.repeat(20) });
    expect((await admin.query(
      `SELECT instructions, surface_type, surface_state FROM "${schema}".channels WHERE id = $1`, [channel.id],
    )).rows).toEqual([{ instructions: 'Old instructions', surface_type: 'doc', surface_state: { text: 'Old document' } }]);
    expect((await admin.query(`SELECT title FROM "${schema}".notes WHERE id = 'legacy-note'`)).rows).toEqual([{ title: 'Old note' }]);
    expect(await targets(restarted)).toMatchObject({
      'fake-local': { adapter: 'fake', enabled: false },
      'main-personal-agent': { adapter: 'boat', name: 'Writer', enabled: false, sandboxId: 'configured-box', harness: 'claude', config: { model: 'custom' } },
      'main-dev': { adapter: 'boat', enabled: false },
    });
    expect(await reopened.agents(localOwner)).toContainEqual(created);
    expect((await reopened.messages(localOwner, channel.id)).map(message => message.authorType)).toEqual(['user', 'agent']);
    const reopenedRuns = new RunService(restarted, { fake, boat: fake }, 'boat');
    expect(await reopenedRuns.get(localOwner, 'legacy-run')).toMatchObject({ targetId: 'fake-local', status: 'completed', threadId: 'legacy:inbox' });
    const saved = await reopenedRuns.events(localOwner, run.id);
    expect(saved.run).toMatchObject({ status: 'completed', newConversation: true });
    expect(saved.events.map(event => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  } finally {
    try {
      await Promise.all([...stores].map(store => store.close()));
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.end();
    }
  }
}, 30_000);

it.skipIf(!databaseUrl)('preserves a live dispatch across PostgreSQL instances during startup', async () => {
  if (!databaseUrl) throw new Error('A PostgreSQL test URL is required.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_test_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const stores: PostgresStore[] = [];
  const open = async () => {
    const store = await PostgresStore.open(isolated.href, 'fake', {}, {});
    stores.push(store);
    return store;
  };

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const first = await open();
    const gate = new EventEmitter();
    const entered = once(gate, 'entered');
    const release = once(gate, 'release');
    const handle = { sandboxId: 'fake-main-personal-agent', conversationId: 'conversation', promptId: randomUUID() };
    const fake = new FakeHarnessAdapter();
    vi.spyOn(fake, 'submit').mockImplementation(async () => {
      gate.emit('entered');
      await release;
      return handle;
    });
    const original = new RunService(first, { fake, boat: fake }, 'fake', { ownerId: 'original' });
    const run = await original.submitRun(localOwner, { channelId: 'inbox', input: 'Keep the remote handle' });
    const dispatch = original.processRun(run);
    try {
      await Promise.race([
        entered,
        dispatch.then(() => { throw new Error('Dispatch finished without entering submit.'); }),
      ]);
      const second = await open();
      const replacementAdapter = new FakeHarnessAdapter();
      const replacement = new RunService(second, { fake: replacementAdapter, boat: replacementAdapter });
      await replacement.reconcileInFlightRuns();
      expect(await replacement.get(localOwner, run.id)).toMatchObject({
        status: 'dispatching',
        dispatchOwner: 'original',
        dispatchLeaseExpiresAt: expect.any(String),
      });
    } finally {
      gate.emit('release');
      await dispatch;
    }

    const { rows } = await admin.query(
      `SELECT status, remote_run, dispatch_owner, dispatch_lease_expires_at FROM "${schema}".runs WHERE id = $1`,
      [run.id],
    );
    expect(rows).toEqual([{
      status: 'running', remote_run: handle, dispatch_owner: null, dispatch_lease_expires_at: null,
    }]);
  } finally {
    try {
      await Promise.all(stores.map(store => store.close()));
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.end();
    }
  }
}, 30_000);

it.skipIf(!databaseUrl)('serializes appends per thread across Postgres pools and uses a precise replay cursor', async () => {
  if (!databaseUrl) throw new Error('A PostgreSQL test URL is required.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_test_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const stores: PostgresStore[] = [];
  const open = async () => {
    const store = await PostgresStore.open(isolated.href);
    stores.push(store);
    return store;
  };

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const first = await open();
    const second = await open();
    let clock = Date.now();
    const fake = new FakeHarnessAdapter(10, () => clock);
    const left = new RunService(first, { fake, boat: fake }, 'fake', { ownerId: 'left' });
    const right = new RunService(second, { fake, boat: fake }, 'fake', { ownerId: 'right' });
    const root = await left.post(localOwner, { channelId: 'inbox', content: 'Locked root' });
    const other = await left.post(localOwner, { channelId: 'inbox', content: 'Independent root' });
    if (!root.threadId || !other.threadId) throw new Error('Missing thread IDs');
    const threadId = root.threadId;
    const otherThreadId = other.threadId;
    const blocker = await admin.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(`SELECT id FROM "${schema}".threads WHERE id = $1 FOR UPDATE`, [threadId]);
      const unblocked = await right.post(localOwner, { threadId: otherThreadId, content: 'Independent reply' });
      expect(unblocked.threadId).toBe(otherThreadId);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }

    const readiness = gate<void>();
    const ensureReady = fake.ensureReady.bind(fake);
    const paused = vi.spyOn(fake, 'ensureReady').mockImplementation(async agent => {
      await readiness.promise;
      return ensureReady(agent);
    });
    let triggers;
    try {
      triggers = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        (index % 2 ? left : right).post(localOwner, { threadId, content: `@main concurrent mention ${index}` }),
      ));
    } finally {
      readiness.resolve();
      paused.mockRestore();
    }
    const outcomes = triggers.flatMap(message => message.dispatchedAgents ?? []);
    expect(outcomes.filter(item => item.status === 'received')).toHaveLength(1);
    expect(outcomes.filter(item => item.status === 'steer_failed')).toHaveLength(9);
    expect(new Set(outcomes.map(item => item.runId)).size).toBe(1);
    expect(new Set(triggers.map(message => message.createdAt)).size).toBe(10);

    const board = new Board(first);
    const sorted = (await board.messages(localOwner, threadId)).messages;
    for (let index = 1; index < sorted.length; index++) {
      expect((await board.messages(localOwner, threadId, sorted[index].id, 1)).messages).toEqual([sorted[index - 1]]);
    }
    const [run] = await left.activeRuns();
    const owner = run.dispatchOwner === 'right' ? right : left;
    await owner.processRun(run);
    const late = await right.post(localOwner, { threadId, content: 'One late message' });
    clock += 10;
    await left.processRun(run);
    expect(await first.query(reader => reader.find('sessions', { threadId }))).toMatchObject([
      { coveredThroughMsgId: sorted.at(-1)?.id, state: 'ready' },
    ]);
    await right.post(localOwner, { threadId, content: '@main follow up' });
    const [next] = await right.activeRuns();
    await right.processRun(next);
    const running = await right.get(localOwner, next.id);
    expect(running.dispatchPacket).toContain(late.content);
    expect(running.dispatchPacket).not.toContain('Local run complete');
  } finally {
    try {
      await Promise.all(stores.map(store => store.close()));
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.end();
    }
  }
}, 15_000);

it('backfills FileStore handles by creation order and allocates around IDs and other handles', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-store-test-'));
  try {
    await FileStore.open(directory);
    const file = join(directory, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    const template = state.targets[0];
    const agent = (id: string, name: string, createdAt: string) => ({
      ...template, id, name, createdAt, handle: undefined,
    });
    state.targets.push(
      agent('third', 'Scout?', '2025-01-03T00:00:00.000Z'),
      agent('second', 'Scout!', '2025-01-02T00:00:00.000Z'),
      agent('first', 'Scout.', '2025-01-01T00:00:00.000Z'),
      agent('SCOUT-2', 'An ID alias', '2025-01-04T00:00:00.000Z'),
    );
    await writeFile(file, JSON.stringify(state));
    const store = await FileStore.open(directory);
    expect(await targets(store)).toMatchObject({
      first: { handle: 'scout' }, second: { handle: 'scout-3' }, third: { handle: 'scout-4' },
    });
    const workspace = new Workspace(store);
    const agents = await Promise.all([
      workspace.createAgent(localOwner, { name: 'Scout' }),
      workspace.createAgent(localOwner, { name: 'Scout#' }),
    ]);
    expect(agents.map(item => item.handle).sort()).toEqual(['scout-5', 'scout-6']);
    const reviewer = await workspace.createAgent(localOwner, { name: 'Reviewer' });
    expect(await store.atomic(writer => writer.save('targets', { ...reviewer, handle: 'Scout' })))
      .toMatchObject({ handle: 'scout-7' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function withPostgresStores(test: (context: {
  first: PostgresStore; second: PostgresStore; admin: pg.Pool; schema: string;
}) => Promise<void>) {
  if (!databaseUrl) throw new Error('A PostgreSQL test URL is required.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_test_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const stores: PostgresStore[] = [];
  const open = async (label: string) => {
    isolated.searchParams.set('application_name', `${schema}_${label}`);
    const store = await PostgresStore.open(isolated.href);
    stores.push(store);
    return store;
  };

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const first = await open('first');
    const second = await open('second');
    await test({ first, second, admin, schema });
  } finally {
    try {
      await Promise.all(stores.map(store => store.close()));
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.end();
    }
  }
}

async function checkConversationOwnership(store: Store) {
  const fake = new FakeHarnessAdapter(0);
  const runs = new RunService(store, { fake, boat: fake });
  const submit = vi.spyOn(fake, 'submit');
  const completeLegacy = async () => {
    const run = await runs.submitRun(localOwner, { channelId: 'inbox', input: 'Legacy turn' });
    await runs.processRun(run);
    await runs.processRun(run);
    return runs.get(localOwner, run.id);
  };
  const initial = await completeLegacy();
  const reused = await completeLegacy();
  expect(initial.remoteRun).toBeDefined();
  expect(reused.remoteRun?.conversationId).toBe(initial.remoteRun?.conversationId);
  const owned = await runs.post(localOwner, { channelId: 'inbox', runId: initial.id, content: 'Owner thread' });
  const unbound = await runs.post(localOwner, { channelId: 'inbox', runId: reused.id, content: 'Different thread' });
  if (!owned.threadId || !unbound.threadId) throw new Error('Expected two threads.');
  expect(owned.producingSessionId).toBeDefined();
  expect(unbound.producingSessionId).toBeUndefined();
  expect((await runs.get(localOwner, reused.id)).sessionId).toBeUndefined();

  const duplicateThread = unbound.threadId;
  await expect(store.atomic(async writer => {
    const session = await writer.one('sessions', { threadId: owned.threadId });
    if (!session) throw new Error('Expected a session.');
    await writer.save('sessions', { ...session, threadId: duplicateThread, id: randomUUID() });
  })).rejects.toThrow();

  const followup = await runs.post(localOwner, { threadId: unbound.threadId, content: '@main cold hydrate' });
  const cold = await runs.get(localOwner, dispatchedRunId(followup));
  await runs.processRun(cold);
  expect(submit.mock.calls[2][1].conversationId).toBeUndefined();
  expect(submit.mock.calls[2][1].prompt).toContain(unbound.content);
  const legacy = await completeLegacy();
  expect(legacy.remoteRun?.conversationId).not.toBe(initial.remoteRun?.conversationId);
}

it('enforces exclusive conversation ownership and cold-hydrates an unbound FileStore thread', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-store-test-'));
  try {
    await checkConversationOwnership(await FileStore.open(directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(!databaseUrl)('enforces exclusive conversation ownership with the PostgreSQL unique index', () =>
  withPostgresStores(({ first }) => checkConversationOwnership(first)), 15_000);

it.skipIf(!databaseUrl)('reserves M1 mentions before readiness and replaces an expired unsubmitted claim', () =>
  withPostgresStores(async ({ first, second }) => {
    let clock = Date.now();
    const stalled = new FakeHarnessAdapter(1000);
    const ready = new FakeHarnessAdapter(1000);
    const ensureReady = stalled.ensureReady.bind(stalled);
    const entered = gate<void>();
    const release = gate<void>();
    vi.spyOn(stalled, 'ensureReady').mockImplementation(async agent => {
      entered.resolve();
      await release.promise;
      return ensureReady(agent);
    });
    const staleSubmit = vi.spyOn(stalled, 'submit');
    const newSubmit = vi.spyOn(ready, 'submit');
    const left = new RunService(first, { fake: stalled, boat: stalled }, 'fake', {
      ownerId: 'old', dispatchLeaseMs: 1_000, clock: () => clock,
    });
    const right = new RunService(second, { fake: ready, boat: ready }, 'fake', {
      ownerId: 'new', dispatchLeaseMs: 1_000, clock: () => clock,
    });
    const post = await left.post(localOwner, { channelId: 'inbox', content: '@main Start' });
    const runId = dispatchedRunId(post);
    const original = await left.get(localOwner, runId);
    const dispatch = left.processRun(original);
    try {
      await entered.promise;
      expect(await right.get(localOwner, runId)).toMatchObject({
        status: 'dispatching', dispatchOwner: 'old', dispatchLeaseExpiresAt: new Date(clock + 1_000).toISOString(),
      });
      expect((await right.get(localOwner, runId)).dispatchPacket).toBeUndefined();
      await right.reconcileInFlightRuns();
      expect(newSubmit).not.toHaveBeenCalled();
      clock += 1_001;
      await right.reconcileInFlightRuns();
      expect(await right.get(localOwner, runId)).toMatchObject({ status: 'running' });
      expect(newSubmit).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await dispatch;
    }
    expect(staleSubmit).not.toHaveBeenCalled();
  }), 15_000);

it.skipIf(!databaseUrl)('fences steer and cancel across pools and carries only unseen inputs into the next warm turn', () =>
  withPostgresStores(async ({ first, second }) => {
    let clock = Date.now();
    const fake = new FakeHarnessAdapter(1_000, () => clock);
    const left = new RunService(first, { fake, boat: fake }, 'fake', { clock: () => clock });
    const right = new RunService(second, { fake, boat: fake }, 'fake', { clock: () => clock });
    const board = new Board(second);
    const post = await left.post(localOwner, { channelId: 'inbox', content: '@main Start' });
    if (!post.threadId) throw new Error('Expected a thread.');
    const { threadId } = post;
    const runId = dispatchedRunId(post);
    const run = await left.get(localOwner, runId);
    await left.processRun(run);
    const backlog = [];
    for (let index = 0; index < 26; index++) {
      backlog.push(await right.post(localOwner, { threadId, content: `Unseen message ${index}` }));
    }

    const steerEntered = gate<string>();
    const steerRelease = gate<void>();
    const steer = fake.steer.bind(fake);
    vi.spyOn(fake, 'steer').mockImplementation(async (remote, packet) => {
      steerEntered.resolve(packet);
      await steerRelease.promise;
      await steer(remote, packet);
    });
    const delivery = left.post(localOwner, { threadId, content: '@main Use the new material' });
    let steered;
    let later;
    try {
      const packet = await steerEntered.promise;
      const inputs = [...packet.matchAll(/"id":"([^"]+)"/g)].map(match => match[1]);
      expect(inputs.slice(0, -1)).toEqual(backlog.map(message => message.id));
      const pending = (await board.messages(localOwner, threadId)).messages.at(-1);
      expect(inputs.at(-1)).toBe(pending?.id);
      expect(pending?.dispatchedAgents).toMatchObject([{ runId, status: 'steering' }]);
      clock += 1_001;
      await right.processRun(run);
      expect((await right.get(localOwner, runId)).status).toBe('running');
      await expect(right.cancelRun(localOwner, runId)).rejects.toThrow('no longer available for control');
      later = await right.post(localOwner, { threadId, content: '@main Left unread during steer' });
      expect(later.dispatchedAgents).toMatchObject([{ runId, status: 'steer_failed' }]);
    } finally {
      steerRelease.resolve();
      steered = await delivery;
    }
    expect(steered.dispatchedAgents).toMatchObject([{ runId, status: 'steered' }]);
    await right.processRun(run);
    const [session] = await first.query(reader => reader.find('sessions', { threadId }));
    expect(session).toMatchObject({ coveredThroughAt: steered.createdAt, coveredThroughMsgId: steered.id, state: 'ready' });

    const next = await right.post(localOwner, { threadId, content: '@main Continue' });
    const secondRun = await right.get(localOwner, dispatchedRunId(next));
    await right.processRun(secondRun);
    const running = await right.get(localOwner, secondRun.id);
    expect(running.sessionId).toBe(session.id);
    expect(running.dispatchPacket).toContain(later.content);
    for (const previous of [...backlog, steered]) expect(running.dispatchPacket).not.toContain(previous.id);

    const cancelEntered = gate<void>();
    const cancelRelease = gate<void>();
    const interrupt = fake.interrupt.bind(fake);
    vi.spyOn(fake, 'interrupt').mockImplementation(async remote => {
      expect(remote.promptId).toBe(running.remoteRun?.promptId);
      cancelEntered.resolve();
      await cancelRelease.promise;
      await interrupt(remote);
    });
    const cancellation = right.cancelRun(localOwner, running.id);
    try {
      await cancelEntered.promise;
      clock += 1_001;
      await left.processRun(running);
      expect((await left.get(localOwner, running.id)).status).toBe('running');
      expect((await left.post(localOwner, { threadId, content: '@main Keep going' })).dispatchedAgents)
        .toMatchObject([{ runId: running.id, status: 'steer_failed' }]);
    } finally {
      cancelRelease.resolve();
      expect((await cancellation).status).toBe('cancelled');
    }
    const cold = await left.post(localOwner, { threadId, content: '@main New conversation' });
    const third = await left.get(localOwner, dispatchedRunId(cold));
    await left.processRun(third);
    expect((await left.get(localOwner, third.id)).remoteRun?.conversationId).not.toBe(session.conversationId);
  }), 15_000);

it.skipIf(!databaseUrl)('keeps an expired steer on its quarantined conversation even if delivery returns late', () =>
  withPostgresStores(async ({ first, second }) => {
    let clock = Date.now();
    const fake = new FakeHarnessAdapter(10_000, () => clock);
    const options = { clock: () => clock, dispatchLeaseMs: 1_000 };
    const left = new RunService(first, { fake, boat: fake }, 'fake', options);
    const right = new RunService(second, { fake, boat: fake }, 'fake', options);
    const root = await left.post(localOwner, { channelId: 'inbox', content: '@main Start' });
    if (!root.threadId) throw new Error('Expected a thread.');
    const { threadId } = root;
    const run = await left.get(localOwner, dispatchedRunId(root));
    await left.processRun(run);
    const old = await left.get(localOwner, run.id);
    const entered = gate<void>();
    const release = gate<void>();
    vi.spyOn(fake, 'steer').mockImplementation(async () => {
      entered.resolve();
      await release.promise;
    });
    const delivery = left.post(localOwner, { threadId, content: '@main Pending' });
    try {
      await entered.promise;
      clock += 1_001;
      await right.reconcileInFlightRuns();
      expect(await right.get(localOwner, run.id)).toMatchObject({ status: 'indeterminate', control: { kind: 'unconfirmed' } });
      expect((await new Board(second).messages(localOwner, threadId)).messages.at(-1)?.dispatchedAgents)
        .toMatchObject([{ status: 'steer_failed' }]);
      const next = await right.post(localOwner, { threadId, content: '@main Continue' });
      const nextRun = await right.get(localOwner, dispatchedRunId(next));
      await right.processRun(nextRun);
      expect((await right.get(localOwner, nextRun.id)).remoteRun?.conversationId).not.toBe(old.remoteRun?.conversationId);
    } finally {
      release.resolve();
      expect((await delivery).dispatchedAgents).toMatchObject([{ status: 'steer_failed' }]);
    }
    expect(await first.query(reader => reader.find('sessions', { threadId }))).toMatchObject([
      { generation: 1, state: 'quarantined' }, { generation: 2, state: 'opening' },
    ]);
  }), 15_000);

it.skipIf(!databaseUrl)('locks the channel before the run when posting an agent root during dispatch', () =>
  withPostgresStores(async ({ first, second, admin, schema }) => {
    const fake = new FakeHarnessAdapter(10_000);
    const left = new RunService(first, { fake, boat: fake });
    const right = new RunService(second, { fake, boat: fake });
    const run = await left.submitRun(localOwner, { channelId: 'inbox', input: 'Race with an agent root' });
    const blocker = await admin.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT id FROM "${schema}".channels WHERE id = 'inbox' FOR NO KEY UPDATE`);
    const root = right.post(localOwner, { channelId: 'inbox', runId: run.id, content: 'Agent root' });
    const dispatch = left.processRun(run);
    try {
      await vi.waitFor(async () => {
        const { rows } = await admin.query(
          `SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%FROM channels%'`,
          [`${schema}_second`],
        );
        expect(rows).toHaveLength(1);
      }, { timeout: 2_000 });
      await blocker.query(`SELECT id FROM "${schema}".runs WHERE id = $1 FOR UPDATE NOWAIT`, [run.id]);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await Promise.all([root, dispatch]);
    }
    expect(await left.get(localOwner, run.id)).toMatchObject({
      threadId: (await root).threadId, status: 'running', sessionId: expect.any(String),
    });
  }), 15_000);

it.skipIf(!databaseUrl)('fans out only committed changes across PostgreSQL listeners and reconnects', () =>
  withPostgresStores(async ({ first, second, admin, schema }) => {
    const listenerPid = async () => (await admin.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND query = 'LISTEN board_events'`,
      [`${schema}_first`],
    )).rows[0]?.pid;
    const remote = vi.fn();
    const local = vi.fn();
    const unsubscribe = [first.boardEvents.subscribe(localOwner, undefined, remote),
      second.boardEvents.subscribe(localOwner, undefined, local)];
    try {
      const change = { ...localOwner, type: 'channel.updated', entityId: 'inbox' } as const;
      await expect(second.atomic(async writer => {
        writer.emit(change);
        throw new Error('Rolled back');
      })).rejects.toThrow('Rolled back');
      await second.atomic(async writer => { writer.emit({ ...change, entityId: 'research' }); });
      await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(1));
      expect(remote).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: 'research' }));
      expect(local).toHaveBeenCalledTimes(1);

      const pid = await listenerPid();
      expect(pid).toBeDefined();
      await admin.query('SELECT pg_terminate_backend($1)', [pid]);
      await vi.waitFor(async () => {
        const next = await listenerPid();
        expect(next).toBeDefined();
        expect(next).not.toBe(pid);
      }, { timeout: 3_000 });
      await second.atomic(async writer => { writer.emit(change); });
      await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(2));
      expect(remote).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: 'inbox' }));
      expect(local).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe.forEach(stop => stop());
    }
  }), 15_000);

it.skipIf(!databaseUrl)('applies migration 007 twice to a populated PostgreSQL board and shares grants across pools', async () => {
  if (!databaseUrl) throw new Error('A PostgreSQL test URL is required.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_m3_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: isolated.href });
  const stores: PostgresStore[] = [];
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await pool.query('CREATE TABLE personal_agent_migrations (version integer PRIMARY KEY)');
    for (const [index, file] of migrations.slice(0, 6).entries()) {
      await pool.query(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
      await pool.query('INSERT INTO personal_agent_migrations VALUES ($1)', [index + 1]);
    }
    await pool.query(`
      ALTER TABLE targets RENAME CONSTRAINT targets_adapter_check TO old_adapter_values;
      INSERT INTO channels (id, workspace_id, owner_id, slug, name)
        VALUES ('inbox', 'local', 'owner', 'inbox', 'Inbox');
      INSERT INTO threads (id, workspace_id, owner_id, channel_id, created_by)
        VALUES ('existing', 'local', 'owner', 'inbox', 'owner');
      INSERT INTO messages (id, channel_id, thread_id, author_type, author_name, actor_type, actor_id, owner_user_id, kind, content, widget_meta)
        VALUES ('vote', 'inbox', 'existing', 'user', 'You', 'human', 'owner', 'owner', 'widget_event', 'Voted',
          '{"targetBlockId":"poll","blockType":"poll","state":{"votes":{"owner":["blue"]}},"version":1}');
    `);
    const first = await PostgresStore.open(isolated.href);
    stores.push(first);
    const second = await PostgresStore.open(isolated.href);
    stores.push(second);
    const left = new Multiplayer(first, 'fake');
    const right = new Multiplayer(second, 'fake');
    const { code } = await left.createInvite(localOwner, 'inbox', 1);
    const results = await Promise.allSettled([left.acceptInvite(code, 'Alex'), right.acceptInvite(code, 'Alex')]);
    const accepted = results.find(result => result.status === 'fulfilled');
    if (!accepted) throw new Error('Expected single-use invite acceptance.');
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const user = accepted.value.user;
    const agent = await new Workspace(first).createAgent({ workspaceId: user.workspaceId, ownerId: user.id },
      { name: 'External', actorKind: 'external_agent' });
    expect(agent).toMatchObject({ adapter: 'external', harness: 'mcp' });
    await pool.query(await readFile(new URL('../migrations/007_mcp_inbox_multiplayer.sql', import.meta.url), 'utf8'));
    expect((await left.access(localOwner, 'inbox')).members.map(item => item.userId)).toEqual(['local', user.id]);
    expect(await new Board(second).messages(localOwner, 'existing')).toMatchObject({
      messages: [{ id: 'vote', actorId: 'local', authorName: 'Jason' }],
      widgetStates: [{ blockId: 'poll', state: { votes: { local: ['blue'] } } }],
    });
    expect(await first.query(reader => reader.find('workspaceUsers', { id: 'local' }))).toEqual([
      expect.objectContaining({ workspaceId: 'default', name: 'Jason', handle: 'owner', role: 'owner' }),
    ]);
    const member = { workspaceId: user.workspaceId, ownerId: user.id };
    const grant = await left.mintToken(member, agent.id, 'Review', ['inbox']);
    expect(await right.tokens(member, agent.id)).toEqual([grant.record]);
    const fake = new FakeHarnessAdapter();
    const runs = new RunService(first, { boat: fake, fake });
    const post = await runs.post(localOwner, { channelId: 'inbox', content: '@external review' });
    const [item] = await right.inbox(member, agent.id);
    expect(item).toMatchObject({ messageId: post.id, targetId: agent.id, status: 'pending' });
    await expect(left.ackInbox(member, item.id)).resolves.toMatchObject({ status: 'acked' });
    await left.removeMember(localOwner, 'inbox', user.id);
    expect(await new Workspace(second).channels(member)).toEqual([]);
    expect(await right.inbox(member, agent.id, 'all')).toEqual([]);
  } finally {
    await Promise.all(stores.map(store => store.close()));
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
}, 15_000);

it.skipIf(!databaseUrl)('migrates a populated PG17 board through 008 and serializes surface edits across pools', async () => {
  if (!databaseUrl) throw new Error('A PostgreSQL test URL is required.');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_m4_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: isolated.href });
  const stores: PostgresStore[] = [];
  let voice: VoiceService | undefined;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await pool.query('CREATE TABLE personal_agent_migrations (version integer PRIMARY KEY)');
    for (const [index, file] of migrations.slice(0, 7).entries()) {
      await pool.query(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
      await pool.query('INSERT INTO personal_agent_migrations VALUES ($1)', [index + 1]);
    }
    await pool.query(`
      INSERT INTO channels (id, workspace_id, owner_id, slug, name)
        VALUES ('inbox', 'default', 'local', 'inbox', 'Inbox');
      INSERT INTO channel_members (channel_id, user_id, role) VALUES ('inbox', 'local', 'owner');
      INSERT INTO threads (id, workspace_id, owner_id, channel_id, created_by)
        VALUES ('existing', 'default', 'local', 'inbox', 'local');
      INSERT INTO messages (id, channel_id, thread_id, author_type, author_name, actor_type, actor_id, owner_user_id, kind, content)
        VALUES ('legacy', 'inbox', 'existing', 'user', 'Jason', 'human', 'local', 'local', 'message', 'Keep this conversation');
    `);

    const first = await PostgresStore.open(isolated.href);
    stores.push(first);
    const second = await PostgresStore.open(isolated.href);
    stores.push(second);
    expect((await pool.query('SELECT max(version) AS version FROM personal_agent_migrations')).rows[0]).toEqual({ version: migrations.length });
    const left = new SurfaceService(first);
    const right = new SurfaceService(second);
    const board = await left.create(localOwner, 'inbox', { kind: 'whiteboard', title: 'Planning' });
    const event = vi.fn();
    const unsubscribe = second.boardEvents.subscribe(localOwner, undefined, event);
    try {
      await Promise.all([left, right].map((surface, index) => surface.update(localOwner, 'inbox', board.id, {
        patch: { items: [{ id: 'item-' + index, kind: 'note', text: 'Collaborate', x: index, y: index }] },
      })));
      expect(await right.list(localOwner, 'inbox')).toMatchObject([{ id: board.id, version: 3, state: {
        items: expect.arrayContaining([expect.objectContaining({ id: 'item-0' }), expect.objectContaining({ id: 'item-1' })]),
      } }]);
      await vi.waitFor(() => expect(event).toHaveBeenCalledWith(expect.objectContaining({ type: 'surface.updated', entityId: board.id })));
    } finally { unsubscribe(); }
    const fake = new FakeHarnessAdapter(0);
    voice = new VoiceService(first, new RunService(first, { boat: fake, fake }), left, 'fake', { GEMINI_API_KEY: 'test' });
    const call = await voice.start(localOwner, { agentId: 'main-personal-agent', channelId: 'inbox', threadId: 'existing' });
    await voice.end(localOwner, call.call.id);
    await pool.query(await readFile(new URL('../migrations/008_surfaces_and_voice.sql', import.meta.url), 'utf8'));
    expect(await new Board(second).messages(localOwner, 'existing')).toMatchObject({ messages: [
      { id: 'legacy', content: 'Keep this conversation' },
      { id: call.messageId, kind: 'call', callMeta: { agentName: 'Main', status: 'ended', transcript: [] } },
    ] });
    expect(await second.query(reader => reader.one('voiceCalls', { id: call.call.id }))).toMatchObject({ status: 'ended', transcript: [] });
    await right.remove(localOwner, 'inbox', board.id);
    expect(await left.list(localOwner, 'inbox')).toEqual([]);
  } finally {
    await voice?.close();
    await Promise.all(stores.map(store => store.close()));
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
}, 15_000);
