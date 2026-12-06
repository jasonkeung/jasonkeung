export type Scope = { ownerId: string; workspaceId: string };
export type Data = Record<string, unknown>;

export interface Channel extends Scope {
  id: string;
  slug: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export type UiBlock =
  | { type: 'status_card'; title: string; detail: string }
  | { type: 'checklist'; title: string; items: { label: string; done: boolean }[] }
  | { type: 'artifact_preview'; title: string; text: string };

export type ActorType = 'human' | 'internal_agent' | 'external_agent' | 'system';
export type MuteLevel = 'all' | 'mentions' | 'none';
export type InvokePolicy = 'owner_only' | 'channel_members';

export interface Thread extends Scope {
  id: string;
  channelId: string;
  rootMessageId?: string;
  title: string;
  createdBy: string;
  lastActivityAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadSummary extends Thread {
  rootSnippet: string;
  replyCount: number;
  activeRunCount: number;
  participantIds: string[];
  muteLevel: MuteLevel;
  unread: boolean;
}

export interface ChannelPrefs {
  channelId: string;
  userId: string;
  muteLevel: MuteLevel;
  lastReadAt?: string;
  updatedAt: string;
}

export interface ThreadPrefs extends Omit<ChannelPrefs, 'channelId'> {
  threadId: string;
  participating: boolean;
}

export interface ThreadAgentSession {
  id: string;
  workspaceId: string;
  threadId: string;
  targetId: string;
  harness: string;
  generation: number;
  sandboxId: string;
  conversationId?: string;
  coveredThroughAt?: string;
  coveredThroughMsgId?: string;
  state: 'opening' | 'ready' | 'quarantined' | 'retired';
  createdAt: string;
  retiredAt?: string;
}

export interface MessageDispatch {
  agentId: string;
  handle: string;
  runId: string;
  status: 'received' | 'steering' | 'steered' | 'steer_failed';
  updatedAt: string;
  error?: string;
}

export type BoardEventType = 'thread.updated' | 'message.created' | 'message.updated' |
  'run.updated' | 'channel.updated' | 'agent.updated';

export interface BoardEvent extends Scope {
  id: string;
  type: BoardEventType;
  entityId: string;
  channelId?: string;
  threadId?: string;
}

export interface Message {
  id: string;
  channelId: string;
  runId?: string;
  threadId?: string;
  parentMessageId?: string;
  kind: 'message' | 'agent_reply' | 'widget_event' | 'call' | 'system';
  actorType: ActorType;
  actorId?: string;
  ownerUserId?: string;
  producingSessionId?: string;
  mentions: string[];
  dispatchedAgents: MessageDispatch[];
  widgetMeta?: Data;
  authorType: 'user' | 'agent' | 'system';
  authorName: string;
  content: string;
  uiBlocks: UiBlock[];
  createdAt: string;
}

export const agentHarnesses = ['codex', 'claude', 'pi', 'opencode', 'antigravity', 'kimi', 'mistral', 'prime', 'fake'] as const;
export const machineTypes = ['small', 'default', 'large'] as const;
export type MachineType = typeof machineTypes[number];

export interface Agent {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  handle?: string;
  actorKind?: Extract<ActorType, 'internal_agent' | 'external_agent'>;
  ownerUserId?: string;
  invokePolicy?: InvokePolicy;
  adapter: 'fake' | 'boat';
  harness: string;
  sandboxId?: string;
  credentialProfile?: string;
  maxDepth: number;
  enabled: boolean;
  config: Data;
  createdAt: string;
  updatedAt: string;
}

export type AgentCreation = {
  name: string;
  harness?: typeof agentHarnesses[number];
  description?: string;
  model?: string;
  sandboxMode?: 'new' | 'existing';
  sandboxId?: string;
  machineType?: MachineType;
};

export type AgentUpdate = Partial<Pick<Agent, 'name' | 'description' | 'enabled'>> & {
  harness?: AgentCreation['harness'];
  sandboxId?: string;
  config?: { model?: string | null; reasoningEffort?: string | null };
};

export interface RemoteRunHandle {
  sandboxId: string;
  conversationId: string;
  promptId: string;
}

export type RunStatus = 'queued' | 'dispatching' | 'running' | 'completed' | 'failed' | 'cancelled' | 'indeterminate';

export type RunControl =
  | { kind: 'pending'; token: string; promptId: string; expiresAt: string; messageId?: string }
  | { kind: 'confirmed' | 'unconfirmed'; token: string };

export interface Run extends Scope {
  id: string;
  channelId: string;
  threadId?: string;
  triggerMessageId?: string;
  sessionId?: string;
  inputThroughAt?: string;
  inputThroughMsgId?: string;
  dispatchPacket?: string;
  control?: RunControl;
  parentRunId?: string;
  depth: number;
  idempotencyKey?: string;
  newConversation?: boolean;
  correlationToken: string;
  targetId: string;
  adapter: Agent['adapter'];
  harness: string;
  status: RunStatus;
  input: string;
  output?: string;
  error?: string;
  remoteRun?: RemoteRunHandle;
  remoteCursor?: number;
  dispatchOwner?: string;
  dispatchLeaseExpiresAt?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface RunEvent {
  id: string;
  runId: string;
  seq: number;
  kind: string;
  payload: Data;
  createdAt: string;
}

export const isActive = (run: Run) =>
  run.status === 'queued' || run.status === 'dispatching' || run.status === 'running';

export function mentionHandles(content: string) {
  return new Set(Array.from(
    content.matchAll(/(?<![\p{L}\p{N}_.%+@-])@([a-z0-9][a-z0-9_-]*)(?![a-z0-9_-]|\.[a-z0-9])/giu),
    match => match[1].toLowerCase(),
  ));
}
