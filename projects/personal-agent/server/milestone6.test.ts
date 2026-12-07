import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { widgetBlockId, type Agent, type Channel, type Message, type Run, type Subscription, type ThreadMessagePage } from '../shared/domain.js';
import { FakeHarnessAdapter, type HarnessStatus } from './boat.js';
import { Board, createThread } from './board.js';
import { ensurePersonalChannel } from './workspace.js';
import { CommitmentService } from './commitments.js';
import { decodeTopicSegment, emitAgentEvent, encodeTopicSegment, matchesTopic } from './events.js';
import { EventHandler } from './handler.js';
import { parseAgentCommand, parseSubscriptionOutcome } from './harness.js';
import { createApp } from './main.js';
import { migrations } from './migrate.mjs';
import { FileStore, localOwner, PostgresStore } from './store.js';

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const cleanup: (() => Promise<unknown>)[] = [];
const token = 'm6-owner-token';
const databaseUrl = process.env.PERSONAL_AGENT_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const backend = ['FileStore', 'PostgreSQL'] as const;
const topic = 'agent:local:watch:museum:triggered';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const fence = (tag: string, value: unknown) => ['```' + tag, JSON.stringify(value), '```'].join('\n');
const command = (opId: string, op: string, args: unknown) => fence('pa-cmd', { v: 1, opId, op, args });
const completed = (output: string): HarnessStatus => ({ state: 'completed', output });
const outcome = (value: unknown) => completed(fence('pa-outcome', value));
const need = <T>(value: T | undefined | null): T => {
  if (value == null) throw new Error('Expected a value.');
  return value;
};

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function directory() {
  const dir = await mkdtemp(join(tmpdir(), 'pa-m6-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function database() {
  const url = new URL(need(databaseUrl));
  const schema = 'pa_m6_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url.href });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  cleanup.push(async () => {
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  });
  url.searchParams.set('options', `-c search_path=${schema}`);
  return url.href;
}

async function openPostgres(url: string) {
  const store = await PostgresStore.open(url);
  cleanup.push(() => store.close());
  return store;
}

async function fixture(kind: typeof backend[number], respond?: (prompt: string) => HarnessStatus | undefined) {
  const url = kind === 'PostgreSQL' ? await database() : undefined;
  const store = url ? await openPostgres(url) : await FileStore.open(await directory());
  const adapter = new FakeHarnessAdapter(0, Date.now, respond);
  const submit = vi.spyOn(adapter, 'submit');
  const app = await createApp({ store, fake: adapter, env: { PERSONAL_AGENT_AUTH_TOKEN: token } });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP port.');
  const base = `http://127.0.0.1:${address.port}/api`;
  cleanup.push(async () => {
    await app.worker.stop();
    await app.voice.close();
    const closed = once(app.server, 'close');
    app.server.close();
    app.server.closeAllConnections();
    await closed;
    await app.notifications.close();
  });
  function request(path: string, method = 'GET', body?: unknown, auth = token, headers = new Headers()) {
    if (auth) headers.set('Authorization', 'Bearer ' + auth);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(base + path, { method, headers, body: JSON.stringify(body) });
  }
  async function json<T>(response: Promise<Response>, status = 200): Promise<T> {
    const received = await response;
    const value = await received.json();
    expect(received.status, JSON.stringify(value)).toBe(status);
    return value;
  }
  async function mcp(auth = token) {
    const response = await request('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'milestone6', version: '1' },
    } }, auth);
    const sessionId = need(response.headers.get('mcp-session-id'));
    await response.json();
    const rpc = (method: string, params?: unknown) => json<{ result?: { content?: { text: string }[]; tools?: { name: string }[] };
      error?: { code: number } }>(request('/mcp', 'POST', { jsonrpc: '2.0', id: 2, method, params }, auth,
      new Headers({ 'MCP-Session-Id': sessionId })));
    return {
      rpc,
      async call<T>(name: string, args: unknown) {
        const value = await rpc('tools/call', { name, arguments: args });
        const result: T = JSON.parse(need(value.result?.content?.[0]?.text));
        return result;
      },
    };
  }
  async function ticks(count = 5) {
    for (let i = 0; i < count; i++) await app.worker.tick();
  }
  async function due(id: string, slot: number) {
    await store.atomic(async writer => {
      const row = need(await writer.one('subscriptions', { id }));
      await writer.save('subscriptions', { ...row, nextDueAt: minutesAgo(slot) });
    });
  }
  async function member() {
    const { code } = await json<{ code: string }>(request('/channels/inbox/invites', 'POST', {}), 201);
    return json<{ token: string; user: { id: string } }>(request('/invites/accept', 'POST', { code, name: 'Sam' }, ''), 201);
  }
  async function frames(auth: string) {
    const abort = new AbortController();
    const response = await fetch(base + '/events', { signal: abort.signal, headers: { Authorization: 'Bearer ' + auth } });
    const stream = need(response.body).pipeThrough(new TextDecoderStream()).getReader();
    let data = '';
    const reading = (async () => {
      for (;;) {
        const frame = await stream.read();
        if (frame.done) return;
        data += frame.value;
      }
    })().catch(error => { if (!abort.signal.aborted) throw error; });
    cleanup.push(async () => { abort.abort(); await reading; });
    return () => data;
  }
  const root = (content: string, channelId = 'inbox', auth = token, uiBlocks?: unknown) =>
    json<Message>(request(`/channels/${channelId}/threads`, 'POST', { content, uiBlocks }, auth), 201);
  const reply = (threadId: string, content: string, auth = token) =>
    json<Message>(request(`/threads/${threadId}/messages`, 'POST', { content }, auth), 201);
  const messages = (threadId: string, auth = token) =>
    json<ThreadMessagePage>(request(`/threads/${threadId}/messages`, 'GET', undefined, auth)).then(page => page.messages);
  return { ...app, store, url, submit, request, json, root, reply, messages, mcp, member, frames, ticks, due };
}

