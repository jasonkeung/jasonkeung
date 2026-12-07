import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { isActive, workerRecipeSchema, type Run, type Scope, type WorkerOutcome, type WorkerTask, type workerInputSchema } from '../shared/domain.js';
import { principal } from './access.js';
import { loadThread, requireThread } from './board.js';
import { mainAgentId } from './harness.js';
import { HttpError } from './http-error.js';
import { addEvent, makeRun, saveRun } from './run-records.js';
import { now, scopeOf, type Store, type StoreWriter } from './store.js';

export class WorkerTaskService {
  constructor(private readonly store: Store) {}

  delegate(scope: Scope, input: z.infer<typeof workerInputSchema>) {
    return this.store.atomic(async writer => {
      const parent = await writer.one('runs', { workspaceId: scope.workspaceId, id: input.parentRunId });
      if (!parent?.threadId) throw new HttpError(404, 'Parent thread run not found.');
      await requireThread(writer, scope, parent.threadId, true);
      const current = await writer.one('runs', { id: parent.id }, { lock: true });
      if (!current) throw new HttpError(404, 'Parent run not found.');
      const actor = principal(scope);
      if (actor.actorType !== 'human' || actor.role !== 'owner') {
        throw new HttpError(403, 'Only the workspace owner can delegate internal workers.');
      }
      return WorkerTaskService.enqueue(writer, current, input);
    });
  }

  getTask(scope: Scope, id: string) {
    return this.store.query(async reader => {
      const task = await reader.one('workerTasks', { ...scopeOf(scope), id });
      if (!task) throw new HttpError(404, 'Worker task not found.');
      const actor = principal(scope);
      if (actor.actorType !== 'human' || actor.role !== 'owner') {
        throw new HttpError(404, 'Worker task not found.');
      }
      const parent = await reader.one('runs', { id: task.parentRunId });
      if (!parent) {
        throw new HttpError(404, 'Worker task not found.');
      }
      await requireThread(reader, scope, task.threadId);
      return task;
    });
  }

  static async enqueue(writer: StoreWriter, parent: Run, { brief, recipe, requestKey = 'default' }: z.infer<typeof workerInputSchema>) {
    if (!parent.threadId || parent.targetId !== mainAgentId || (parent.purpose ?? 'interactive') !== 'interactive') {
      throw new HttpError(422, 'Only an interactive Main Agent thread run can delegate.');
    }
    if (!workerRecipeSchema.safeParse(recipe).success) throw new HttpError(400, 'Unknown worker recipe.');
    const existing = await writer.one('workerTasks', { parentRunId: parent.id, requestKey });
    if (existing) {
      if (existing.brief !== brief || existing.recipe !== recipe) throw new HttpError(409, 'Request key already belongs to a different worker task.');
      return existing;
    }
    if (!isActive(parent)) throw new HttpError(409, 'The parent run has finished.');
    const agent = await writer.one('targets', { workspaceId: parent.workspaceId, id: parent.targetId });
    if (!agent?.enabled || parent.depth + 1 > agent.maxDepth) throw new HttpError(422, 'Agent maximum run depth exceeded or agent unavailable.');
    const worker: Run = {
      ...makeRun(parent, parent.channelId, { ...agent, adapter: parent.adapter, harness: parent.harness }, brief),
      threadId: parent.threadId, parentRunId: parent.id, depth: parent.depth + 1,
      purpose: 'worker', newConversation: true,
    };
    await saveRun(writer, worker);
    await addEvent(writer, worker, 'queued');
    return writer.save('workerTasks', {
      ...scopeOf(parent), id: randomUUID(), threadId: parent.threadId, parentRunId: parent.id, workerRunId: worker.id,
      requestKey, recipe, brief, createdAt: now(),
    });
  }

  static async settleWorkerRun(writer: StoreWriter, run: Run, outcome: WorkerOutcome) {
    const task = await writer.one('workerTasks', { workerRunId: run.id }, { lock: true });
    if (!task || task.returnedAt) return;
    const parent = await writer.one('runs', { id: task.parentRunId });
    if (!parent) return;
    const timestamp = now();
    if (parent.status === 'cancelled') {
      await writer.save('workerTasks', { ...task, outcome, returnedAt: timestamp });
      return;
    }
    const thread = await loadThread(writer, run, task.threadId);
    const wake: Run = {
      ...scopeOf(parent), id: randomUUID(), channelId: thread.channelId, threadId: thread.id,
      parentRunId: parent.id, purpose: 'worker_return', depth: parent.depth, targetId: parent.targetId,
      adapter: parent.adapter, harness: parent.harness, correlationToken: randomUUID(),
      status: 'queued', input: 'An internal worker returned.', createdAt: timestamp, updatedAt: timestamp,
    };
    await saveRun(writer, wake);
    await addEvent(writer, wake, 'queued');
    await writer.save('workerTasks', { ...task, outcome, wakeRunId: wake.id, returnedAt: timestamp });
  }

  static forRun(reader: Pick<StoreWriter, 'one'>, run: Run): Promise<WorkerTask | undefined> {
    return run.purpose === 'worker_return' ? reader.one('workerTasks', { wakeRunId: run.id }) :
      reader.one('workerTasks', { workerRunId: run.id });
  }
}
