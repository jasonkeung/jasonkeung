import { randomUUID } from 'node:crypto';
import { mentionHandles, type BoardEvent, type ChannelPrefs, type Message, type MuteLevel, type Scope, type Thread, type ThreadPrefs, type ThreadSummary } from '../shared/domain.js';
import { canAccessPersonalChannel, channelMembership, principal } from './access.js';
import { notifyMessage } from './notifications.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, timestampKey, type RowLock, type Store, type StoreReader, type StoreWriter } from './store.js';

export const muteLevels: readonly MuteLevel[] = ['all', 'mentions', 'none'];
export const threadStatuses = ['open', 'resolved', 'all'] as const;
type ThreadStatus = typeof threadStatuses[number];
type PrefsPatch = Pick<Partial<ChannelPrefs>, 'muteLevel' | 'lastReadAt'>;

export async function requireChannel(reader: StoreReader, scope: Scope, id: string, lock: RowLock = false) {
  const channel = await reader.one('channels', { workspaceId: scope.workspaceId, id }, { lock });
  if (channel && !await canAccessPersonalChannel(reader, scope, channel)) throw new HttpError(403, 'This channel is private to its owner.');
  if (!channel || !await channelMembership(reader, scope, id, lock ? 'keyShare' : false)) throw new HttpError(404, 'Channel not found.');
  return channel;
}

export async function requireThread(reader: StoreReader, scope: Scope, id: string, lock = false) {
  const thread = await loadThread(reader, scope, id);
  await requireChannel(reader, scope, thread.channelId, lock ? 'keyShare' : false);
  return lock ? loadThread(reader, scope, id, true) : thread;
}

export async function loadThread(reader: StoreReader, scope: Scope, id: string, lock = false) {
  const thread = await reader.one('threads', { workspaceId: scope.workspaceId, id }, { lock });
  if (!thread) throw new HttpError(404, 'Thread not found.');
  return thread;
}

export async function createThread(writer: StoreWriter, scope: Scope, channelId: string, actorId: string,
  { reserveRoot = true } = {}) {
  const timestamp = now();
  const thread: Thread = {
    ...scopeOf(scope), channelId, id: randomUUID(), rootMessageId: reserveRoot ? randomUUID() : undefined, title: '', createdBy: actorId,
    createdAt: timestamp, lastActivityAt: timestamp, updatedAt: timestamp,
  };
  await writer.save('threads', thread);
  return thread;
}

export function messageFields(): Pick<Message, 'id' | 'mentions' | 'dispatchedAgents' | 'uiBlocks'> {
  return { id: randomUUID(), mentions: [], dispatchedAgents: [], uiBlocks: [] };
}

export async function appendMessage(writer: StoreWriter, thread: Thread, fields: Omit<Message, 'createdAt' | 'channelId' | 'threadId'>, notify = true) {
  const root = fields.id === thread.rootMessageId || !thread.rootMessageId;
  const timestamp = root && thread.rootMessageId ? thread.lastActivityAt : await writer.messageTime(thread);
  const message: Message = {
    ...fields, channelId: thread.channelId, threadId: thread.id,
    parentMessageId: root ? undefined : thread.rootMessageId, createdAt: timestamp,
  };
  await writer.save('messages', message);
  await writer.save('threads', {
    ...thread, rootMessageId: thread.rootMessageId ?? message.id, lastActivityAt: timestamp, updatedAt: timestamp, resolvedAt: undefined, resolvedBy: undefined,
  });
  const context = { ...scopeOf(thread), channelId: thread.channelId, threadId: thread.id };
  writer.emit({ ...context, type: 'message.created', entityId: message.id });
  writer.emit({ ...context, type: 'thread.updated', entityId: thread.id });
  const handles = !notify || message.kind === 'widget_event' || message.kind === 'call' ? new Set<string>() : mentionHandles(message.content);
  const mentionedUsers: string[] = [];
  if (handles.size) {
    const users = await writer.find('workspaceUsers', { workspaceId: thread.workspaceId, handle: [...handles], revokedAt: null });
    for (const user of users) {
      if (await channelMembership(writer, { workspaceId: thread.workspaceId, ownerId: user.id }, thread.channelId)) {
        mentionedUsers.push(user.id);
        await markParticipating(writer, thread.id, user.id);
      }
    }
  }
  if (message.actorType === 'human' && message.actorId) {
    await markParticipating(writer, thread.id, message.actorId, message.createdAt);
  }
  if (notify) await notifyMessage(writer, thread, message, root, mentionedUsers);
  return message;
}

export async function attributeLegacyMessages(reader: StoreReader, messages: Message[]) {
  const historical = messages.filter(message => message.kind === 'system' && message.authorName === 'Commitments');
  if (!historical.length) return messages;
  const occurrences = await reader.find('commitmentOccurrences', { messageId: historical.map(message => message.id) });
  const attributed = new Set(occurrences.map(occurrence => occurrence.messageId));
  const main = await reader.one('targets', { id: 'main-personal-agent' });
  return messages.map(message => attributed.has(message.id) ? {
    ...message, kind: 'agent_reply', actorType: 'internal_agent', actorId: 'main-personal-agent',
    authorType: 'agent', authorName: main?.name ?? 'Main',
  } satisfies Message : message);
}

export async function markParticipating(writer: StoreWriter, threadId: string, userId: string, lastReadAt?: string) {
  const previous = await writer.one('threadPrefs', { threadId, userId });
  await writer.save('threadPrefs', {
    threadId, userId, ...previous, participating: true, updatedAt: now(),
    lastReadAt: lastReadAt ?? previous?.lastReadAt,
  });
}

