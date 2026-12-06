import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { FakeHarnessAdapter } from './boat.js';
import { migrations } from './migrate.mjs';
import { RunService } from './runs.js';
import { FileStore, localOwner, PostgresStore, type Store } from './store.js';
import { Workspace } from './workspace.js';

it('lists every SQL migration exactly once in filename order', async () => {
  const files = await readdir(new URL('../migrations/', import.meta.url));
  expect(migrations).toEqual(files.filter(file => file.endsWith('.sql')).sort());
});

async function targets(store: Store) {
  return store.read(state => Object.fromEntries(state.targets.map(target => [target.id, target])));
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
    await unconfigured.transact(state => {
      state.targets.find(agent => agent.id === 'main-personal-agent')!.name = 'Personal agent';
      state.targets.find(agent => agent.id === 'main-dev')!.name = 'Development';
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
    const state = await store.read(snapshot => snapshot);
    const legacy = {
      ...state,
      channels: state.channels.map(item => ({
        ...item, instructions: 'Old instructions', surfaceType: 'doc', surfaceState: { text: 'Old document' },
      })),
      notes: [{ id: 'legacy-note', channelId: channel.id, title: 'Old note', body: 'Old content' }],
    };
    const file = join(directory, 'state.json');
    await writeFile(file, JSON.stringify(legacy));

    const reopened = await FileStore.open(directory);
    expect(await reopened.read(snapshot => snapshot)).toEqual(state);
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
          ('main-dev', 'local', 'Development', 'boat', 'codex', 2);
        INSERT INTO channels (id, workspace_id, owner_id, slug, name)
          VALUES ('inbox', 'local', 'owner', 'inbox', 'Inbox');
        INSERT INTO runs (id, workspace_id, owner_id, channel_id, correlation_token, target_id, adapter, harness, status, input)
          VALUES ('legacy-run', 'local', 'owner', 'inbox', 'legacy-run', 'fake-local', 'fake', 'fake', 'completed', 'Legacy prompt');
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

    const other = await open();
    const extendDescription = (store: Store) => store.transact(state => {
      state.channels.find(item => item.id === channel.id)!.description += '!';
    });
    await Promise.all(Array.from({ length: 20 }, (_, index) => extendDescription(index % 2 ? first : other)));
    expect(await workspace.channels(localOwner)).toContainEqual({ ...channel, description: '!'.repeat(20) });
    await expect(first.transact(state => {
      state.channels.splice(0, 1);
      throw new Error('transaction rejected');
    })).rejects.toThrow('transaction rejected');
    await expect(first.transact(state => {
      state.channels.find(item => item.id === channel.id)!.name = 'Rolled back';
      state.targets.find(item => item.id === 'fake-local')!.maxDepth = -1;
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
    expect(await reopenedRuns.get(localOwner, 'legacy-run')).toMatchObject({ targetId: 'fake-local', status: 'completed' });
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
