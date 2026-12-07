import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import pg from 'pg';
import * as webPush from 'web-push';
import { expect, it, vi } from 'vitest';
import { Board, appendMessage, createThread, messageFields } from './board.js';
import { FakeHarnessAdapter } from './boat.js';
import { migrations } from './migrate.mjs';
import { NotificationService } from './notifications.js';
import { RunService } from './runs.js';
import { FileStore, localOwner, PostgresStore } from './store.js';
import { normalizeMessage } from './widgets.js';

const endpoint = 'https://fcm.googleapis.com/fcm/send/test';
const subscription = () => ({ endpoint, p256dh: webPush.generateVAPIDKeys().publicKey, auth: 'AAECAwQFBgcICQoLDA0ODw' });

function vapidEnv() {
  const keys = webPush.generateVAPIDKeys();
  return { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey };
}

it('keeps fenced examples verbatim and drops malformed widget markup from run fallback output', () => {
  const example = '````md\n```board-html\n<b>Example</b>\n```\n````';
  const markup = '```board-ui\n[{ "type": "unknown" }, { "type": "status_card", "title": "Ready", "detail": "" }]\n```';
  expect(normalizeMessage(example + '\n\n' + markup, [], true)).toEqual({
    content: example, uiBlocks: [{ id: expect.stringMatching(/^blk_/), type: 'status_card', title: 'Ready', detail: '' }],
  });
});

it('emits recipient-scoped SSE and attempts push once after commit, pruning only the expired endpoint', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-m2-push-'));
  const store = await FileStore.open(directory);
  const stale = endpoint + '/expired';
  const send = vi.fn<typeof webPush.sendNotification>().mockImplementation(async (sub, payload, options) => {
    const outbound = webPush.generateRequestDetails(sub, payload ?? undefined, options);
    expect(outbound.headers['Content-Encoding']).toBe('aes128gcm');
    expect(outbound.headers.Authorization).toMatch(/^vapid /i);
    if (sub.endpoint === stale) throw Object.assign(new Error('Expired'), { statusCode: 410 });
    return { statusCode: 201, headers: {}, body: '' };
  });
  const service = new NotificationService(store, vapidEnv(), send);
  const listener = vi.fn();
  const otherListener = vi.fn();
  const unsubscribe = store.boardEvents.subscribe(localOwner, undefined, listener);
  const other = { ...localOwner, ownerId: 'other' };
  const unsubscribeOther = store.boardEvents.subscribe(other, undefined, otherListener);
  try {
    await service.subscribe(localOwner, subscription());
    await service.subscribe(localOwner, { ...subscription(), endpoint: stale });
    await service.subscribe(other, { ...subscription(), endpoint: stale });
    const root = await store.atomic(async writer => {
      const thread = await createThread(writer, localOwner, 'inbox', 'agent');
      return appendMessage(writer, thread, { ...messageFields(), id: thread.rootMessageId ?? '',
        kind: 'agent_reply', authorType: 'agent', actorType: 'internal_agent', actorId: 'agent',
        authorName: 'Scout', content: 'Ready' });
    });
    await service.close();
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ type: 'notification.created', threadId: root.threadId }));
    expect(otherListener).not.toHaveBeenCalled();
    expect(send.mock.calls.map(([sub]) => sub.endpoint).sort()).toEqual([endpoint, stale]);
    expect(send).toHaveBeenCalledWith(expect.anything(), JSON.stringify({
      title: 'Scout started a thread', body: 'Ready', url: `/?channel=inbox&thread=${root.threadId}`,
    }), expect.objectContaining({ vapidDetails: expect.objectContaining({ subject: 'mailto:agent@jasonkeung.com' }) }));
    expect(await store.query(reader => reader.find('pushSubscriptions'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ endpoint, userId: localOwner.ownerId }),
      expect.objectContaining({ endpoint: stale, userId: other.ownerId }),
    ]));
    expect(await store.query(reader => reader.find('pushSubscriptions', { userId: localOwner.ownerId }))).toHaveLength(1);
    expect(await service.list(other, false)).toEqual([]);
    const [item] = await service.list(localOwner, true);
    await expect(service.read(other, item.id)).rejects.toMatchObject({ statusCode: 404 });
  } finally {
    unsubscribe();
    unsubscribeOther();
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('extracts fallback run output and notifies the requester of a failed run', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pa-m2-run-'));
  const store = await FileStore.open(directory);
  const fake = new FakeHarnessAdapter();
  const service = new NotificationService(store, {});
  const runs = new RunService(store, { fake, boat: fake });
  try {
    const root = await runs.post(localOwner, { channelId: 'inbox', content: 'Review @main' });
    if (!root.threadId) throw new Error('Missing thread');
    const [run] = await runs.activeRuns();
    await runs.processRun(run);
    const status = vi.spyOn(fake, 'status');
    status.mockResolvedValueOnce({ state: 'completed', output: 'Done.\n\n```board-html\n# Chart\n<p>Chart</p>\n```' });
    await runs.processRun(run);
    const { messages } = await new Board(store).messages(localOwner, root.threadId);
    expect(messages.at(-1)).toMatchObject({ content: 'Done.', uiBlocks: [{ type: 'html_widget', title: 'Chart', html: '<p>Chart</p>' }] });
    await runs.post(localOwner, { threadId: root.threadId, content: 'Retry @main' });
    const [failure] = await runs.activeRuns();
    await runs.processRun(failure);
    status.mockResolvedValueOnce({ state: 'failed', error: 'Adapter unavailable' });
    await runs.processRun(failure);
    expect(await service.list(localOwner, true)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'run_failed', body: 'Adapter unavailable', threadId: root.threadId }),
    ]));
  } finally {
    await runs.drainProcessing();
    await rm(directory, { recursive: true, force: true });
  }
});

