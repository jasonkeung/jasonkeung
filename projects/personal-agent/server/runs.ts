import { randomUUID } from 'node:crypto';
import { isActive, type RemoteRunHandle, type Run, type Scope } from '../shared/domain.js';
import { FakeHarnessAdapter, type HarnessAdapter, type HarnessStatus } from './boat.js';
import { appendEvent, now, owns, visibleAgent, type State, type Store } from './store.js';

export class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

export interface RunSubmission {
  channelId: string;
  agentId?: string;
  targetId?: string;
  parentRunId?: string;
  idempotencyKey?: string;
  newConversation?: boolean;
  input: string;
}

function boatTurnInFlight(state: Readonly<State>, run: Run) {
  return run.adapter === 'boat' && !run.newConversation && state.runs.some(other =>
    other.id !== run.id && other.adapter === 'boat' && other.channelId === run.channelId && other.targetId === run.targetId &&
    owns(run, other) && (other.status === 'dispatching' || other.status === 'running'),
  );
}

type RunConclusion = Exclude<HarnessStatus, { state: 'running' }> | { state: 'indeterminate'; error: string };

interface RunServiceOptions {
  ownerId?: string;
  dispatchLeaseMs?: number;
  clock?: () => number;
}

function hasLiveDispatchLease(run: Run, nowMs: number) {
  const expiresAt = Date.parse(run.dispatchLeaseExpiresAt ?? '');
  return Boolean(run.dispatchOwner) && Number.isFinite(expiresAt) && expiresAt > nowMs;
}

function needsReconciliation(run: Run, nowMs: number) {
  return (run.status === 'dispatching' || (run.status === 'running' && !run.remoteRun)) &&
    !hasLiveDispatchLease(run, nowMs);
}

function markRunning(state: State, run: Run, remoteRun: RemoteRunHandle) {
  Object.assign(run, { remoteRun, status: 'running', updatedAt: now() });
  delete run.dispatchOwner;
  delete run.dispatchLeaseExpiresAt;
  appendEvent(state, run, 'running');
}

function finish(state: State, run: Run, result: RunConclusion) {
  const timestamp = now();
  const error = result.state === 'failed' || result.state === 'indeterminate' ? result.error : undefined;
  const output = result.state === 'completed' ? result.output : undefined;
  Object.assign(run, {
    status: result.state, updatedAt: timestamp, completedAt: timestamp, output, error,
  });
  delete run.dispatchOwner;
  delete run.dispatchLeaseExpiresAt;
  appendEvent(state, run, result.state, error ? { error } : {});
  if (result.state === 'completed') {
    state.messages.push({
      id: randomUUID(), channelId: run.channelId, runId: run.id, authorType: 'agent',
      authorName: state.targets.find(agent => agent.id === run.targetId)?.name ?? run.harness,
      content: output ?? '', uiBlocks: result.uiBlocks ?? [], createdAt: timestamp,
    });
  }
}

export class RunService {
  private operations = new Map<string, Promise<unknown>>();
  private readonly ownerId: string;
  private readonly dispatchLeaseMs: number;
  private readonly clock: () => number;

  constructor(
    private readonly store: Store,
    private readonly adapters: Record<Run['adapter'], HarnessAdapter>,
    private readonly mode: Run['adapter'] = 'fake',
    { ownerId = randomUUID(), dispatchLeaseMs = 45_000, clock = Date.now }: RunServiceOptions = {},
  ) {
    this.ownerId = ownerId;
    this.dispatchLeaseMs = dispatchLeaseMs;
    this.clock = clock;
  }

  submitRun(scope: Scope, request: RunSubmission) {
    const { agentId, targetId, ...fields } = request;
    const requestedAgentId = agentId ?? targetId;
    return this.store.transact(state => {
      const available = state.targets.filter(agent => agent.enabled && visibleAgent(agent, scope, this.mode));
      const agent = requestedAgentId
        ? available.find(item => item.id === requestedAgentId)
        : available.find(item => item.id === 'main-personal-agent') ?? available[0];
      const existing = request.idempotencyKey && state.runs.find(run => owns(scope, run) && run.idempotencyKey === request.idempotencyKey);
      if (existing) {
        if (existing.channelId !== request.channelId || existing.input !== request.input ||
            existing.targetId !== (requestedAgentId ?? agent?.id ?? 'main-personal-agent') || existing.parentRunId !== request.parentRunId ||
            Boolean(existing.newConversation) !== Boolean(request.newConversation)) {
          throw new HttpError(409, 'Idempotency key already belongs to a different submission.');
        }
        return existing;
      }
      const channel = state.channels.find(item => item.id === request.channelId && owns(scope, item));
      if (!channel) throw new HttpError(404, 'Channel not found.');
      if (!agent) throw new HttpError(422, 'Agent is unavailable.');
      let depth = 0;
      if (request.parentRunId) {
        const parent = this.requireRun(state, scope, request.parentRunId);
        depth = parent.depth + 1;
        if (depth > agent.maxDepth) throw new HttpError(422, 'Agent maximum run depth exceeded.');
      }
      const timestamp = now();
      const run: Run = {
        ...scope, ...fields, id: randomUUID(), targetId: agent.id, harness: agent.harness, adapter: agent.adapter,
        depth, correlationToken: randomUUID(), status: 'queued', createdAt: timestamp, updatedAt: timestamp,
      };
      state.runs.push(run);
      state.messages.push({
        id: randomUUID(), channelId: run.channelId, runId: run.id, authorType: 'user',
        authorName: 'You', content: run.input, uiBlocks: [], createdAt: timestamp,
      });
      appendEvent(state, run, 'queued');
      return run;
    });
  }

