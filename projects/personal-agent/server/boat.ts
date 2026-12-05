import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Agent, Data, MachineType, RemoteRunHandle, Run, RunEvent, UiBlock } from '../shared/domain.js';
export type { RemoteRunHandle } from '../shared/domain.js';

export interface AdapterEvent {
  kind: string;
  payload: Data;
}

export interface HarnessInput {
  prompt: string;
  correlationToken: string;
  conversationId?: string;
}

export interface HarnessStatus {
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  output?: string;
  uiBlocks?: UiBlock[];
  error?: string;
}

type SandboxOptions = { name: string; type?: MachineType; ttlSeconds?: number };

export interface HarnessAdapter {
  createSandbox?(options: SandboxOptions): Promise<{ sandboxId: string }>;
  ensureReady(agent: Agent): Promise<{ sandboxId: string }>;
  submit(agent: Agent, input: HarnessInput): Promise<RemoteRunHandle>;
  status(remoteRun: RemoteRunHandle): Promise<HarnessStatus>;
  events(remoteRun: RemoteRunHandle, cursor?: number): Promise<{ events: AdapterEvent[]; nextCursor: number }>;
  steer(remoteRun: RemoteRunHandle, message: string): Promise<void>;
  interrupt(remoteRun: RemoteRunHandle): Promise<void>;
  reconcile?(agent: Agent, correlationToken: string): Promise<RemoteRunHandle | undefined>;
}

function requireConversation(handle: RemoteRunHandle) {
  if (!handle.conversationId) throw new Error('conversationId is required for a targeted harness operation.');
}

interface FakePrompt {
  input: string;
  startedAt: number;
  steering: string[];
  cancelled?: boolean;
  conversationId: string;
}

export class FakeHarnessAdapter implements HarnessAdapter {
  private prompts = new Map<string, FakePrompt>();

  constructor(private readonly delay = 350, private readonly clock = Date.now) {}

  restore(run: Run, events: RunEvent[]) {
    if (!run.remoteRun || this.prompts.has(run.remoteRun.promptId)) return;
    const timeline = events.filter(event => event.runId === run.id);
    const started = timeline.find(event => event.kind === 'running');
    this.prompts.set(run.remoteRun.promptId, {
      conversationId: run.remoteRun.conversationId,
      input: run.input,
      startedAt: Date.parse(started?.createdAt ?? run.updatedAt),
      steering: timeline.flatMap(event => event.kind === 'steered' ? [String(event.payload.message)] : []),
    });
  }

  forget(handle: RemoteRunHandle) {
    this.prompts.delete(handle.promptId);
  }

  async ensureReady(agent: Agent) {
    return { sandboxId: `fake-${agent.id}` };
  }

  async submit(agent: Agent, input: HarnessInput) {
    const { sandboxId } = await this.ensureReady(agent);
    const conversationId = input.conversationId ?? randomUUID();
    const promptId = randomUUID();
    this.prompts.set(promptId, { conversationId, input: input.prompt, startedAt: this.clock(), steering: [] });
    return { sandboxId, conversationId, promptId };
  }

  private get(remoteRun: RemoteRunHandle) {
    requireConversation(remoteRun);
    const prompt = this.prompts.get(remoteRun.promptId);
    if (!prompt || prompt.conversationId !== remoteRun.conversationId) throw new Error('Unknown fake prompt handle.');
    return prompt;
  }

  async status(remoteRun: RemoteRunHandle): Promise<HarnessStatus> {
    const prompt = this.get(remoteRun);
    if (prompt.cancelled) return { state: 'cancelled' };
    if (this.clock() - prompt.startedAt < this.delay) return { state: 'running' };
    const steering = prompt.steering.length ? `\n\n**Steering received**\n${prompt.steering.join('\n')}` : '';
    return {
      state: 'completed',
      output: `**Local run complete**\n\n${prompt.input}${steering}`,
      uiBlocks: [{
        type: 'checklist', title: 'Run summary',
        items: [{ label: 'Prompt received', done: true }, { label: 'Local harness finished', done: true }],
      }],
    };
  }

