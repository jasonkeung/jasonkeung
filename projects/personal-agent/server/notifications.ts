import { randomUUID } from 'node:crypto';
import * as webPush from 'web-push';
import { threadUrl, type Message, type MuteLevel, type Notification, type Run, type Scope, type Thread } from '../shared/domain.js';
import { allowedChannels, channelMembership, requireHuman } from './access.js';
import { HttpError } from './http-error.js';
import { now, type Store, type StoreReader, type StoreWriter } from './store.js';

export function acceptsNotification(level: MuteLevel | undefined, mentioned: boolean) {
  return level !== 'none' && (level !== 'mentions' || mentioned);
}

async function effectiveMute(reader: StoreReader, channelId: string, userId: string, threadId?: string) {
  const thread = threadId && await reader.one('threadPrefs', { threadId, userId });
  return (thread ? thread.muteLevel : undefined) ??
    (await reader.one('channelPrefs', { channelId, userId }))?.muteLevel;
}

async function saveNotification(writer: StoreWriter, fields: Omit<Notification, 'id' | 'createdAt'>) {
  const item: Notification = { ...fields, id: randomUUID(), createdAt: now() };
  await writer.save('notifications', item);
  writer.emit({ workspaceId: item.workspaceId, ownerId: item.userId, type: 'notification.created', entityId: item.id,
    channelId: item.channelId, threadId: item.threadId });
}

function snippet(content: string) {
  return content.replace(/\s+/g, ' ').trim().slice(0, 360);
}

export async function notifyMessage(writer: StoreWriter, thread: Thread, message: Message, root: boolean, mentionedUsers: string[]) {
  if (message.actorType === 'system') return;
  const { channelId, workspaceId } = thread;
  const participants = root ? undefined : (await writer.find('threadPrefs', { threadId: thread.id, participating: true }));
  const members = await writer.find('channelMembers', {
    channelId, ...(participants ? { userId: participants.map(participant => participant.userId) } : {}),
  });
  const users = await writer.find('workspaceUsers', { workspaceId, id: members.map(member => member.userId), revokedAt: null });
  const activity = root ? 'started a thread' : message.kind === 'widget_event' ? 'updated a widget' : 'replied';
  for (const { id: userId } of users) {
    if (message.actorId === userId) continue;
    const mentioned = mentionedUsers.includes(userId);
    const level = await effectiveMute(writer, channelId, userId, root ? undefined : thread.id);
    if (!acceptsNotification(level, mentioned)) continue;
    await saveNotification(writer, {
      workspaceId, userId, channelId, threadId: thread.id, messageId: message.id,
      kind: message.kind === 'widget_event' ? 'widget_event' : mentioned ? 'mention' : root ? 'thread_root' : 'thread_reply',
      title: `${message.authorName} ${activity}`,
      body: snippet(message.content) || message.uiBlocks[0]?.title || 'Open the thread to view the reply.',
    });
  }
}

export async function notifyRun(writer: StoreWriter, run: Run) {
  if (run.status !== 'failed' && run.status !== 'indeterminate' && run.status !== 'completed') return;
  const userId = run.ownerId;
  if (!await channelMembership(writer, run, run.channelId)) return;
  const level = await effectiveMute(writer, run.channelId, userId, run.threadId);
  if (!acceptsNotification(level, false)) return;
  const completed = run.status === 'completed';
  await saveNotification(writer, {
    workspaceId: run.workspaceId, userId, channelId: run.channelId, threadId: run.threadId,
    kind: completed ? 'run_completed' : 'run_failed',
    title: completed ? 'Agent run completed' : 'Agent run failed',
    body: snippet(completed ? run.output ?? run.input : run.error ?? run.input),
  });
}

const pushHosts = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com',
  'android.googleapis.com', 'wns2-par02p.notify.windows.com']);

function validEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
      (pushHosts.has(url.hostname) || url.hostname.endsWith('.notify.windows.com') ||
        url.hostname.endsWith('.push.apple.com') || url.hostname.endsWith('.push.services.mozilla.com'));
  } catch {
    return false;
  }
}

function validKey(value: string, bytes: number) {
  return /^[\w-]+$/.test(value) && Buffer.from(value, 'base64url').length === bytes;
}

const scopeFields = (scope: Scope) => ({ workspaceId: scope.workspaceId, userId: scope.ownerId });

export class NotificationService {
  private readonly vapid;
  private readonly pending = new Set<Promise<void>>();
  private readonly disconnect?: () => void;

