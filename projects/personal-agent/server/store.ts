import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import pg, { type PoolClient } from 'pg';
import { migrate } from './migrate.mjs';
import type { Agent, Channel, Data, Message, Run, RunEvent, Scope } from '../shared/domain.js';
export type { Agent, Channel, Message, Run, RunEvent } from '../shared/domain.js';

export interface State {
  channels: Channel[];
  messages: Message[];
  targets: StoredAgent[];
  runs: Run[];
  events: RunEvent[];
}

export interface Store {
  readonly kind: string;
  close?(): Promise<void>;
  read<T>(select: (state: Readonly<State>) => T): Promise<T>;
  transact<T>(change: (state: State) => T | Promise<T>): Promise<T>;
}

export const localOwner: Scope = { workspaceId: 'local', ownerId: 'owner' };
export const now = () => new Date().toISOString();
export const owns = (scope: Scope, item: Scope) =>
  item.ownerId === scope.ownerId && item.workspaceId === scope.workspaceId;

export function appendEvent(state: State, run: Run, kind: string, payload: Data = {}) {
  const previous = state.events.findLast(event => event.runId === run.id);
  state.events.push({
    id: randomUUID(), runId: run.id, seq: (previous?.seq ?? 0) + 1,
    kind, payload, createdAt: now(),
  });
}

export type StoredAgent = Agent & { seedOverrides?: { name?: true; description?: true; enabled?: boolean } };
type Harness = Agent['adapter'];
type SandboxIds = Record<string, string | undefined>;

const legacyNames: Record<string, string> = {
  'fake-local': 'Fake local',
  'main-personal-agent': 'Personal agent',
  'main-dev': 'Development',
};
const legacyDescriptions: Record<string, string> = {
  'main-personal-agent': 'Personal Boat sandbox',
  'main-dev': 'Development Boat sandbox',
};

export const isSeedAgent = (id: string) => Object.hasOwn(legacyNames, id);

export const visibleAgent = (agent: Agent, scope: Scope, mode: Harness) =>
  agent.workspaceId === scope.workspaceId && (mode !== 'boat' || agent.id !== 'fake-local');

function seed(harness: Harness, sandboxIds: SandboxIds, env: NodeJS.ProcessEnv): State {
  const createdAt = now();
  const timestamps = { createdAt, updatedAt: createdAt };
  const defaultAgent = (id: string, name: string, description: string, provider?: string): Agent => {
    const sandboxId = harness === 'boat' ? sandboxIds[id] : undefined;
    const config: Data = {};
    if (env.BOAT_DEFAULT_MODEL) config.model = env.BOAT_DEFAULT_MODEL;
    if (env.BOAT_DEFAULT_REASONING_EFFORT) config.reasoningEffort = env.BOAT_DEFAULT_REASONING_EFFORT;
    return {
      ...timestamps, id, name, description, adapter: harness, harness: provider || 'codex',
      workspaceId: localOwner.workspaceId, maxDepth: 2, enabled: harness === 'fake' || Boolean(env.BOAT_API_KEY && sandboxId),
      config, ...(sandboxId ? { sandboxId } : {}),
    };
  };
  return {
    channels: [
      { id: 'inbox', slug: 'inbox', name: 'Inbox', description: 'A place to start anything.' },
      { id: 'research', slug: 'research', name: 'Research', description: 'Collect questions, sources, and findings.' },
    ].map(channel => ({
      ...localOwner, ...timestamps, ...channel,
    })),
    targets: [
      {
        ...timestamps, id: 'fake-local', name: 'Local Agent', description: 'Deterministic local harness',
        harness: 'fake', adapter: 'fake', workspaceId: localOwner.workspaceId, maxDepth: 2, enabled: harness === 'fake', config: {},
      },
      defaultAgent('main-personal-agent', 'Main', 'Primary workspace agent', env.BOAT_PERSONAL_HARNESS),
      defaultAgent('main-dev', 'Main Dev', 'Additional workspace agent', env.BOAT_DEV_HARNESS),
    ],
    messages: [], runs: [], events: [],
  };
}

