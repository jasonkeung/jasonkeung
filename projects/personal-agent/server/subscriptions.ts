import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  audienceSchema, openMatchStates, subscriptionActionSchema, subscriptionStatusSchema,
  type EventMatch, type ProactiveEvent, type RunGrant, type Scope, type Subscription,
} from '../shared/domain.js';
import { channelMembership } from './access.js';
import { createThread } from './board.js';
import { decodeTopicSegment, ownerTopicPrefix, validTopic } from './events.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, timestampKey, type StoreReader, type StoreWriter } from './store.js';
import { ensurePersonalChannel } from './workspace.js';

const id = z.string().min(1).max(200).regex(/^[^\0]+$/);
const date = z.iso.datetime({ offset: true });
const topic = z.string().min(1).max(512);
const maxTriggers = z.number().int().positive().max(2_147_483_647);
const interval = z.number().int().min(60).max(2_147_483_647);
const fields = {
  sourceChannelId: id.optional(), topicPattern: topic.optional(), action: subscriptionActionSchema,
  emitTopics: z.array(topic).max(16).optional(), scheduleKind: z.enum(['once', 'interval']).optional(),
  nextDueAt: date.optional(), intervalSeconds: interval.optional(), maxTriggers: maxTriggers.optional(),
};
const destinationFields = {
  destinationThreadId: id.optional(), audience: audienceSchema, expiresAt: date.optional(),
};
const subscriptionInput = z.strictObject(fields);
export const createSubscriptionsSchema = z.union([
  z.strictObject({ subscription: subscriptionInput.extend(destinationFields) }),
  z.strictObject({ group: z.strictObject({ ...destinationFields, subscriptions: z.array(subscriptionInput).min(1).max(8) }) }),
]);
export const listSubscriptionsSchema = z.strictObject({ status: subscriptionStatusSchema.optional() });
export const updateSubscriptionSchema = z.strictObject({
  id, status: z.enum(['active', 'paused']).optional(), action: fields.action.optional(),
  nextDueAt: fields.nextDueAt, intervalSeconds: fields.intervalSeconds, expiresAt: date.nullable().optional(),
});
export const cancelSubscriptionsSchema = z.union([z.strictObject({ id }), z.strictObject({ groupId: id })]);

export type SubscriptionAuthority = {
  scope: Scope;
  grant: RunGrant;
  channelId?: string;
  threadId?: string;
  runId?: string;
};

const denied = () => new HttpError(403, 'This turn cannot manage that subscription.');

export function isExpired(subscription: Subscription, time: string) {
  return subscription.expiresAt !== undefined && timestampKey(subscription.expiresAt) <= timestampKey(time);
}

export async function subscriptionDestination(reader: StoreReader, subscription: Subscription, lockMembership = false) {
  const thread = await reader.one('threads', { id: subscription.destinationThreadId, workspaceId: subscription.workspaceId });
  if (!thread) return;
  const channel = await reader.one('channels', { id: thread.channelId, workspaceId: subscription.workspaceId });
  if (!channel || Boolean(channel.personalOnly) !== (subscription.audience === 'owner_only')) return;
  const user = await reader.one('workspaceUsers', { id: subscription.ownerId, workspaceId: subscription.workspaceId });
  if (user?.revokedAt || !await channelMembership(reader, scopeOf(subscription), channel.id, lockMembership ? 'keyShare' : false)) return;
  return { channel, thread };
}

export async function subscriptionAccess(reader: StoreReader, subscription: Subscription, event: ProactiveEvent, lock = false) {
  const destination = await subscriptionDestination(reader, subscription, lock);
  if (!destination || subscription.workspaceId !== event.workspaceId ||
      (event.ownerId && event.ownerId !== subscription.ownerId)) return;
  if ('audience' in event.provenance && event.provenance.audience === 'owner_only' &&
      subscription.audience !== 'owner_only') return;
  const sourceId = event.sourceChannelId ?? subscription.sourceChannelId;
  if (subscription.sourceChannelId && event.sourceChannelId && sourceId !== subscription.sourceChannelId) return;
  if (sourceId) {
    const source = await reader.one('channels', { id: sourceId, workspaceId: subscription.workspaceId });
    if (!source || !await channelMembership(reader, scopeOf(subscription), sourceId, lock ? 'keyShare' : false) ||
        (subscription.audience === 'shared_safe' && sourceId !== destination.channel.id)) return;
    if (event.provenance.origin === 'human_board' &&
        !await channelMembership(reader, { workspaceId: event.workspaceId, ownerId: event.provenance.actorId }, sourceId,
          lock ? 'keyShare' : false)) return;
  }
  return destination;
}

async function visible(reader: StoreReader, authority: SubscriptionAuthority, subscription: Subscription) {
  const { grant, channelId } = authority;
  if (grant.kind === 'subscription' && (grant.groupId
    ? subscription.groupId !== grant.groupId : subscription.id !== grant.subscriptionId)) return false;
  const destination = await subscriptionDestination(reader, subscription);
  return Boolean(destination && (!channelId || grant.audience !== 'shared_safe' ||
    (subscription.audience === 'shared_safe' && destination.channel.id === channelId)));
}

