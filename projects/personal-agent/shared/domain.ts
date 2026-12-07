import { z } from 'zod';

type Ownership = { ownerId: string; workspaceId: string };

type ActorIdentity = {
  actorType: Exclude<ActorType, 'system'>;
  actorId: string;
  actorName: string;
  role: 'owner' | 'member';
  allowedChannelIds?: string[];
  viaAgentToken?: boolean;
};

export type AuthPrincipal = Ownership & ActorIdentity;
export type Scope = AuthPrincipal | (Ownership & { [Key in keyof ActorIdentity]?: never });

export type Data = Record<string, unknown>;

export interface Channel extends Ownership {
  id: string;
  slug: string;
  personalOnly?: boolean;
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
  | { type: 'stop_watching'; title?: never; label?: string; state?: { stopped?: boolean; stoppedBy?: string; stoppedAt?: string } }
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

export const widgetActions = ['toggle_checklist', 'vote', 'decide', 'submit_form', 'patch_state', 'stop_watching'] as const;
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
  kind: 'thread_root' | 'thread_reply' | 'mention' | 'widget_event' | 'run_completed' | 'run_failed' | 'reminder';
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
  purpose?: RunPurpose;
  id: string;
  channelId: string;
  threadId?: string;
  triggerMessageId?: string;
  sessionId?: string;
  inputThroughAt?: string;
  inputThroughMsgId?: string;
  dispatchPacket?: string;
  voiceContext?: string;
  causationEventId?: string;
  chainDepth?: number;
  commandRound?: number;
  privateTurn?: { conversationId: string; receipt: CommandReceipt };
  runGrant?: RunGrant;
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

export const audienceSchema = z.enum(['owner_only', 'shared_safe']);
export type Audience = z.infer<typeof audienceSchema>;

export const runPurposeSchema = z.enum(['interactive', 'watch', 'worker', 'worker_return', 'subscription_worker', 'wake_main']);
export type RunPurpose = z.infer<typeof runPurposeSchema>;
export const isBackgroundRun = (run: Run) => run.purpose === 'watch' || run.purpose === 'worker' ||
  run.purpose === 'subscription_worker' || run.purpose === 'wake_main';

const idSchema = z.string().min(1).max(200);
const dateSchema = z.iso.datetime({ offset: true });
const descriptionSchema = z.string().trim().min(1).max(2000);
const instructionsSchema = z.string().trim().min(1).max(16_000);
const ownerFields = { workspaceId: idSchema, ownerId: idSchema };
const timestamps = { createdAt: dateSchema, updatedAt: dateSchema };

const reminderSchedule = { kind: z.literal('reminder'), intervalSeconds: z.undefined().optional() };
const watchSchedule = { kind: z.literal('watch'), intervalSeconds: z.number().int().min(60).max(2_147_483_647) };
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.strictObject(reminderSchedule), z.strictObject(watchSchedule),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

export const verificationFailureSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('lookup_failed'), detail: descriptionSchema }),
  z.strictObject({ kind: z.literal('uncertain_side_effect'), detail: descriptionSchema }),
]);
export type VerificationFailure = z.infer<typeof verificationFailureSchema>;

const noChange = z.strictObject({ kind: z.literal('no_change') });
const needsInput = z.strictObject({ kind: z.literal('needs_input'), question: descriptionSchema });
const verification = z.strictObject({ kind: z.literal('could_not_verify'), failure: verificationFailureSchema });
export const watchOutcomeSchema = z.discriminatedUnion('kind', [
  noChange, needsInput, verification,
  z.strictObject({ kind: z.literal('alert'), summary: descriptionSchema }),
  z.strictObject({ kind: z.literal('done'), summary: descriptionSchema }),
]);
export type WatchOutcome = z.infer<typeof watchOutcomeSchema>;
export const workerOutcomeSchema = z.discriminatedUnion('kind', [
  noChange, needsInput, verification, z.strictObject({ kind: z.literal('result'), summary: descriptionSchema }),
]);
export type WorkerOutcome = z.infer<typeof workerOutcomeSchema>;

