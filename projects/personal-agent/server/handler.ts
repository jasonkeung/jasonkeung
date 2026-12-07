import { randomUUID } from 'node:crypto';
import { openMatchStates, type EventMatch, type MatchOutcome, type ProactiveEvent, type Run, type RunGrant,
  type Subscription, type SubscriptionOutcome, type UiBlock } from '../shared/domain.js';
import { appendMessage, loadThread, messageFields } from './board.js';
import { emitAgentEvent, emitScheduleTick, matchesTopic } from './events.js';
import { mainAgentId } from './harness.js';
import { canInvoke } from './multiplayer.js';
import { notifyReminder } from './notifications.js';
import { makeRun, saveRun } from './run-records.js';
import { now, proactiveLock, timestampKey, type Store, type StoreReader, type StoreWriter } from './store.js';
import { isExpired, subscriptionAccess, subscriptionDestination, suppressMatches } from './subscriptions.js';
import { hasPrivateFence, validWidgetData } from './widgets.js';

const limit = 32;
const reachedLimit = (sub: Subscription) => sub.maxTriggers !== undefined && sub.triggerCount >= sub.maxTriggers;

async function branchSubscriptions(reader: StoreReader, event: ProactiveEvent) {
  const visited = new Set<string>();
  let cursor = event;
  while (cursor.causationEventId) {
    const parent = await reader.one('proactiveEvents', { id: cursor.causationEventId });
    if (!parent || parent.chainDepth >= cursor.chainDepth) break;
    if (cursor.sourceRunId) {
      const match = await reader.one('eventMatches', { runId: cursor.sourceRunId });
      if (match) visited.add(match.subscriptionId);
    }
    cursor = parent;
  }
  return visited;
}

async function matchContext(reader: StoreReader, match: EventMatch, time: string, eventId = match.eventId) {
  const subscription = await reader.one('subscriptions', { id: match.subscriptionId });
  const event = await reader.one('proactiveEvents', { id: eventId });
  if (!subscription || !event || isExpired(subscription, time)) return;
  const destination = await subscriptionAccess(reader, subscription, event, true);
  if (!destination) return;
  return { subscription, event, ...destination };
}

const suppress = (writer: StoreWriter, match: EventMatch, time: string) =>
  writer.save('eventMatches', { ...match, state: 'suppressed', settledAt: time, selfCancelled: false });
const pending = (writer: StoreWriter, match: EventMatch, outcome: MatchOutcome, time: string) =>
  writer.save('eventMatches', { ...match, state: 'delivery_pending', outcome, availableAt: time });
const settled = (writer: StoreWriter, match: EventMatch, time: string, messageId?: string) =>
  writer.save('eventMatches', { ...match, messageId, state: 'settled', settledAt: time });

function completeIfFinished(writer: StoreWriter, subscription: Subscription, time: string) {
  return subscription.status === 'active' && (reachedLimit(subscription) || subscription.scheduleKind === 'once')
    ? writer.save('subscriptions', { ...subscription, status: 'done', nextDueAt: undefined, updatedAt: time })
    : Promise.resolve(subscription);
}

async function enqueueCoalescedFollowUp(writer: StoreWriter, subscription: Subscription, match: EventMatch,
  dispatchedEventId: string, time: string) {
  const latestId = match.latestEventId;
  if (!latestId || latestId === dispatchedEventId || subscription.status !== 'active' ||
      isExpired(subscription, time) || reachedLimit(subscription)) return;
  const event = await writer.one('proactiveEvents', { id: latestId });
  if (!event) return;
  const visited = await branchSubscriptions(writer, event);
  if (visited.has(subscription.id) || !matchesTopic(subscription.topicPattern, event.topic) ||
      !await subscriptionAccess(writer, subscription, event, true) ||
      await writer.one('eventMatches', { subscriptionId: subscription.id, eventId: event.id })) return;
  await writer.save('subscriptions', {
    ...subscription, triggerCount: subscription.triggerCount + 1, lastMatchedAt: time, updatedAt: time,
  });
  await writer.save('eventMatches', {
    id: randomUUID(), subscriptionId: subscription.id, eventId: event.id,
    state: 'queued', coalescedCount: 0, createdAt: time, availableAt: time,
  });
}

export class EventHandler {
  constructor(private readonly store: Store, private readonly env: NodeJS.ProcessEnv = process.env) {}

  private atomic(work: (writer: StoreWriter) => Promise<void>) {
    return this.store.atomic(async writer => {
      await proactiveLock(writer);
      await work(writer);
    });
  }