  private requireRun(state: Readonly<State>, scope: Scope, id: string) {
    const run = state.runs.find(item => item.id === id && owns(scope, item));
    if (!run) throw new HttpError(404, 'Run not found.');
    return run;
  }

  list(scope: Scope, filters: { channelId?: string; parentRunId?: string; status?: string } = {}) {
    return this.store.read(state => state.runs.filter(run =>
      owns(scope, run) && (!filters.channelId || filters.channelId === run.channelId) &&
      (!filters.parentRunId || filters.parentRunId === run.parentRunId) &&
      (!filters.status || filters.status === run.status)));
  }

  get(scope: Scope, id: string) {
    return this.store.read(state => this.requireRun(state, scope, id));
  }

  events(scope: Scope, id: string, after = 0) {
    return this.store.read(state => ({
      run: this.requireRun(state, scope, id),
      events: state.events.filter(event => event.runId === id && event.seq > after),
    }));
  }

  private async exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    const operation = (this.operations.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.operations.set(id, operation);
    try {
      return await operation;
    } finally {
      if (this.operations.get(id) === operation) this.operations.delete(id);
    }
  }

  steerRun(scope: Scope, id: string, message: string) {
    return this.exclusive(id, async () => {
      const run = await this.get(scope, id);
      if (run.status !== 'running' || !run.remoteRun) throw new HttpError(409, 'Only a running conversation can be steered.');
      await this.adapters[run.adapter].steer(run.remoteRun, message);
      return this.store.transact(state => {
        const current = this.requireRun(state, scope, id);
        if (current.status !== 'running') return current;
        appendEvent(state, current, 'steered', { message });
        current.updatedAt = now();
        return current;
      });
    });
  }

  cancelRun(scope: Scope, id: string) {
    return this.exclusive(id, async () => {
      const run = await this.get(scope, id);
      if (run.status === 'cancelled') return run;
      if (!isActive(run)) throw new HttpError(409, 'Run is already finished.');
      if (run.status === 'dispatching' && !run.remoteRun) throw new HttpError(409, 'Dispatch outcome is unknown.');
      const adapter = this.adapters[run.adapter];
      if (run.remoteRun) await adapter.interrupt(run.remoteRun);
      const result = await this.store.transact(state => {
        const current = this.requireRun(state, scope, id);
        if (current.status === 'dispatching') throw new HttpError(409, 'Dispatch outcome is unknown.');
        if (isActive(current)) finish(state, current, { state: 'cancelled' });
        return current;
      });
      if (adapter instanceof FakeHarnessAdapter && run.remoteRun) adapter.forget(run.remoteRun);
      return result;
    });
  }

  async reconcileInFlightRuns() {
    const candidates = await this.store.read(state =>
      state.runs.filter(run => needsReconciliation(run, this.clock())));
    for (const run of candidates) {
      await this.reconcileRun(run);
    }
    const snapshot = await this.store.read(state => ({
      runs: state.runs.filter(run => run.status === 'running'), events: state.events,
    }));
    for (const run of snapshot.runs) {
      const adapter = this.adapters[run.adapter];
      if (adapter instanceof FakeHarnessAdapter) adapter.restore(run, snapshot.events);
    }
  }

  private async reconcileRun(run: Run) {
    const { agent, sandboxId } = await this.store.read(state => ({
      agent: state.targets.find(agent => agent.id === run.targetId),
      sandboxId: state.events.findLast(event => event.runId === run.id && event.kind === 'dispatching')?.payload.sandboxId,
    }));
    const adapter = this.adapters[run.adapter];
    const remoteRun = run.remoteRun ?? (agent && await adapter.reconcile?.({
      ...agent, harness: run.harness, sandboxId: typeof sandboxId === 'string' ? sandboxId : agent.sandboxId,
    }, run.correlationToken).catch(() => undefined));
    await this.store.transact(state => {
      const current = this.requireRun(state, run, run.id);
      if (current.status !== run.status || current.dispatchOwner !== run.dispatchOwner ||
          !needsReconciliation(current, this.clock())) return;
      const handle = current.remoteRun ?? remoteRun;
      if (handle) {
        markRunning(state, current, handle);
      } else {
        finish(state, current, { state: 'indeterminate', error: 'Remote submission could not be confirmed during reconciliation.' });
      }
    });
  }

  activeRuns() {
    return this.store.read(state => state.runs.filter(isActive));
  }