const checker = {
  scheduleKind: 'interval', nextDueAt: new Date(Date.now() + 3_600_000).toISOString(), intervalSeconds: 300,
  action: { kind: 'run_worker', recipe: 'browse', instructions: 'Check the museum site', emitTopics: [topic] },
};
const judge = { topicPattern: topic, action: { kind: 'wake_main', instructions: 'Tell them tickets are available' } };
type Created = { subscriptions: Subscription[]; groupId?: string };

it('encodes literal topic segments and rejects mixed or malformed reserved fences', () => {
  const raw = 'foo:%3A:*';
  const encoded = encodeTopicSegment(raw);
  expect(encoded).toBe('foo%3A%253A%3A%2A');
  expect(decodeTopicSegment(encoded)).toBe(raw);
  expect(matchesTopic('board:channel:*:message', `board:channel:${encoded}:message`)).toBe(true);
  expect(matchesTopic('board:channel:%2A:message', 'board:channel:%2A:message')).toBe(true);
  for (const [pattern, value] of [['*:channel:*:message', 'board:channel:a:message'],
    ['board:*:message', 'board:channel:a:message'], ['board:channel:*:message', 'board:channel:%ab:message']]) {
    expect(matchesTopic(pattern, value)).toBe(false);
  }
  const cmd = command('one', 'memory.list', {});
  expect(parseAgentCommand('  ' + cmd + '\n')).toMatchObject({ op: 'memory.list' });
  expect(parseAgentCommand('Extra\n' + cmd)).toBeUndefined();
  expect(parseAgentCommand(cmd + '\n' + cmd)).toBeUndefined();
  expect(parseAgentCommand(command('one', 'memory.list', { forged: true }))).toBeUndefined();
  expect(parseSubscriptionOutcome('Extra\n' + fence('pa-outcome', { kind: 'no_change' }))).toBeUndefined();
});

