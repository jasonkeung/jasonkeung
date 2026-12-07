import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  type Commitment, type CommitmentInput, type CommitmentOccurrence, type CommitmentView, type Run, type Scope,
  type Thread, type WatchOutcome, type commitmentActionSchema, type commitmentFiltersSchema,
} from '../shared/domain.js';
import { allowedChannels, channelMembership, principal, requireHuman } from './access.js';
import { appendMessage, createThread, loadThread, messageFields, requireChannel, requireThread } from './board.js';
import { mainAgentId } from './harness.js';
import { HttpError } from './http-error.js';
import { canInvoke } from './multiplayer.js';
import { notifyReminder } from './notifications.js';
import { addEvent, makeRun, saveRun } from './run-records.js';
import { now, scopeOf, type Store, type StoreReader, type StoreWriter } from './store.js';
import { isExpired } from './subscriptions.js';
import { ensurePersonalChannel } from './workspace.js';

const openStates = ['queued', 'running'] satisfies CommitmentOccurrence['state'][];
const terminal = (commitment: Commitment) => commitment.status === 'done' || commitment.status === 'cancelled';
const ownsCommitment = (scope: Scope, commitment: Commitment) =>
  principal(scope).actorType === 'human' && commitment.ownerId === scope.ownerId;

async function view(reader: StoreReader, commitment: Commitment): Promise<CommitmentView> {
  const thread = await loadThread(reader, commitment, commitment.threadId);
  const channel = await reader.one('channels', { id: thread.channelId });
  return { ...commitment, channelId: thread.channelId, channelName: channel?.name ?? '', threadTitle: thread.title };
}

async function saveCommitment(writer: StoreWriter, commitment: Commitment) {
  await writer.save('commitments', commitment);
  const migrated = await writer.one('subscriptions', { legacyCommitmentId: commitment.id }, { lock: true });
  if (migrated?.status === 'active') await writer.save('subscriptions', {
    ...migrated, status: commitment.status, nextDueAt: commitment.nextDueAt,
    lastOutcome: commitment.lastOutcome, lookupFailures: commitment.lookupFailures, updatedAt: commitment.updatedAt,
  });
}

function nextSlot(due: string, current: string, intervalSeconds: number) {
  const interval = intervalSeconds * 1000;
  const base = Date.parse(due);
  return new Date(base + Math.max(1, Math.floor((Date.parse(current) - base) / interval) + 1) * interval).toISOString();
}

async function postOutcome(writer: StoreWriter, thread: Thread, commitment: Commitment, title: string, detail: string,
  tone: 'neutral' | 'warning' | 'success' = 'neutral') {
  const main = await writer.one('targets', { id: mainAgentId });
  const message = await appendMessage(writer, thread, {
    ...messageFields(), id: thread.rootMessageId && !await writer.one('messages', { id: thread.rootMessageId })
      ? thread.rootMessageId : randomUUID(),
    kind: 'agent_reply', actorType: 'internal_agent', actorId: mainAgentId, authorType: 'agent',
    authorName: main?.name ?? 'Main', ownerUserId: commitment.ownerId, content: detail,
    uiBlocks: [{ type: 'status_card', title, detail, tone }],
  }, false);
  await notifyReminder(writer, thread, message, commitment.ownerId, title, commitment.kind === 'reminder' ? 'reminder' : 'thread_reply');
  return message.id;
}

async function enqueueWatch(writer: StoreWriter, commitment: Commitment, channelId: string, occurrence: CommitmentOccurrence) {
  const agent = await writer.one('targets', { id: commitment.targetId, workspaceId: commitment.workspaceId });
  if (!agent || agent.adapter === 'external') throw new HttpError(422, 'Watch agent is unavailable.');
  const run: Run = {
    ...makeRun(commitment, channelId, agent, commitment.instructions), threadId: commitment.threadId,
    purpose: 'watch', newConversation: true,
  };
  await saveRun(writer, run);
  await addEvent(writer, run, 'queued');
  await writer.save('commitmentOccurrences', { ...occurrence, watchRunId: run.id });
}