  async events(remoteRun: RemoteRunHandle, cursor = 0) {
    const prompt = this.get(remoteRun);
    const events: AdapterEvent[] = [
      { kind: 'progress', payload: { message: 'Conversation ready' } },
    ];
    if (this.clock() - prompt.startedAt >= this.delay / 2) {
      events.push({ kind: 'progress', payload: { message: 'Preparing the response' } });
    }
    return { events: events.slice(cursor), nextCursor: events.length };
  }

  async steer(remoteRun: RemoteRunHandle, message: string) {
    this.get(remoteRun).steering.push(message);
  }

  async interrupt(remoteRun: RemoteRunHandle) {
    this.get(remoteRun).cancelled = true;
  }
}

interface BoatEvent {
  id?: string;
  type: string;
  taskId?: string | null;
  conversationId?: string | null;
  data?: {
    prompt?: string;
    content?: string;
    message?: string;
    error?: unknown;
    is_streaming?: boolean;
    is_reverted?: boolean;
    tools?: { use?: { id?: string; name?: string }; result?: { is_error?: boolean } }[];
  };
}

interface BoatEventPage {
  events: BoatEvent[];
  pageInfo?: { nextCursor?: string | null };
}

interface BoatOptions {
  fetch?: typeof fetch;
  pollIntervalMs?: number;
  readyTimeoutMs?: number;
}

const marker = (token: string) => `[pa-run:${token}]`;
const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
function errorText(value: unknown): string | undefined {
  if (value && typeof value === 'object' && 'message' in value) return nonEmpty(value.message);
  return nonEmpty(value);
}

function formatPrompt(input: HarnessInput) {
  return `${marker(input.correlationToken)}\n\n${input.prompt}`;
}

function turnEvents(events: BoatEvent[], promptId: string) {
  let inTurn = false;
  return events.filter(event => {
    const matches = event.taskId === promptId || (event.type === 'prompt' && event.id === promptId);
    if (event.type === 'prompt') inTurn = matches;
    return !event.data?.is_reverted && (matches || (inTurn && !event.taskId));
  });
}

function toolChecklist(events: BoatEvent[]): UiBlock[] {
  const calls = new Map<string, { label: string; done: boolean }>();
  for (const event of events) {
    for (const { use, result } of event.data?.tools ?? []) {
      if (!use?.name) continue;
      const id = use.id ?? use.name;
      if (result || !calls.has(id)) calls.set(id, { label: use.name, done: Boolean(result && !result.is_error) });
    }
  }
  const results = new Map<string, boolean>();
  for (const { label, done } of calls.values()) results.set(label, (results.get(label) ?? true) && done);
  return results.size ? [{
    type: 'checklist', title: 'Tools used', items: Array.from(results, ([label, done]) => ({ label, done })),
  }] : [];
}