  async tick(time = now()) {
    await this.expireSubscriptions(time);
    await this.emitDueScheduleTicks(time);
    await this.matchPendingEvents(time);
    await this.dispatchReadyMatches(time);
    await this.deliverPendingMatches(time);
  }

  expireSubscriptions(time: string) {
    return this.atomic(async writer => {
      for (const subscription of await writer.lockExpiringSubscriptions({ now: time, limit })) {
        await suppressMatches(writer, subscription, time);
        await writer.save('subscriptions', { ...subscription, status: 'expired', nextDueAt: undefined, updatedAt: time });
      }
    });
  }

  emitDueScheduleTicks(time: string) {
    return this.atomic(async writer => {
      for (const subscription of await writer.lockDueSubscriptions({ now: time, limit })) {
        const { nextDueAt, intervalSeconds } = subscription;
        if (!nextDueAt || isExpired(subscription, time) || reachedLimit(subscription)) continue;
        if (!await subscriptionDestination(writer, subscription, true)) {
          await suppressMatches(writer, subscription, time);
          await writer.save('subscriptions', { ...subscription, status: 'cancelled', nextDueAt: undefined, updatedAt: time });
          continue;
        }
        const slot = new Date(nextDueAt).toISOString();
        await emitScheduleTick(writer, subscription, slot);
        const step = intervalSeconds ? intervalSeconds * 1000 : 0;
        const due = Date.parse(slot);
        const next = step ? new Date(due + (Math.floor((Date.parse(time) - due) / step) + 1) * step).toISOString() : undefined;
        await writer.save('subscriptions', { ...subscription, nextDueAt: next, updatedAt: time });
      }
    });
  }

  matchPendingEvents(time: string) {
    return this.atomic(async writer => {
      for (const event of await writer.lockPendingProactiveEvents({ now: time, limit })) {
        const candidates = await writer.find('subscriptions', {
          workspaceId: event.workspaceId, status: 'active', ...(event.ownerId ? { ownerId: event.ownerId } : {}),
        }, { order: ['id'], lock: true, topicNamespace: event.topic.split(':')[0] });
        const visited = await branchSubscriptions(writer, event);
        for (const subscription of candidates) {
          if (visited.has(subscription.id) || isExpired(subscription, time) ||
              timestampKey(subscription.createdAt) > timestampKey(event.createdAt) ||
              !matchesTopic(subscription.topicPattern, event.topic) ||
              !await subscriptionAccess(writer, subscription, event, true)) continue;
          if (subscription.action.kind === 'wake_main' && event.provenance.origin === 'human_board' &&
              Array.isArray(event.payload.resolvedMentionTargetIds) &&
              event.payload.resolvedMentionTargetIds.includes(mainAgentId)) continue;
          const open = await writer.one('eventMatches', { subscriptionId: subscription.id, state: openMatchStates });
          if (open) {
            await writer.save('eventMatches', { ...open, latestEventId: event.id, coalescedCount: open.coalescedCount + 1 });
          } else if (!reachedLimit(subscription)) {
            await writer.save('subscriptions', { ...subscription, triggerCount: subscription.triggerCount + 1,
              lastMatchedAt: time, updatedAt: time });
            await writer.save('eventMatches', { id: randomUUID(), subscriptionId: subscription.id, eventId: event.id,
              state: 'queued', coalescedCount: 0, createdAt: time, availableAt: time });
          }
        }
        await writer.markProactiveEventMatched(event.id, time);
      }
    });
  }

  dispatchReadyMatches(time: string) {
    return this.atomic(async writer => {
      for (const match of await writer.lockReadyEventMatches({ now: time, limit, state: 'queued' })) {
        const context = await matchContext(writer, match, time);
        if (!context || context.subscription.status !== 'active') {
          await suppress(writer, match, time);
          continue;
        }
        const { subscription, event, thread } = context;
        const action = subscription.action;
        if (action.kind === 'direct') {
          await pending(writer, match, action, time);
          continue;
        }
        const agent = await writer.one('targets', { id: mainAgentId, workspaceId: subscription.workspaceId, enabled: true });
        if (!agent || agent.adapter === 'external' || !await canInvoke(writer, subscription, thread.channelId, agent)) {
          await suppress(writer, match, time);
          continue;
        }
        const worker = action.kind === 'run_worker';
        const grant: RunGrant = {
          kind: 'subscription', subscriptionId: subscription.id, groupId: subscription.groupId, audience: subscription.audience,
          emitTopics: subscription.emitTopics, ...(worker && agent.adapter === 'boat'
            ? { sandboxId: this.env.BOAT_WORKER_SANDBOX_ID || agent.sandboxId, model: this.env.BOAT_WORKER_MODEL } : {}),
        };
        const latest = match.latestEventId && await writer.one('proactiveEvents', { id: match.latestEventId });
        const cause = latest && await subscriptionAccess(writer, subscription, latest, true) ? latest : event;
        const run: Run = {
          ...makeRun(subscription, thread.channelId, agent, JSON.stringify({
            instructions: action.instructions, ...(worker ? { recipe: action.recipe } : {}),
            event: { topic: cause.topic, payload: cause.payload, coalescedCount: match.coalescedCount },
          })),
          threadId: thread.id, purpose: worker ? 'subscription_worker' : 'wake_main',
          harness: worker && agent.adapter === 'boat' ? this.env.BOAT_WORKER_HARNESS || 'pi' : agent.harness,
          newConversation: true, causationEventId: cause.id, chainDepth: cause.chainDepth, runGrant: grant,
        };
        await saveRun(writer, run);
        await writer.save('eventMatches', { ...match, runId: run.id, state: 'running' });
      }
    });
  }

