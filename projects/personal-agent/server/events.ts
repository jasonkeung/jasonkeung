import { randomUUID } from 'node:crypto';
import type { Data, EventProvenance, Message, ProactiveEvent, Subscription, Thread } from '../shared/domain.js';
import { HttpError } from './http-error.js';
import { validWidgetData } from './widgets.js';
import { now, type StoreWriter } from './store.js';

export const encodeTopicSegment = (segment: string) => segment.replace(/[%:*]/g, character =>
  character === '%' ? '%25' : character === ':' ? '%3A' : '%2A');
export const decodeTopicSegment = (segment: string) => segment.replace(/%25|%3A|%2A/g, code =>
  code === '%25' ? '%' : code === '%3A' ? ':' : '*');

export function validTopic(topic: string, pattern = false) {
  const segments = topic.split(':');
  return topic.length <= 512 && segments.length >= 2 && /^[a-z][a-z0-9_]*$/.test(segments[0]) &&
    segments.every(segment => segment && (pattern && segment === '*' ||
      (!/\s/.test(segment) && Array.from(segment).every(character => character.charCodeAt(0) > 32) && encodeTopicSegment(decodeTopicSegment(segment)) === segment)));
}

export function matchesTopic(pattern: string, topic: string) {
  if (!validTopic(pattern, true) || !validTopic(topic)) return false;
  const parts = pattern.split(':');
  const actual = topic.split(':');
  return actual.length === parts.length && parts.every((segment, i) => segment === '*' || segment === actual[i]);
}

async function emit(writer: StoreWriter, fields: Omit<ProactiveEvent, 'id' | 'createdAt' | 'matchedAt'>) {
  await writer.lockKey(['proactive-event', fields.workspaceId, fields.sourceKey]);
  const existing = await writer.one('proactiveEvents', { workspaceId: fields.workspaceId, sourceKey: fields.sourceKey });
  return existing ?? writer.save('proactiveEvents', { ...fields, id: randomUUID(), createdAt: now() });
}

export function emitScheduleTick(writer: StoreWriter, subscription: Subscription, slotIso: string) {
  return emit(writer, {
    workspaceId: subscription.workspaceId, ownerId: subscription.ownerId,
    topic: `schedule:${subscription.id}:tick`, sourceKey: `tick/${subscription.id}/${slotIso}`,
    provenance: { origin: 'clock' }, payload: { scheduledFor: slotIso }, chainDepth: 0,
  });
}

export async function emitHumanBoardMessage(writer: StoreWriter, thread: Thread, message: Message, resolvedMentionTargetIds: string[]) {
  if (message.actorType !== 'human' || !message.actorId || message.kind !== 'message') return;
  return emit(writer, {
    workspaceId: thread.workspaceId, topic: `board:channel:${encodeTopicSegment(thread.channelId)}:message`,
    sourceKey: `message/${message.id}`, sourceChannelId: thread.channelId, sourceThreadId: thread.id,
    provenance: { origin: 'human_board', actorId: message.actorId }, chainDepth: 0,
    payload: { messageId: message.id, content: message.content, resolvedMentionTargetIds },
  });
}

export async function emitHumanWidgetAction(writer: StoreWriter, thread: Thread, message: Message, blockId: string, action: string) {
  if (message.actorType !== 'human' || !message.actorId || message.kind !== 'widget_event' || action === 'stop_watching') return;
  return emit(writer, {
    workspaceId: thread.workspaceId, topic: `board:thread:${encodeTopicSegment(thread.id)}:widget`,
    sourceKey: `widget/${message.id}`, sourceChannelId: thread.channelId, sourceThreadId: thread.id,
    provenance: { origin: 'human_board', actorId: message.actorId }, chainDepth: 0,
    payload: { messageId: message.id, blockId, action, state: message.widgetMeta?.state ?? {} },
  });
}

export const ownerTopicPrefix = (ownerId: string) => `agent:${encodeTopicSegment(ownerId)}:`;

export async function emitAgentEvent(writer: StoreWriter, { runId, ...fields }: {
  workspaceId: string; ownerId: string; runId?: string; topic: string; payload: Data; sourceKey: string;
  causationEventId?: string; chainDepth: number; provenance: Extract<EventProvenance, { audience: unknown }>;
}) {
  if (!validTopic(fields.topic) || !fields.topic.startsWith(ownerTopicPrefix(fields.ownerId)) ||
      !Number.isInteger(fields.chainDepth) || fields.chainDepth < 0 || fields.chainDepth > 3 ||
      Boolean(fields.causationEventId) !== (fields.chainDepth > 0) || !validWidgetData(fields.payload)) {
    throw new HttpError(422, 'Invalid agent event.');
  }
  if (fields.causationEventId) {
    const parent = await writer.one('proactiveEvents', { workspaceId: fields.workspaceId, id: fields.causationEventId });
    if (!parent || parent.chainDepth + 1 !== fields.chainDepth) throw new HttpError(422, 'Invalid event cause.');
  }
  const run = runId && await writer.one('runs', { id: runId, workspaceId: fields.workspaceId });
  return emit(writer, { ...fields, sourceRunId: runId, sourceChannelId: run ? run.channelId : undefined,
    sourceThreadId: run ? run.threadId : undefined });
}

export function ingestWebhookEvent(writer: StoreWriter, input: {
  workspaceId: string; ownerId: string; source: string; type: string; deliveryId: string; payload: Data;
}) {
  const { workspaceId, ownerId, source, type, deliveryId, payload } = input;
  const topic = `webhook:${encodeTopicSegment(source)}:${encodeTopicSegment(type)}`;
  if (!validTopic(topic) || !deliveryId || !validWidgetData(payload)) {
    throw new HttpError(422, 'Invalid webhook event.');
  }
  return emit(writer, { workspaceId, ownerId, topic, sourceKey: JSON.stringify(['webhook', source, deliveryId]), payload,
    provenance: { origin: 'webhook', audience: 'owner_only' }, chainDepth: 0 });
}