function seedDefaults(state: State, harness: Harness, sandboxIds: SandboxIds, env: NodeJS.ProcessEnv) {
  const defaults = seed(harness, sandboxIds, env);
  for (const channel of defaults.channels) {
    if (!state.channels.some(item => item.id === channel.id || (owns(channel, item) && item.slug === channel.slug))) {
      state.channels.push(channel);
    }
  }
  for (const configured of defaults.targets) {
    const agent = state.targets.find(item => item.id === configured.id);
    if (!agent) {
      state.targets.push(configured);
      continue;
    }
    const next = { ...agent, adapter: configured.adapter };
    if (!agent.seedOverrides?.name && agent.name === legacyNames[agent.id] &&
        !state.targets.some(item => item.workspaceId === agent.workspaceId && item.name.toLowerCase() === configured.name.toLowerCase())) {
      next.name = configured.name;
    }
    if (!agent.seedOverrides?.description && agent.description === legacyDescriptions[agent.id]) {
      next.description = configured.description;
    }
    if (configured.sandboxId) next.sandboxId = configured.sandboxId;
    next.enabled = agent.id === 'fake-local' && harness === 'boat'
      ? false
      : agent.seedOverrides?.enabled ?? (harness === 'fake' || Boolean(env.BOAT_API_KEY && next.sandboxId));
    if (!isDeepStrictEqual(agent, next)) Object.assign(agent, next, { updatedAt: configured.updatedAt });
  }
}

export class FileStore implements Store {
  readonly kind = 'file';
  private pending: Promise<unknown> = Promise.resolve();

  private constructor(private readonly file: string, private state: State) {}