  deliverPendingMatches(time: string) {
    return this.atomic(async writer => {
      for (const match of await writer.lockReadyEventMatches({ now: time, limit, state: 'delivery_pending' })) {
        const run = match.runId ? await writer.one('runs', { id: match.runId }) : undefined;
        const context = await matchContext(writer, match, time, run?.causationEventId);
        if (!context || !match.outcome || hasPrivateFence(JSON.stringify(match.outcome)) || !canDeliver(context.subscription, match)) {
          await suppress(writer, match, time);
          continue;
        }
        const { subscription, channel } = context;
        const thread = await loadThread(writer, subscription, context.thread.id, true);
        if (!channel.personalOnly) {
          const cutoff = new Date(Date.parse(time) - 60_000).toISOString();
          const recent = await writer.find('messages', { channelId: channel.id, actorId: mainAgentId }, { after: { id: '', createdAt: cutoff } });
          const deliveries = recent.length ? await writer.find('eventMatches', {
            messageId: recent.map(message => message.id), state: 'settled',
          }, { order: ['settledAt', 'id'], descending: true, limit: 3 }) : [];
          const oldest = deliveries[2]?.settledAt;
          if (oldest && Date.parse(oldest) > Date.parse(cutoff)) {
            await writer.save('eventMatches', { ...match, availableAt: new Date(Date.parse(oldest) + 60_000).toISOString() });
            continue;
          }
        }
        const outcome = match.outcome;
        const uiBlocks: UiBlock[] = [];
        if (outcome.kind === 'direct') uiBlocks.push({ type: 'status_card', title: outcome.title, detail: outcome.message });
        const linked = subscription.groupId ? await writer.find('subscriptions', {
          workspaceId: subscription.workspaceId, ownerId: subscription.ownerId, groupId: subscription.groupId, status: 'active',
        }) : [];
        if (subscription.status === 'active' && ((!reachedLimit(subscription) && subscription.scheduleKind !== 'once') ||
            linked.some(other => other.id !== subscription.id))) uiBlocks.push({ type: 'stop_watching', label: 'Stop watching' });
        const agent = await writer.one('targets', { id: mainAgentId });
        const message = await appendMessage(writer, thread, {
          ...messageFields(), id: thread.rootMessageId && !await writer.one('messages', { id: thread.rootMessageId })
            ? thread.rootMessageId : randomUUID(),
          runId: match.runId, kind: 'agent_reply', actorType: 'internal_agent', actorId: mainAgentId,
          ownerUserId: subscription.ownerId, authorType: 'agent', authorName: agent?.name ?? 'Main',
          content: outcome.message, uiBlocks,
        }, false);
        await notifyReminder(writer, thread, message, subscription.ownerId,
          outcome.kind === 'direct' ? outcome.title : outcome.kind === 'verification' ? "Couldn't verify" : agent?.name ?? 'Main',
          outcome.kind === 'direct' ? 'reminder' : 'thread_reply');
        await settled(writer, match, time, message.id);
        const completed = await completeIfFinished(writer, subscription, time);
        await enqueueCoalescedFollowUp(writer, completed, match, run?.causationEventId ?? match.eventId, time);
      }
    });
  }
}

function canDeliver(subscription: Subscription, match: EventMatch) {
  return subscription.status === 'active' ||
    (subscription.status === 'waiting_on_human' && match.outcome?.kind === 'verification') ||
    (subscription.status === 'cancelled' && match.selfCancelled && match.outcome?.kind === 'wake');
}