export async function listSubscriptions(writer: StoreWriter, authority: SubscriptionAuthority, { status }: z.infer<typeof listSubscriptionsSchema>) {
  const subscriptions = await writer.find('subscriptions', { ...scopeOf(authority.scope), ...(status ? { status } : {}) });
  const result: Subscription[] = [];
  for (const subscription of subscriptions) if (await visible(writer, authority, subscription)) result.push(subscription);
  return result;
}

function allowedEmits(ownerId: string, action: Subscription['action'], explicit?: string[]) {
  const topics = explicit ?? (action.kind === 'run_worker' ? action.emitTopics ?? [] : []);
  if (topics.some(value => !validTopic(value, true) || !value.startsWith(ownerTopicPrefix(ownerId)))) {
    throw new HttpError(422, 'Only topics in the owner’s agent namespace may be emitted.');
  }
  return [...new Set(topics)];
}

export async function createSubscriptions(writer: StoreWriter, authority: SubscriptionAuthority, input: z.infer<typeof createSubscriptionsSchema>) {
  const { scope, grant, channelId, threadId } = authority;
  if (grant.kind !== 'interactive') throw denied();
  const grouped = 'group' in input;
  const common = grouped ? input.group : input.subscription;
  const inputs = grouped ? input.group.subscriptions : [input.subscription];
  const owner = scopeOf(scope);
  if (channelId && grant.audience !== common.audience) throw denied();
  await writer.lockKey(['subscription-owner', owner.workspaceId, owner.ownerId]);
  if ((await writer.find('subscriptions', { ...owner, status: 'active' }, { limit: 64 })).length + inputs.length > 64) {
    throw new HttpError(409, 'An owner can have up to 64 active subscriptions.');
  }
  const timestamp = now();
  const groupId = grouped ? randomUUID() : undefined;
  let destination = common.destinationThreadId ?? (common.audience === 'shared_safe' ? threadId : undefined);
  const subscriptions: Subscription[] = [];
  for (const item of inputs) {
    const subscriptionId = randomUUID();
    const topicPattern = item.scheduleKind ? `schedule:${subscriptionId}:tick` : item.topicPattern;
    if (!topicPattern || !validTopic(topicPattern, true) ||
        (!item.scheduleKind && topicPattern.startsWith('schedule:')) ||
        (topicPattern.startsWith('agent:') && !topicPattern.startsWith(ownerTopicPrefix(owner.ownerId)) && !topicPattern.startsWith('agent:*:'))) {
      throw new HttpError(422, 'Invalid subscription topic pattern.');
    }
    if (Boolean(item.scheduleKind) !== Boolean(item.nextDueAt) ||
        (item.scheduleKind === 'interval') !== (item.intervalSeconds !== undefined)) {
      throw new HttpError(422, 'Invalid subscription schedule.');
    }
    let sourceChannelId = item.sourceChannelId;
    if (topicPattern.startsWith('board:')) {
      const [, scopeType, segment, activity, extra] = topicPattern.split(':');
      if (!segment || extra || !['channel', 'thread', '*'].includes(scopeType) ||
          !(scopeType === 'channel' ? ['message', '*'] : scopeType === 'thread' ? ['widget', '*'] : ['message', 'widget', '*']).includes(activity)) {
        throw new HttpError(422, 'Invalid Board topic.');
      }
      if (segment !== '*' && scopeType !== '*') {
        const source = decodeTopicSegment(segment);
        const sourceThread = scopeType === 'thread' ? await writer.one('threads', { id: source, workspaceId: owner.workspaceId }) : undefined;
        const channel = scopeType === 'thread' ? sourceThread?.channelId : source;
        if (!channel || (sourceChannelId && sourceChannelId !== channel)) throw denied();
        sourceChannelId = channel;
      }
    }
    if (sourceChannelId && (!await channelMembership(writer, scope, sourceChannelId, 'keyShare') ||
        (channelId && grant.audience === 'shared_safe' && sourceChannelId !== channelId))) throw denied();
    if (common.audience === 'shared_safe' && topicPattern.startsWith('webhook:')) throw denied();
    subscriptions.push({
      ...owner, id: subscriptionId, targetId: 'main-personal-agent', groupId, topicPattern,
      sourceChannelId, destinationThreadId: destination ?? '', audience: common.audience,
      action: item.action, emitTopics: allowedEmits(owner.ownerId, item.action, item.emitTopics),
      scheduleKind: item.scheduleKind, nextDueAt: item.nextDueAt && new Date(item.nextDueAt).toISOString(),
      intervalSeconds: item.intervalSeconds, expiresAt: common.expiresAt && new Date(common.expiresAt).toISOString(),
      maxTriggers: item.scheduleKind === 'once' ? 1 : item.maxTriggers,
      triggerCount: 0, lookupFailures: 0, status: 'active', createdAt: timestamp, updatedAt: timestamp,
    });
  }
  if (!destination && common.audience === 'owner_only') {
    const channel = await ensurePersonalChannel(writer, owner);
    const existing = await writer.one('threads', { channelId: channel.id, ownerId: owner.ownerId, resolvedAt: null });
    destination = (existing ?? await createThread(writer, owner, channel.id, owner.ownerId, { reserveRoot: false })).id;
  }
  if (!destination) throw new HttpError(422, 'A destination thread is required.');
  for (const subscription of subscriptions) {
    subscription.destinationThreadId = destination;
    const dest = await subscriptionDestination(writer, subscription, true);
    if (!dest || (channelId && grant.audience === 'shared_safe' && dest.channel.id !== channelId) ||
        (common.audience === 'shared_safe' && subscription.sourceChannelId && subscription.sourceChannelId !== dest.channel.id)) throw denied();
    if (subscription.topicPattern.startsWith('board:') && common.audience === 'shared_safe') {
      subscription.sourceChannelId ??= dest.channel.id;
    }
  }
  for (const subscription of subscriptions) await writer.save('subscriptions', subscription);
  return { groupId, subscriptions };
}

