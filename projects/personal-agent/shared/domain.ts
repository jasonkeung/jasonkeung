type Ownership = { ownerId: string; workspaceId: string };

type ActorIdentity = {
  actorType: Exclude<ActorType, 'system'>;
  actorId: string;
  actorName: string;
  role: 'owner' | 'member';
  allowedChannelIds?: string[];
};

export type AuthPrincipal = Ownership & ActorIdentity;
export type Scope = AuthPrincipal | (Ownership & { [Key in keyof ActorIdentity]?: never });

export type Data = Record<string, unknown>;

export interface Channel extends Ownership {
  id: string;
  slug: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export type UiBlock = { id?: string } & (
  | { type: 'status_card'; title: string; detail: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' }
  | { type: 'checklist'; title: string; items: { id?: string; label: string; done: boolean }[] }
  | { type: 'poll'; title: string; description?: string; multiple?: boolean;
      options: { id: string; label: string; detail?: string }[]; state?: { votes: Record<string, string[]> } }
  | { type: 'approval_card'; title: string; detail: string; approveLabel?: string; rejectLabel?: string; triggersMention?: string;
      state?: { decision?: 'approved' | 'rejected'; decidedBy?: string; decidedAt?: string; note?: string } }
  | { type: 'form_card'; title: string; description?: string; submitLabel?: string; triggersMention?: string;
      fields: { name: string; label: string; kind: 'text' | 'textarea' | 'number' | 'select' | 'checkbox';
        options?: string[]; placeholder?: string; required?: boolean }[];
      state?: { values: Data; submittedBy?: string; submittedAt?: string } }
  | { type: 'metric_grid'; title?: string; items: { label: string; value: string; delta?: string }[] }
  | { type: 'artifact_preview'; title: string; text: string; language?: string }
  | { type: 'html_widget'; title: string; html: string; height?: number; state?: Data }
);

export interface WidgetStateSnapshot {
  blockId: string;
  version: number;
  state: Data;
  updatedAt: string;
}

export interface ThreadMessagePage {
  messages: Message[];
  hasMore: boolean;
  widgetStates: WidgetStateSnapshot[];
}

export const widgetActions = ['toggle_checklist', 'vote', 'decide', 'submit_form', 'patch_state'] as const;
export type WidgetInteractionInput = { action: typeof widgetActions[number]; patch: Data; summary?: string };

export const widgetBlockId = (messageId: string, block: UiBlock, index: number) => block.id ?? `blk_${messageId}_${index}`;
export const checklistItemId = (item: { id?: string }, index: number) => item.id ?? String(index);

export interface Notification {
  id: string;
  workspaceId: string;
  userId: string;
  channelId: string;
  threadId?: string;
  messageId?: string;
  kind: 'thread_root' | 'thread_reply' | 'mention' | 'widget_event' | 'run_completed' | 'run_failed';
  title: string;
  body: string;
  readAt?: string;
  createdAt: string;
}

export interface PushSubscriptionRecord {
  id: string;
  workspaceId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  createdAt: string;
  updatedAt: string;
}

export const threadUrl = (channelId: string, threadId?: string) =>
  '/?' + new URLSearchParams({ channel: channelId, ...(threadId ? { thread: threadId } : {}) });

export type ActorType = 'human' | 'internal_agent' | 'external_agent' | 'system';
export type MuteLevel = 'all' | 'mentions' | 'none';
export type InvokePolicy = 'owner_only' | 'channel_members';

export interface Thread extends Ownership {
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

export interface ThreadPrefs extends Omit<ChannelPrefs, 'channelId' | 'muteLevel'> {
  muteLevel?: MuteLevel;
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

export type MessageDispatch = {
  agentId: string;
  handle: string;
  updatedAt: string;
} & (
  | { runId: string; status: 'received' | 'steering' | 'steered' | 'steer_failed'; error?: string }
  | { runId?: never; status: 'queued_inbox' | 'forbidden'; error?: string }
);

export type WorkspaceUser = {
  id: string; workspaceId: string; name: string; handle: string; role: AuthPrincipal['role']; createdAt: string; revokedAt?: string;
};
export type ChannelMember = {
  channelId: string; userId: string; role: AuthPrincipal['role']; addedBy?: string; createdAt: string;
};
export type ChannelInvite = {
  id: string; workspaceId: string; channelId: string; createdBy: string; role: 'member';
  maxUses: number; uses: number; expiresAt?: string; revokedAt?: string; createdAt: string;
};
export type AgentToken = {
  id: string; workspaceId: string; targetId: string; ownerUserId: string; label: string;
  allowedChannelIds?: string[]; lastUsedAt?: string; revokedAt?: string; createdAt: string;
};
export type InboxItem = {
  id: string; workspaceId: string; targetId: string; ownerUserId: string; channelId: string;
  threadId: string; messageId: string; mentionedBy: string; excerpt: string;
  status: 'pending' | 'acked'; ackedAt?: string; createdAt: string;
};
export type ChannelAgentPolicy = {
  channelId: string; targetId: string; invokePolicy: InvokePolicy; updatedBy: string; updatedAt: string;
};
export type ChannelAccess = {
  members: (ChannelMember & { name: string; handle: string })[];
  invites: ChannelInvite[];
  agentPolicies: { targetId: string; name: string; invokePolicy: InvokePolicy; canEdit: boolean }[];
  canManage: boolean;
};

export type BoardEventType = 'thread.updated' | 'message.created' | 'message.updated' |
  'run.updated' | 'channel.updated' | 'agent.updated' | 'notification.created' | 'notification.updated' | 'surface.updated';

export interface BoardEvent extends Ownership {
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
  callMeta?: CallMeta;
  widgetMeta?: {
    targetBlockId: string; blockType: UiBlock['type']; action: WidgetInteractionInput['action']; version: number; patch: Data; state: Data;
  };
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
  adapter: 'fake' | 'boat' | 'external';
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
  actorKind?: Agent['actorKind'];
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

export interface Run extends Ownership {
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
  adapter: Exclude<Agent['adapter'], 'external'>;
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

export interface ChannelSurface {
  id: string;
  workspaceId: string;
  channelId: string;
  kind: import('./surfaces.js').SurfaceKind;
  title: string;
  state: Data;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceTranscriptLine {
  speaker: 'caller' | 'agent';
  text: string;
  at: string;
}

export interface VoiceCall {
  id: string;
  workspaceId: string;
  channelId: string;
  threadId: string;
  messageId?: string;
  targetId: string;
  startedBy: string;
  provider: 'gemini_live';
  model: string;
  status: 'active' | 'ended' | 'failed';
  transcript: VoiceTranscriptLine[];
  startedAt: string;
  endedAt?: string;
}

export type VoiceSession = { call: VoiceCall; threadId: string; messageId: string; wsPath: string };
export type VoiceConfig = { enabled: boolean; provider: 'gemini_live'; model: string };
export type CallMeta = Pick<VoiceCall, 'status' | 'transcript' | 'startedAt' | 'endedAt'> & {
  agentName: string;
};