export class CommitmentService {
  constructor(private readonly store: Store) {}

  list(scope: Scope, filters: z.infer<typeof commitmentFiltersSchema> = {}) {
    return this.store.query(async reader => {
      if (filters.threadId) await requireThread(reader, scope, filters.threadId);
      const channels = await allowedChannels(reader, scope);
      const threads = await reader.find('threads', { workspaceId: scope.workspaceId, channelId: channels,
        ...(filters.threadId ? { id: filters.threadId } : {}) });
      const items = await reader.find('commitments', { workspaceId: scope.workspaceId, threadId: threads.map(thread => thread.id),
        ...(filters.status ? { status: filters.status } : {}) }, { descending: true });
      const destinations = new Map(threads.map(thread => [thread.id, thread]));
      const names = new Map((await reader.find('channels', { id: channels })).map(channel => [channel.id, channel.name]));
      return items.flatMap((item): CommitmentView[] => {
        const thread = destinations.get(item.threadId);
        if (!thread || (!ownsCommitment(scope, item) && item.audience !== 'shared_safe')) return [];
        return [{ ...item, channelId: thread.channelId, channelName: names.get(thread.channelId) ?? '', threadTitle: thread.title }];
      });
    });
  }

  get(scope: Scope, id: string) {
    return this.store.query(async reader => {
      const commitment = await reader.one('commitments', { id, workspaceId: scope.workspaceId });
      if (!commitment || (!ownsCommitment(scope, commitment) && commitment.audience !== 'shared_safe')) {
        throw new HttpError(404, 'Commitment not found.');
      }
      await requireThread(reader, scope, commitment.threadId);
      return view(reader, commitment);
    });
  }

  create(scope: Scope, input: CommitmentInput) {
    const actor = requireHuman(scope);
    return this.store.atomic(async writer => {
      const owner = scopeOf(scope);
      await writer.lockKey(['commitment', owner.workspaceId, owner.ownerId, input.requestKey]);
      const existing = await writer.one('commitments', { ...owner, requestKey: input.requestKey });
      if (existing) {
        const expectedTarget = input.targetId ?? mainAgentId;
        const expectedInterval = input.kind === 'watch' ? input.intervalSeconds : undefined;
        const existingInterval = existing.kind === 'watch' ? existing.intervalSeconds : undefined;
        const sameFields = existing.kind === input.kind && existing.audience === input.audience &&
          existing.title === input.title && existing.instructions === input.instructions &&
          existing.targetId === expectedTarget && existingInterval === expectedInterval &&
          (!input.threadId || existing.threadId === input.threadId);
        if (!sameFields) throw new HttpError(409, 'Request key already belongs to a different commitment.');
        await requireThread(writer, scope, existing.threadId);
        return view(writer, existing);
      }
      let thread: Thread;
      if (input.threadId) thread = await requireThread(writer, scope, input.threadId);
      else {
        if (input.audience !== 'owner_only') throw new HttpError(400, 'Choose a destination thread.');
        const personal = await ensurePersonalChannel(writer, scope);
        const created = await createThread(writer, scope, personal.id, actor.actorId);
        thread = await writer.save('threads', { ...created, title: input.title, rootMessageId: undefined });
        writer.emit({ ...owner, type: 'thread.updated', entityId: thread.id, channelId: personal.id, threadId: thread.id });
      }
      const channel = await requireChannel(writer, scope, thread.channelId, 'keyShare');
      if (input.audience === 'owner_only' && (!channel.personalOnly || channel.ownerId !== scope.ownerId)) {
        throw new HttpError(403, 'Owner-only commitments belong in your Personal channel.');
      }
      const targetId = input.targetId ?? mainAgentId;
      const agent = await writer.one('targets', { workspaceId: scope.workspaceId, id: targetId });
      if (!agent || agent.adapter === 'external' || (input.kind === 'watch' &&
          (!agent.enabled || !await canInvoke(writer, scope, channel.id, agent)))) throw new HttpError(422, 'Agent is unavailable.');
      const timestamp = now();
      const commitment: Commitment = {
        ...input, ...owner, id: randomUUID(), threadId: thread.id, targetId, status: 'active',
        nextDueAt: new Date(input.nextDueAt).toISOString(), lookupFailures: 0, createdAt: timestamp, updatedAt: timestamp,
      };
      await saveCommitment(writer, commitment);
      return view(writer, commitment);
    });
  }

