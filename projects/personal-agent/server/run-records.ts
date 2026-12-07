import { randomUUID } from 'node:crypto';
import { isBackgroundRun, type Agent, type Data, type Run, type Scope } from '../shared/domain.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, type StoreWriter } from './store.js';

export async function addEvents(writer: StoreWriter, run: Run, events: { kind: string; payload: Data }[]) {
  if (!events.length) return;
  const previous = await writer.one('events', { runId: run.id }, { order: ['seq'], descending: true });
  const sequence = previous?.seq ?? 0;
  await writer.appendEvents(events.map((event, index) => ({
    ...event, id: randomUUID(), runId: run.id, seq: sequence + index + 1, createdAt: now(),
  })));
}

export function addEvent(writer: StoreWriter, run: Run, kind: string, payload: Data = {}) {
  return addEvents(writer, run, [{ kind, payload }]);
}

export async function saveRun(writer: StoreWriter, run: Run) {
  await writer.save('runs', run);
  if (!isBackgroundRun(run)) {
    writer.emit({ ...scopeOf(run), type: 'run.updated', entityId: run.id, channelId: run.channelId, threadId: run.threadId });
  }
}

export function makeRun(scope: Scope, channelId: string, agent: Agent, input: string): Run {
  if (agent.adapter === 'external') throw new HttpError(422, 'External agents receive mentions in their inbox.');
  const timestamp = now();
  return {
    ...scopeOf(scope), channelId, input, id: randomUUID(), targetId: agent.id, harness: agent.harness, adapter: agent.adapter,
    purpose: 'interactive', depth: 0, correlationToken: randomUUID(), status: 'queued', createdAt: timestamp, updatedAt: timestamp,
  };
}