export async function activeProactiveRun(writer: StoreWriter, run: Run, time = now()) {
  const match = await writer.one('eventMatches', { runId: run.id, state: 'running' });
  if (!match) return;
  const context = await matchContext(writer, match, time, run.causationEventId);
  if (context && (context.subscription.status === 'active' ||
      (run.purpose === 'wake_main' && context.subscription.status === 'cancelled' && match.selfCancelled))) return { match, ...context };
  await suppress(writer, match, time);
}

export async function settleWakeRun(writer: StoreWriter, run: Run,
  result: { state: 'completed'; output?: string } | { state: 'cancelled' } | { state: 'failed'; error: string } | { state: 'indeterminate'; error: string }) {
  const time = now();
  const context = await activeProactiveRun(writer, run, time);
  if (!context) return;
  const { match, subscription } = context;
  if (result.state === 'cancelled') {
    await suppress(writer, match, time);
    return;
  }
  if (result.state === 'indeterminate' || result.state === 'failed') {
    const uncertain = result.state === 'indeterminate';
    const lookupFailures = uncertain ? 0 : subscription.lookupFailures + 1;
    const escalate = uncertain || subscription.scheduleKind === 'once' || lookupFailures >= 3;
    const message = uncertain
      ? "Couldn't verify whether the action went through. Please check what happened before trying again."
      : "Couldn't verify the check result. Can you confirm what you'd like me to do next?";
    const updated = await writer.save('subscriptions', {
      ...subscription, lookupFailures, updatedAt: time,
      lastOutcome: { kind: 'could_not_verify', failure: { kind: uncertain ? 'uncertain_side_effect' : 'lookup_failed', detail: result.error } },
      status: escalate ? 'waiting_on_human' : subscription.status,
      nextDueAt: escalate ? undefined : subscription.nextDueAt,
    });
    if (escalate) await pending(writer, match, { kind: 'verification', message }, time);
    else {
      await settled(writer, match, time);
      await enqueueCoalescedFollowUp(writer, updated, match, run.causationEventId ?? match.eventId, time);
    }
    return;
  }
  if (result.output?.trim()) await pending(writer, match, { kind: 'wake', message: result.output }, time);
  else {
    await settled(writer, match, time);
    const completed = await completeIfFinished(writer, subscription, time);
    await enqueueCoalescedFollowUp(writer, completed, match, run.causationEventId ?? match.eventId, time);
  }
}

export async function settleSubscriptionWorkerRun(writer: StoreWriter, run: Run, parsed: SubscriptionOutcome) {
  const time = now();
  const context = await activeProactiveRun(writer, run, time);
  if (!context) return;
  const { match, subscription, event } = context;
  let outcome = parsed;
  if (outcome.kind === 'result') {
    const { emit } = outcome;
    if ((run.chainDepth ?? 0) >= 3 || !run.runGrant?.emitTopics.some(pattern => matchesTopic(pattern, emit.topic)) ||
        !validWidgetData(emit.payload)) {
      outcome = { kind: 'could_not_verify', failure: { kind: 'lookup_failed', detail: 'The result used an invalid event topic, depth, or payload.' } };
    } else {
      await emitAgentEvent(writer, {
        ...emit, workspaceId: run.workspaceId, ownerId: run.ownerId, runId: run.id,
        sourceKey: `worker/${run.id}`, causationEventId: event.id, chainDepth: event.chainDepth + 1,
        provenance: { origin: 'worker', audience: run.runGrant.audience },
      });
    }
  }
  const lookupFailures = outcome.kind === 'could_not_verify' && outcome.failure.kind === 'lookup_failed'
    ? subscription.lookupFailures + 1 : 0;
  let message: string | undefined;
  if (outcome.kind === 'needs_input') message = hasPrivateFence(outcome.question)
    ? 'Could you confirm the details before I check again?' : outcome.question;
  if (outcome.kind === 'could_not_verify' && (outcome.failure.kind === 'uncertain_side_effect' || lookupFailures >= 3)) {
    message = outcome.failure.kind === 'uncertain_side_effect'
      ? "Couldn't verify whether the action went through. Please check what happened before trying again."
      : "Couldn't verify the result after three checks. Can you confirm that the source is available?";
  }
  const updated = await writer.save('subscriptions', {
    ...subscription, lookupFailures, updatedAt: time, lastOutcome: { kind: outcome.kind },
    status: message ? 'waiting_on_human' : subscription.status, nextDueAt: message ? undefined : subscription.nextDueAt,
  });
  if (message) await pending(writer, match, { kind: 'verification', message }, time);
  else {
    await settled(writer, match, time);
    const completed = await completeIfFinished(writer, updated, time);
    await enqueueCoalescedFollowUp(writer, completed, match, run.causationEventId ?? match.eventId, time);
  }
}
