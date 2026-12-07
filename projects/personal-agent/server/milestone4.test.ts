import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import type { Agent, ChannelSurface, Message, Notification, Run, ThreadMessagePage, VoiceCall, VoiceSession } from '../shared/domain.js';
import { createApp } from './main.js';
import { FakeHarnessAdapter } from './boat.js';

const owner = 'owner-test-token';
const agentId = 'main-personal-agent';
const directories: string[] = [];
const disposals: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function listen(server: Server | WebSocketServer) {
  if ('listen' in server) server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port.');
  return '127.0.0.1:' + address.port;
}

async function setup(options: Parameters<typeof createApp>[0] = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pa-m4-'));
  directories.push(directory);
  const app = await createApp({ ...options, env: {
    NODE_ENV: 'production', PERSONAL_AGENT_AUTH_TOKEN: owner, PERSONAL_AGENT_DATA_DIR: directory,
    ...options.env,
  } });
  const host = await listen(app.server);
  disposals.push(async () => {
    await app.voice.close();
    await app.worker.stop();
    const closed = once(app.server, 'close');
    app.server.close();
    app.server.closeAllConnections();
    await closed;
    await app.notifications.close();
  });

  function request(path: string, method = 'GET', body?: unknown, token = owner, additionalHeaders?: HeadersInit) {
    const headers = new Headers(additionalHeaders);
    if (token) headers.set('Authorization', 'Bearer ' + token);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(`http://${host}/api${path}`, { method, headers, body: JSON.stringify(body) });
  }

  async function invite(channelId = 'inbox') {
    const { code } = await read<{ code: string }>(await request(`/channels/${channelId}/invites`, 'POST', {}), 201);
    return read<{ token: string; user: { id: string } }>(await request('/invites/accept', 'POST', { code, name: 'Alex' }, ''), 201);
  }
  return { ...app, host, request, invite };
}

async function read<T = unknown>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

const surfaces = '/channels/inbox/surfaces';
const computer = `/agents/${agentId}/computer`;