for (const kind of backend) describe.skipIf(kind === 'PostgreSQL' && !databaseUrl)(kind, () => {
  it('completes a linked watch through the private conversation, a quiet tick, an event and a self-cancelling wake', async () => {
    let groupId = '';
    let workerOutcome: unknown = { kind: 'no_change' };
    const app = await fixture(kind, prompt => {
      if (prompt.startsWith('```pa-receipt')) {
        return completed(prompt.includes('"cancelled"') ? 'Two tickets are available. I stopped checking.' : 'I’ll check for tickets.');
      }
      if (prompt.startsWith('Return exactly one fenced pa-outcome')) return outcome(workerOutcome);
      if (prompt.includes('This wake can list')) return completed(command('stop', 'subscriptions.cancel', { groupId }));
      if (prompt.includes('Set a linked watch')) return completed(command('create', 'subscriptions.create', {
        group: { audience: 'shared_safe', subscriptions: [checker, judge] },
      }));
    });
    const root = await app.root('@main Set a linked watch');
    const threadId = need(root.threadId);
    await app.ticks();
    const initial = await app.messages(threadId);
    expect(initial.map(message => message.content)).toEqual(['@main Set a linked watch', 'I’ll check for tickets.']);
    const [sub1, sub2] = (await app.store.query(reader => reader.find('subscriptions')))
      .sort((a, b) => a.action.kind.localeCompare(b.action.kind));
    expect(sub1.action.kind).toBe('run_worker');
    groupId = need(sub1.groupId);
    expect(sub2.groupId).toBe(groupId);
    const [first, receipt] = app.submit.mock.calls.map(([, input]) => input);
    expect(receipt.prompt).toMatch(/^```pa-receipt\n/);
    const firstHandle = await app.submit.mock.results[0].value;
    expect(receipt.conversationId).toBe(firstHandle.conversationId);
    expect(receipt.correlationToken).not.toBe(first.correlationToken);

    const notices = () => app.store.query(reader => reader.find('notifications'));
    const before = await notices();
    await app.due(sub1.id, 9);
    await app.ticks();
    expect(await app.store.query(reader => reader.find('proactiveEvents', { topic }))).toEqual([]);
    expect(await app.store.query(reader => reader.find('runs', { purpose: 'wake_main' }))).toEqual([]);
    expect(await app.messages(threadId)).toEqual(initial);
    expect(await notices()).toEqual(before);

    workerOutcome = { kind: 'result', emit: { topic, payload: { count: 2 } } };
    await app.due(sub1.id, 4);
    await app.ticks(8);
    expect(await app.store.query(reader => reader.find('proactiveEvents', { topic }))).toMatchObject([{ chainDepth: 1, payload: { count: 2 } }]);
    expect(await app.store.query(reader => reader.find('runs', { purpose: 'wake_main' }))).toHaveLength(1);
    expect((await app.messages(threadId)).slice(2)).toMatchObject([{
      actorId: 'main-personal-agent', authorType: 'agent', kind: 'agent_reply', content: 'Two tickets are available. I stopped checking.', uiBlocks: [],
    }]);
    expect((await app.store.query(reader => reader.find('subscriptions'))).map(row => [row.status, row.nextDueAt]))
      .toEqual([['cancelled', undefined], ['cancelled', undefined]]);
    expect(await notices()).toHaveLength(before.length + 1);
    await app.ticks();
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: sub1.id }))).toHaveLength(2);
  });

  it('handles memory CAS, replay, conflicts, forgetting and private receipt isolation', async () => {
    const canary = 'private-secret-' + randomUUID();
    let phase = 'remember';
    let index = 0;
    const prompts: string[] = [];
    const sequences: Record<string, string[]> = {
      remember: [
        command('remember', 'memory.update', { slug: 'MEMORY.md', audience: 'owner_only', expectedVersion: 1, content: canary }),
        command('remember', 'memory.update', { slug: 'MEMORY.md', audience: 'owner_only', expectedVersion: 1, content: canary }),
        command('remember', 'memory.read', { slug: 'MEMORY.md' }),
        command('read', 'memory.read', { slug: 'MEMORY.md' }),
        'I’ll remember that.',
      ],
      forget: [
        command('stale', 'memory.update', { slug: 'MEMORY.md', audience: 'owner_only', expectedVersion: 1, content: '' }),
        command('read-new-version', 'memory.read', { slug: 'MEMORY.md' }),
        command('forget', 'memory.update', { slug: 'MEMORY.md', audience: 'owner_only', expectedVersion: 2, content: '' }),
        'I’ve forgotten that detail.',
      ],
      shared: [command('shared', 'memory.read', { slug: 'MEMORY.md' }), 'I don’t have memory to share here.'],
      exhausted: Array.from({ length: 5 }, (_, i) => command(`limit-${i}`, 'memory.list', {})),
    };
    const app = await fixture(kind, prompt => {
      prompts.push(prompt);
      return completed(need(sequences[phase][index++]));
    });
    const member = await app.member();
    const memberFrames = await app.frames(member.token);
    const ownerFrames = await app.frames(token);
    const personal = await app.json<Channel>(app.request('/channels/personal', 'POST'));
    const privatePost = await app.root('@main Remember that preference', personal.id);
    await app.ticks(11);
    const runId = need(privatePost.dispatchedAgents.at(0)?.runId);
    const commands = await app.store.query(reader => reader.find('runCommands', { runId }));
    expect(commands.map(item => item.opId)).toEqual(['remember', 'read']);
    expect(prompts[1]).toBe(prompts[2]);
    expect(prompts[3]).toContain('op_id_reused');
    expect(prompts[4]).toContain(canary);
    const publicJson = JSON.stringify(await app.json<Run>(app.request(`/runs/${runId}`)));
    const runFrames = await (await app.request(`/runs/${runId}/events?stream=1`)).text();
    expect(runFrames).toContain('event: run-end');
    for (const field of ['dispatchPacket', 'privateTurn', 'runGrant', 'pa-receipt', canary]) {
      expect(runFrames).not.toContain(field);
      expect(publicJson).not.toContain(field);
      expect(ownerFrames()).not.toContain(field);
      expect(memberFrames()).not.toContain(field);
    }
    await app.json(app.request(`/runs/${runId}`, 'GET', undefined, member.token), 403);
    const external = await app.json<Agent>(app.request('/agents', 'POST', { name: 'External', actorKind: 'external_agent' }), 201);
    const agent = await app.json<{ token: string }>(app.request(`/agents/${external.id}/tokens`, 'POST', { label: 'external' }), 201);
    await app.json(app.request(`/runs/${runId}`, 'GET', undefined, agent.token), 403);
    for (const denied of [member.token, agent.token]) {
      const api = await app.mcp(denied);
      const names = (await api.rpc('tools/list')).result?.tools?.map(tool => tool.name);
      expect(names).toContain('board_read_thread');
      expect(names?.some(name => /^(memory_|subscription_|event_emit)/.test(name))).toBe(false);
      expect((await api.rpc('tools/call', { name: 'memory_read', arguments: { slug: 'MEMORY.md' } })).error?.code).toBe(-32602);
    }
    await app.json(app.request('/brain'), 404);
    await app.json(app.request('/commitments'), 404);

    phase = 'shared';
    index = 0;
    const shared = await app.root('@main Read shared context');
    await app.ticks();
    expect(JSON.stringify(await app.messages(need(shared.threadId), member.token))).not.toContain(canary);
    expect(prompts.at(-1)).toContain('"status":404');
    expect(prompts.at(-1)).not.toContain(canary);

    phase = 'forget';
    index = 0;
    await app.reply(need(privatePost.threadId), '@main Forget that preference');
    await app.ticks(9);
    expect(prompts.at(-3)).toContain('"status":409');
    expect(await app.store.query(reader => reader.one('brainDocs', { slug: 'MEMORY.md' }))).toMatchObject({ content: '', version: 3 });

    phase = 'exhausted';
    index = 0;
    const limited = await app.reply(need(privatePost.threadId), '@main Check the turn limit');
    await app.ticks(12);
    expect((await app.messages(need(privatePost.threadId))).at(-1)?.content).toBe('I could not finish that request.');
    expect(await app.store.query(reader => reader.find('runCommands', { runId: limited.dispatchedAgents[0].runId }))).toHaveLength(4);
  });

  it('normalizes only human Board activity, coalesces bursts and suppresses direct-mention duplicates', async () => {
    let workerHeld = true;
    const app = await fixture(kind, prompt => prompt.startsWith('Return exactly one fenced pa-outcome')
      ? (workerHeld ? { state: 'running' } : outcome({ kind: 'no_change' })) : completed('Done.'));
    const root = await app.root('Checklist', 'inbox', token, [{
      type: 'checklist', title: 'Plans', items: [{ id: 'check', label: 'Confirm', done: false }],
    }]);
    const threadId = need(root.threadId);
    const mcp = await app.mcp();
    const { subscriptions: [ambient] } = await mcp.call<Created>('subscription_create', { subscription: {
      audience: 'shared_safe', destinationThreadId: threadId, topicPattern: 'board:channel:inbox:message',
      action: { kind: 'wake_main', instructions: 'Review relevant messages' },
    } });
    const { subscriptions: [widget] } = await mcp.call<Created>('subscription_create', { subscription: {
      audience: 'shared_safe', destinationThreadId: threadId, topicPattern: `board:thread:${threadId}:widget`,
      action: { kind: 'wake_main', instructions: 'Review changed checklist' },
    } });
    await app.reply(threadId, '@main Handle this directly');
    await app.ticks();
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: ambient.id }))).toEqual([]);
    await app.reply(threadId, 'Ambient update');
    const interaction = `/threads/${threadId}/widgets/${widgetBlockId(root.id, root.uiBlocks[0], 0)}/interact`;
    await app.json(app.request(interaction, 'POST', { action: 'toggle_checklist', patch: { itemId: 'check' } }), 201);
    await app.ticks();
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: [ambient.id, widget.id] }))).toHaveLength(2);
    const initialEvents = () => app.store.query(reader => reader.find('proactiveEvents'));
    expect((await initialEvents()).map(event => event.topic).sort()).toEqual([
      'board:channel:inbox:message', 'board:channel:inbox:message', 'board:channel:inbox:message', `board:thread:${threadId}:widget`,
    ].sort());

    const external = await app.json<Agent>(app.request('/agents', 'POST', { name: 'External updates', actorKind: 'external_agent' }), 201);
    const agent = await app.json<{ token: string }>(app.request(`/agents/${external.id}/tokens`, 'POST', { label: 'external' }), 201);
    const beforeAutomation = await initialEvents();
    await app.reply(threadId, 'Automated reply', agent.token);
    await app.json(app.request(interaction, 'POST', { action: 'toggle_checklist', patch: { itemId: 'check' } }, agent.token), 201);
    expect(await initialEvents()).toEqual(beforeAutomation);
    expect((await mcp.rpc('tools/call', { name: 'subscription_create', arguments: { subscription: {
      audience: 'shared_safe', destinationThreadId: threadId, topicPattern: 'board:channel:research:message', action: judge.action,
    } } })).result?.content?.[0]?.text).toContain('cannot manage');

    const { subscriptions: [worker] } = await mcp.call<Created>('subscription_create', { subscription: {
      audience: 'shared_safe', destinationThreadId: threadId, topicPattern: 'board:channel:inbox:message', action: checker.action,
    } });
    await app.reply(threadId, 'First');
    await app.ticks(1);
    await app.reply(threadId, 'Second');
    await app.reply(threadId, 'Third');
    await app.ticks(1);
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: worker.id })))
      .toMatchObject([{ state: 'running', coalescedCount: 2, latestEventId: expect.any(String) }]);
    workerHeld = false;
    await app.ticks(4);
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: worker.id }, { order: ['createdAt', 'id'] })))
      .toMatchObject([{ state: 'settled', coalescedCount: 2 }, { state: 'settled', coalescedCount: 0 }]);
  });

  it('blocks repeat subscriptions on a branch and rejects emission beyond depth three', async () => {
    const a = 'agent:local:a';
    const b = 'agent:local:b';
    const app = await fixture(kind, prompt => outcome({ kind: 'result',
      emit: { topic: prompt.includes('From A') ? b : a, payload: {} } }));
    const root = await app.root('Cycle check');
    const mcp = await app.mcp();
    for (const [pattern, emit, instructions] of [[a, b, 'From A'], [b, a, 'From B']]) {
      await mcp.call('subscription_create', { subscription: {
        audience: 'owner_only', topicPattern: pattern,
        action: { kind: 'run_worker', recipe: 'research', instructions, emitTopics: [emit] },
      } });
    }
    await mcp.call('event_emit', { topic: a, payload: {} });
    await app.ticks(9);
    expect(await app.store.query(reader => reader.find('eventMatches'))).toHaveLength(2);
    const [deep] = await app.store.query(reader => reader.find('proactiveEvents', { chainDepth: 2 }));
    const seed = { ...localOwner, topic: b, payload: {}, provenance: { origin: 'main', audience: 'owner_only' } as const };
    const third = await app.store.atomic(writer => emitAgentEvent(writer, { ...seed, sourceKey: 'third', causationEventId: deep.id, chainDepth: 3 }));
    await expect(app.store.atomic(writer => emitAgentEvent(writer, { ...seed, sourceKey: 'fourth', causationEventId: third.id, chainDepth: 4 })))
      .rejects.toThrow('Invalid agent event');
    expect(await app.messages(need(root.threadId))).toHaveLength(1);
  });

  it('delivers once across concurrent claims, preserves mute and rate limits, and stops watches idempotently', async () => {
    const app = await fixture(kind);
    const member = await app.member();
    const root = await app.root('Reminders and watches');
    const threadId = need(root.threadId);
    const api = await app.mcp();
    const direct = { kind: 'direct', title: 'Reminder', message: 'Renew the museum pass.' };
    const { subscriptions: [onceSub] } = await api.call<Created>('subscription_create', { subscription: {
      audience: 'shared_safe', destinationThreadId: threadId, scheduleKind: 'once', nextDueAt: minutesAgo(1), action: direct,
    } });
    const other = new EventHandler(app.url ? await openPostgres(app.url) : app.store);
    await Promise.all([app.handler.tick(), other.tick()]);
    expect(app.submit).not.toHaveBeenCalled();
    const first = await app.store.query(reader => reader.one('eventMatches', { subscriptionId: onceSub.id }));
    expect(first).toMatchObject({ state: 'settled', messageId: expect.any(String) });
    expect(await app.store.query(reader => reader.find('notifications', { messageId: first?.messageId }))).toHaveLength(1);

    await app.json(app.request(`/threads/${threadId}/prefs`, 'PATCH', { muteLevel: 'none' }));
    const { groupId } = await api.call<Created>('subscription_create', { group: {
      audience: 'shared_safe', destinationThreadId: threadId,
      subscriptions: [1, 2, 3].map(() => ({ scheduleKind: 'interval', intervalSeconds: 300, nextDueAt: minutesAgo(1), action: direct })),
    } });
    await app.ticks(2);
    const replies = (await app.messages(threadId)).slice(1);
    expect(replies).toHaveLength(3);
    const [deferred] = await app.store.query(reader => reader.find('eventMatches', { state: 'delivery_pending' }));
    expect(Date.parse(deferred.availableAt)).toBeGreaterThan(Date.now());
    const alert = replies.find(message => message.uiBlocks.some(block => block.type === 'stop_watching'));
    const i = need(alert).uiBlocks.findIndex(block => block.type === 'stop_watching');
    const path = `/threads/${threadId}/widgets/${widgetBlockId(need(alert).id, need(alert).uiBlocks[i], i)}/interact`;
    const click = { action: 'stop_watching', patch: {} };
    await app.json(app.request(path, 'POST', click, member.token), 403);
    await app.json(app.request(`/threads/${threadId}/widgets/blk_${root.id}_0/interact`, 'POST', click), 404);
    await app.json(app.request(`/threads/${threadId}/messages`, 'POST', { uiBlocks: [{ type: 'stop_watching' }] }), 400);
    const stopped = await app.json<Message>(app.request(path, 'POST', click), 201);
    expect(stopped.uiBlocks[i]).toMatchObject({ state: { stopped: true, stoppedBy: localOwner.ownerId } });
    expect(await app.json(app.request(path, 'POST', click), 201)).toEqual(stopped);
    expect((await app.messages(threadId)).find(message => message.id === stopped.id)).toEqual(stopped);
    expect((await app.store.query(reader => reader.find('subscriptions', { groupId }))).map(sub => sub.status))
      .toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(await app.store.query(reader => reader.one('eventMatches', { id: deferred.id }))).toMatchObject({ state: 'suppressed' });
    const { subscriptions: [expired] } = await api.call<Created>('subscription_create', { subscription: {
      audience: 'shared_safe', destinationThreadId: threadId, scheduleKind: 'once', nextDueAt: minutesAgo(1), expiresAt: minutesAgo(2), action: direct,
    } });
    await app.ticks(2);
    expect(await app.store.query(reader => reader.one('subscriptions', { id: expired.id }))).toMatchObject({ status: 'expired' });
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: expired.id }))).toEqual([]);
    expect(await app.store.query(reader => reader.find('notifications', { messageId: stopped.id }))).toEqual([]);
    expect(await app.store.query(reader => reader.find('proactiveEvents', { topic: `board:thread:${threadId}:widget` }))).toEqual([]);
  });

  it('escalates on the third lookup failure or an uncertain result and discards cancelled or revoked workers', async () => {
    let response: HarnessStatus = outcome({ kind: 'could_not_verify', failure: { kind: 'lookup_failed', detail: 'Lookup timed out' } });
    let memberCommand = '';
    const app = await fixture(kind, prompt => {
      if (prompt.startsWith('Return exactly one fenced pa-outcome')) return response;
      if (!prompt.startsWith('```pa-receipt') && prompt.includes('Set the member watch')) return completed(memberCommand);
      return completed('Done.');
    });
    const api = await app.mcp();
    const addWorker = async () => (await api.call<Created>('subscription_create', { subscription: { ...checker, audience: 'owner_only' } })).subscriptions[0];
    const worker = await addWorker();
    for (const slot of [9, 8, 7]) {
      await app.due(worker.id, slot);
      await app.ticks(4);
      const messages = await app.messages(worker.destinationThreadId);
      expect(messages).toHaveLength(slot === 7 ? 1 : 0);
    }
    expect(await app.store.query(reader => reader.one('subscriptions', { id: worker.id })))
      .toMatchObject({ lookupFailures: 3, status: 'waiting_on_human' });
    expect((await app.messages(worker.destinationThreadId))[0].content).toContain("Couldn't verify");
    response = outcome({ kind: 'could_not_verify', failure: { kind: 'uncertain_side_effect', detail: 'No confirmation' } });
    const uncertain = await addWorker();
    await app.due(uncertain.id, 6);
    await app.ticks(4);
    expect(await app.store.query(reader => reader.one('subscriptions', { id: uncertain.id }))).toMatchObject({ status: 'waiting_on_human' });

    const bad = await addWorker();
    response = outcome({ kind: 'result', emit: { topic: 'agent:local:undeclared', payload: {} } });
    await app.due(bad.id, 5);
    await app.ticks(4);
    response = completed(command('worker-forgery', 'memory.list', {}));
    await app.due(bad.id, 4);
    await app.ticks(4);
    expect(await app.store.query(reader => reader.one('subscriptions', { id: bad.id }))).toMatchObject({ lookupFailures: 2 });
    expect(await app.store.query(reader => reader.find('runCommands'))).toEqual([]);

    const cancel = await addWorker();
    response = { state: 'running' };
    await app.due(cancel.id, 3);
    await app.ticks(2);
    await api.call('subscription_cancel', { id: cancel.id });
    response = outcome({ kind: 'result', emit: { topic, payload: {} } });
    await app.ticks(4);
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: cancel.id })))
      .toMatchObject([{ state: 'suppressed' }]);

    const member = await app.member();
    await app.json(app.request('/channels/inbox/agents/main-personal-agent/policy', 'PUT', { invokePolicy: 'channel_members' }));
    memberCommand = command('member-watch', 'subscriptions.create', { subscription: {
      ...checker, audience: 'shared_safe',
      action: { ...checker.action, emitTopics: [`agent:${member.user.id}:notice`] },
    } });
    await app.root('@main Set the member watch', 'inbox', member.token);
    await app.ticks();
    const revoked = need(await app.store.query(reader => reader.one('subscriptions', { ownerId: member.user.id })));
    await app.due(revoked.id, 2);
    response = { state: 'running' };
    await app.ticks(2);
    await app.json(app.request(`/channels/inbox/members/${member.user.id}`, 'DELETE'));
    response = outcome({ kind: 'result', emit: { topic: `agent:${member.user.id}:notice`, payload: {} } });
    await app.ticks(4);
    expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: revoked.id })))
      .toMatchObject([{ state: 'suppressed' }]);
    expect((await app.store.query(reader => reader.find('proactiveEvents'))).filter(event => event.topic.startsWith('agent:'))).toEqual([]);
  });
});

