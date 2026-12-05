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

export interface Target {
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
  adapter: Target["adapter"];
  harness: string;
  status: RunStatus;
  input: string;
  output?: string;
  error?: string;
  remoteRun?: RemoteRunHandle;
  remoteCursor?: number;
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
