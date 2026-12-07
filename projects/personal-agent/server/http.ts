import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { agentHarnesses, isActive, machineTypes, widgetActions, type AgentUpdate, type Data, type Scope } from '../shared/domain.js';
import {
  brainSlugSchema, brainUpdateSchema, commitmentActionSchema, commitmentFiltersSchema, commitmentInputSchema, workerInputSchema,
} from '../shared/domain.js';
import type { BrainService } from './brain.js';
import type { CommitmentService } from './commitments.js';
import type { WorkerTaskService } from './workers.js';
import { HttpError, publicRun, type RunService } from './runs.js';
import { muteLevels, threadStatuses, type Board } from './board.js';
import type { NotificationService } from './notifications.js';
import { hostPortInput, type ComputerService } from './computer.js';
import { parseInput, surfaceCreate, surfaceUpdate, type SurfaceService } from './surfaces.js';
import { sessionInput, type VoiceService } from './voice.js';
import { principal } from './access.js';
import type { AuthProvider } from './auth.js';
import { body, choice, json, object, required, textField } from './http-io.js';
import { inboxStatuses, type Multiplayer } from './multiplayer.js';
import type { Workspace } from './workspace.js';

function agentPatch(data: Data): AgentUpdate {
  const patch: AgentUpdate = {};
  const name = textField(data, 'name', { max: 100 });
  const description = textField(data, 'description', { allowEmpty: true });
  const harness = choice(data, 'harness', agentHarnesses);
  const sandboxId = textField(data, 'sandboxId', { max: 200 });
  if (name !== undefined) patch.name = name;
  if (description !== undefined) patch.description = description;
  if (harness !== undefined) patch.harness = harness;
  if (sandboxId !== undefined) patch.sandboxId = sandboxId;
  if (data.enabled !== undefined) {
    if (typeof data.enabled !== 'boolean') throw new HttpError(400, 'enabled must be a boolean.');
    patch.enabled = data.enabled;
  }
  if (data.config !== undefined) {
    const config = object(data.config);
    patch.config = {};
    for (const key of ['model', 'reasoningEffort'] as const) {
      if (config[key] === undefined) continue;
      patch.config[key] = config[key] === null ? null : textField(config, key, { max: 200 });
    }
  }
  return patch;
}

function integer(value: unknown, key: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, `Invalid ${key}.`);
  }
  return value;
}

async function streamEvents(
  response: ServerResponse, runs: RunService, scope: Scope, id: string, after: number, authenticate: () => Promise<Scope | null>,
) {
  let snapshot = await runs.events(scope, id, after);
  const closed = new AbortController();
  response.once('close', () => closed.abort());
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.write(': connected\n\n');
  let heartbeat = Date.now();
  try {
    while (!closed.signal.aborted) {
      for (const event of snapshot.events) {
        const ready = response.write(`id: ${event.seq}\nevent: run-event\ndata: ${JSON.stringify(event)}\n\n`);
        after = event.seq;
        if (!ready) {
          await once(response, 'drain', { signal: closed.signal });
        }
      }
      if (!isActive(snapshot.run)) {
        response.write(`event: run-end\ndata: ${JSON.stringify(publicRun(snapshot.run))}\n\n`);
        break;
      }
      if (Date.now() - heartbeat >= 15000) {
        response.write(': heartbeat\n\n');
        heartbeat = Date.now();
      }
      await setTimeout(100, undefined, { signal: closed.signal });
      const current = await authenticate();
      if (!current) break;
      snapshot = await runs.events(current, id, after);
    }
  } catch (error) {
    if (!closed.signal.aborted && !(error instanceof HttpError && error.statusCode === 404)) throw error;
  } finally {
    response.end();
  }
}

function readPrefs(data: Data) {
  const muteLevel = choice(data, 'muteLevel', muteLevels);
  const lastReadAt = textField(data, 'lastReadAt', { max: 40 });
  if (lastReadAt && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(lastReadAt) ||
      !Number.isFinite(Date.parse(lastReadAt)) || lastReadAt.startsWith('0000-') ||
      new Date(lastReadAt).toISOString().slice(0, 19) !== lastReadAt.slice(0, 19))) throw new HttpError(400, 'Invalid lastReadAt.');
  return { ...(muteLevel ? { muteLevel } : {}), ...(lastReadAt ? { lastReadAt } : {}) };
}