  act(scope: Scope, id: string, { action, requestKey }: z.infer<typeof commitmentActionSchema>) {
    requireHuman(scope);
    return this.store.atomic(async writer => {
      const commitment = await writer.one('commitments', { ...scopeOf(scope), id }, { lock: true });
      if (!commitment) throw new HttpError(404, 'Commitment not found.');
      const thread = await requireThread(writer, scope, commitment.threadId);
      if (terminal(commitment)) return view(writer, commitment);
      const timestamp = now();
      const open = await writer.one('commitmentOccurrences', { commitmentId: id, state: openStates });
      if (action === 'check_now') {
        if (commitment.kind !== 'watch' || commitment.status !== 'active') throw new HttpError(409, 'Only active watches can be checked now.');
        const key = requestKey ?? `manual:${commitment.nextDueAt}`;
        if (!await writer.one('commitmentOccurrences', { commitmentId: id, requestKey: key })) {
          if (open) throw new HttpError(409, 'This watch already has a check in progress.');
          const occupied = await writer.one('commitmentOccurrences', { commitmentId: id, scheduledFor: timestamp });
          if (!occupied) {
            await enqueueWatch(writer, commitment, thread.channelId, {
              id: randomUUID(), commitmentId: id, scheduledFor: timestamp, requestKey: key, state: 'queued', createdAt: timestamp,
            });
          }
        }
        return view(writer, commitment);
      }
      const status = action === 'cancel' ? 'cancelled' : action === 'complete' ? 'done' :
        action === 'pause' ? 'paused' : 'active';
      if (status === commitment.status) return view(writer, commitment);
      if (open && status !== 'active') {
        await writer.save('commitmentOccurrences', { ...open, state: 'suppressed', settledAt: timestamp });
      }
      const next = {
        ...commitment, status, updatedAt: timestamp,
        nextDueAt: status === 'active' ? commitment.nextDueAt ?? timestamp : status === 'paused' ? commitment.nextDueAt : undefined,
        lookupFailures: action === 'resume' ? 0 : commitment.lookupFailures,
      } satisfies Commitment;
      await saveCommitment(writer, next);
      return view(writer, next);
    });
  }

  processDue(current = now()) {
    return this.store.atomic(async writer => {
      const due = await writer.lockDueCommitments({ now: current, limit: 20 });
      for (const commitment of due.sort((a, b) => a.threadId.localeCompare(b.threadId))) {
        if (await writer.one('commitmentOccurrences', { commitmentId: commitment.id, state: openStates })) continue;
        const scheduledFor = commitment.nextDueAt;
        if (!scheduledFor) continue;
        const thread = await loadThread(writer, commitment, commitment.threadId, commitment.kind === 'reminder');
        const ownerMember = await channelMembership(writer, commitment, thread.channelId, 'keyShare');
        const agent = commitment.kind === 'watch'
          ? await writer.one('targets', { id: commitment.targetId, workspaceId: commitment.workspaceId })
          : undefined;
        if (!ownerMember || (commitment.kind === 'watch' &&
            (!agent || agent.adapter === 'external' || !agent.enabled || !await canInvoke(writer, commitment, thread.channelId, agent)))) {
          await saveCommitment(writer, { ...commitment, status: 'cancelled', nextDueAt: undefined, updatedAt: current });
          continue;
        }
        const prior = await writer.one('commitmentOccurrences', { commitmentId: commitment.id, scheduledFor });
        const occurrence: CommitmentOccurrence = {
          id: randomUUID(), commitmentId: commitment.id, scheduledFor, state: 'queued', createdAt: current,
        };
        if (commitment.kind === 'watch') {
          if (!prior) await enqueueWatch(writer, commitment, thread.channelId, occurrence);
          await saveCommitment(writer, { ...commitment, nextDueAt: nextSlot(scheduledFor, current, commitment.intervalSeconds),
            updatedAt: current });
        } else {
          if (!prior) {
            const messageId = await postOutcome(writer, thread, commitment, commitment.title, commitment.instructions);
            await writer.save('commitmentOccurrences', { ...occurrence, state: 'settled', messageId, settledAt: current });
          }
          await saveCommitment(writer, { ...commitment, status: 'done', nextDueAt: undefined, updatedAt: current });
        }
      }
    });
  }