async function watch(host: string, token: string) {
  const abort = new AbortController();
  const response = await fetch(`http://${host}/api/events`, {
    headers: { Authorization: 'Bearer ' + token }, signal: abort.signal,
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Expected SSE stream.');
  const decoder = new TextDecoder();
  let frames = '';
  const reading = (async () => {
    while (true) {
      const current = await reader.read();
      if (current.done) break;
      frames += decoder.decode(current.value, { stream: true });
    }
  })().catch(error => { if (!abort.signal.aborted) throw error; });
  disposals.push(async () => { abort.abort(); await reading; });
  return () => frames;
}

it('merges concurrent whiteboard operations, versions all changes, and scopes live CRUD events to members', async () => {
  const { host, request, invite } = await setup();
  const member = await invite();
  const frames = await watch(host, member.token);
  const board = await read<ChannelSurface>(await request(surfaces, 'POST', { kind: 'whiteboard', title: 'Planning' }), 201);
  expect(board).toMatchObject({ version: 1, createdBy: 'local', state: { items: [] } });
  const path = `${surfaces}/${board.id}`;
  const note = { id: 'one', kind: 'note', text: 'Start here', x: 8, y: 8 };
  const box = { id: 'two', kind: 'box', x: 100, y: 30, width: 150, height: 50 };
  await Promise.all([note, box].map(async item => read(await request(path, 'PATCH', { patch: { items: [item] } }, member.token))));
  const [updated] = await read<ChannelSurface[]>(await request(surfaces));
  expect(updated.state.items).toEqual(expect.arrayContaining([note, box]));
  expect(updated).toMatchObject({ version: 3, updatedBy: member.user.id });
  const racing = await Promise.all(['First edit', 'Second edit'].map(title => request(path, 'PATCH', { expectedVersion: 3, title })));
  expect(racing.map(item => item.status).sort()).toEqual([200, 409]);
  expect((await request(path, 'PATCH', { patch: { items: [{ ...note, x: 'bad' }] } })).status).toBe(400);
  const hidden = await read<ChannelSurface>(await request('/channels/research/surfaces', 'POST', {
    kind: 'microrepo', title: 'Private', state: { url: 'https://example.test/preview', branch: 'main' },
  }), 201);
  const hiddenPath = `/channels/research/surfaces/${hidden.id}`;
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    const target = method === 'GET' || method === 'POST' ? '/channels/research/surfaces' : hiddenPath;
    const body = method === 'POST' ? { title: 'Denied', kind: 'html_app' } : method === 'PATCH' ? { title: 'Denied' } : undefined;
    expect((await request(target, method, body, member.token)).status).toBe(404);
  }
  expect((await request(`${surfaces}/${hidden.id}`, 'DELETE')).status).toBe(404);
  expect((await request(surfaces, 'POST', { kind: 'boat_computer', title: 'Leaky', state: { desktopUrl: 'https://example.test' } })).status).toBe(400);
  const app = await read<ChannelSurface>(await request(surfaces, 'POST', {
    kind: 'html_app', title: 'Counter', state: { html: '<p>Counter</p>', state: { count: 1 } },
  }), 201);
  expect(await read(await request(`${surfaces}/${app.id}`, 'PATCH', { patch: { state: { label: 'Count' } } }))).toMatchObject({
    state: { html: '<p>Counter</p>', state: { count: 1, label: 'Count' } },
  });
  await read(await request(path, 'DELETE'));
  await vi.waitFor(() => {
    expect(frames()).toContain('event: surface.updated');
    expect(frames()).toContain(board.id);
    expect(frames()).toContain(app.id);
  });
  expect(frames()).not.toContain(hidden.id);
  expect(await read(await request(surfaces))).toEqual([expect.objectContaining({ id: app.id })]);
});

it('limits agent MCP surface tools to token grants and supports updates from external and internal agents', async () => {
  const { request, invite } = await setup();
  const friend = await invite();
  const target = await read<Agent>(await request('/agents', 'POST', { name: 'External', actorKind: 'external_agent' }, friend.token), 201);

  async function toolsFor(id: string, ownerToken: string) {
    const { token } = await read<{ token: string }>(await request(`/agents/${id}/tokens`, 'POST', { allowedChannelIds: ['inbox'] }, ownerToken), 201);
    const init = await request('/mcp', 'POST', {
      jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Test', version: '1' } },
    }, token);
    expect(init.status).toBe(200);
    const session = init.headers.get('mcp-session-id');
    if (!session) throw new Error('Expected MCP session.');
    return async (name: string, args: unknown) => {
      const result = await read<{ result: { isError?: boolean; content: { text: string }[] } }>(await request('/mcp', 'POST',
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, token, { 'MCP-Session-Id': session }));
      return { isError: result.result.isError, value: result.result.isError ? result.result.content[0].text : JSON.parse(result.result.content[0].text) };
    };
  }
  const external = await toolsFor(target.id, friend.token);
  const internal = await toolsFor(agentId, owner);
  expect(await external('board_list_surfaces', { channelId: 'research' })).toMatchObject({ isError: true });
  const created = await external('board_upsert_surface', { channelId: 'inbox', kind: 'microrepo', title: 'Demo',
    state: { url: 'https://example.test', branch: 'main' } });
  expect(created.value).toMatchObject({ createdBy: target.id, version: 1 });
  const revised = await internal('board_upsert_surface', { channelId: 'inbox', surfaceId: created.value.id, kind: 'microrepo',
    title: 'Demo', patch: { commit: 'abc123', port: 8080 }, expectedVersion: 1 });
  expect(revised.value).toMatchObject({ updatedBy: agentId, version: 2, state: { url: 'https://example.test', port: 8080, commit: 'abc123' } });
  expect(await external('board_list_surfaces', { channelId: 'inbox' })).toMatchObject({ value: [revised.value] });
});

it('wakes Boat for desktop, falls back to inspection, hosts with /host, and refuses invited members', async () => {
  let state = 'archived';
  let fallback = false;
  const calls: { path?: string; method?: string; authorization?: string; body: unknown }[] = [];
  const boat = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    calls.push({ path: request.url, method: request.method, authorization: request.headers.authorization, body: raw && JSON.parse(raw) });
    response.setHeader('Content-Type', 'application/json');
    if (request.url?.endsWith('/resume')) state = 'idle';
    if (request.url?.endsWith('/desktop') && fallback) response.writeHead(404);
    response.end(JSON.stringify(request.url?.endsWith('/desktop') ? fallback ? {} : { desktopUrl: 'https://desktop.example.test/?_token=desktop' }
      : request.url?.endsWith('/host') ? { url: 'https://port.example.test/', port: 5173 }
      : { sandbox: { state, desktopUrl: 'https://desktop.example.test/fallback' } }));
  });
  const host = await listen(boat);
  disposals.push(() => new Promise(resolve => boat.close(resolve)));
  const { request, invite } = await setup({ env: {
    PERSONAL_AGENT_HARNESS: 'boat', BOAT_API_URL: `http://${host}`, BOAT_API_KEY: 'test-boat-key', BOAT_PERSONAL_SANDBOX_ID: 'bx_test',
  } });
  const member = await invite();
  expect(await read(await request(computer))).toEqual({ sandboxId: 'bx_test', state: 'archived', desktopAvailable: true });
  const originalCount = calls.length;
  for (const [path, method, body] of [
    [computer, 'GET', undefined], [computer + '/wake', 'POST', undefined],
    [computer + '/desktop', 'POST', undefined], [computer + '/host-port', 'POST', { port: 5173 }],
  ] as const) {
    expect((await request(path, method, body, member.token)).status).toBe(403);
  }
  expect(calls).toHaveLength(originalCount);
  expect(await read(await request(computer + '/desktop', 'POST'))).toMatchObject({ url: 'https://desktop.example.test/?_token=desktop' });
  expect(calls.some(call => call.path?.endsWith('/resume'))).toBe(true);
  fallback = true;
  expect(await read(await request(computer + '/desktop', 'POST'))).toMatchObject({ url: 'https://desktop.example.test/fallback' });
  const body = { port: 5173, public: true, title: 'Vite', localhost: true };
  expect(await read(await request(computer + '/host-port', 'POST', { ...body, channelId: 'inbox' }), 201)).toMatchObject({
    port: 5173, url: 'https://port.example.test/', surface: { kind: 'microrepo', title: 'Vite', state: { port: 5173 } },
  });
  expect(calls.at(-1)).toMatchObject({ path: '/sandboxes/bx_test/host', method: 'POST', authorization: 'Bearer test-boat-key', body });
  expect(await read(await request(surfaces, 'GET', undefined, member.token))).toEqual([expect.objectContaining({ kind: 'microrepo' })]);
  expect((await request(computer + '/host-port', 'POST', { port: 1, channelId: 'inbox' })).status).toBe(400);
});