export async function suppressMatches(writer: StoreWriter, subscription: Subscription, timestamp: string, entitledRunId?: string) {
  const matches = await writer.find('eventMatches', { subscriptionId: subscription.id, state: openMatchStates }, { lock: true });
  for (const match of matches) {
    const updated: EventMatch = entitledRunId && match.runId === entitledRunId && match.state === 'running'
      ? { ...match, selfCancelled: true } : { ...match, state: 'suppressed', settledAt: timestamp, selfCancelled: false };
    await writer.save('eventMatches', updated);
  }
}

export async function updateSubscription(writer: StoreWriter, authority: SubscriptionAuthority, input: z.infer<typeof updateSubscriptionSchema>) {
  if (authority.grant.kind !== 'interactive') throw denied();
  const owner = scopeOf(authority.scope);
  await writer.lockKey(['subscription-owner', owner.workspaceId, owner.ownerId]);
  const subscription = await writer.one('subscriptions', { ...owner, id: input.id }, { lock: true });
  if (!subscription || !await visible(writer, authority, subscription)) throw denied();
  if (['done', 'cancelled', 'expired'].includes(subscription.status)) throw new HttpError(409, 'This subscription has ended.');
  const action = input.action ?? subscription.action;
  const expiresAt = input.expiresAt === null
    ? undefined
    : input.expiresAt !== undefined
      ? new Date(input.expiresAt).toISOString()
      : subscription.expiresAt;
  if (input.expiresAt !== undefined && subscription.groupId) throw new HttpError(422, 'Linked subscriptions share an expiry.');
  if (input.nextDueAt && !subscription.scheduleKind || input.intervalSeconds && subscription.scheduleKind !== 'interval') {
    throw new HttpError(422, 'Invalid subscription schedule.');
  }
  if (input.status === 'active' && subscription.status !== 'active' &&
      (await writer.find('subscriptions', { ...owner, status: 'active' }, { limit: 64 })).length >= 64) {
    throw new HttpError(409, 'An owner can have up to 64 active subscriptions.');
  }
  const timestamp = now();
  const updated = {
    ...subscription, action, emitTopics: input.action ? allowedEmits(owner.ownerId, action) : subscription.emitTopics,
    status: input.status ?? subscription.status, expiresAt, updatedAt: timestamp,
    nextDueAt: input.nextDueAt ? new Date(input.nextDueAt).toISOString() : subscription.nextDueAt,
    intervalSeconds: input.intervalSeconds ?? subscription.intervalSeconds,
    lookupFailures: input.status === 'active' ? 0 : subscription.lookupFailures,
  };
  if (input.status === 'active' && subscription.status !== 'active' && updated.scheduleKind && !updated.nextDueAt) {
    if (updated.maxTriggers !== undefined && updated.triggerCount >= updated.maxTriggers) throw new HttpError(409, 'This subscription has reached its trigger limit.');
    updated.nextDueAt = timestamp;
  }
  if (input.status === 'paused' || input.action) await suppressMatches(writer, subscription, timestamp);
  return writer.save('subscriptions', updated);
}

export async function cancelSubscriptions(writer: StoreWriter, authority: SubscriptionAuthority, input: z.infer<typeof cancelSubscriptionsSchema>) {
  const subscriptions = await writer.find('subscriptions', { ...scopeOf(authority.scope), ...input }, { order: ['id'], lock: true });
  if (!subscriptions.length) throw new HttpError(404, 'Subscription not found.');
  for (const subscription of subscriptions) if (!await visible(writer, authority, subscription)) throw denied();
  const timestamp = now();
  for (const subscription of subscriptions) {
    await suppressMatches(writer, subscription, timestamp, authority.grant.kind === 'subscription' ? authority.runId : undefined);
    await writer.save('subscriptions', { ...subscription, status: 'cancelled', nextDueAt: undefined, updatedAt: timestamp });
    if (subscription.legacyCommitmentId) {
      const legacy = await writer.one('commitments', { id: subscription.legacyCommitmentId }, { lock: true });
      if (legacy) await writer.save('commitments', { ...legacy, status: 'cancelled', nextDueAt: undefined, updatedAt: timestamp });
    }
  }
  return { cancelled: subscriptions.map(({ id }) => id) };
}