it('upgrades M4 and M5 file snapshots once and attributes historical deliveries to Main', async () => {
  const dir = await directory();
  const file = join(dir, 'state.json');
  const snapshot = () => readFile(file, 'utf8').then(json => z.record(z.string(), z.unknown()).parse(JSON.parse(json)));
  const oldStore = await FileStore.open(dir);
  const legacy = new CommitmentService(oldStore);
  const common = { title: 'Museum', instructions: 'Renew the museum pass.', audience: 'owner_only' } as const;
  const reminder = await legacy.create(localOwner, { ...common, kind: 'reminder', requestKey: 'reminder', nextDueAt: minutesAgo(1) });
  await legacy.processDue();
  const watch = await legacy.create(localOwner, {
    ...common, kind: 'watch', targetId: 'main-dev', requestKey: 'watch', intervalSeconds: 300, nextDueAt: minutesAgo(1),
  });
  const [delivered] = await oldStore.query(reader => reader.find('messages', { threadId: reminder.threadId }));
  await oldStore.atomic(writer => writer.save('messages', {
    ...delivered, authorName: 'Commitments', authorType: 'system', actorType: 'system', actorId: 'system', kind: 'system',
  }));
  const state = await snapshot();
  for (const key of ['eventSchemaVersion', 'subscriptions', 'eventMatches', 'proactiveEvents', 'runCommands']) delete state[key];
  await writeFile(file, JSON.stringify(state));
  const store = await FileStore.open(dir);
  const upgraded = await FileStore.open(dir);
  expect(await upgraded.query(reader => reader.find('subscriptions'))).toHaveLength(2);
  expect(await upgraded.query(reader => reader.one('subscriptions', { legacyCommitmentId: watch.id })))
    .toMatchObject({ status: 'waiting_on_human', action: { kind: 'wake_main' } });
  await new EventHandler(store).tick();
  expect(await store.query(reader => reader.find('eventMatches'))).toEqual([]);
  const board = new Board(store);
  expect((await board.messages(localOwner, reminder.threadId)).messages).toMatchObject([
    { authorName: 'Main', actorId: 'main-personal-agent', kind: 'agent_reply' },
  ]);

  for (const key of ['commitments', 'commitmentOccurrences', 'brainDocs', 'workerTasks']) delete state[key];
  await writeFile(file, JSON.stringify(state));
  expect(await (await FileStore.open(dir)).query(reader => reader.find('subscriptions'))).toEqual([]);
  expect((await snapshot()).eventSchemaVersion).toBe(1);
});