export class Board {
  constructor(private readonly store: Store) {}

  get events() {
    return this.store.boardEvents;
  }

  seesEvent(scope: Scope, event: BoardEvent) {
    if (scope.workspaceId !== event.workspaceId) return false;
    if (event.type.startsWith('notification.')) {
      return principal(scope).actorType === 'human' && scope.ownerId === event.ownerId;
    }
    if (!event.channelId) return scope.ownerId === event.ownerId;
    const channelId = event.channelId;
    return this.store.query(async reader => Boolean(await channelMembership(reader, scope, channelId)));
  }

  threads(scope: Scope, channelId: string, status: ThreadStatus) {
    return this.store.query(async reader => {
      await requireChannel(reader, scope, channelId);
      const threads = await reader.find('threads', status === 'open' ? { channelId, resolvedAt: null } : { channelId }, {
        present: status === 'resolved' ? 'resolvedAt' : undefined,
        order: ['lastActivityAt', 'id'], descending: true,
      });
      if (!threads.length) return [];
      const ids = threads.map(thread => thread.id);
      const metrics = await reader.threadMetrics(ids, scope.ownerId);
      const channelPrefs = await reader.one('channelPrefs', { channelId, userId: scope.ownerId });
      return threads.map((thread): ThreadSummary => {
        const metric = metrics.get(thread.id);
        const lastReadAt = metric?.lastReadAt ?? channelPrefs?.lastReadAt ?? '';
        return {
          ...thread, rootSnippet: metric?.rootSnippet ?? '', replyCount: metric?.replyCount ?? 0,
          activeRunCount: metric?.activeRunCount ?? 0, participantIds: metric?.participantIds ?? [],
          muteLevel: metric?.muteLevel ?? channelPrefs?.muteLevel ?? 'all',
          unread: timestampKey(thread.lastActivityAt) > timestampKey(lastReadAt),
        };
      });
    });
  }

  messages(scope: Scope, threadId: string, before?: string, limit = 50, rootOnly = false, includeRoot = false) {
    return this.store.query(async reader => {
      const thread = await requireThread(reader, scope, threadId);
      const widgetStates = await reader.widgetStates(threadId);
      if (rootOnly) {
        const messages = thread.rootMessageId ? await reader.find('messages', { threadId, id: thread.rootMessageId }) : [];
        return { messages: await attributeLegacyMessages(reader, messages), hasMore: false, widgetStates };
      }
      const cursor = before ? await reader.one('messages', { id: before, threadId }) : undefined;
      if (before && !cursor) throw new HttpError(400, 'Invalid message cursor.');
      const root = includeRoot && thread.rootMessageId
        ? await reader.one('messages', { threadId, id: thread.rootMessageId }) : undefined;
      const newest = await reader.find('messages', { threadId }, {
        descending: true, limit: limit + 1, before: cursor,
        exclude: root ? { field: 'id', value: root.id } : undefined,
      });
      const messages = await attributeLegacyMessages(reader, newest.slice(0, limit).reverse());
      const [attributedRoot] = root ? await attributeLegacyMessages(reader, [root]) : [];
      return { messages, hasMore: newest.length > limit, widgetStates, ...(includeRoot ? { root: attributedRoot ?? null } : {}) };
    });
  }

  resolve(scope: Scope, id: string, resolved: boolean) {
    return this.store.atomic(async writer => {
      const thread = await requireThread(writer, scope, id, true);
      if (Boolean(thread.resolvedAt) === resolved) return thread;
      const timestamp = now();
      const next = {
        ...thread, updatedAt: timestamp, resolvedAt: resolved ? timestamp : undefined,
        resolvedBy: resolved ? scope.actorId ?? scope.ownerId : undefined,
      };
      await writer.save('threads', next);
      writer.emit({ ...scopeOf(scope), type: 'thread.updated', entityId: id, channelId: thread.channelId, threadId: id });
      return next;
    });
  }

  channelPrefs(scope: Scope, channelId: string) {
    return this.store.query(async reader => {
      await requireChannel(reader, scope, channelId);
      return await reader.one('channelPrefs', { channelId, userId: scope.ownerId }) ??
        { channelId, userId: scope.ownerId, muteLevel: 'all', updatedAt: now() } satisfies ChannelPrefs;
    });
  }

  setChannelPrefs(scope: Scope, channelId: string, patch: PrefsPatch) {
    return this.store.atomic(async writer => {
      await requireChannel(writer, scope, channelId, true);
      const userId = scope.ownerId;
      const previous = await writer.one('channelPrefs', { channelId, userId });
      const prefs: ChannelPrefs = { channelId, userId, muteLevel: 'all', ...previous, ...patch, updatedAt: now() };
      await writer.save('channelPrefs', prefs);
      writer.emit({ ...scopeOf(scope), type: 'channel.updated', entityId: channelId, channelId });
      return prefs;
    });
  }

  setThreadPrefs(scope: Scope, id: string, patch: PrefsPatch) {
    return this.store.atomic(async writer => {
      const thread = await requireThread(writer, scope, id, true);
      const userId = scope.ownerId;
      const previous = await writer.one('threadPrefs', { threadId: id, userId });
      const prefs: ThreadPrefs = {
        threadId: id, userId, participating: false, ...previous, ...patch, updatedAt: now(),
      };
      await writer.save('threadPrefs', prefs);
      writer.emit({ ...scopeOf(scope), type: 'thread.updated', entityId: id, threadId: id, channelId: thread.channelId });
      return prefs;
    });
  }
}