export class BoatHarnessAdapter implements HarnessAdapter {
  readonly apiUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly readyTimeoutMs: number;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env, options: BoatOptions = {}) {
    this.apiUrl = (env.BOAT_API_URL ?? 'https://boat.dev/api/v1').replace(/\/+$/, '');
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 90_000;
  }

  private sandbox(sandboxId?: string) {
    if (!this.env.BOAT_API_KEY) throw new Error('BOAT_API_KEY is required for Boat agents.');
    if (!sandboxId?.trim()) throw new Error('An explicit sandboxId is required for Boat agents.');
    return `/sandboxes/${encodeURIComponent(sandboxId)}`;
  }

  private async request<T>(path: string, body?: Data, signal = AbortSignal.timeout(30_000)): Promise<T> {
    const method = body === undefined ? 'GET' : 'POST';
    const response = await this.fetcher(this.apiUrl + path, {
      method, signal,
      headers: {
        Authorization: `Bearer ${this.env.BOAT_API_KEY}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => undefined);
      const message = errorText(detail?.error);
      throw new Error(`Boat ${method} ${path.split('?')[0]} failed (HTTP ${response.status})${message ? `: ${message}` : '.'}`);
    }
    const content = await response.text();
    return JSON.parse(content || 'null') as T;
  }

  async createSandbox({ name, type = 'default', ttlSeconds = 3600 }: SandboxOptions) {
    if (!this.env.BOAT_API_KEY) throw new Error('BOAT_API_KEY is required to create a Boat sandbox.');
    const result = await this.request<{ sandbox?: { id?: string }; id?: string } | null>('/sandboxes', { name, type, ttlSeconds });
    const sandboxId = nonEmpty(result?.sandbox?.id ?? result?.id);
    if (!sandboxId) throw new Error('Boat returned no sandbox ID.');
    return { sandboxId };
  }

  async ensureReady(agent: Agent): Promise<{ sandboxId: string }> {
    const { sandboxId } = agent;
    const path = this.sandbox(sandboxId);
    const signal = AbortSignal.timeout(this.readyTimeoutMs);
    let resumed = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { sandbox } = await this.request<{ sandbox: { state: string; error?: unknown } }>(path, undefined, signal);
        const { state, error } = sandbox;
        if (state === 'ready' || state === 'idle' || state === 'running') return { sandboxId: sandboxId! };
        if (state === 'error' || state === 'cancelled') {
          const detail = errorText(error) ?? (error == null ? undefined : JSON.stringify(error));
          throw new Error(`Boat sandbox ${sandboxId} is ${state}${detail ? `: ${detail}` : '.'}`);
        }
        if (state === 'archived') {
          if (!resumed) {
            await this.request(`${path}/resume`, {}, signal);
            resumed = true;
          }
        } else if (!['init', 'provisioning', 'provisioned', 'cloning', 'archiving'].includes(state)) {
          throw new Error(`Boat sandbox ${sandboxId} is in unexpected state "${state}".`);
        }
        await delay(this.pollIntervalMs, undefined, { signal });
      }
    } catch (error) {
      if (signal.aborted) throw new Error(`Timed out waiting for Boat sandbox ${sandboxId} to be ready.`, { cause: error });
      throw error;
    }
  }

  async submit(agent: Agent, input: HarnessInput): Promise<RemoteRunHandle> {
    const path = this.sandbox(agent.sandboxId);
    const { promptId, conversationId } = await this.request<Pick<RemoteRunHandle, 'promptId' | 'conversationId'>>(`${path}/prompt`, {
      provider: agent.harness,
      model: nonEmpty(agent.config.model) ?? nonEmpty(this.env.BOAT_DEFAULT_MODEL),
      reasoningEffort: nonEmpty(agent.config.reasoningEffort) ?? nonEmpty(this.env.BOAT_DEFAULT_REASONING_EFFORT),
      ...(input.conversationId ? { conversationId: input.conversationId } : { new: true }),
      prompt: formatPrompt(input),
    });
    if (!promptId || !conversationId) throw new Error('Boat returned an incomplete prompt handle.');
    return { sandboxId: agent.sandboxId!, conversationId, promptId };
  }

  private async conversationEvents(remoteRun: RemoteRunHandle, namesOnly = false) {
    requireConversation(remoteRun);
    const path = `${this.sandbox(remoteRun.sandboxId)}/events`;
    const query = new URLSearchParams({ conversation: remoteRun.conversationId, sort: 'asc', limit: '200' });
    if (namesOnly) query.set('tools', 'names');
    const events: BoatEvent[] = [];
    const seen = new Set<string>();
    for (;;) {
      const page = await this.request<BoatEventPage>(`${path}?${query}`);
      events.push(...page.events.filter(event => !event.conversationId || event.conversationId === remoteRun.conversationId));
      const cursor = page.pageInfo?.nextCursor;
      if (!cursor || seen.has(cursor)) return events;
      seen.add(cursor);
      query.set('cursor', cursor);
    }
  }

  async status(remoteRun: RemoteRunHandle): Promise<HarnessStatus> {
    requireConversation(remoteRun);
    const path = this.sandbox(remoteRun.sandboxId);
    if (!remoteRun.promptId) throw new Error('promptId is required for Boat prompt status.');
    const { promptRun } = await this.request<{ promptRun: { status: string; done: boolean } }>(
      `${path}/prompts/${encodeURIComponent(remoteRun.promptId)}`,
    );
    if (!promptRun.done || ['sending', 'queued', 'running'].includes(promptRun.status)) return { state: 'running' };
    if (promptRun.status === 'interrupted') return { state: 'cancelled' };
    if (promptRun.status === 'failed') {
      const events = await this.conversationEvents(remoteRun).catch(() => []);
      const error = turnEvents(events, remoteRun.promptId).map(event =>
        errorText(event.data?.error) ?? (event.type === 'error' ? nonEmpty(event.data?.message) ?? nonEmpty(event.data?.content) : undefined),
      ).findLast(Boolean);
      return { state: 'failed', error: error ?? 'Boat prompt run failed.' };
    }
    if (promptRun.status !== 'finished') throw new Error(`Unexpected Boat prompt status "${promptRun.status}".`);

    const events = await this.conversationEvents(remoteRun);
    const responses = turnEvents(events, remoteRun.promptId).filter(event => event.type === 'response');
    const matches = responses.filter(event => event.taskId === remoteRun.promptId);
    const finalText = (items: BoatEvent[]) => items.flatMap(event => {
      const content = nonEmpty(event.data?.content);
      return !event.data?.is_streaming && content ? [content] : [];
    });
    const output = finalText(matches).join('\n\n') || finalText(responses).join('\n\n') ||
      nonEmpty(matches.findLast(event => nonEmpty(event.data?.content))?.data?.content) ||
      finalText(events.filter(event => event.type === 'response' && !event.data?.is_reverted)).at(-1);
    return { state: 'completed', output, uiBlocks: toolChecklist(responses) };
  }

  async events(remoteRun: RemoteRunHandle, cursor = 0) {
    const events = await this.conversationEvents(remoteRun, true);
    const matching = turnEvents(events, remoteRun.promptId);
    return {
      events: matching.slice(cursor).map((event): AdapterEvent => {
        const tools = event.data?.tools?.flatMap(tool => tool.use?.name ? [tool.use.name] : []);
        const preview = nonEmpty(event.data?.content)?.replace(/\s+/g, ' ');
        const message = tools?.length ? `Tools: ${[...new Set(tools)].join(', ')}` :
          preview ? preview.slice(0, 160) :
          event.type === 'prompt' ? 'Prompt received by Boat' : nonEmpty(event.data?.message) ?? `Boat: ${event.type}`;
        return { kind: 'progress', payload: { message } };
      }),
      nextCursor: Math.max(cursor, matching.length),
    };
  }

  private async control(remoteRun: RemoteRunHandle, action: 'steer' | 'interrupt', fields: Data = {}) {
    requireConversation(remoteRun);
    const { sandboxId, conversationId } = remoteRun;
    await this.request(`${this.sandbox(sandboxId)}/${action}?conversation=${encodeURIComponent(conversationId)}`, {
      ...fields, conversation: conversationId,
    });
  }

  async steer(remoteRun: RemoteRunHandle, message: string) {
    await this.control(remoteRun, 'steer', { message });
  }

  async interrupt(remoteRun: RemoteRunHandle) {
    await this.control(remoteRun, 'interrupt');
  }

  async reconcile(agent: Agent, correlationToken: string): Promise<RemoteRunHandle | undefined> {
    const { sandboxId } = agent;
    if (!sandboxId || !this.env.BOAT_API_KEY) return;
    try {
      const { events } = await this.request<BoatEventPage>(`${this.sandbox(sandboxId)}/events?type=prompt&limit=50&sort=desc`);
      const matches = events.filter(event => event.type === 'prompt' && event.data?.prompt?.includes(marker(correlationToken)));
      if (matches.length !== 1) return;
      const { taskId, id, conversationId } = matches[0];
      const promptId = taskId || id;
      if (promptId && conversationId) return { sandboxId, promptId, conversationId };
    } catch {
      return undefined;
    }
  }
}
