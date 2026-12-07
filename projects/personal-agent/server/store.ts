import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import pg, { type PoolClient } from 'pg';
import { migrate } from './migrate.mjs';
import { BoardEventBus, type BoardChange } from './board-events.js';
import { openMatchStates, type Subscription, type ProactiveEvent, type EventMatch, type RunCommand, isActive, isBackgroundRun, type BrainDoc, type Commitment, type CommitmentOccurrence, type WorkerTask, widgetBlockId, type ChannelSurface, type VoiceCall, type AgentToken, type AuthPrincipal, type ChannelAgentPolicy, type ChannelInvite, type ChannelMember, type InboxItem, type WorkspaceUser, type Notification, type PushSubscriptionRecord, type UiBlock, type WidgetStateSnapshot, type Agent, type Channel, type ChannelPrefs, type Data, type Message, type Run, type RunEvent, type Scope, type Thread, type ThreadAgentSession, type ThreadPrefs } from '../shared/domain.js';
export type { Agent, Channel, Message, Run, RunEvent } from '../shared/domain.js';

export interface State {
  channels: Channel[];
  messages: Message[];
  targets: StoredAgent[];
  runs: Run[];
  events: RunEvent[];
  threads: Thread[];
  sessions: ThreadAgentSession[];
  notifications: Notification[];
  pushSubscriptions: PushSubscriptionRecord[];
  channelPrefs: ChannelPrefs[];
  threadPrefs: ThreadPrefs[];
  workspaceUsers: (WorkspaceUser & { tokenHash?: string })[];
  channelMembers: ChannelMember[];
  channelInvites: (ChannelInvite & { codeHash: string })[];
  agentTokens: (AgentToken & { tokenHash: string })[];
  inbox: InboxItem[];
  channelAgents: ChannelAgentPolicy[];
  surfaces: ChannelSurface[];
  voiceCalls: VoiceCall[];
  commitments: Commitment[];
  commitmentOccurrences: CommitmentOccurrence[];
  brainDocs: BrainDoc[];
  workerTasks: WorkerTask[];
  subscriptions: Subscription[];
  proactiveEvents: ProactiveEvent[];
  eventMatches: EventMatch[];
  runCommands: RunCommand[];
}

export interface Store {
  readonly kind: string;
  readonly boardEvents: BoardEventBus;
  query<T>(work: (reader: StoreReader) => Promise<T>): Promise<T>;
  atomic<T>(work: (writer: StoreWriter) => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

export const localOwner: Scope = { workspaceId: 'default', ownerId: 'local' };
export const localPrincipal: AuthPrincipal = {
  ...localOwner, actorId: localOwner.ownerId, actorName: 'Jason', actorType: 'human', role: 'owner',
};
export const now = () => new Date().toISOString();
export const handleFor = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export const scopeOf = ({ ownerId, workspaceId }: Scope): Scope => ({ ownerId, workspaceId });
export const owns = (scope: Scope, item: Scope) =>
  item.ownerId === scope.ownerId && item.workspaceId === scope.workspaceId;

export type StoredAgent = Agent & { seedOverrides?: { name?: true; description?: true; enabled?: boolean; harness?: true } };
type Harness = Run['adapter'];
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

function allocateHandle(agent: Agent, agents: Agent[], aliases = agents) {
  const preferred = agent.handle?.toLowerCase() || handleFor(agent.name) || handleFor(agent.id) || 'agent';
  const unavailable = new Set(agents.filter(other => other.workspaceId === agent.workspaceId && other.id !== agent.id)
    .map(other => other.handle?.toLowerCase()));
  for (const other of aliases) {
    if (other.workspaceId === agent.workspaceId && other.id !== agent.id) unavailable.add(other.id.toLowerCase());
  }
  if (agent.workspaceId === localOwner.workspaceId) {
    for (const id of Object.keys(legacyNames)) {
      if (id !== agent.id) unavailable.add(id);
    }
  }
  let candidate = preferred;
  for (let suffix = 2; unavailable.has(candidate); suffix++) candidate = `${preferred}-${suffix}`;
  return candidate;
}

export const agentHandleLock = (workspaceId: string) => ['agent-handles', workspaceId];

function backfillFileHandles(state: State) {
  const allocated: Agent[] = [];
  for (const agent of [...state.targets].sort(compareCursor)) {
    agent.handle = allocateHandle(agent, allocated, state.targets);
    allocated.push(agent);
  }
}

function backfillFileConversations(state: State) {
  const claimed = new Set<string>();
  for (const session of [...state.sessions].sort(compareCursor)) {
    if (session.conversationId === undefined) continue;
    const key = JSON.stringify([session.workspaceId, session.sandboxId, session.conversationId]);
    if (claimed.has(key)) {
      delete session.conversationId;
      session.state = 'retired';
      session.retiredAt ??= now();
    } else claimed.add(key);
  }
}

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
      ...localOwner, ...timestamps, ...channel, personalOnly: false,
    })),
    targets: [
      {
        ...timestamps, id: 'fake-local', name: 'Local Agent', description: 'Deterministic local harness',
        harness: 'fake', adapter: 'fake', workspaceId: localOwner.workspaceId, maxDepth: 2, enabled: harness === 'fake', config: {},
      },
      defaultAgent('main-personal-agent', 'Main', 'Primary workspace agent', env.BOAT_PERSONAL_HARNESS ?? (harness === 'boat' ? 'pi' : undefined)),
      defaultAgent('main-dev', 'Main Dev', 'Additional workspace agent', env.BOAT_DEV_HARNESS),
    ],
    messages: [], runs: [], events: [], threads: [], sessions: [], notifications: [], pushSubscriptions: [], channelPrefs: [], threadPrefs: [],
    workspaceUsers: [defaultUser(createdAt)], channelMembers: [], channelInvites: [], agentTokens: [], inbox: [], channelAgents: [], surfaces: [], voiceCalls: [],
    commitments: [], commitmentOccurrences: [], brainDocs: [], workerTasks: [], subscriptions: [], proactiveEvents: [], eventMatches: [], runCommands: [],
  };
}

const defaultUser = (createdAt: string): WorkspaceUser => ({
  id: localOwner.ownerId, workspaceId: localOwner.workspaceId, name: localPrincipal.actorName, handle: 'owner', role: 'owner', createdAt,
});

export const ownerMembership = (channel: Channel): ChannelMember => ({
  channelId: channel.id, userId: channel.ownerId, role: 'owner', createdAt: channel.createdAt,
});