  static async settleWatchRun(writer: StoreWriter, run: Run, outcome: WatchOutcome) {
    const snapshot = await writer.one('commitmentOccurrences', { watchRunId: run.id, state: openStates });
    if (!snapshot) return;
    const commitment = await writer.one('commitments', { id: snapshot.commitmentId }, { lock: true });
    const migrated = commitment ? await writer.one('subscriptions', { legacyCommitmentId: commitment.id }, { lock: true }) : undefined;
    const occurrence = await writer.one('commitmentOccurrences', { id: snapshot.id, watchRunId: run.id, state: openStates }, { lock: true });
    if (!commitment || !occurrence) return;
    const timestamp = now();
    if (commitment.status !== 'active' || (migrated && (migrated.status !== 'active' || isExpired(migrated, timestamp)))) {
      await writer.save('commitmentOccurrences', { ...occurrence, state: 'suppressed', settledAt: timestamp });
      return;
    }
    const thread = await loadThread(writer, run, commitment.threadId);
    if (!await channelMembership(writer, commitment, thread.channelId, 'keyShare')) {
      await writer.save('commitmentOccurrences', { ...occurrence, state: 'suppressed', settledAt: timestamp });
      await saveCommitment(writer, { ...commitment, status: 'cancelled', nextDueAt: undefined, updatedAt: timestamp });
      return;
    }
    const next: Commitment = {
      ...commitment, lastCheckedAt: timestamp, lastOutcome: outcome, updatedAt: timestamp,
      lookupFailures: outcome.kind === 'could_not_verify' && outcome.failure.kind === 'lookup_failed' ? commitment.lookupFailures + 1 : 0,
    };
    let messageId: string | undefined;
    if (outcome.kind === 'alert' || outcome.kind === 'done') {
      if (outcome.kind === 'done') next.status = 'done';
      messageId = await postOutcome(writer, thread, commitment, commitment.title, outcome.summary, 'success');
    } else if (outcome.kind === 'needs_input') {
      next.status = 'waiting_on_human';
      messageId = await postOutcome(writer, thread, commitment, commitment.title, outcome.question, 'warning');
    } else if (outcome.kind === 'could_not_verify' &&
        (outcome.failure.kind === 'uncertain_side_effect' || next.lookupFailures >= 3)) {
      next.status = 'waiting_on_human';
      const detail = outcome.failure.kind === 'uncertain_side_effect'
        ? `${outcome.failure.detail} Please verify what happened before retrying.` : outcome.failure.detail;
      messageId = await postOutcome(writer, thread, commitment, "Couldn't verify", `Couldn't verify ${commitment.title}. ${detail}`, 'warning');
    }
    if (next.status !== 'active') delete next.nextDueAt;
    await writer.save('commitmentOccurrences', { ...occurrence, state: 'settled', outcome, messageId, settledAt: timestamp });
    await saveCommitment(writer, next);
    if (migrated) {
      await writer.save('subscriptions', {
        ...migrated, status: next.status, nextDueAt: next.status === 'active' ? migrated.nextDueAt : undefined,
        lookupFailures: next.lookupFailures, lastMatchedAt: timestamp, lastOutcome: outcome, updatedAt: timestamp,
      });
    }
  }

  static forPrompt(reader: StoreReader, scope: Scope, threadId: string, audience: Commitment['audience']) {
    return reader.find('commitments', {
      ...scopeOf(scope), threadId, status: 'active', ...(audience === 'shared_safe' ? { audience } : {}),
    }, { descending: true, limit: 10 });
  }
}