  static async open(dir: string, harness: Harness = 'fake', sandboxIds: SandboxIds = {}, env = process.env) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'state.json');
    let state: State & {
      notes?: unknown;
      channels: (Channel & { instructions?: unknown; surfaceType?: unknown; surfaceState?: unknown })[];
    };
    try {
      state = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const store = new FileStore(file, seed(harness, sandboxIds, env));
      await store.persist(store.state);
      return store;
    }
    const previous = structuredClone(state);
    delete state.notes;
    for (const channel of state.channels) {
      delete channel.instructions;
      delete channel.surfaceType;
      delete channel.surfaceState;
    }
    seedDefaults(state, harness, sandboxIds, env);
    const store = new FileStore(file, state);
    if (!isDeepStrictEqual(previous, state)) await store.persist(state);
    return store;
  }

  async read<T>(select: (state: Readonly<State>) => T): Promise<T> {
    await this.pending;
    return select(structuredClone(this.state));
  }

  transact<T>(change: (state: State) => T | Promise<T>): Promise<T> {
    const operation = this.pending.then(async () => {
      const next = structuredClone(this.state);
      const result = structuredClone(await change(next));
      await this.persist(next);
      this.state = next;
      return result;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }

  private async persist(state: State) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

const tables = [
  { key: 'channels', name: 'channels', order: 'created_at, id',
    columns: 'id workspace_id owner_id slug name description created_at updated_at' },
  { key: 'targets', name: 'targets', order: 'created_at, id',
    columns: 'id workspace_id name description adapter harness sandbox_id credential_profile max_depth enabled config created_at updated_at seed_overrides' },
  { key: 'runs', name: 'runs', order: 'created_at, id',
    columns: 'id workspace_id owner_id channel_id parent_run_id depth idempotency_key new_conversation correlation_token target_id adapter harness status input output error remote_run remote_cursor dispatch_owner dispatch_lease_expires_at created_at updated_at completed_at' },
  { key: 'messages', name: 'messages', order: "created_at, (author_type = 'agent'), id",
    columns: 'id channel_id run_id author_type author_name content ui_blocks created_at' },
  { key: 'events', name: 'run_events', order: 'run_id, seq',
    columns: 'id run_id seq kind payload created_at' },
] as const;

const fieldName = (column: string) => column.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

async function loadState(client: PoolClient) {
  const state = {} as State;
  for (const { key, name, order, columns } of tables) {
    const { rows } = await client.query(`SELECT ${columns.split(' ').join(', ')} FROM ${name} ORDER BY ${order}`);
    Object.assign(state, {
      [key]: rows.map(row => Object.fromEntries(Object.entries(row)
        .filter(([, value]) => value !== null)
        .map(([column, value]) => [fieldName(column), value instanceof Date ? value.toISOString() : value]))),
    });
  }
  return state;
}

async function saveChanges(client: PoolClient, previous: State, next: State) {
  for (const { key, name, columns } of tables) {
    const old = new Map(previous[key].map(row => [row.id, row]));
    const changed = next[key].filter(row => !isDeepStrictEqual(old.get(row.id), row));
    if (!changed.length) continue;
    const fields = columns.split(' ');
    const rows = changed.map(row => Object.fromEntries(fields.map(column =>
      [column, (row as unknown as Data)[fieldName(column)]],
    )));
    const names = fields.join(', ');
    const updates = fields.slice(1).map(column => `${column} = EXCLUDED.${column}`).join(', ');
    await client.query(
      `INSERT INTO ${name} (${names}) SELECT ${names} FROM jsonb_populate_recordset(NULL::${name}, $1)
       ON CONFLICT (id) DO UPDATE SET ${updates}`,
      [JSON.stringify(rows)],
    );
  }
  for (const { key, name } of [...tables].reverse()) {
    const retained = new Set(next[key].map(row => row.id));
    const removed = previous[key].filter(row => !retained.has(row.id)).map(row => row.id);
    if (removed.length) await client.query(`DELETE FROM ${name} WHERE id = ANY($1::text[])`, [removed]);
  }
}

export class PostgresStore implements Store {
  readonly kind = 'postgres';

  private constructor(private readonly pool: pg.Pool) {
    pool.on('error', error => console.error('Personal agent PostgreSQL connection error:', error));
  }

  static async open(connectionString: string, harness: Harness = 'fake', sandboxIds: SandboxIds = {}, env = process.env) {
    const store = new PostgresStore(new pg.Pool({ connectionString }));
    try {
      const client = await store.pool.connect();
      try {
        await migrate(client);
      } finally {
        client.release();
      }
      await store.transact(state => seedDefaults(state, harness, sandboxIds, env));
      return store;
    } catch (error) {
      await store.close();
      throw error;
    }
  }

  close() {
    return this.pool.end();
  }

  private async transaction<T>(begin: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let rollbackFailed = false;
    try {
      await client.query(begin);
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        rollbackFailed = true;
      }
      throw error;
    } finally {
      client.release(rollbackFailed);
    }
  }

  read<T>(select: (state: Readonly<State>) => T): Promise<T> {
    return this.transaction('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async client => select(await loadState(client)));
  }

  transact<T>(change: (state: State) => T | Promise<T>): Promise<T> {
    return this.transaction('BEGIN ISOLATION LEVEL READ COMMITTED', async client => {
      await client.query('SELECT pg_advisory_xact_lock(48723002)');
      const previous = await loadState(client);
      const next = structuredClone(previous);
      const value = structuredClone(await change(next));
      await saveChanges(client, previous, next);
      return value;
    });
  }
}

export function createStore(env: NodeJS.ProcessEnv = process.env): Promise<Store> {
  const harness = env.PERSONAL_AGENT_HARNESS === 'boat' ? 'boat' : 'fake';
  const sandboxIds = {
    'main-personal-agent': env.BOAT_PERSONAL_SANDBOX_ID,
    'main-dev': env.BOAT_DEV_SANDBOX_ID,
  };
  return env.DATABASE_URL
    ? PostgresStore.open(env.DATABASE_URL, harness, sandboxIds, env)
    : FileStore.open(env.PERSONAL_AGENT_DATA_DIR ?? '.data', harness, sandboxIds, env);
}