  processRun(candidate: Run) {
    return this.exclusive(candidate.id, async () => {
      const run = await this.get(candidate, candidate.id);
      if (run.status === 'queued') await this.dispatch(run);
      else if (needsReconciliation(run, this.clock())) await this.reconcileRun(run);
      else if (run.status === 'running') await this.poll(run);
    });
  }

  private async dispatch(run: Run) {
    const { agent, channel, waiting } = await this.store.read(state => ({
      waiting: boatTurnInFlight(state, run),
      agent: state.targets.find(item => item.id === run.targetId && item.enabled && visibleAgent(item, run, this.mode)),
      channel: state.channels.find(item => item.id === run.channelId && owns(run, item)),
    }));
    const adapter = this.adapters[run.adapter];
    const fail = (status: 'failed' | 'indeterminate', error: unknown) => this.store.transact(state => {
      const current = this.requireRun(state, run, run.id);
      if (current.status !== (status === 'failed' ? 'queued' : 'dispatching')) return;
      if (status === 'indeterminate' && current.dispatchOwner !== this.ownerId) return;
      finish(state, current, { state: status, error: error instanceof Error ? error.message : String(error) });
    });
    if (!agent || !channel || agent.adapter !== run.adapter) {
      await fail('failed', 'Channel or agent is unavailable.');
      return;
    }
    if (waiting) return;
    let sandboxId: string;
    try {
      ({ sandboxId } = await adapter.ensureReady(agent));
    } catch (error) {
      await fail('failed', error);
      return;
    }
    const dispatch = await this.store.transact(state => {
      const current = this.requireRun(state, run, run.id);
      if (current.status !== 'queued' || boatTurnInFlight(state, current)) return;
      const currentAgent = state.targets.find(item => item.id === run.targetId && visibleAgent(item, run, this.mode));
      if (!currentAgent?.enabled || currentAgent.adapter !== run.adapter || currentAgent.sandboxId !== agent.sandboxId) return;
      const previous = !current.newConversation && state.runs.filter(candidate =>
        candidate.status === 'completed' && candidate.channelId === run.channelId && candidate.targetId === run.targetId &&
        candidate.adapter === run.adapter && candidate.harness === run.harness && owns(run, candidate) &&
        candidate.remoteRun?.sandboxId === sandboxId && candidate.remoteRun.conversationId,
      ).reduce<Run | undefined>((latest, candidate) =>
        !latest || (candidate.completedAt ?? candidate.updatedAt) >= (latest.completedAt ?? latest.updatedAt) ? candidate : latest, undefined);
      current.status = 'dispatching';
      current.dispatchOwner = this.ownerId;
      current.dispatchLeaseExpiresAt = new Date(this.clock() + this.dispatchLeaseMs).toISOString();
      current.updatedAt = now();
      appendEvent(state, current, 'dispatching', { correlationToken: current.correlationToken, sandboxId });
      return { agent: currentAgent, conversationId: previous ? previous.remoteRun?.conversationId : undefined };
    });
    if (!dispatch) return;
    let remoteRun;
    try {
      remoteRun = await adapter.submit({ ...dispatch.agent, harness: run.harness, sandboxId }, {
        prompt: run.input, correlationToken: run.correlationToken,
        conversationId: dispatch.conversationId,
      });
      if (!remoteRun.sandboxId || !remoteRun.conversationId || !remoteRun.promptId) {
        throw new Error('Harness returned an incomplete remote run handle.');
      }
    } catch (error) {
      await fail('indeterminate', error);
      return;
    }
    try {
      await this.store.transact(state => {
        const current = this.requireRun(state, run, run.id);
        if (current.status !== 'dispatching' || current.dispatchOwner !== this.ownerId) return;
        markRunning(state, current, remoteRun);
      });
    } catch (error) {
      await fail('indeterminate', error);
    }
  }

  private async poll(run: Run) {
    if (!run.remoteRun) return;
    const adapter = this.adapters[run.adapter];
    const result = await adapter.status(run.remoteRun);
    const { events, nextCursor } = await adapter.events(run.remoteRun, run.remoteCursor).catch(error => {
      if (result.state === 'running') throw error;
      return { events: [], nextCursor: run.remoteCursor };
    });
    if (!events.length && result.state === 'running') return;
    await this.store.transact(state => {
      const current = this.requireRun(state, run, run.id);
      if (current.status !== 'running' || current.remoteCursor !== run.remoteCursor) return;
      for (const event of events) appendEvent(state, current, event.kind, event.payload);
      current.remoteCursor = nextCursor;
      current.updatedAt = now();
      switch (result.state) {
        case 'running':
          break;
        case 'cancelled':
        case 'completed':
        case 'failed':
          finish(state, current, result);
          break;
        default: {
          const _exhaustive: never = result;
          throw new Error(`Unexpected harness status: ${_exhaustive}`);
        }
      }
    });
    if (result.state !== 'running' && adapter instanceof FakeHarnessAdapter) adapter.forget(run.remoteRun);
  }
}