  constructor(private readonly store: Store, env: NodeJS.ProcessEnv, private readonly send = webPush.sendNotification) {
    if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
      this.vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY,
        subject: env.VAPID_SUBJECT || 'mailto:agent@jasonkeung.com' };
      webPush.generateRequestDetails(
        { endpoint: 'https://fcm.googleapis.com/fcm/send/validation', keys: { p256dh: '', auth: '' } }, undefined, { vapidDetails: this.vapid },
      );
      this.disconnect = store.boardEvents.onLocalChange(event => {
        if (event.type !== 'notification.created') return;
        const job = this.deliver(event, event.entityId).catch(error =>
          console.error('Personal Agent push delivery failed', { notificationId: event.entityId, error: error instanceof Error ? error.name : 'Unknown' }))
          .finally(() => { this.pending.delete(job); });
        this.pending.add(job);
      });
    }
  }

  async close() {
    this.disconnect?.();
    await Promise.all(this.pending);
  }

  config() {
    return this.vapid ? { enabled: true, publicKey: this.vapid.publicKey } : { enabled: false };
  }

  list(scope: Scope, unreadOnly: boolean) {
    return this.store.query(async reader => reader.find('notifications',
      { ...scopeFields(scope), channelId: await allowedChannels(reader, scope), ...(unreadOnly ? { readAt: null } : {}) }, { descending: true }));
  }

  read(scope: Scope, id?: string) {
    return this.store.atomic(async writer => {
      const filters = { ...scopeFields(scope), channelId: await allowedChannels(writer, scope), ...(id ? { id } : { readAt: null }) };
      const items = await writer.find('notifications', filters, { lock: true });
      if (id && !items.length) throw new HttpError(404, 'Notification not found.');
      const timestamp = now();
      const unread = [];
      for (const item of items) {
        if (await channelMembership(writer, scope, item.channelId, 'keyShare')) {
          if (!item.readAt) unread.push(item);
        } else if (id) throw new HttpError(404, 'Notification not found.');
      }
      for (const item of unread) await writer.save('notifications', { ...item, readAt: timestamp });
      if (unread.length) {
        writer.emit({
          workspaceId: scope.workspaceId, ownerId: scope.ownerId, type: 'notification.updated',
          entityId: id ?? 'all', ...(id ? { channelId: unread[0].channelId } : {}),
        });
      }
      return { count: unread.length };
    });
  }

  subscribe(scope: Scope, { endpoint, p256dh, auth, userAgent }: { endpoint: string; p256dh: string; auth: string; userAgent?: string }) {
    requireHuman(scope);
    if (!this.vapid) throw new HttpError(409, 'Push alerts are unavailable.');
    if (!validEndpoint(endpoint) || !validKey(p256dh, 65) || !validKey(auth, 16)) {
      throw new HttpError(400, 'Invalid browser push subscription.');
    }
    return this.store.atomic(async writer => {
      const fields = { ...scopeFields(scope), endpoint };
      await writer.lockKey(['push-subscription', scope.workspaceId, scope.ownerId, endpoint]);
      const previous = await writer.one('pushSubscriptions', fields);
      if (previous) await writer.removePushSubscription(previous.id);
      const timestamp = now();
      await writer.save('pushSubscriptions', {
        ...fields, id: randomUUID(), p256dh, auth, userAgent, createdAt: previous?.createdAt ?? timestamp, updatedAt: timestamp,
      });
      return { subscribed: true };
    });
  }

  unsubscribe(scope: Scope, endpoint: string) {
    requireHuman(scope);
    return this.store.atomic(async writer => {
      await writer.lockKey(['push-subscription', scope.workspaceId, scope.ownerId, endpoint]);
      const item = await writer.one('pushSubscriptions', { ...scopeFields(scope), endpoint });
      if (item) await writer.removePushSubscription(item.id);
      return { subscribed: false };
    });
  }

  private async deliver(scope: Scope, id: string) {
    const { notification, subscriptions } = await this.store.query(async reader => ({
      notification: await reader.one('notifications', { ...scopeFields(scope), id }),
      subscriptions: await reader.find('pushSubscriptions', scopeFields(scope)),
    }));
    if (!notification || !await this.store.query(reader => channelMembership(reader, scope, notification.channelId))) return;
    const payload = JSON.stringify({ title: notification.title, body: notification.body,
      url: threadUrl(notification.channelId, notification.threadId) });
    await Promise.all(subscriptions.map(async ({ id, endpoint, p256dh, auth }) => {
      if (!validEndpoint(endpoint)) return;
      try {
        await this.send({ endpoint, keys: { p256dh, auth } }, payload, { vapidDetails: this.vapid, timeout: 5000, TTL: 300 });
      } catch (error) {
        if (error instanceof Error && 'statusCode' in error && (error.statusCode === 404 || error.statusCode === 410)) {
          await this.store.atomic(writer => writer.removePushSubscription(id));
        } else {
          console.warn('Personal Agent push provider rejected delivery', { notificationId: notification.id,
            status: error instanceof Error && 'statusCode' in error ? error.statusCode : undefined });
        }
      }
    }));
  }
}

export async function notifyReminder(writer: StoreWriter, thread: Thread, message: Message, ownerId: string,
  title: string, kind: 'reminder' | 'thread_reply') {
  const participants = await writer.find('threadPrefs', { threadId: thread.id, participating: true });
  const recipients = new Set([ownerId, ...participants.map(participant => participant.userId)]);
  const users = await writer.find('workspaceUsers', { workspaceId: thread.workspaceId, id: [...recipients], revokedAt: null });
  for (const { id: userId } of users) {
    if (!await channelMembership(writer, { workspaceId: thread.workspaceId, ownerId: userId }, thread.channelId) ||
        !acceptsNotification(await effectiveMute(writer, thread.channelId, userId, thread.id), false)) continue;
    await saveNotification(writer, {
      workspaceId: thread.workspaceId, userId, channelId: thread.channelId, threadId: thread.id, messageId: message.id,
      kind, title, body: snippet(message.content),
    });
  }
}