function received(socket: WebSocket) {
  const frames: unknown[] = [];
  socket.on('message', data => frames.push(JSON.parse(data.toString())));
  return frames;
}

function rejected(url: string, options?: WebSocket.ClientOptions) {
  return new Promise<number | undefined>((resolve, reject) => {
    const socket = new WebSocket(url, options);
    socket.once('unexpected-response', (request, response) => {
      response.resume();
      request.destroy();
      resolve(response.statusCode);
    });
    socket.once('error', reject);
    socket.once('open', () => { socket.close(); reject(new Error('Upgrade unexpectedly succeeded.')); });
  });
}

it('syncs Gemini Live with thread replies, task results, and warm-run transcript history', async () => {
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const providerHost = await listen(upstream);
  disposals.push(() => new Promise((resolve, reject) => {
    for (const socket of upstream.clients) socket.terminate();
    upstream.close(error => error ? reject(error) : resolve(undefined));
  }));
  const providerFrames: unknown[] = [];
  upstream.on('connection', socket => {
    socket.on('message', data => {
      const frame = JSON.parse(data.toString());
      providerFrames.push(frame);
      if (frame.realtimeInput?.audioStreamEnd) socket.send(JSON.stringify({
        serverContent: { inputTranscription: { text: 'Goodbye' }, turnComplete: true },
      }));
    });
  });
  let time = Date.now();
  let taskShouldFail = true;
  const fake = new FakeHarnessAdapter(1000, () => time, () => taskShouldFail
    ? { state: 'failed', error: 'The notes could not be opened.' }
    : { state: 'completed', output: 'The preview is ready.', uiBlocks: [{ type: 'checklist', title: 'Preview checks', items: [] }] });
  const submit = vi.spyOn(fake, 'submit');
  const steer = vi.spyOn(fake, 'steer');
  const { host, request, invite, worker, store } = await setup({ fake,
    env: { GEMINI_API_KEY: 'gemini-server-only', GEMINI_LIVE_MODEL: 'mock-model' },
    voice: { upstreamUrl: `ws://${providerHost}/mock`, clock: () => time },
  });
  await worker.stop();
  const member = await invite();
  const path = '/voice/sessions';
  const start = { channelId: 'inbox', agentId };
  expect(await read(await request('/voice/config'))).toEqual({ enabled: true, provider: 'gemini_live', model: 'mock-model' });
  expect((await request(path, 'POST', start, member.token)).status).toBe(403);
  expect((await request(path, 'POST', { ...start, channelId: 'research' }, member.token)).status).toBe(404);
  const opened = await read<VoiceSession>(await request(path, 'POST', start), 201);
  expect(opened.call).toMatchObject({ status: 'active', threadId: opened.threadId, messageId: opened.messageId });
  expect(JSON.stringify(opened)).not.toContain('gemini-server-only');
  expect((await request(path, 'POST', start)).status).toBe(409);
  expect((await request(path + '/' + opened.call.id + '/end', 'POST', undefined, member.token)).status).toBe(404);
  expect(await read<Notification[]>(await request('/notifications', 'GET', undefined, member.token))).toEqual(
    [expect.objectContaining({ kind: 'thread_root', messageId: opened.messageId })],
  );
  expect(await rejected(`ws://${host}/api/voice/ws?sessionId=${opened.call.id}&ticket=invalid`)).toBe(401);
  expect(await rejected(`ws://${host}${opened.wsPath}`, { origin: 'https://wrong.example.test' })).toBe(403);

  const incoming = once(upstream, 'connection');
  const client = new WebSocket(`ws://${host}${opened.wsPath}`);
  const clientFrames = received(client);
  await incoming;
  const provider = [...upstream.clients][0];
  if (!provider) throw new Error('Expected upstream connection.');
  expect(await rejected(`ws://${host}${opened.wsPath}`)).toBe(401);
  await vi.waitFor(() => expect(providerFrames).toContainEqual({ setup: expect.objectContaining({
    model: 'models/mock-model', generationConfig: { responseModalities: ['AUDIO'] },
    inputAudioTranscription: {}, outputAudioTranscription: {},
    systemInstruction: { parts: [{ text: expect.stringMatching(/You are Main .*one unified assistant[\s\S]*Always speak in first person[\s\S]*Never mention a background agent/) }] },
    tools: [{ functionDeclarations: [
      expect.objectContaining({ name: 'post_thread_reply' }),
      expect.objectContaining({ name: 'add_whiteboard_note' }),
      expect.objectContaining({ name: 'run_task', parameters: {
        type: 'OBJECT', properties: { instruction: { type: 'STRING', description: 'Clear, self-contained task instruction to execute.' } },
        required: ['instruction'],
      } }),
    ] }],
  }) }));
  const threadPath = `/threads/${opened.threadId}`;
  const firstText = 'Joining the thread while the call connects';
  await read(await request(threadPath + '/messages', 'POST', { content: firstText }, member.token), 201);
  expect(providerFrames).not.toContainEqual({ realtimeInput: { text: expect.stringContaining(firstText) } });
  provider.send(JSON.stringify({ setupComplete: {} }));
  await vi.waitFor(() => {
    expect(clientFrames).toContainEqual({ type: 'ready' });
    expect(providerFrames).toContainEqual({ realtimeInput: { text: expect.stringMatching(new RegExp(`^\\[THREAD UPDATE\\].*Alex.*${firstText}`)) } });
  });
  client.send(JSON.stringify({ type: 'audio', data: 'AAA=' }));
  client.send(JSON.stringify({ type: 'text', text: 'Keep this decision' }));
  await vi.waitFor(() => expect(providerFrames).toEqual(expect.arrayContaining([
    { realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: 'AAA=' } } },
    { realtimeInput: { text: 'Keep this decision' } },
  ])));

  provider.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Add a note' } } }));
  provider.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'On it.' }, modelTurn: {
    parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } }],
  } } }));
  provider.send(JSON.stringify({ serverContent: { interrupted: true, turnComplete: true } }));
  provider.send(JSON.stringify({ toolCall: { functionCalls: [
    { id: 'reply', name: 'post_thread_reply', args: { content: 'Decision posted' } },
    { id: 'note', name: 'add_whiteboard_note', args: { title: 'Decision', text: 'Keep the preview', color: 'moss' } },
    { id: 'cached', name: 'delegate_to_agent', args: { instruction: 'Open the notes' } },
  ] } }));
  await vi.waitFor(() => expect(providerFrames).toContainEqual({ toolResponse: { functionResponses: [
    { id: 'reply', name: 'post_thread_reply', response: { result: { messageId: expect.any(String) } } },
    { id: 'note', name: 'add_whiteboard_note', response: { result: { surfaceId: expect.any(String) } } },
    { id: 'cached', name: 'delegate_to_agent', response: { result: { runId: expect.any(String), status: 'received' } } },
  ] } }));
  expect(clientFrames).toEqual(expect.arrayContaining([
    { type: 'audio', data: 'AAA=' }, { type: 'interrupted' }, { type: 'tool', name: 'run_task', status: 'running' },
    { type: 'transcript', line: expect.objectContaining({ text: 'On it.', speaker: 'agent' }) },
  ]));
  expect(await read(await request(surfaces))).toMatchObject([{ kind: 'whiteboard', state: { items: [
    { kind: 'note', title: 'Decision', text: 'Keep the preview' },
  ] } }]);

  const taskStatus = (status: string) => ({ type: 'tool', name: 'run_task', status });
  expect(clientFrames).not.toContainEqual(taskStatus('completed'));
  await vi.waitFor(async () => expect(await store.query(reader => reader.one('runs', {
    threadId: opened.threadId, status: 'running',
  }))).toBeDefined());
  time += 1000;
  await worker.tick();
  await vi.waitFor(() => {
    expect(clientFrames).toContainEqual({ ...taskStatus('failed'), detail: 'The notes could not be opened.' });
    expect(providerFrames).toContainEqual({ realtimeInput: { text: expect.stringContaining(
      '[INTERNAL UPDATE] Your task could not complete (failed: The notes could not be opened.)',
    ) } });
  });

  taskShouldFail = false;
  provider.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Use the preview settings we just discussed.' } } }));
  provider.send(JSON.stringify({ toolCall: { functionCalls: [
    { id: 'task', name: 'run_task', args: { instruction: 'Check the preview' } },
  ] } }));
  await vi.waitFor(async () => {
    expect(submit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      prompt: expect.stringMatching(/continuing your own live voice conversation[\s\S]*"speaker":"caller","text":"Use the preview settings we just discussed\."/),
    }));
    expect(await store.query(reader => reader.one('runs', { threadId: opened.threadId, status: 'running' }))).toBeDefined();
  });
  expect(clientFrames).not.toContainEqual(taskStatus('completed'));
  provider.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Check the mobile layout too.' }, turnComplete: true } }));
  provider.send(JSON.stringify({ toolCall: { functionCalls: [
    { id: 'steer', name: 'run_task', args: { instruction: 'Include the mobile layout' } },
  ] } }));
  await vi.waitFor(() => {
    expect(steer).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Check the mobile layout too.'));
    expect(providerFrames).toContainEqual({ toolResponse: { functionResponses: [
      { id: 'steer', name: 'run_task', response: { result: { runId: expect.any(String), status: 'steered' } } },
    ] } });
  });
  const midCallReply = 'I can confirm the mobile layout';
  await read(await request(threadPath + '/messages', 'POST', { content: midCallReply }, member.token), 201);
  await vi.waitFor(() => expect(providerFrames).toContainEqual({
    realtimeInput: { text: expect.stringMatching(new RegExp(`^\\[THREAD UPDATE\\].*Alex.*${midCallReply}`)) },
  }));
  time += 1000;
  await worker.tick();
  await vi.waitFor(() => {
    expect(providerFrames).toContainEqual({ realtimeInput: { text: expect.stringMatching(
      /^\[INTERNAL UPDATE\].*\nThe preview is ready\.\nInteractive cards posted: Preview checks/,
    ) } });
    expect(clientFrames.filter(frame => JSON.stringify(frame) === JSON.stringify(taskStatus('completed')))).toHaveLength(1);
  });
  provider.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'One last detail: ship it on Tuesday.' }, turnComplete: true } }));
  const closed = once(client, 'close');
  await vi.waitFor(() => expect(clientFrames).toContainEqual({ type: 'transcript', line: expect.objectContaining({
    text: expect.stringContaining('ship it on Tuesday'),
  }) }));
  const updates = providerFrames.map(frame => JSON.stringify(frame)).filter(frame => frame.includes('[INTERNAL UPDATE]') || frame.includes('[THREAD UPDATE]'));
  expect(updates.filter(frame => frame.includes('The preview is ready.'))).toHaveLength(1);
  expect(updates.join('\n')).not.toMatch(/Decision posted|Working on:|Your task finished:/);
  client.send(JSON.stringify({ type: 'end' }));
  await closed;
  expect(providerFrames).toContainEqual({ realtimeInput: { audioStreamEnd: true } });
  const ended = await read<VoiceCall>(await request(path + '/' + opened.call.id + '/end', 'POST'));
  expect(ended).toMatchObject({ status: 'ended', transcript: expect.arrayContaining([
    expect.objectContaining({ speaker: 'agent', text: 'On it.' }),
    expect.objectContaining({ speaker: 'caller', text: 'Goodbye' }),
  ]) });
  const page = await read<ThreadMessagePage>(await request(`/threads/${opened.threadId}/messages`));
  expect(page.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: opened.messageId, kind: 'call', callMeta: { status: 'ended', transcript: ended.transcript,
      agentName: 'Main', startedAt: ended.startedAt, endedAt: ended.endedAt } }),
    expect.objectContaining({ kind: 'agent_reply', actorId: agentId, content: 'Decision posted' }),
    expect.objectContaining({ kind: 'system', authorName: 'Main', content: 'Working on: Check the preview',
      dispatchedAgents: [expect.objectContaining({ agentId })] }),
    expect.objectContaining({ kind: 'agent_reply', actorId: agentId, content: 'The preview is ready.' }),
  ]));

  const followup = await read<Message>(await request(threadPath + '/messages', 'POST', { content: `@${agentId} what did we decide?` }), 201);
  const followupId = followup.dispatchedAgents[0]?.runId;
  await vi.waitFor(async () => {
    const run = await store.query(reader => reader.one('runs', { id: followupId, threadId: opened.threadId }));
    expect(run?.dispatchPacket).toContain('unseen thread history');
    expect(run?.dispatchPacket).toContain('Earlier voice conversation');
    expect(run?.dispatchPacket).toContain('ship it on Tuesday');
    expect(run?.dispatchPacket).toContain('Goodbye');
  });
  expect(await read<Run>(await request(`/runs/${followupId}`))).not.toHaveProperty('voiceContext');
  await read(await request(threadPath + '/messages', 'POST', { content: 'I was here' }, member.token), 201);
  await read(await request(threadPath + '/resolve', 'POST'));
  await read(await request(`/channels/inbox/agents/${agentId}/policy`, 'PUT', { invokePolicy: 'channel_members' }));
  const replyCall = await read<VoiceSession>(await request(path, 'POST', {
    ...start, threadId: opened.threadId,
  }, member.token), 201);
  expect(replyCall).toMatchObject({ threadId: opened.threadId, call: { startedBy: member.user.id } });
  expect((await read<{ messages: Message[] }>(await request(threadPath + '/messages'))).messages)
    .toContainEqual(expect.objectContaining({ id: replyCall.messageId, parentMessageId: opened.messageId, kind: 'call' }));
  expect(await read(await request('/channels/inbox/threads'))).toEqual([expect.objectContaining({ id: opened.threadId })]);
  expect((await read<Notification[]>(await request('/notifications'))).some(notification =>
    notification.kind === 'thread_reply' && notification.messageId === replyCall.messageId)).toBe(true);
  time += 60_001;
  expect(await rejected(`ws://${host}${replyCall.wsPath}`)).toBe(401);
  expect(await read(await request(path + '/' + replyCall.call.id + '/end', 'POST', undefined, member.token))).toMatchObject({ status: 'ended' });
  await worker.stop();
}, 15000);
