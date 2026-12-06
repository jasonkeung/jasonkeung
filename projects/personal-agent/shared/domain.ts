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

export interface Message {
  id: string;
  channelId: string;
  runId: string;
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

export interface Run extends Scope {
  id: string;
  channelId: string;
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