export const commitmentStatusSchema = z.enum(['active', 'paused', 'waiting_on_human', 'done', 'cancelled']);
const commitmentFields = {
  ...ownerFields, ...timestamps, id: idSchema, threadId: idSchema, targetId: idSchema, audience: audienceSchema,
  title: z.string().trim().min(1).max(200), instructions: instructionsSchema, status: commitmentStatusSchema,
  nextDueAt: dateSchema.optional(), lastCheckedAt: dateSchema.optional(), lastOutcome: watchOutcomeSchema.optional(),
  lookupFailures: z.number().int().nonnegative(), requestKey: idSchema,
};
export const commitmentSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...commitmentFields, ...reminderSchedule }),
  z.strictObject({ ...commitmentFields, ...watchSchedule }),
]).refine(commitment => commitment.status !== 'active' || commitment.nextDueAt !== undefined);
export type Commitment = z.infer<typeof commitmentSchema>;

export const commitmentOccurrenceSchema = z.strictObject({
  id: idSchema, commitmentId: idSchema, scheduledFor: dateSchema, requestKey: idSchema.optional(),
  state: z.enum(['queued', 'running', 'settled', 'suppressed']), watchRunId: idSchema.optional(), messageId: idSchema.optional(),
  outcome: watchOutcomeSchema.optional(), createdAt: dateSchema, settledAt: dateSchema.optional(),
});
export type CommitmentOccurrence = z.infer<typeof commitmentOccurrenceSchema>;

const commitmentInputFields = {
  title: commitmentFields.title, instructions: instructionsSchema, audience: audienceSchema,
  threadId: idSchema.optional(), targetId: idSchema.optional(), requestKey: idSchema, nextDueAt: dateSchema,
};
export const reminderInputSchema = z.strictObject({ ...commitmentInputFields, ...reminderSchedule });
export const watchInputSchema = z.strictObject({ ...commitmentInputFields, ...watchSchedule });
export const commitmentInputSchema = z.discriminatedUnion('kind', [reminderInputSchema, watchInputSchema]);
export type CommitmentInput = z.infer<typeof commitmentInputSchema>;
export const commitmentFiltersSchema = z.strictObject({
  threadId: idSchema.optional(), status: commitmentStatusSchema.optional(),
});
export const commitmentActionSchema = z.strictObject({
  action: z.enum(['check_now', 'pause', 'resume', 'complete', 'cancel']), requestKey: idSchema.optional(),
});
export type CommitmentView = Commitment & { channelId: string; channelName: string; threadTitle: string };

export const brainSlugSchema = z.enum(['MEMORY.md', 'USER.md', 'WORKERS.md']);
export type BrainSlug = z.infer<typeof brainSlugSchema>;
export const brainUpdateSchema = z.strictObject({
  content: z.string().max(64_000), audience: audienceSchema.optional(), expectedVersion: z.number().int().positive(),
});
export const brainDocSchema = z.strictObject({
  ...ownerFields, slug: brainSlugSchema, content: brainUpdateSchema.shape.content, audience: audienceSchema,
  version: brainUpdateSchema.shape.expectedVersion, updatedBy: idSchema, updatedAt: dateSchema,
});
export type BrainDoc = z.infer<typeof brainDocSchema>;

export const workerRecipeSchema = z.enum(['research', 'browse', 'code', 'draft']);
export type WorkerRecipe = z.infer<typeof workerRecipeSchema>;
export const delegationSchema = z.strictObject({
  recipe: workerRecipeSchema, brief: instructionsSchema, requestKey: idSchema.optional(),
});
export const workerInputSchema = delegationSchema.extend({ parentRunId: idSchema });
export const workerTaskSchema = z.strictObject({
  ...ownerFields, id: idSchema, threadId: idSchema, parentRunId: idSchema, workerRunId: idSchema, wakeRunId: idSchema.optional(),
  recipe: workerRecipeSchema, brief: instructionsSchema, requestKey: idSchema, outcome: workerOutcomeSchema.optional(),
  createdAt: dateSchema, returnedAt: dateSchema.optional(),
});
export type WorkerTask = z.infer<typeof workerTaskSchema>;