function backfillMembership(state: State) {
  const legacyChannels = new Set(state.channels.filter(channel => channel.workspaceId === 'local' && channel.ownerId === 'owner').map(channel => channel.id));
  for (const row of [...state.channels, ...state.threads, ...state.runs]) {
    if (row.workspaceId === 'local' && row.ownerId === 'owner') Object.assign(row, localOwner);
  }
  for (const thread of state.threads.filter(thread => legacyChannels.has(thread.channelId))) {
    if (thread.createdBy === 'owner') thread.createdBy = localOwner.ownerId;
    if (thread.resolvedBy === 'owner') thread.resolvedBy = localOwner.ownerId;
  }
  for (const agent of state.targets.filter(agent => agent.workspaceId === 'local' &&
      (!agent.ownerUserId || ['owner', 'local'].includes(agent.ownerUserId)))) {
    agent.workspaceId = localOwner.workspaceId;
    agent.ownerUserId = localOwner.ownerId;
  }
  const legacyThreadIds = new Set(state.threads.filter(thread => legacyChannels.has(thread.channelId)).map(thread => thread.id));
  for (const session of state.sessions.filter(session => legacyThreadIds.has(session.threadId))) session.workspaceId = localOwner.workspaceId;
  for (const message of state.messages.filter(message => legacyChannels.has(message.channelId))) {
    if (message.ownerUserId === 'owner') message.ownerUserId = localOwner.ownerId;
    if (message.actorType === 'human' && message.actorId === 'owner') {
      message.actorId = localOwner.ownerId;
      if (message.authorName === 'You') message.authorName = localPrincipal.actorName;
    }
    const meta = message.widgetMeta;
    if (meta?.blockType === 'poll') {
      const votes = meta.state.votes;
      if (typeof votes === 'object' && votes && 'owner' in votes) {
        const { owner, ...otherVotes } = votes;
        meta.state.votes = { local: owner, ...otherVotes };
      }
    }
    if (meta?.blockType === 'approval_card' && meta.state.decidedBy === 'owner') meta.state.decidedBy = localOwner.ownerId;
    if (meta?.blockType === 'form_card' && meta.state.submittedBy === 'owner') meta.state.submittedBy = localOwner.ownerId;
  }
  for (const prefs of [...state.channelPrefs.filter(prefs => legacyChannels.has(prefs.channelId)),
    ...state.threadPrefs.filter(prefs => legacyThreadIds.has(prefs.threadId))]) {
    if (prefs.userId === 'owner') prefs.userId = localOwner.ownerId;
  }
  for (const row of [...state.notifications, ...state.pushSubscriptions]) {
    if (row.workspaceId === 'local' && row.userId === 'owner') {
      row.workspaceId = localOwner.workspaceId;
      row.userId = localOwner.ownerId;
    }
  }
  for (const threadId of legacyThreadIds) {
    if (state.threadPrefs.some(prefs => prefs.threadId === threadId && prefs.userId === localOwner.ownerId)) continue;
    const message = state.messages.find(item => item.threadId === threadId && item.actorType === 'human' && item.actorId === localOwner.ownerId);
    if (message) state.threadPrefs.push({ threadId, userId: localOwner.ownerId, participating: true, updatedAt: message.createdAt });
  }
  state.workspaceUsers ??= [defaultUser(now())];
  state.channelMembers ??= [];
  state.channelInvites ??= [];
  state.agentTokens ??= [];
  state.inbox ??= [];
  state.channelAgents ??= [];
}

function seedMembership(state: State) {
  for (const channel of state.channels) {
    if (!state.channelMembers.some(row => row.channelId === channel.id && row.userId === channel.ownerId)) {
      state.channelMembers.push(ownerMembership(channel));
    }
  }
}

