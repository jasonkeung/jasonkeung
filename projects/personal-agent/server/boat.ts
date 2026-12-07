import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { httpsUrl } from '../shared/surfaces.js';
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

export type HarnessStatus =
  | { state: 'running' }
  | { state: 'cancelled' }
  | { state: 'completed'; output?: string; uiBlocks?: UiBlock[] }
  | { state: 'failed'; error: string };

type SandboxOptions = { name: string; type?: MachineType; ttlSeconds?: number };

export type SandboxInspection = { sandboxId: string; state: string; desktopUrl?: string };
export type SandboxDesktop = { sandboxId: string; url: string };
export type HostedPort = SandboxDesktop & { port: number };
export type PortOptions = { public?: boolean; title?: string; localhost?: boolean };

export interface HarnessAdapter {
  inspectSandbox?(sandboxId: string): Promise<SandboxInspection>;
  desktopSession?(sandboxId: string): Promise<SandboxDesktop>;
  exposePort?(sandboxId: string, port: number, options?: PortOptions): Promise<HostedPort>;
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

  constructor(private readonly delay = 350, private readonly clock = Date.now,
    private readonly respond?: (prompt: string) => HarnessStatus | undefined) {}

  restore(run: Run, events: RunEvent[]) {
    if (!run.remoteRun || this.prompts.has(run.remoteRun.promptId)) return;
    const timeline = events.filter(event => event.runId === run.id);
    const started = timeline.find(event => event.kind === 'running');
    this.prompts.set(run.remoteRun.promptId, {
      conversationId: run.remoteRun.conversationId,
      input: run.dispatchPacket ?? run.input,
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

  async inspectSandbox(sandboxId: string) {
    return { sandboxId, state: 'idle', desktopUrl: (await this.desktopSession(sandboxId)).url };
  }

  async desktopSession(sandboxId: string) {
    return { sandboxId, url: `https://computer.example.test/${encodeURIComponent(sandboxId)}` };
  }

  async exposePort(sandboxId: string, port: number) {
    return { sandboxId, port, url: `https://preview.example.test/${encodeURIComponent(sandboxId)}/${port}` };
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
    const scripted = this.respond?.(prompt.input);
    if (scripted) return scripted;
    if (/^\{"purpose":"worker_return",/m.test(prompt.input)) {
      return { state: 'completed', output: 'The internal worker finished its check.' };
    }
    if (/^\{"purpose":"wake_main",/m.test(prompt.input)) {
      return { state: 'completed', output: 'Proactive check complete.' };
    }
    if (prompt.input.startsWith('Return exactly one fenced pa-outcome') || /^\{"purpose":"(?:watch|worker|subscription_worker)",/m.test(prompt.input)) {
      return { state: 'completed', output: '```pa-outcome\n{"kind":"no_change"}\n```' };
    }
    const input = prompt.input.startsWith('Control-Plane Brief\n')
      ? 'Request received.'
      : prompt.input.split('\n\nControl-Plane Brief\n')[0];
    const steering = prompt.steering.length ? `\n\n**Steering received**\n${prompt.steering.join('\n')}` : '';
    return {
      state: 'completed',
      output: `**Local run complete**\n\n${input}${steering}`,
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
  taskId?: string;
  conversationId?: string;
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

class BoatRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface BoatOptions {
  fetch?: typeof fetch;
  pollIntervalMs?: number;
  readyTimeoutMs?: number;
}

const marker = (token: string) => `[pa-run:${token}]`;
const stringValue = (value: unknown) => typeof value === 'string' ? value : undefined;
const booleanValue = (value: unknown) => typeof value === 'boolean' ? value : undefined;
const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function record(value: unknown) {
  return isRecord(value) ? value : undefined;
}

function errorText(value: unknown): string | undefined {
  return nonEmpty(record(value)?.message) ?? nonEmpty(value);
}

function decodeSandboxId(raw: unknown) {
  const result = record(raw);
  const sandboxId = nonEmpty(record(result?.sandbox)?.id ?? result?.id);
  if (!sandboxId) throw new Error('Boat returned no sandbox ID.');
  return sandboxId;
}

function decodeSandboxState(raw: unknown) {
  const sandbox = record(record(raw)?.sandbox);
  if (typeof sandbox?.state !== 'string') throw new Error('Boat sandbox response must contain a string sandbox.state.');
  return { state: sandbox.state, error: sandbox.error };
}

function decodePromptHandle(raw: unknown): Pick<RemoteRunHandle, 'promptId' | 'conversationId'> {
  const result = record(raw);
  const promptId = stringValue(result?.promptId);
  const conversationId = stringValue(result?.conversationId);
  if (!promptId?.trim() || !conversationId?.trim()) throw new Error('Boat returned an incomplete prompt handle.');
  return { promptId, conversationId };
}

function decodePromptRun(raw: unknown) {
  const promptRun = record(record(raw)?.promptRun);
  if (typeof promptRun?.status !== 'string' || typeof promptRun.done !== 'boolean') {
    throw new Error('Boat prompt status response must contain a promptRun with a string status and a boolean done.');
  }
  return { status: promptRun.status, done: promptRun.done };
}

function decodeEvent(raw: unknown): BoatEvent {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    throw new Error('Boat event page must contain event records with a string type.');
  }
  const { type, id, taskId, conversationId } = raw;
  for (const [field, value] of Object.entries({ id, taskId, conversationId })) {
    if (value != null && typeof value !== 'string') {
      throw new Error(`Boat event record ${field} must be a string or null.`);
    }
  }
  const data = record(raw.data);
  const tools: unknown[] = Array.isArray(data?.tools) ? data.tools : [];
  return {
    type, id: stringValue(id), taskId: stringValue(taskId), conversationId: stringValue(conversationId),
    data: data && {
      prompt: stringValue(data.prompt),
      content: stringValue(data.content),
      message: stringValue(data.message),
      error: data.error,
      is_streaming: booleanValue(data.is_streaming),
      is_reverted: booleanValue(data.is_reverted),
      tools: tools.map(tool => {
        const entry = record(tool);
        const use = record(entry?.use);
        const result = record(entry?.result);
        return {
          use: use && { id: stringValue(use.id), name: stringValue(use.name) },
          result: result && { is_error: booleanValue(result.is_error) },
        };
      }),
    },
  };
}

function decodeEventPage(raw: unknown) {
  const page = record(raw);
  if (!Array.isArray(page?.events)) throw new Error('Boat event page must contain an events array.');
  const pageInfo = record(page.pageInfo);
  if (page.pageInfo != null && !pageInfo) throw new Error('Boat event page pageInfo must be an object or null.');
  const nextCursor = pageInfo?.nextCursor;
  if (nextCursor != null && typeof nextCursor !== 'string') {
    throw new Error('Boat event page nextCursor must be a string or null.');
  }
  return { events: page.events.map(decodeEvent), nextCursor };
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
    return { sandboxId, path: `/sandboxes/${encodeURIComponent(sandboxId)}` };
  }

  private async request(path: string, body?: Data, signal = AbortSignal.timeout(30_000)): Promise<unknown> {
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
      const detail: unknown = await response.json().catch(() => undefined);
      const message = errorText(record(detail)?.error);
      throw new BoatRequestError(response.status,
        `Boat ${method} ${path.split('?')[0]} failed (HTTP ${response.status})${message ? `: ${message}` : '.'}`);
    }
    const content = await response.text();
    return JSON.parse(content || 'null');
  }

  async createSandbox({ name, type = 'default', ttlSeconds = 3600 }: SandboxOptions) {
    if (!this.env.BOAT_API_KEY) throw new Error('BOAT_API_KEY is required to create a Boat sandbox.');
    const sandboxId = decodeSandboxId(await this.request('/sandboxes', { name, type, ttlSeconds }));
    return { sandboxId };
  }

  private resultUrl(value: unknown) {
    const parsed = httpsUrl.safeParse(value);
    const key = this.env.BOAT_API_KEY;
    if (!parsed.success) return;
    if (key && (parsed.data.includes(key) || parsed.data.includes(encodeURIComponent(key)) ||
        [...new URL(parsed.data).searchParams.values()].some(value => value.includes(key)))) return;
    return parsed.data;
  }

  async inspectSandbox(id: string): Promise<SandboxInspection> {
    const { sandboxId, path } = this.sandbox(id);
    const result = await this.request(path);
    const envelope = record(result);
    const desktopUrl = this.resultUrl(record(envelope?.sandbox)?.desktopUrl ?? envelope?.desktopUrl);
    return { sandboxId, state: decodeSandboxState(result).state, desktopUrl };
  }

  async desktopSession(id: string): Promise<SandboxDesktop> {
    const { sandboxId, path } = this.sandbox(id);
    const signal = AbortSignal.timeout(this.readyTimeoutMs);
    try {
      for (;;) {
        const result = record(await this.request(`${path}/desktop`, { publicAccess: false }, signal));
        const url = this.resultUrl(result?.desktopUrl ?? result?.url);
        if (url) return { sandboxId, url };
        if (result?.provisioning !== true) break;
        await delay(this.pollIntervalMs, undefined, { signal });
      }
    } catch (error) {
      if (!(error instanceof BoatRequestError)) throw error;
    }
    const fallback = await this.inspectSandbox(id);
    if (!fallback.desktopUrl) throw new Error('Boat does not expose a desktop URL for this sandbox.');
    return { sandboxId, url: fallback.desktopUrl };
  }

  async exposePort(id: string, port: number, options: PortOptions = {}): Promise<HostedPort> {
    const { sandboxId, path } = this.sandbox(id);
    const result = record(await this.request(`${path}/host`, { port, ...options }));
    const url = this.resultUrl(result?.url);
    if (!url || options.public && (result?.isProtected === true || new URL(url).searchParams.has('_token'))) {
      throw new Error('Boat did not return the requested hosted URL.');
    }
    return { sandboxId, port, url };
  }

  async ensureReady(agent: Agent): Promise<{ sandboxId: string }> {
    const { sandboxId, path } = this.sandbox(agent.sandboxId);
    const signal = AbortSignal.timeout(this.readyTimeoutMs);
    let resumed = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { state, error } = decodeSandboxState(await this.request(path, undefined, signal));
        if (state === 'ready' || state === 'idle' || state === 'running') return { sandboxId };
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
    const { sandboxId, path } = this.sandbox(agent.sandboxId);
    const raw = await this.request(`${path}/prompt`, {
      provider: agent.harness,
      model: nonEmpty(agent.config.model) ?? nonEmpty(this.env.BOAT_DEFAULT_MODEL),
      reasoningEffort: nonEmpty(agent.config.reasoningEffort) ?? nonEmpty(this.env.BOAT_DEFAULT_REASONING_EFFORT),
      ...(input.conversationId ? { conversationId: input.conversationId } : { new: true }),
      prompt: formatPrompt(input),
    });
    return { sandboxId, ...decodePromptHandle(raw) };
  }

  private async conversationEvents(remoteRun: RemoteRunHandle, namesOnly = false) {
    requireConversation(remoteRun);
    const { path } = this.sandbox(remoteRun.sandboxId);
    const query = new URLSearchParams({ conversation: remoteRun.conversationId, sort: 'asc', limit: '200' });
    if (namesOnly) query.set('tools', 'names');
    const events: BoatEvent[] = [];
    const seen = new Set<string>();
    for (;;) {
      const page = decodeEventPage(await this.request(`${path}/events?${query}`));
      events.push(...page.events.filter(event => !event.conversationId || event.conversationId === remoteRun.conversationId));
      if (!page.nextCursor || seen.has(page.nextCursor)) return events;
      seen.add(page.nextCursor);
      query.set('cursor', page.nextCursor);
    }
  }

  async status(remoteRun: RemoteRunHandle): Promise<HarnessStatus> {
    requireConversation(remoteRun);
    const { path } = this.sandbox(remoteRun.sandboxId);
    if (!remoteRun.promptId) throw new Error('promptId is required for Boat prompt status.');
    let promptRun;
    try {
      promptRun = decodePromptRun(await this.request(`${path}/prompts/${encodeURIComponent(remoteRun.promptId)}`));
    } catch (error) {
      if (error instanceof BoatRequestError && (error.status === 404 || error.status === 410)) {
        return { state: 'failed', error: 'The Boat sandbox or prompt is no longer available.' };
      }
      throw error;
    }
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
      nonEmpty(matches.findLast(event => nonEmpty(event.data?.content))?.data?.content);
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
    const { path } = this.sandbox(sandboxId);
    await this.request(`${path}/${action}?conversation=${encodeURIComponent(conversationId)}`, {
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
      const { path } = this.sandbox(sandboxId);
      const { events } = decodeEventPage(await this.request(`${path}/events?type=prompt&limit=50&sort=desc`));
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