it.skipIf(!databaseUrl)('applies migration 010 to an actual 009 database and skips the old open occurrence until it settles', async () => {
  const url = await database();
  const pool = new pg.Pool({ connectionString: url });
  cleanup.push(() => pool.end());
  await pool.query('CREATE TABLE personal_agent_migrations (version integer PRIMARY KEY)');
  for (const [index, migration] of migrations.slice(0, 9).entries()) {
    await pool.query(await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8'));
    await pool.query('INSERT INTO personal_agent_migrations (version) VALUES ($1)', [index + 1]);
  }
  await pool.query(`
    INSERT INTO targets (id, workspace_id, name, adapter, harness, handle)
      VALUES ('main-personal-agent', 'default', 'Main', 'fake', 'pi', 'main'),
        ('main-dev', 'default', 'Main Dev', 'fake', 'pi', 'main-dev');
    INSERT INTO channels (id, workspace_id, owner_id, slug, name)
      VALUES ('legacy-channel', 'default', 'local', 'legacy', 'Legacy');
    INSERT INTO channel_members (channel_id, user_id, role) VALUES ('legacy-channel', 'local', 'owner');
    INSERT INTO threads (id, workspace_id, owner_id, channel_id, root_message_id)
      VALUES ('legacy-thread', 'default', 'local', 'legacy-channel', 'legacy-message');
    INSERT INTO messages (id, channel_id, thread_id, author_type, author_name, content, kind, actor_type)
      VALUES ('legacy-message', 'legacy-channel', 'legacy-thread', 'system', 'Commitments', 'Historical reminder', 'system', 'system');
    INSERT INTO runs (id, workspace_id, owner_id, channel_id, thread_id, target_id, adapter, harness,
      status, correlation_token, input, purpose)
      VALUES ('legacy-watch-run', 'default', 'local', 'legacy-channel', 'legacy-thread',
        'main-personal-agent', 'fake', 'pi', 'queued', 'legacy-token', 'Old watch', 'watch');
    INSERT INTO commitments (id, workspace_id, owner_id, thread_id, target_id, kind, audience, title, instructions,
      status, next_due_at, interval_seconds, request_key)
      VALUES ('legacy-reminder', 'default', 'local', 'legacy-thread', 'main-personal-agent', 'reminder',
        'shared_safe', 'Reminder', 'Historical reminder', 'done', NULL, NULL, 'reminder'),
        ('legacy-watch', 'default', 'local', 'legacy-thread', 'main-personal-agent', 'watch',
        'shared_safe', 'Watch', 'Old watch', 'active', now() - interval '1 minute', 300, 'watch'),
        ('legacy-other-watch', 'default', 'local', 'legacy-thread', 'main-dev', 'watch',
        'shared_safe', 'Other watch', 'Old watch', 'active', now() - interval '1 minute', 300, 'other');
    INSERT INTO commitment_occurrences (id, commitment_id, scheduled_for, state, message_id, watch_run_id)
      VALUES ('legacy-delivery', 'legacy-reminder', now() - interval '1 minute', 'settled', 'legacy-message', NULL),
        ('legacy-running', 'legacy-watch', now() - interval '6 minutes', 'queued', NULL, 'legacy-watch-run');
  `);
  const store = await openPostgres(url);
  const adapter = new FakeHarnessAdapter(0, Date.now, () => outcome({ kind: 'done', summary: 'The old watch finished.' }));
  const app = await createApp({ store, fake: adapter });
  cleanup.push(() => app.notifications.close());
  await app.handler.tick();
  expect(await store.query(reader => reader.find('proactiveEvents'))).toEqual([]);
  expect(await store.query(reader => reader.one('runs', { id: 'legacy-watch-run' }))).toMatchObject({ chainDepth: 0, commandRound: 0 });
  for (let i = 0; i < 4; i++) await app.worker.tick();
  expect(await store.query(reader => reader.one('subscriptions', { id: 'legacy-watch' }))).toMatchObject({ status: 'done' });
  expect(await store.query(reader => reader.one('subscriptions', { id: 'legacy-other-watch' }))).toMatchObject({ status: 'waiting_on_human' });
  expect(await store.query(reader => reader.find('proactiveEvents'))).toEqual([]);
  const board = new Board(store);
  expect((await board.messages(localOwner, 'legacy-thread')).messages).toMatchObject([
    { content: 'Historical reminder', authorName: 'Main' }, { content: 'The old watch finished.', authorName: 'Main' },
  ]);
});

it('hardens steering isolation, Personal backfill delivery, default wake fake, offset expiry, coalesced follow-up, and failed wakes', async () => {
  let hold = true;
  let wakeStatus: HarnessStatus = { state: 'completed', output: '' };
  let observedPrompts: string[] = [];
  const app = await fixture('FileStore', prompt => {
    observedPrompts.push(prompt);
    if (prompt.includes('"purpose":"wake_main"')) return wakeStatus;
    if (hold) return { state: 'running' };
    return completed('Finished.');
  });
  const { code } = await app.json<{ code: string }>(app.request('/channels/inbox/invites', 'POST', {}), 201);
  const member = await app.json<{ token: string }>(app.request('/invites/accept', 'POST', { code, name: 'Alex' }, ''), 201);
  await app.json(app.request('/channels/inbox/agents/main-personal-agent/policy', 'PUT', { invokePolicy: 'channel_members' }));

  const ownerMsg = await app.json<Message>(app.request('/channels/inbox/threads', 'POST', { content: '@main start owner run' }), 201);
  const ownerRunId = need(ownerMsg.dispatchedAgents[0]?.runId);
  await app.ticks(1);
  await app.json(app.request(`/runs/${ownerRunId}/steer`, 'POST', { message: 'hijack' }, member.token), 403);
  const memberMsg = await app.json<Message>(app.request(`/threads/${ownerMsg.threadId}/messages`, 'POST',
    { content: '@main member mention' }, member.token), 201);
  expect(memberMsg.dispatchedAgents[0]?.status).toBe('received');
  expect(memberMsg.dispatchedAgents[0]?.runId).not.toBe(ownerRunId);
  hold = false;
  await app.ticks(4);

  const api = await app.mcp();
  const root = await app.json<Message>(app.request('/channels/inbox/threads', 'POST', { content: 'Wake test thread' }), 201);
  const threadId = need(root.threadId);
  const { subscriptions: [offsetExpired] } = await api.call<Created>('subscription_create', { subscription: {
    audience: 'shared_safe', destinationThreadId: threadId, scheduleKind: 'once', nextDueAt: minutesAgo(1),
    expiresAt: new Date(Date.now() - 120_000).toISOString().replace('Z', '+00:00'),
    action: { kind: 'direct', title: 'Offset', message: 'Expired' },
  } });
  await app.ticks(2);
  expect(await app.store.query(reader => reader.one('subscriptions', { id: offsetExpired.id }))).toMatchObject({ status: 'expired' });

  wakeStatus = { state: 'failed', error: 'Remote timeout' };
  const { subscriptions: [failedOnce] } = await api.call<Created>('subscription_create', { subscription: {
    audience: 'shared_safe', destinationThreadId: threadId, scheduleKind: 'once', nextDueAt: minutesAgo(1),
    action: { kind: 'wake_main', instructions: 'Run once' },
  } });
  await app.ticks(4);
  expect(await app.store.query(reader => reader.one('subscriptions', { id: failedOnce.id }))).toMatchObject({ status: 'waiting_on_human' });

  wakeStatus = { state: 'running' };
  observedPrompts = [];
  const { subscriptions: [listener] } = await api.call<Created>('subscription_create', { subscription: {
    audience: 'shared_safe', destinationThreadId: threadId, topicPattern: 'board:channel:inbox:message',
    sourceChannelId: 'inbox', action: { kind: 'wake_main', instructions: 'Watch messages' },
  } });
  await app.json(app.request(`/threads/${threadId}/messages`, 'POST', { content: 'first burst message' }), 201);
  await app.ticks(2);
  await app.json(app.request(`/threads/${threadId}/messages`, 'POST', { content: 'second trigger message' }), 201);
  await app.ticks(1);
  wakeStatus = { state: 'completed', output: '' };
  await app.ticks(6);
  expect(observedPrompts.some(prompt => prompt.includes('second trigger message'))).toBe(true);
  expect(await app.store.query(reader => reader.find('eventMatches', { subscriptionId: listener.id, state: 'settled' }))).toHaveLength(2);

  const defaultAdapter = new FakeHarnessAdapter(0);
  const handle = await defaultAdapter.submit(
    need(await app.store.query(reader => reader.one('targets', { id: 'main-personal-agent' }))),
    { prompt: 'Control-Plane Brief\n{"purpose":"wake_main","audience":"owner_only"}\nSecret canary', correlationToken: 'c1' },
  );
  const defaultResult = await defaultAdapter.status(handle);
  expect(defaultResult).toMatchObject({ state: 'completed', output: 'Proactive check complete.' });
  expect(JSON.stringify(defaultResult)).not.toContain('Secret canary');

  const dir = await directory();
  const old = await FileStore.open(dir);
  const personal = await old.atomic(writer => ensurePersonalChannel(writer, localOwner));
  const pThread = await old.atomic(writer => createThread(writer, localOwner, personal.id, localOwner.ownerId, { reserveRoot: false }));
  await old.atomic(writer => writer.save('commitments', {
    ...localOwner, id: 'personal-shared-rem', threadId: pThread.id, targetId: 'main-personal-agent',
    audience: 'shared_safe', kind: 'reminder', title: 'Private ping', instructions: 'Still delivers after upgrade.',
    status: 'active', nextDueAt: minutesAgo(1), lookupFailures: 0, requestKey: 'personal-shared-rem',
    createdAt: minutesAgo(5), updatedAt: minutesAgo(5),
  }));
  const file = join(dir, 'state.json');
  const raw = JSON.parse(await readFile(file, 'utf8'));
  delete raw.eventSchemaVersion;
  raw.subscriptions = [];
  await writeFile(file, JSON.stringify(raw));
  const upgraded = await FileStore.open(dir);
  const upgradedHandler = new EventHandler(upgraded);
  await upgradedHandler.tick();
  expect(await upgraded.query(reader => reader.one('subscriptions', { id: 'personal-shared-rem' }))).toMatchObject({
    audience: 'owner_only', status: 'done',
  });
  expect((await new Board(upgraded).messages(localOwner, pThread.id)).messages).toMatchObject([
    { content: 'Still delivers after upgrade.', authorName: 'Main' },
  ]);
}, 15_000);

it('saves and recalls memory in inbox without audience field, tolerates brief preamble, and self-corrects invalid pa-cmd', async () => {
  const seenPrompts: string[] = [];
  let step = 0;
  const responses = [
    'Sure, saving that.\n```pa-cmd\n{"opId":"bad-1","op":"memory.update","args":{"slug":"MEMORY.md"}}\n```',
    'Let me fix that.\n```pa-cmd\n{"opId":"save-1","op":"memory.update","args":{"slug":"MEMORY.md","expectedVersion":1,"content":"Prefers aisle seats."}}\n```',
    'Saved! I will remember you prefer aisle seats.',
    'You prefer aisle seats.',
  ];
  const app = await fixture('FileStore', prompt => {
    seenPrompts.push(prompt);
    return completed(need(responses[step++]));
  });

  const first = await app.root('@main Remember I prefer aisle seats.');
  await app.ticks(10);
  expect(seenPrompts[0]).toContain('"slug":"MEMORY.md","version":1,"audience":"shared_safe"');
  expect(seenPrompts[1]).toContain('"status":400');
  expect(seenPrompts[2]).toContain('"ok":true');
  expect((await app.messages(need(first.threadId))).at(-1)?.content).toBe('Saved! I will remember you prefer aisle seats.');
  expect(await app.store.query(reader => reader.one('brainDocs', { slug: 'MEMORY.md' }))).toMatchObject({
    content: 'Prefers aisle seats.', version: 2, audience: 'shared_safe',
  });

  const second = await app.root('@main What are my flight preferences?');
  await app.ticks(4);
  expect(seenPrompts[3]).toContain('Prefers aisle seats.');
  expect((await app.messages(need(second.threadId))).at(-1)?.content).toBe('You prefer aisle seats.');
}, 15_000);