function seedDefaults(state: Pick<State, 'channels' | 'targets'>, harness: Harness, sandboxIds: SandboxIds, env: NodeJS.ProcessEnv) {
  const defaults = seed(harness, sandboxIds, env);
  for (const agent of [...state.targets, ...defaults.targets]) {
    agent.handle ||= handleFor(agent.name) || handleFor(agent.id) || 'agent';
    agent.actorKind ??= 'internal_agent';
    agent.ownerUserId ??= 'local';
    agent.invokePolicy ??= 'owner_only';
  }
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
    if (harness === 'boat' && agent.id === 'main-personal-agent' && !agent.seedOverrides?.harness &&
        (env.BOAT_PERSONAL_HARNESS !== undefined || agent.adapter !== 'boat')) next.harness = configured.harness;
    if (harness === 'boat' && agent.id === 'main-dev' && !agent.seedOverrides?.harness && env.BOAT_DEV_HARNESS !== undefined) {
      next.harness = configured.harness;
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
  readonly boardEvents = new BoardEventBus();
  private pending: Promise<unknown> = Promise.resolve();

  private constructor(private readonly file: string, private state: State) {}

  static async open(dir: string, harness: Harness = 'fake', sandboxIds: SandboxIds = {}, env = process.env) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'state.json');
    let state: State & {
      notes?: unknown;
      eventSchemaVersion?: number;
      channels: (Channel & { instructions?: unknown; surfaceType?: unknown; surfaceState?: unknown })[];
    };
    try {
      state = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const initial = { ...seed(harness, sandboxIds, env), eventSchemaVersion: 1 };
      seedDefaults(initial, harness, sandboxIds, env);
      backfillFileHandles(initial);
      seedMembership(initial);
      const store = new FileStore(file, initial);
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
    state.threads ??= [];
    state.sessions ??= [];
    state.surfaces ??= [];
    state.voiceCalls ??= [];
    state.commitments ??= [];
    state.commitmentOccurrences ??= [];
    state.brainDocs ??= [];
    state.workerTasks ??= [];
    for (const channel of state.channels) channel.personalOnly ??= false;
    state.subscriptions ??= [];
    state.proactiveEvents ??= [];
    state.eventMatches ??= [];
    state.runCommands ??= [];
    for (const run of state.runs) {
      run.chainDepth ??= 0;
      run.commandRound ??= 0;
    }
    for (const run of state.runs) run.purpose ??= 'interactive';
    state.notifications ??= [];
    state.pushSubscriptions ??= [];
    state.channelPrefs ??= [];
    state.threadPrefs ??= [];
    backfillFileThreads(state);
    backfillMembership(state);
    seedDefaults(state, harness, sandboxIds, env);
    seedMembership(state);
    backfillFileHandles(state);
    backfillFileConversations(state);
    if (!state.eventSchemaVersion) {
      const threadsById = new Map(state.threads.map(thread => [thread.id, thread]));
      const channelsById = new Map(state.channels.map(channel => [channel.id, channel]));
      for (const commitment of state.commitments) {
        const destinationChannel = channelsById.get(threadsById.get(commitment.threadId)?.channelId ?? '');
        state.subscriptions.push({
          ...scopeOf(commitment), id: commitment.id, targetId: 'main-personal-agent',
          topicPattern: `schedule:${commitment.id}:tick`, destinationThreadId: commitment.threadId,
          audience: destinationChannel?.personalOnly ? 'owner_only' : commitment.audience,
          emitTopics: [], legacyCommitmentId: commitment.id,
          action: commitment.kind === 'reminder'
            ? { kind: 'direct', title: commitment.title, message: commitment.instructions }
            : { kind: 'wake_main', instructions: commitment.instructions },
          scheduleKind: commitment.kind === 'reminder' ? 'once' : 'interval',
          intervalSeconds: commitment.intervalSeconds, nextDueAt: commitment.nextDueAt,
          maxTriggers: commitment.kind === 'reminder' ? 1 : undefined,
          triggerCount: commitment.kind === 'reminder' && commitment.status === 'done' ? 1 : 0,
          status: commitment.kind === 'watch' && commitment.targetId !== 'main-personal-agent' && commitment.status === 'active'
            ? 'waiting_on_human' : commitment.status,
          lookupFailures: commitment.lookupFailures, lastMatchedAt: commitment.lastCheckedAt, lastOutcome: commitment.lastOutcome,
          createdAt: commitment.createdAt, updatedAt: commitment.updatedAt,
        });
      }
      state.eventSchemaVersion = 1;
    }
    const store = new FileStore(file, state);
    if (!isDeepStrictEqual(previous, state)) await store.persist(state);
    return store;
  }

  private transact<T>(change: (state: State) => Promise<T>): Promise<T> {
    const operation = this.pending.then(async () => {
      const next = structuredClone(this.state);
      const result = await change(next);
      if (!isDeepStrictEqual(next, this.state)) {
        await this.persist(next);
        this.state = next;
      }
      return result;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }

  query<T>(work: (reader: StoreReader) => Promise<T>) {
    return this.pending.then(() => work(fileAccess(this.state, [])));
  }

  async atomic<T>(work: (writer: StoreWriter) => Promise<T>) {
    const changes: BoardChange[] = [];
    const result = await this.transact(state => work(fileAccess(state, changes)));
    for (const change of changes) this.boardEvents.publish(change);
    return result;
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

const tables = {
  channels: { name: 'channels', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id owner_id slug name description created_at updated_at personal_only' },
  targets: { name: 'targets', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id name description adapter harness sandbox_id credential_profile max_depth enabled config created_at updated_at seed_overrides handle actor_kind owner_user_id invoke_policy' },
  threads: { name: 'threads', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id owner_id channel_id root_message_id title created_by last_activity_at resolved_at resolved_by created_at updated_at' },
  sessions: { name: 'thread_agent_sessions', keys: ['id'], order: 'generation',
    columns: 'id workspace_id thread_id target_id harness generation sandbox_id conversation_id covered_through_at covered_through_msg_id state created_at retired_at' },
  runs: { name: 'runs', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id owner_id channel_id parent_run_id depth idempotency_key new_conversation correlation_token target_id adapter harness status input output error remote_run remote_cursor dispatch_owner dispatch_lease_expires_at created_at updated_at completed_at thread_id trigger_message_id session_id input_through_at input_through_msg_id dispatch_packet voice_context control purpose causation_event_id chain_depth command_round private_turn run_grant' },
  messages: { name: 'messages', keys: ['id'], order: 'created_at, id',
    columns: 'id channel_id run_id author_type author_name content ui_blocks created_at thread_id parent_message_id kind actor_type actor_id owner_user_id producing_session_id mentions dispatched_agents widget_meta call_meta' },
  events: { name: 'run_events', keys: ['id'], order: 'run_id, seq',
    columns: 'id run_id seq kind payload created_at' },
  notifications: { name: 'notifications', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id user_id channel_id thread_id message_id kind title body read_at created_at' },
  pushSubscriptions: { name: 'push_subscriptions', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id user_id endpoint p256dh auth user_agent created_at updated_at' },
  channelPrefs: { name: 'channel_user_prefs', keys: ['channel_id', 'user_id'], order: 'channel_id, user_id',
    columns: 'channel_id user_id mute_level last_read_at updated_at' },
  threadPrefs: { name: 'thread_user_prefs', keys: ['thread_id', 'user_id'], order: 'thread_id, user_id',
    columns: 'thread_id user_id mute_level last_read_at updated_at participating' },
  workspaceUsers: { name: 'workspace_users', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id name handle role token_hash created_at revoked_at' },
  channelMembers: { name: 'channel_members', keys: ['channel_id', 'user_id'], order: 'created_at, user_id',
    columns: 'channel_id user_id role added_by created_at' },
  channelInvites: { name: 'channel_invites', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id channel_id code_hash created_by role max_uses uses expires_at revoked_at created_at' },
  agentTokens: { name: 'agent_tokens', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id target_id owner_user_id label token_hash allowed_channel_ids last_used_at revoked_at created_at' },
  inbox: { name: 'external_agent_inbox', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id target_id owner_user_id channel_id thread_id message_id mentioned_by excerpt status acked_at created_at' },
  surfaces: { name: 'channel_surfaces', keys: ['id'], order: 'updated_at DESC, id',
    columns: 'id workspace_id channel_id kind title state version created_by updated_by created_at updated_at' },
  voiceCalls: { name: 'voice_calls', keys: ['id'], order: 'started_at DESC, id',
    columns: 'id workspace_id channel_id thread_id message_id target_id started_by provider model status transcript started_at ended_at' },
  commitments: { name: 'commitments', keys: ['id'], order: 'updated_at, id',
    columns: 'id workspace_id owner_id thread_id target_id audience kind title instructions interval_seconds status next_due_at last_checked_at last_outcome lookup_failures request_key created_at updated_at' },
  commitmentOccurrences: { name: 'commitment_occurrences', keys: ['id'], order: 'scheduled_for, id',
    columns: 'id commitment_id scheduled_for request_key state watch_run_id message_id outcome created_at settled_at' },
  brainDocs: { name: 'brain_docs', keys: ['workspace_id', 'owner_id', 'slug'], order: 'slug',
    columns: 'workspace_id owner_id slug content version audience updated_by updated_at' },
  workerTasks: { name: 'worker_tasks', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id owner_id thread_id parent_run_id worker_run_id wake_run_id request_key recipe brief outcome created_at returned_at' },
  subscriptions: { name: 'subscriptions', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id owner_id target_id group_id topic_pattern source_channel_id destination_thread_id audience action emit_topics schedule_kind next_due_at interval_seconds expires_at max_triggers trigger_count status lookup_failures last_matched_at last_outcome legacy_commitment_id created_at updated_at' },
  proactiveEvents: { name: 'proactive_events', keys: ['id'], order: 'created_at, id',
    columns: 'id workspace_id owner_id topic source_key source_channel_id source_thread_id source_run_id provenance payload causation_event_id chain_depth created_at matched_at' },
  eventMatches: { name: 'event_matches', keys: ['id'], order: 'created_at, id',
    columns: 'id subscription_id event_id state run_id message_id outcome latest_event_id coalesced_count available_at created_at settled_at self_cancelled' },
  runCommands: { name: 'run_commands', keys: ['run_id', 'op_id'], order: 'run_id, round',
    columns: 'run_id op_id round request receipt created_at' },
  channelAgents: { name: 'channel_agents', keys: ['channel_id', 'target_id'], order: 'channel_id, target_id',
    columns: 'channel_id target_id invoke_policy updated_by updated_at' },
} satisfies Record<keyof State, { name: string; keys: string[]; order: string; columns: string }>;

const fieldName = (column: string) => column.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

type Table = keyof State;
type Row<K extends Table> = State[K][number];
type Field<K extends Table> = Extract<keyof Row<K>, string>;
type Filters<K extends Table> = {
  [P in Field<K>]?: Row<K>[P] | readonly NonNullable<Row<K>[P]>[] | null;
};
type Cursor = Pick<Message, 'id' | 'createdAt'>;
export type RowLock = boolean | 'keyShare' | 'noKeyUpdate';
type FindOptions<K extends Table> = {
  order?: readonly Field<K>[];
  descending?: boolean;
  limit?: number;
  lock?: RowLock;
  present?: Field<K>;
  exclude?: { field: Field<K>; value: string };
  availableConversationIn?: string;
  after?: Cursor;
  through?: Cursor;
  before?: Cursor;
  afterSeq?: number;
  topicNamespace?: string;
};

type ThreadMetrics = ReturnType<typeof summarizeFileThread>;

export interface StoreReader {
  legacyConversation(run: Run, sandboxId: string): Promise<Run | undefined>;
  widgetBlock(threadId: string, blockId: string): Promise<UiBlock | undefined>;
  widgetStates(threadId: string, blockId?: string): Promise<WidgetStateSnapshot[]>;
  threadMetrics(ids: string[], userId: string): Promise<Map<string, ThreadMetrics>>;
  find<K extends Table>(table: K, filters?: Filters<K>, options?: FindOptions<K>): Promise<Row<K>[]>;
  one<K extends Table>(table: K, filters: Filters<K>, options?: FindOptions<K>): Promise<Row<K> | undefined>;
}

type Claim = { now: string; limit: number };
const isOpenMatch = (row: EventMatch) => openMatchStates.some(state => state === row.state);
export const proactiveLock = (writer: StoreWriter) => writer.lockKey(['proactive-pipeline']);

export interface StoreWriter extends StoreReader {
  save<K extends Table>(table: K, row: Row<K>): Promise<Row<K>>;
  removeChannelMember(channelId: string, userId: string): Promise<void>;
  removeSurface(id: string): Promise<void>;
  removePushSubscription(id: string): Promise<void>;
  lockKey(key: string[]): Promise<void>;
  lockDueCommitments(input: { now: string; limit: number }): Promise<Commitment[]>;
  lockDueSubscriptions(input: Claim): Promise<Subscription[]>;
  lockExpiringSubscriptions(input: Claim): Promise<Subscription[]>;
  lockPendingProactiveEvents(input: Claim): Promise<ProactiveEvent[]>;
  markProactiveEventMatched(id: string, time: string): Promise<void>;
  lockReadyEventMatches(input: Claim & { state: 'queued' | 'delivery_pending' }): Promise<EventMatch[]>;
  appendEvents(events: RunEvent[]): Promise<void>;
  messageTime(thread: Thread): Promise<string>;
  emit(change: BoardChange): void;
}

const columnName = (field: string) => field.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());

export function timestampKey(value: string) {
  let normalized = value;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{2}:\d{2}$/.test(value)) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) normalized = new Date(parsed).toISOString();
  }
  const match = /^(.*?)(?:\.(\d+))?Z$/.exec(normalized);
  return match ? `${match[1]}.${(match[2] ?? '').padEnd(6, '0')}Z` : normalized;
}

function incrementTime(value: string) {
  const precise = timestampKey(value);
  const fraction = Number(precise.slice(-4, -1)) + 1;
  return fraction < 1000
    ? precise.slice(0, -4) + String(fraction).padStart(3, '0') + 'Z'
    : timestampKey(new Date(Date.parse(value) + 1).toISOString());
}

function compare(left: unknown, right: unknown) {
  if (left === right) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  const a = timestampKey(String(left));
  const b = timestampKey(String(right));
  return a < b ? -1 : a > b ? 1 : 0;
}

const compareCursor = (left: Cursor, right: Cursor) => compare(left.createdAt, right.createdAt) || compare(left.id, right.id);

function rowsOf<K extends Table>(state: State, table: K): Row<K>[] {
  return state[table];
}


function summarizeFileThread(thread: Thread, messages: Message[], runs: Run[], prefs?: ThreadPrefs) {
  return {
    rootSnippet: messages.find(message => message.id === thread.rootMessageId)?.content.slice(0, 180) ?? '',
    replyCount: messages.filter(message => message.id !== thread.rootMessageId).length,
    activeRunCount: runs.filter(run => isActive(run) && !isBackgroundRun(run)).length,
    participantIds: [...new Set(messages.flatMap(message => [message.actorId, ...message.mentions])
      .filter(id => id !== undefined))].sort(),
    muteLevel: prefs?.muteLevel,
    lastReadAt: prefs?.lastReadAt,
  };
}

function widgetSnapshot(meta: Data | undefined, updatedAt: string): WidgetStateSnapshot[] {
  const blockId = meta?.targetBlockId;
  const version = meta?.version;
  const state = meta?.state;
  if (typeof blockId !== 'string' || typeof version !== 'number' || !state ||
      typeof state !== 'object' || Array.isArray(state)) return [];
  return [{ blockId, version, state: Object.fromEntries(Object.entries(state)), updatedAt }];
}

function fileAccess(state: State, changes: BoardChange[]): StoreWriter {
  async function find<K extends Table>(table: K, filters?: Filters<K>, options?: FindOptions<K>) {
    let rows = rowsOf(state, table).filter(row => {
      const matches = Object.entries(filters ?? {}).every(([field, value]) => {
        const stored = Reflect.get(row, field);
        return value === null ? stored == null : Array.isArray(value) ? value.includes(stored) : stored === value;
      });
      if (!matches) return false;
      if (options?.topicNamespace && (!('topicPattern' in row) || row.topicPattern.split(':')[0] !== options.topicNamespace)) return false;
      if (options?.availableConversationIn) {
        if (!('remoteRun' in row) || !row.remoteRun || row.remoteRun.sandboxId !== options.availableConversationIn ||
            !row.remoteRun.conversationId) return false;
        const { sandboxId, conversationId } = row.remoteRun;
        if (state.sessions.some(session => session.workspaceId === row.workspaceId &&
            session.sandboxId === sandboxId && session.conversationId === conversationId)) return false;
      }
      if (options?.present && Reflect.get(row, options.present) == null) return false;
      if (options?.exclude && Reflect.get(row, options.exclude.field) === options.exclude.value) return false;
      if (options?.afterSeq !== undefined && (!('seq' in row) || row.seq <= options.afterSeq)) return false;
      if ('createdAt' in row && 'id' in row) {
        if (options?.after && compareCursor(row, options.after) <= 0) return false;
        if (options?.before && compareCursor(row, options.before) >= 0) return false;
        if (options?.through && compareCursor(row, options.through) > 0) return false;
      }
      return true;
    });
    const ordering = options?.order ?? tables[table].order.split(', ').map(fieldName);
    rows.sort((a, b) => {
      for (const field of ordering) {
        const compared = compare(Reflect.get(a, field), Reflect.get(b, field));
        if (compared) return options?.descending ? -compared : compared;
      }
      return 0;
    });
    if (options?.limit !== undefined) rows = rows.slice(0, options.limit);
    return structuredClone(rows);
  }
  return {
    async widgetBlock(threadId, blockId) {
      for (const message of state.messages) {
        if (message.threadId !== threadId) continue;
        const block = message.uiBlocks.find((candidate, index) => widgetBlockId(message.id, candidate, index) === blockId);
        if (block) return structuredClone(block);
      }
    },
    async widgetStates(threadId, blockId) {
      const events = await find('messages', { threadId, kind: 'widget_event' }, { descending: true, present: 'widgetMeta' });
      const snapshots = new Map<string, WidgetStateSnapshot>();
      for (const event of events) {
        for (const snapshot of widgetSnapshot(event.widgetMeta, event.createdAt)) {
          if ((!blockId || snapshot.blockId === blockId) && !snapshots.has(snapshot.blockId)) snapshots.set(snapshot.blockId, snapshot);
        }
      }
      return [...snapshots.values()];
    },
    async removeChannelMember(channelId, userId) {
      state.channelMembers = state.channelMembers.filter(row => row.channelId !== channelId || row.userId !== userId);
    },
    async removeSurface(id) {
      state.surfaces = state.surfaces.filter(row => row.id !== id);
    },
    async removePushSubscription(id) {
      state.pushSubscriptions = state.pushSubscriptions.filter(row => row.id !== id);
    },
    async threadMetrics(ids, userId) {
      return new Map(state.threads.filter(thread => ids.includes(thread.id)).map(thread => [
        thread.id,
        summarizeFileThread(thread, state.messages.filter(message => message.threadId === thread.id),
          state.runs.filter(run => run.threadId === thread.id),
          state.threadPrefs.find(prefs => prefs.threadId === thread.id && prefs.userId === userId)),
      ]));
    },
    async legacyConversation(run, sandboxId) {
      const [previous] = await find('runs', {
        ...scopeOf(run), channelId: run.channelId, targetId: run.targetId, adapter: run.adapter, harness: run.harness,
        status: 'completed', purpose: 'interactive', triggerMessageId: null, sessionId: null,
      }, { availableConversationIn: sandboxId, order: ['completedAt', 'updatedAt', 'id'], descending: true, limit: 1 });
      return previous;
    },
    find,
    async one(table, filters, options) { return (await find(table, filters, { ...options, limit: 1 }))[0]; },
    async lockKey() {},
    async lockDueSubscriptions({ now: due, limit }) {
      const open = new Set(state.commitmentOccurrences.filter(row => row.state === 'queued' || row.state === 'running')
        .map(row => row.commitmentId));
      return (await find('subscriptions', { status: 'active' }, { order: ['nextDueAt', 'id'] }))
        .filter(row => row.nextDueAt && compare(row.nextDueAt, due) <= 0 &&
          (!row.expiresAt || compare(row.expiresAt, due) > 0) &&
          (row.maxTriggers === undefined || row.triggerCount < row.maxTriggers) &&
          (!row.legacyCommitmentId || !open.has(row.legacyCommitmentId))).slice(0, limit);
    },
    async lockExpiringSubscriptions({ now: due, limit }) {
      return (await find('subscriptions', { status: 'active' }, { order: ['expiresAt', 'id'] }))
        .filter(row => row.expiresAt && compare(row.expiresAt, due) <= 0).slice(0, limit);
    },
    lockPendingProactiveEvents: ({ limit }) => find('proactiveEvents', { matchedAt: null }, { limit }),
    async markProactiveEventMatched(id, time) {
      const row = state.proactiveEvents.find(event => event.id === id);
      if (row && !row.matchedAt) row.matchedAt = time;
    },
    async lockReadyEventMatches({ now: due, limit, state }) {
      return (await find('eventMatches', { state }, { order: ['availableAt', 'id'] }))
        .filter(row => compare(row.availableAt, due) <= 0).slice(0, limit);
    },
    async lockDueCommitments({ now: due, limit }) {
      const open = new Set(state.commitmentOccurrences.filter(row => row.state === 'queued' || row.state === 'running')
        .map(row => row.commitmentId));
      return (await find('commitments', { status: 'active' }, { order: ['nextDueAt', 'id'] }))
        .filter(row => row.nextDueAt && timestampKey(row.nextDueAt) <= timestampKey(due) && !open.has(row.id)).slice(0, limit);
    },
    async save(table, row) {
      if ('slug' in row && 'description' in row) row = { ...row, personalOnly: row.personalOnly ?? false };
      if ('correlationToken' in row) row = { ...row, purpose: row.purpose ?? 'interactive', chainDepth: row.chainDepth ?? 0, commandRound: row.commandRound ?? 0 };
      if (table === 'eventMatches' && 'coalescedCount' in row) row = { ...row, selfCancelled: row.selfCancelled ?? false };
      if ('config' in row) row = { ...row, handle: allocateHandle(row, state.targets) };
      if ('generation' in row && row.conversationId !== undefined && state.sessions.some(other =>
        other.id !== row.id && other.workspaceId === row.workspaceId && other.sandboxId === row.sandboxId &&
        other.conversationId === row.conversationId)) {
        throw new Error('Boat conversation is already owned by another session.');
      }
      if (table === 'commitments' && 'requestKey' in row && 'audience' in row) {
        if (state.commitments.some(other => other.id !== row.id && other.workspaceId === row.workspaceId &&
            other.ownerId === row.ownerId && other.requestKey === row.requestKey)) {
          throw new Error('Duplicate commitment requestKey.');
        }
      }
      if (table === 'commitmentOccurrences' && 'commitmentId' in row && 'scheduledFor' in row) {
        if (state.commitmentOccurrences.some(other => other.id !== row.id && other.commitmentId === row.commitmentId &&
            (other.scheduledFor === row.scheduledFor ||
              (row.requestKey !== undefined && other.requestKey === row.requestKey) ||
              ((row.state === 'queued' || row.state === 'running') && (other.state === 'queued' || other.state === 'running'))))) {
          throw new Error('Duplicate or overlapping commitment occurrence.');
        }
      }
      if (table === 'workerTasks' && 'parentRunId' in row && 'workerRunId' in row) {
        if (state.workerTasks.some(other => other.id !== row.id &&
            ((other.parentRunId === row.parentRunId && other.requestKey === row.requestKey) ||
              other.workerRunId === row.workerRunId ||
              (row.wakeRunId !== undefined && other.wakeRunId === row.wakeRunId)))) {
          throw new Error('Duplicate worker task association.');
        }
      }
      if (table === 'proactiveEvents' && 'sourceKey' in row &&
          state.proactiveEvents.some(other => other.id === row.id ||
            (other.workspaceId === row.workspaceId && other.sourceKey === row.sourceKey))) {
        throw new Error('Duplicate proactive event.');
      }
      if (table === 'subscriptions' && 'legacyCommitmentId' in row && row.legacyCommitmentId &&
          state.subscriptions.some(other => other.id !== row.id && other.legacyCommitmentId === row.legacyCommitmentId)) {
        throw new Error('Duplicate legacy subscription.');
      }
      if (table === 'eventMatches' && 'subscriptionId' in row &&
          state.eventMatches.some(other => other.id !== row.id &&
            ((other.subscriptionId === row.subscriptionId && (other.eventId === row.eventId || (isOpenMatch(other) && isOpenMatch(row)))) ||
              (row.runId && other.runId === row.runId) || (row.messageId && other.messageId === row.messageId)))) {
        throw new Error('Duplicate or overlapping event match.');
      }
      if (table === 'runCommands' && 'opId' in row && state.runCommands.some(other => other.runId === row.runId && other.opId === row.opId)) {
        throw new Error('Duplicate run command.');
      }
      const rows = rowsOf(state, table);
      const keys = tables[table].keys.map(fieldName);
      const index = rows.findIndex(item => keys.every(key => Reflect.get(item, key) === Reflect.get(row, key)));
      if (index >= 0) rows[index] = structuredClone(row);
      else rows.push(structuredClone(row));
      return row;
    },
    async appendEvents(events) {
      state.events.push(...structuredClone(events));
    },
    async messageTime(thread) {
      const current = timestampKey(now());
      const next = incrementTime(thread.lastActivityAt);
      return current > next ? current : next;
    },
    emit: change => { changes.push(change); },
  };
}

function fileLegacyThread(channel: Channel, messages: Message[]): Thread {
  const root = messages[0];
  const head = messages.at(-1) ?? root;
  return {
    ...scopeOf(channel), id: `legacy:${channel.id}`, channelId: channel.id, title: '',
    rootMessageId: root.id, createdBy: root.authorType === 'user' ? channel.ownerId : 'local',
    createdAt: root.createdAt, lastActivityAt: head.createdAt, updatedAt: head.createdAt,
  };
}

function backfillFileThreads(state: State) {
  for (const channel of state.channels) {
    const legacy = state.messages.filter(message => !message.threadId && !message.actorType && message.channelId === channel.id)
      .sort(compareCursor);
    if (!legacy.length) continue;
    const thread = fileLegacyThread(channel, legacy);
    state.threads.push(thread);
    for (const run of state.runs) {
      if (!run.threadId && run.channelId === channel.id) run.threadId = thread.id;
    }
    for (const message of legacy) {
      message.threadId = thread.id;
      if (message.id !== thread.rootMessageId) message.parentMessageId = thread.rootMessageId;
      message.kind = message.authorType === 'agent' ? 'agent_reply' : message.authorType === 'system' ? 'system' : 'message';
      message.actorType = message.authorType === 'agent' ? 'internal_agent' : message.authorType === 'system' ? 'system' : 'human';
      message.actorId = message.authorType === 'agent' ? state.runs.find(run => run.id === message.runId)?.targetId :
        message.authorType === 'system' ? 'system' : channel.ownerId;
      message.ownerUserId = channel.ownerId;
      message.mentions = [];
      message.dispatchedAgents = [];
    }
  }
}

function postgresAccess(client: PoolClient, changes: BoardChange[]): StoreWriter {
  async function find<K extends Table>(table: K, filters?: Filters<K>, options?: FindOptions<K>, due?: string, claim?: 'schedule' | 'expiry' | 'ready' | 'pending'): Promise<Row<K>[]> {
    const { name, order, columns } = tables[table];
    const args: unknown[] = [];
    const bind = (value: unknown) => `$${args.push(value)}`;
    const where = Object.entries(filters ?? {}).map(([field, value]) => {
      const column = columnName(field);
      return value === null ? `${column} IS NULL` : Array.isArray(value)
        ? `${column} = ANY(${bind(value)})` : `${column} = ${bind(value)}`;
    });
    if (due && claim === 'schedule') {
      const time = bind(due);
      where.push(`status = 'active' AND next_due_at <= ${time}
        AND (expires_at IS NULL OR expires_at > ${time})
        AND (max_triggers IS NULL OR trigger_count < max_triggers) AND NOT EXISTS (
      SELECT 1 FROM commitment_occurrences WHERE commitment_id = subscriptions.legacy_commitment_id AND state IN ('queued', 'running')
      )`);
    }
    if (due && claim === 'expiry') where.push(`status = 'active' AND expires_at <= ${bind(due)}`);
    if (due && claim === 'ready') where.push(`available_at <= ${bind(due)}`);
    if (due && !claim) where.push(`status = 'active' AND next_due_at <= ${bind(due)} AND NOT EXISTS (
      SELECT 1 FROM commitment_occurrences WHERE commitment_id = commitments.id AND state IN ('queued', 'running')
    )`);
    if (options?.availableConversationIn) where.push(`remote_run->>'sandboxId' = ${bind(options.availableConversationIn)}
      AND remote_run->>'conversationId' <> '' AND NOT EXISTS (
        SELECT 1 FROM thread_agent_sessions session
        WHERE session.workspace_id = runs.workspace_id AND session.sandbox_id = remote_run->>'sandboxId'
        AND session.conversation_id = remote_run->>'conversationId'
      )`);
    if (options?.topicNamespace) where.push(`split_part(topic_pattern, ':', 1) = ${bind(options.topicNamespace)}`);
    if (options?.present) where.push(`${columnName(options.present)} IS NOT NULL`);
    if (options?.exclude) where.push(`${columnName(options.exclude.field)} IS DISTINCT FROM ${bind(options.exclude.value)}`);
    if (options?.afterSeq !== undefined) where.push(`seq > ${bind(options.afterSeq)}`);
    for (const [cursor, operator] of [[options?.after, '>'], [options?.through, '<='], [options?.before, '<']] as const) {
      if (cursor) where.push(`(created_at, id) ${operator} (${bind(cursor.createdAt)}::timestamptz, ${bind(cursor.id)})`);
    }
    const ordering = (options?.order?.map(columnName) ?? order.split(', '))
      .map(column => `${name}.${column}${options?.descending && !column.endsWith(' DESC') ? ' DESC' : ''}`).join(', ');
    const fields = columns.split(' ').map(column => {
      const value = (column.endsWith('_at') || column === 'scheduled_for')
        ? `regexp_replace(to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '(\\.[0-9]{3})000Z$', '\\1Z')`
        : column;
      return `${value} AS "${fieldName(column)}"`;
    });
    const lock = due || claim ? ' FOR UPDATE SKIP LOCKED' : options?.lock === 'keyShare' ? ' FOR KEY SHARE' :
      options?.lock === 'noKeyUpdate' ? ' FOR NO KEY UPDATE' : options?.lock ? ' FOR UPDATE' : '';
    const sql = `SELECT ${fields.join(', ')} FROM ${name}
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ${ordering}${options?.limit !== undefined ? ' LIMIT ' + bind(options.limit) : ''}${lock}`;
    const { rows } = await client.query<Row<K> & pg.QueryResultRow>(sql, args);
    for (const row of rows) {
      for (const field of Object.keys(row)) {
        if (row[field] === null) Reflect.deleteProperty(row, field);
      }
    }
    return rows;
  }
  async function lockKey(key: string[]) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(key)]);
  }

  return {
    lockKey,
    lockDueSubscriptions: ({ now, limit }) => find('subscriptions', undefined, { order: ['nextDueAt', 'id'], limit }, now, 'schedule'),
    lockExpiringSubscriptions: ({ now, limit }) => find('subscriptions', undefined, { order: ['expiresAt', 'id'], limit }, now, 'expiry'),
    lockPendingProactiveEvents: ({ limit }) => find('proactiveEvents', { matchedAt: null }, { limit }, undefined, 'pending'),
    async markProactiveEventMatched(id, time) {
      await client.query('UPDATE proactive_events SET matched_at = $2 WHERE id = $1 AND matched_at IS NULL', [id, time]);
    },
    lockReadyEventMatches: ({ now, limit, state }) => find('eventMatches', { state }, { order: ['availableAt', 'id'], limit }, now, 'ready'),
    lockDueCommitments: ({ now, limit }) => find('commitments', undefined, { order: ['nextDueAt', 'id'], limit }, now),
    async widgetBlock(threadId, blockId) {
      const { rows } = await client.query<{ block: UiBlock }>(`
        SELECT blocks.block FROM messages
        CROSS JOIN LATERAL jsonb_array_elements(ui_blocks) WITH ORDINALITY AS blocks(block, position)
        WHERE thread_id = $1 AND COALESCE(blocks.block->>'id', 'blk_' || messages.id || '_' || (position - 1)) = $2
        ORDER BY created_at, id LIMIT 1`, [threadId, blockId]);
      return rows[0]?.block;
    },
    async widgetStates(threadId, blockId) {
      const { rows } = await client.query<{ meta: Data; updatedAt: string }>(`
        SELECT DISTINCT ON (widget_meta->>'targetBlockId') widget_meta AS meta,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
        FROM messages WHERE thread_id = $1 AND kind = 'widget_event' AND widget_meta IS NOT NULL
          ${blockId ? "AND widget_meta->>'targetBlockId' = $2" : ''}
        ORDER BY (widget_meta->>'targetBlockId'), created_at DESC, id DESC`, blockId ? [threadId, blockId] : [threadId]);
      return rows.flatMap(row => widgetSnapshot(row.meta, row.updatedAt.replace(/(\.\d{3})000Z$/, '$1Z')));
    },
    async removeChannelMember(channelId, userId) {
      await client.query('DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2', [channelId, userId]);
    },
    async removeSurface(id) {
      await client.query('DELETE FROM channel_surfaces WHERE id = $1', [id]);
    },
    async removePushSubscription(id) {
      await client.query('DELETE FROM push_subscriptions WHERE id = $1', [id]);
    },
    async threadMetrics(ids, userId) {
      const { rows } = await client.query<ThreadMetrics & { id: string }>(`
        SELECT t.id, coalesce(left(root.content, 180), '') AS "rootSnippet",
          messages."replyCount", messages."participantIds",
          (SELECT count(*)::int FROM runs WHERE thread_id = t.id
            AND purpose IN ('interactive', 'worker_return') AND status IN ('queued', 'dispatching', 'running')) AS "activeRunCount",
          pref.mute_level AS "muteLevel",
          to_char(pref.last_read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastReadAt"
        FROM threads t
        LEFT JOIN messages root ON root.id = t.root_message_id
        LEFT JOIN thread_user_prefs pref ON pref.thread_id = t.id AND pref.user_id = $2
        CROSS JOIN LATERAL (
          SELECT (SELECT count(*)::int FROM messages WHERE thread_id = t.id
                    AND id IS DISTINCT FROM t.root_message_id) AS "replyCount",
            ARRAY(SELECT DISTINCT actor FROM messages m
              CROSS JOIN LATERAL (
                SELECT m.actor_id AS actor UNION ALL SELECT jsonb_array_elements_text(m.mentions)
              ) actors WHERE m.thread_id = t.id AND actor IS NOT NULL ORDER BY actor) AS "participantIds"
        ) messages WHERE t.id = ANY($1::text[])`, [ids, userId]);
      return new Map(rows.map(row => [row.id, row]));
    },
    async legacyConversation(run, sandboxId) {
      const [previous] = await find('runs', {
        ...scopeOf(run), channelId: run.channelId, targetId: run.targetId, adapter: run.adapter, harness: run.harness,
        status: 'completed', purpose: 'interactive', triggerMessageId: null, sessionId: null,
      }, { availableConversationIn: sandboxId, order: ['completedAt', 'updatedAt', 'id'], descending: true, limit: 1 });
      return previous;
    },
    find,
    async one(table, filters, options) { return (await find(table, filters, { ...options, limit: 1 }))[0]; },
    async save(table, row) {
      if ('config' in row) {
        await lockKey(agentHandleLock(row.workspaceId));
        row = { ...row, handle: allocateHandle(row, await find('targets', { workspaceId: row.workspaceId })) };
      }
      const { name, keys, columns } = tables[table];
      const fields = columns.split(' ');
      const defaults: Record<string, unknown> = {
        personal_only: false, purpose: 'interactive', command_round: 0, chain_depth: 0, self_cancelled: false,
      };
      const record = Object.fromEntries(fields.map(column => [column, Reflect.get(row, fieldName(column)) ?? defaults[column] ?? null]));
      const names = fields.join(', ');
      const updates = fields.filter(column => !keys.includes(column)).map(column => `${column} = EXCLUDED.${column}`).join(', ');
      await client.query(
        `INSERT INTO ${name} (${names}) SELECT ${names} FROM jsonb_populate_record(NULL::${name}, $1)
          ${table === 'runCommands' || table === 'proactiveEvents' ? '' : `ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${updates}`}`, [JSON.stringify(record)],
      );
      return row;
    },
    async appendEvents(events) {
      if (!events.length) return;
      const records = events.map(({ id, runId, seq, kind, payload, createdAt }) =>
        ({ id, run_id: runId, seq, kind, payload, created_at: createdAt }));
      await client.query(`
        INSERT INTO run_events (id, run_id, seq, kind, payload, created_at)
        SELECT id, run_id, seq, kind, payload, created_at
        FROM jsonb_populate_recordset(NULL::run_events, $1)`, [JSON.stringify(records)]);
    },
    async messageTime(thread) {
      const { rows } = await client.query<{ value: string }>(`
        SELECT to_char(GREATEST(now(), $1::timestamptz + interval '1 microsecond')
          AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS value`, [thread.lastActivityAt]);
      return rows[0].value.replace(/(\.\d{3})000Z$/, '$1Z');
    },
    emit: change => { changes.push(change); },
  };
}

const boardChangeTypes = ['thread.updated', 'message.created', 'message.updated', 'run.updated',
  'channel.updated', 'agent.updated', 'notification.created', 'notification.updated', 'surface.updated'];

function isBoardChange(value: unknown): value is BoardChange {
  return typeof value === 'object' && value !== null &&
    'type' in value && typeof value.type === 'string' && boardChangeTypes.includes(value.type) &&
    'workspaceId' in value && typeof value.workspaceId === 'string' &&
    'ownerId' in value && typeof value.ownerId === 'string' &&
    'entityId' in value && typeof value.entityId === 'string' &&
    (!('channelId' in value) || typeof value.channelId === 'string') &&
    (!('threadId' in value) || typeof value.threadId === 'string');
}

export class PostgresStore implements Store {
  readonly kind = 'postgres';
  readonly boardEvents = new BoardEventBus();

  private readonly instanceId = randomUUID();
  private listener?: pg.Client;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  private constructor(private readonly pool: pg.Pool, private readonly connectionString: string) {
    pool.on('error', error => console.error('Personal agent PostgreSQL connection error:', error));
  }

  static async open(connectionString: string, harness: Harness = 'fake', sandboxIds: SandboxIds = {}, env = process.env) {
    const store = new PostgresStore(new pg.Pool({ connectionString }), connectionString);
    try {
      const client = await store.pool.connect();
      try {
        await migrate(client);
      } finally {
        client.release();
      }
      await store.atomic(async writer => {
        const channels = await writer.find('channels', scopeOf(localOwner), { lock: true });
        await writer.lockKey(agentHandleLock(localOwner.workspaceId));
        const targets = await writer.find('targets', { workspaceId: localOwner.workspaceId });
        const state = structuredClone({ channels, targets });
        seedDefaults(state, harness, sandboxIds, env);
        for (const channel of state.channels) {
          if (!channels.some(previous => previous.id === channel.id)) {
            await writer.save('channels', channel);
            await writer.save('channelMembers', ownerMembership(channel));
          }
        }
        for (const agent of state.targets) {
          if (!isDeepStrictEqual(agent, targets.find(item => item.id === agent.id))) await writer.save('targets', agent);
        }
      });
      await store.listen();
      return store;
    } catch (error) {
      await store.close();
      throw error;
    }
  }

  private async listen() {
    const client = new pg.Client({ connectionString: this.connectionString, connectionTimeoutMillis: 5_000 });
    this.listener = client;
    const reconnect = () => {
      if (this.closed || this.listener !== client) return;
      this.listener = undefined;
      void client.end().catch(() => {});
      this.reconnectTimer = setTimeout(() => {
        void this.listen().catch(reconnectError => {
          console.error('Personal agent PostgreSQL board listener error:', reconnectError);
        });
      }, 500);
      this.reconnectTimer.unref();
    };
    client.on('error', reconnect);
    client.on('end', reconnect);
    try {
      await client.connect();
      const { rows: [database] } = await client.query<{ schema: string }>('SELECT current_schema() AS schema');
      client.on('notification', ({ channel, payload }) => {
        if (channel !== 'board_events' || !payload || this.listener !== client) return;
        try {
          const value: unknown = JSON.parse(payload);
          if (typeof value === 'object' && value !== null && 'schema' in value && value.schema === database.schema &&
              'source' in value && value.source !== this.instanceId && 'change' in value && isBoardChange(value.change)) {
            this.boardEvents.publish(value.change, false);
          }
        } catch (error) {
          console.error('Personal agent PostgreSQL board notification error:', error);
        }
      });
      await client.query('LISTEN board_events');
    } catch (error) {
      reconnect();
      throw error;
    }
  }

  async close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    const listener = this.listener;
    this.listener = undefined;
    await Promise.all([listener?.end(), this.pool.end()]);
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

  query<T>(work: (reader: StoreReader) => Promise<T>) {
    return this.transaction('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', client => work(postgresAccess(client, [])));
  }

  async atomic<T>(work: (writer: StoreWriter) => Promise<T>) {
    const changes: BoardChange[] = [];
    const result = await this.transaction('BEGIN', async client => {
      const value = await work(postgresAccess(client, changes));
      if (changes.length) await client.query(`
        SELECT pg_notify('board_events', jsonb_build_object(
          'schema', current_schema(), 'source', $1::text, 'change', change)::text)
        FROM jsonb_array_elements($2::jsonb) AS events(change)`, [this.instanceId, JSON.stringify(changes)]);
      return value;
    });
    for (const change of changes) this.boardEvents.publish(change);
    return result;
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
