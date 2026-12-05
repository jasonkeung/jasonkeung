import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { expect, it } from 'vitest';
import { FakeHarnessAdapter } from './boat.js';
import { RunService } from './runs.js';
import { FileStore, localOwner, PostgresStore, type Store } from './store.js';
import { Workspace } from './workspace.js';

async function targets(store: Store) {
  return store.read(state => Object.fromEntries(state.targets.map(target => [target.id, target])));
}

it('refreshes default FileStore target configuration from the current environment', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-store-test-'));
  try {
    const ids = { 'main-personal-agent': 'box1' };
    const unconfigured = await FileStore.open(directory, 'boat', ids, {});
    expect(await targets(unconfigured)).toMatchObject({
      'fake-local': { adapter: 'fake', enabled: true },
      'main-personal-agent': { adapter: 'boat', sandboxId: 'box1', enabled: false },
      'main-dev': { adapter: 'boat', enabled: false },
    });
    const boat = await FileStore.open(directory, 'boat', ids, {
      BOAT_API_KEY: 'test-key', BOAT_PERSONAL_HARNESS: 'claude', BOAT_DEV_HARNESS: 'pi',
      BOAT_DEFAULT_MODEL: 'test-model', BOAT_DEFAULT_REASONING_EFFORT: 'high',
    });
    expect(await targets(boat)).toMatchObject({
      'main-personal-agent': { harness: 'claude', enabled: true, config: { model: 'test-model', reasoningEffort: 'high' } },
      'main-dev': { harness: 'pi', enabled: false },
    });
    const local = await FileStore.open(directory, 'fake', ids, {});
    const configured = await targets(local);
    expect(configured['main-personal-agent']).toMatchObject({ adapter: 'fake', harness: 'codex', enabled: true });
    expect(configured['main-personal-agent'].config).toEqual({});
    expect(configured['main-personal-agent'].sandboxId).toBeUndefined();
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
    const first = await open();
    const workspace = new Workspace(first);
    expect((await workspace.channels(localOwner)).map(channel => channel.slug)).toEqual(['inbox', 'research']);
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
    const run = await runs.submitRun(localOwner, { channelId: channel.id, input: 'Persist a run', newConversation: true });
    await runs.processRun(run);
    await runs.processRun(run);
    await first.close();
    stores.delete(first);

    const restarted = await open('boat', { 'main-personal-agent': 'configured-box' }, {
      BOAT_API_KEY: 'test-key', BOAT_PERSONAL_HARNESS: 'claude', BOAT_DEFAULT_MODEL: 'model',
    });
    const reopened = new Workspace(restarted);
    expect(await reopened.channels(localOwner)).toHaveLength(3);
    expect(await reopened.channels(localOwner)).toContainEqual({ ...channel, description: '!'.repeat(20) });
    expect((await admin.query(
      `SELECT instructions, surface_type, surface_state FROM "${schema}".channels WHERE id = $1`, [channel.id],
    )).rows).toEqual([{ instructions: 'Old instructions', surface_type: 'doc', surface_state: { text: 'Old document' } }]);
    expect((await admin.query(`SELECT title FROM "${schema}".notes WHERE id = 'legacy-note'`)).rows).toEqual([{ title: 'Old note' }]);
    expect(await targets(restarted)).toMatchObject({
      'fake-local': { adapter: 'fake', enabled: true },
      'main-personal-agent': { adapter: 'boat', enabled: true, sandboxId: 'configured-box', harness: 'claude', config: { model: 'model' } },
      'main-dev': { adapter: 'boat', enabled: false },
    });
    expect((await reopened.messages(localOwner, channel.id)).map(message => message.authorType)).toEqual(['user', 'agent']);
    const saved = await new RunService(restarted, { fake, boat: fake }).events(localOwner, run.id);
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
});