function boardStream(request: IncomingMessage, response: ServerResponse, board: Board, scope: Scope, authenticate: () => Promise<Scope | null>) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const send = (frame: string) => {
    if (response.destroyed) return;
    if (response.writableLength > 256 * 1024) response.destroy();
    else response.write(frame);
  };
  send('retry: 1500\nevent: ready\ndata: {}\n\n');
  if (response.destroyed) return;
  const last = request.headers['last-event-id'];
  let queue = Promise.resolve();
  let pending = 0;
  const unsubscribe = board.events.subscribe(scope, typeof last === 'string' ? last : undefined, event => {
    if (response.destroyed) return;
    if (pending >= 256) {
      response.destroy();
      return;
    }
    pending++;
    queue = queue.then(async () => {
      if (response.destroyed) return;
      const current = await authenticate();
      if (!current) {
        response.end();
        return;
      }
      if (!await board.seesEvent(current, event)) return;
      send(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }).catch(() => response.destroy()).then(() => { pending--; });
  }, true);
  const heartbeat = setInterval(() => send(': heartbeat\n\n'), 15_000);
  heartbeat.unref();
  response.once('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

export function createApi(auth: AuthProvider, workspace: Workspace, runs: RunService, board: Board, notifications: NotificationService,
  multiplayer: Multiplayer, surfaces: SurfaceService, computer: ComputerService, voice: VoiceService,
  { brain, commitments, workers }: { brain: BrainService; commitments: CommitmentService; workers: WorkerTaskService }) {
  const inviteAttempts = new Map<string, number>();
  let windowStart = Date.now();
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname === '/api/invites/accept' && request.method === 'POST') {
      if (Date.now() - windowStart >= 60_000) {
        inviteAttempts.clear();
        windowStart = Date.now();
      }
      const ip = request.socket.remoteAddress ?? '';
      const attempts = inviteAttempts.get(ip) ?? 0;
      if (attempts >= 20 || (!attempts && inviteAttempts.size >= 10_000)) {
        response.setHeader('Retry-After', '60');
        throw new HttpError(429, 'Too many invite attempts. Try again in a minute.');
      }
      inviteAttempts.set(ip, attempts + 1);
      const data = await body(request);
      const existing = request.headers.authorization ? await auth.authenticate(request) : null;
      const code = required(data, 'code', 128);
      const name = existing ? textField(data, 'name', { max: 100 }) : required(data, 'name', 100);
      return json(response, await multiplayer.acceptInvite(code, name, existing ?? undefined), 201);
    }
    const authenticate = () => auth.authenticate(request);
    const scope = await authenticate();
    if (!scope) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, 'A valid workspace token is required.');
    }
    const parts = url.pathname.split('/').slice(2);
    const [resource, id, action] = parts;
    const method = request.method;
    const collection = parts.length === 1;
    const item = parts.length === 2 && !!id;
    const subresource = parts.length === 3 && !!id;

    switch (resource) {
      case 'brain':
        if (collection && method === 'GET') return json(response, await brain.list(scope));
        if (item && (method === 'GET' || method === 'PUT')) {
          const slug = parseInput(brainSlugSchema, id);
          if (method === 'GET') return json(response, await brain.get(scope, slug));
          return json(response, await brain.update(scope, slug, parseInput(brainUpdateSchema, await body(request, 448))));
        }
        break;
      case 'commitments':
        if (collection && method === 'GET') return json(response, await commitments.list(scope, parseInput(commitmentFiltersSchema, {
          threadId: url.searchParams.get('threadId') ?? undefined, status: url.searchParams.get('status') ?? undefined,
        })));
        if (collection && method === 'POST') {
          return json(response, await commitments.create(scope, parseInput(commitmentInputSchema, await body(request, 128))), 201);
        }
        if (item && method === 'GET') return json(response, await commitments.get(scope, id));
        if (subresource && action === 'actions' && method === 'POST') {
          return json(response, await commitments.act(scope, id, parseInput(commitmentActionSchema, await body(request))));
        }
        break;
      case 'workers':
        if (item && id === 'delegate' && method === 'POST') {
          return json(response, await workers.delegate(scope, parseInput(workerInputSchema, await body(request, 128))), 202);
        }
        if (subresource && id === 'tasks' && method === 'GET') return json(response, await workers.getTask(scope, action));
        break;
      case 'events':
        if (collection && method === 'GET') return boardStream(request, response, board, scope, authenticate);
        break;
      case 'voice':
        if (item && id === 'config' && method === 'GET') return json(response, voice.config);
        if (item && id === 'sessions' && method === 'POST') {
          return json(response, await voice.start(scope, parseInput(sessionInput, await body(request))), 201);
        }
        if (id === 'sessions' && action && parts.length === 4 && parts[3] === 'end' && method === 'POST') {
          return json(response, await voice.end(scope, action));
        }
        break;
      case 'inbox':
        if (collection && method === 'GET') return json(response, await multiplayer.inbox(scope,
          url.searchParams.get('agentId') ?? undefined,
          choice({ status: url.searchParams.get('status') ?? undefined }, 'status', inboxStatuses)));
        if (subresource && action === 'ack' && method === 'POST') return json(response, await multiplayer.ackInbox(scope, id));
        break;
      case 'notifications':
        if (collection && method === 'GET') return json(response, await notifications.list(scope, url.searchParams.get('unreadOnly') === '1'));
        if (item && id === 'read-all' && method === 'POST') return json(response, await notifications.read(scope));
        if (subresource && action === 'read' && method === 'POST') return json(response, await notifications.read(scope, id));
        break;
      case 'push':
        if (item && id === 'config' && method === 'GET') return json(response, notifications.config());
        if (item && id === 'subscriptions' && (method === 'POST' || method === 'DELETE')) {
          const data = await body(request);
          const endpoint = required(data, 'endpoint', 4096);
          if (method === 'DELETE') return json(response, await notifications.unsubscribe(scope, endpoint));
          const keys = object(data.keys);
          return json(response, await notifications.subscribe(scope, {
            endpoint, p256dh: required(keys, 'p256dh', 128), auth: required(keys, 'auth', 64),
            userAgent: request.headers['user-agent']?.slice(0, 512),
          }), 201);
        }
        break;
      case 'threads':
        if (id && parts.length === 5 && action === 'widgets' && parts[3] && parts[4] === 'interact' && method === 'POST') {
          const data = await body(request, 128);
          const action = choice(data, 'action', widgetActions);
          if (!action) throw new HttpError(400, 'action is required.');
          return json(response, await runs.interact(scope, id, parts[3], {
            action, patch: object(data.patch), summary: textField(data, 'summary', { max: 500 }),
          }), 201);
        }
        if (subresource && action === 'messages' && method === 'GET') {
          const limit = integer(Number(url.searchParams.get('limit') ?? 50), 'limit');
          if (limit < 1 || limit > 100) throw new HttpError(400, 'limit must be between 1 and 100.');
          return json(response, await board.messages(scope, id, url.searchParams.get('before') ?? undefined, limit, url.searchParams.get('root') === '1'));
        }
        if (subresource && action === 'messages' && method === 'POST') {
          const data = await body(request, 128);
          return json(response, await runs.post(scope, {
            threadId: id, content: textField(data, 'content', { allowEmpty: true, max: 110000 }) ?? '',
            uiBlocks: data.uiBlocks, runId: textField(data, 'runId', { max: 100 }),
          }), 201);
        }
        if (subresource && (action === 'resolve' || action === 'reopen') && method === 'POST') {
          return json(response, await board.resolve(scope, id, action === 'resolve'));
        }
        if (subresource && action === 'prefs' && method === 'PATCH') {
          return json(response, await board.setThreadPrefs(scope, id, readPrefs(await body(request))));
        }
        break;
      case 'channels':
        if (item && id === 'personal' && method === 'POST') return json(response, await workspace.ensurePersonalChannel(scope));
        if (collection && method === 'GET') return json(response, await workspace.channels(scope));
        if (collection && method === 'POST') {
          const data = await body(request);
          const name = required(data, 'name', 100);
          const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
          if (!slug) throw new HttpError(400, 'Channel name must contain a letter or number (a-z, 0-9).');
          return json(response, await workspace.createChannel(scope, slug, {
            name, description: textField(data, 'description', { allowEmpty: true }) ?? '',
          }), 201);
        }
        if (subresource && action === 'surfaces') {
          if (method === 'GET') return json(response, await surfaces.list(scope, id));
          if (method === 'POST') return json(response, await surfaces.create(scope, id, parseInput(surfaceCreate, await body(request, 192))), 201);
        }
        if (id && action === 'surfaces' && parts[3] && parts.length === 4) {
          if (method === 'PATCH') return json(response, await surfaces.update(scope, id, parts[3], parseInput(surfaceUpdate, await body(request, 192))));
          if (method === 'DELETE') return json(response, await surfaces.remove(scope, id, parts[3]));
        }
        if (subresource && action === 'members') {
          if (method === 'GET') return json(response, await multiplayer.access(scope, id));
          if (method === 'POST' || method === 'PUT') await multiplayer.requireShareableChannel(scope, id);
        }
        if (id && parts[3] && parts.length === 4 && method === 'DELETE') {
          if (action === 'members') return json(response, await multiplayer.removeMember(scope, id, parts[3]));
          if (action === 'invites') return json(response, await multiplayer.revokeInvite(scope, id, parts[3]));
        }
        if (subresource && action === 'invites' && method === 'POST') {
          const data = await body(request, 64, true);
          const maxUses = integer(data.maxUses ?? 1, 'maxUses');
          const expiresInHours = data.expiresInHours;
          if (!maxUses || maxUses > 2147483647) throw new HttpError(400, 'Invalid maxUses.');
          if (expiresInHours !== undefined && (typeof expiresInHours !== 'number' ||
              !Number.isFinite(expiresInHours) || expiresInHours <= 0 || expiresInHours > 87600)) {
            throw new HttpError(400, 'Invalid expiresInHours.');
          }
          return json(response, await multiplayer.createInvite(scope, id, maxUses, expiresInHours), 201);
        }
        if (id && action === 'agents' && parts[3] && parts[4] === 'policy' && parts.length === 5 && method === 'PUT') {
          const invokePolicy = choice(await body(request), 'invokePolicy', ['owner_only', 'channel_members']);
          if (!invokePolicy) throw new HttpError(400, 'invokePolicy is required.');
          return json(response, await multiplayer.setPolicy(scope, id, parts[3], invokePolicy));
        }
        if (subresource && action === 'messages' && method === 'GET') {
          return json(response, await workspace.messages(scope, id));
        }
        if (subresource && action === 'threads' && method === 'GET') {
          const status = choice({ status: url.searchParams.get('status') ?? 'open' }, 'status', threadStatuses) ?? 'open';
          return json(response, await board.threads(scope, id, status));
        }
        if (subresource && action === 'threads' && method === 'POST') {
          const data = await body(request, 128);
          return json(response, await runs.post(scope, {
            channelId: id, content: textField(data, 'content', { allowEmpty: true, max: 110000 }) ?? '',
            uiBlocks: data.uiBlocks, runId: textField(data, 'runId', { max: 100 }),
          }), 201);
        }
        if (subresource && action === 'prefs' && method === 'GET') {
          return json(response, await board.channelPrefs(scope, id));
        }
        if (subresource && action === 'prefs' && method === 'PATCH') {
          return json(response, await board.setChannelPrefs(scope, id, readPrefs(await body(request))));
        }
        break;
      case 'targets':
      case 'agents':
        if (collection && method === 'GET') {
          response.setHeader('X-Agent-Mode', workspace.mode);
          response.setHeader('X-Workspace-User', scope.ownerId);
          response.setHeader('X-Workspace-Role', principal(scope).role);
          response.setHeader('X-Workspace-Actor', principal(scope).actorType);
          return json(response, await workspace.agents(scope));
        }
        if (resource === 'targets') break;
        if (subresource && action === 'computer' && method === 'GET') return json(response, await computer.inspect(scope, id));
        if (id && action === 'computer' && parts.length === 4 && method === 'POST') {
          if (parts[3] === 'desktop' || parts[3] === 'wake') return json(response, await computer.desktop(scope, id, parts[3] === 'wake'));
          if (parts[3] === 'host-port') return json(response, await computer.host(scope, id, parseInput(hostPortInput, await body(request))), 201);
        }

        if (collection && method === 'POST') {
          const data = await body(request);
          return json(response, await workspace.createAgent(scope, {
            name: required(data, 'name', 100),
            actorKind: choice(data, 'actorKind', ['internal_agent', 'external_agent']),
            harness: data.actorKind === 'external_agent' && data.harness === 'mcp' ? undefined : choice(data, 'harness', agentHarnesses),
            description: textField(data, 'description', { allowEmpty: true }),
            model: textField(data, 'model', { allowEmpty: true, max: 200 })?.trim(),
            sandboxMode: choice(data, 'sandboxMode', ['new', 'existing'] as const),
            sandboxId: textField(data, 'sandboxId', { max: 200 }),
            machineType: choice(data, 'machineType', machineTypes),
          }), 201);
        }
        if (subresource && action === 'tokens') {
          if (method === 'GET') return json(response, await multiplayer.tokens(scope, id));
          if (method === 'POST') {
            const data = await body(request, 64, true);
            const ids = data.allowedChannelIds;
            if (ids !== undefined && (!Array.isArray(ids) || ids.length > 100 || !ids.every(
              (value: unknown) => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)))) {
              throw new HttpError(400, 'Invalid allowedChannelIds.');
            }
            return json(response, await multiplayer.mintToken(scope, id,
              textField(data, 'label', { max: 100, allowEmpty: true }) ?? '', ids && [...new Set<string>(ids)]), 201);
          }
        }
        if (id && action === 'tokens' && parts[3] && parts.length === 4 && method === 'DELETE') {
          return json(response, await multiplayer.revokeToken(scope, id, parts[3]));
        }
        if (item && method === 'PATCH') {
          return json(response, await workspace.updateAgent(scope, id, agentPatch(await body(request))));
        }
        break;
      case 'runs':
        if (collection && method === 'GET') {
          return json(response, (await runs.list(scope, {
            channelId: url.searchParams.get('channelId') ?? undefined,
            threadId: url.searchParams.get('threadId') ?? undefined,
            parentRunId: url.searchParams.get('parentRunId') ?? undefined,
            status: url.searchParams.get('status') ?? undefined,
            active: url.searchParams.get('active') === '1',
          })).map(publicRun));
        }
        if (collection && method === 'POST') {
          const data = await body(request);
          if (data.newConversation !== undefined && typeof data.newConversation !== 'boolean') {
            throw new HttpError(400, 'newConversation must be a boolean.');
          }
          return json(response, publicRun(await runs.submitRun(scope, {
            newConversation: data.newConversation === true ? true : undefined,
            channelId: required(data, 'channelId', 100), input: required(data, 'input'),
            agentId: textField(data, 'agentId', { max: 100 }) ?? textField(data, 'targetId', { max: 100 }),
            parentRunId: textField(data, 'parentRunId', { max: 100 }),
            idempotencyKey: textField(data, 'idempotencyKey', { max: 200 }),
          })), 202);
        }
        if (item && method === 'GET') return json(response, publicRun(await runs.get(scope, id)));
        if (subresource && method === 'POST' && action === 'steer') {
          return json(response, publicRun(await runs.steerRun(scope, id, required(await body(request), 'message'))));
        }
        if (subresource && method === 'POST' && action === 'cancel') {
          return json(response, publicRun(await runs.cancelRun(scope, id)));
        }
        if (subresource && method === 'GET' && action === 'events') {
          const streaming = url.searchParams.get('stream') === '1' || request.headers.accept?.includes('text/event-stream');
          const after = integer(Number(url.searchParams.get('after') ?? (streaming ? request.headers['last-event-id'] : undefined) ?? 0), 'event cursor');
          if (streaming) return streamEvents(response, runs, scope, id, after, authenticate);
          return json(response, (await runs.events(scope, id, after)).events);
        }
        break;
    }
    throw new HttpError(404, 'API route not found.');
  };
}