export const subscriptionActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('direct'), title: commitmentFields.title, message: instructionsSchema }),
  z.strictObject({ kind: z.literal('wake_main'), instructions: instructionsSchema }),
  z.strictObject({ kind: z.literal('run_worker'), recipe: workerRecipeSchema, instructions: instructionsSchema,
    emitTopics: z.array(z.string().max(512)).max(16).optional() }),
]);
export type SubscriptionAction = z.infer<typeof subscriptionActionSchema>;
export const subscriptionStatusSchema = z.enum(['active', 'paused', 'waiting_on_human', 'done', 'cancelled', 'expired']);
export interface Subscription extends Ownership {
  id: string;
  targetId: 'main-personal-agent';
  groupId?: string;
  topicPattern: string;
  sourceChannelId?: string;
  destinationThreadId: string;
  audience: Audience;
  action: SubscriptionAction;
  emitTopics: string[];
  scheduleKind?: 'once' | 'interval';
  nextDueAt?: string;
  intervalSeconds?: number;
  expiresAt?: string;
  maxTriggers?: number;
  triggerCount: number;
  status: z.infer<typeof subscriptionStatusSchema>;
  lookupFailures: number;
  lastMatchedAt?: string;
  lastOutcome?: Data;
  legacyCommitmentId?: string;
  createdAt: string;
  updatedAt: string;
}

export type EventProvenance =
  | { origin: 'clock' }
  | { origin: 'human_board'; actorId: string }
  | { origin: 'worker' | 'main' | 'webhook'; audience: Audience };

export interface ProactiveEvent {
  id: string;
  workspaceId: string;
  ownerId?: string;
  topic: string;
  sourceKey: string;
  sourceChannelId?: string;
  sourceThreadId?: string;
  sourceRunId?: string;
  provenance: EventProvenance;
  payload: Data;
  causationEventId?: string;
  chainDepth: number;
  createdAt: string;
  matchedAt?: string;
}

export const openMatchStates = ['queued', 'running', 'delivery_pending'] as const;
export type MatchOutcome = { kind: 'direct'; title: string; message: string } |
  { kind: 'wake' | 'verification'; message: string };
export interface EventMatch {
  id: string;
  subscriptionId: string;
  eventId: string;
  state: typeof openMatchStates[number] | 'settled' | 'suppressed';
  runId?: string;
  messageId?: string;
  outcome?: MatchOutcome;
  latestEventId?: string;
  coalescedCount: number;
  availableAt: string;
  createdAt: string;
  settledAt?: string;
  selfCancelled?: boolean;
}

export type RunGrant = { audience: Audience; emitTopics: string[]; sandboxId?: string; model?: string } &
  ({ kind: 'interactive' } | { kind: 'subscription'; subscriptionId: string; groupId?: string });

export type CommandReceipt = { v: 1; opId: string } &
  ({ ok: true; result: unknown } | { ok: false; status: number; error: string });

export interface RunCommand {
  runId: string;
  opId: string;
  round: number;
  request: Data;
  receipt: CommandReceipt;
  createdAt: string;
}

export const eventEmissionSchema = z.strictObject({
  topic: z.string().min(1).max(512), payload: z.record(z.string(), z.json()),
});
export const subscriptionOutcomeSchema = z.discriminatedUnion('kind', [
  noChange, needsInput, verification, z.strictObject({ kind: z.literal('result'), emit: eventEmissionSchema }),
]);
export type SubscriptionOutcome = z.infer<typeof subscriptionOutcomeSchema>;