it('shows service-worker notifications and navigates an existing workspace window', async () => {
  const origin = 'https://agent.example';
  const destination = origin + '/?channel=inbox&thread=thread';
  const focus = vi.fn().mockResolvedValue(undefined);
  const navigate = vi.fn().mockResolvedValue({ focus });
  const openWindow = vi.fn();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const listeners = new Map<string, (event: unknown) => void>();
  const addEventListener = (name: string, handler: (event: unknown) => void) => listeners.set(name, handler);
  runInNewContext(await readFile(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    URL, self: { addEventListener, registration: { showNotification }, location: { origin }, clients: {
      matchAll: async () => [{ url: origin + '/', navigate }], openWindow,
    } },
  });
  const url = '/?channel=inbox&thread=thread';
  const jobs: Promise<void>[] = [];
  const waitUntil = (job: Promise<void>) => { jobs.push(job); };
  listeners.get('push')?.({ data: { json: () => ({ title: 'Update', body: 'Ready to review', url }) }, waitUntil });
  await Promise.all(jobs.splice(0));
  expect(showNotification).toHaveBeenCalledWith('Update', expect.objectContaining({ body: 'Ready to review', data: { url } }));
  const close = vi.fn();
  listeners.get('notificationclick')?.({ notification: { close, data: { url } }, waitUntil });
  await Promise.all(jobs);
  expect(close).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledWith(destination);
  expect(focus).toHaveBeenCalledOnce();
  expect(openWindow).not.toHaveBeenCalled();
});

const databaseUrl = process.env.PERSONAL_AGENT_TEST_DATABASE_URL ?? process.env.DATABASE_URL;

it.skipIf(!databaseUrl)('applies migration 006 twice and persists latest widget state and notifications in Postgres', async () => {
  if (!databaseUrl) throw new Error('Missing database');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'pa_m2_' + randomUUID().replaceAll('-', '');
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: isolated.href });
  const stores: PostgresStore[] = [];
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const first = await PostgresStore.open(isolated.href, 'fake', {}, {});
    stores.push(first);
    const second = await PostgresStore.open(isolated.href, 'fake', {}, {});
    stores.push(second);
    await pool.query(await readFile(new URL('../migrations/006_widgets_and_notifications.sql', import.meta.url), 'utf8'));
    expect((await pool.query('SELECT version FROM personal_agent_migrations ORDER BY version')).rows.at(-1)).toEqual({ version: migrations.length });
    expect((await pool.query("SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'messages_widget_latest'")).rowCount).toBe(1);

    const fake = new FakeHarnessAdapter();
    const left = new RunService(first, { fake, boat: fake });
    const right = new RunService(second, { fake, boat: fake });
    const root = await left.post(localOwner, { channelId: 'inbox', content: 'Widget',
      uiBlocks: [{ id: 'chart', type: 'html_widget', title: 'Chart', html: '<p>Chart</p>', state: { initial: true } }] });
    const threadId = root.threadId;
    if (!threadId) throw new Error('Missing thread');
    await Promise.all(Array.from({ length: 10 }, (_, index) =>
      (index % 2 ? left : right).interact(localOwner, threadId, 'chart', {
        action: 'patch_state', patch: { [String(index)]: true },
      })));
    const board = new Board(first);
    const newest = await board.messages(localOwner, threadId, undefined, 1);
    const earlier = await board.messages(localOwner, threadId, newest.messages[0].id, 1);
    const [snapshot] = earlier.widgetStates;
    expect(earlier.hasMore).toBe(true);
    expect(earlier.messages[0].widgetMeta?.version).toBe(9);
    expect(snapshot).toMatchObject({ blockId: 'chart', version: 10,
      state: { initial: true, ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [index, true])) } });
    expect((await board.messages(localOwner, threadId, undefined, 1, true)).messages).toEqual([root]);

    const notifications = new NotificationService(first, {});
    const crossReplica = vi.fn();
    const unsubscribe = second.boardEvents.subscribe(localOwner, undefined, crossReplica);
    try {
      await first.atomic(async writer => {
        const thread = await createThread(writer, localOwner, 'inbox', 'scout');
        await appendMessage(writer, thread, {
          ...messageFields(), id: thread.rootMessageId ?? '', authorName: 'Scout', authorType: 'agent', actorType: 'internal_agent',
          kind: 'agent_reply', content: 'Postgres notification',
        });
      });
      const [item] = await notifications.list(localOwner, true);
      expect(item).toMatchObject({ body: 'Postgres notification' });
      await vi.waitFor(() => expect(crossReplica).toHaveBeenCalledWith(expect.objectContaining({
        type: 'notification.created', entityId: item.id,
      })));
      expect(await new NotificationService(second, {}).read(localOwner, item.id)).toEqual({ count: 1 });
      expect(await notifications.list(localOwner, true)).toEqual([]);
    } finally {
      unsubscribe();
    }

    const push = new NotificationService(second, vapidEnv());
    try {
      await push.subscribe(localOwner, subscription());
      expect(await first.query(reader => reader.find('pushSubscriptions'))).toMatchObject([{ endpoint }]);
      await push.unsubscribe(localOwner, endpoint);
      expect(await first.query(reader => reader.find('pushSubscriptions'))).toEqual([]);
    } finally {
      await push.close();
    }
  } finally {
    await Promise.all(stores.map(store => store.close()));
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
