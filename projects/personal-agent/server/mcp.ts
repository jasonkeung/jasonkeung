import { workerInputSchema } from '../shared/domain.js';
import { BrainConflict } from './brain.js';
import { executeAgentCommand } from './commands.js';
import { commandArgs, mainAgentId, type AgentCommand } from './harness.js';
import { proactiveLock, type Store } from './store.js';
import type { WorkerTaskService } from './workers.js';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { widgetActions, type Scope } from '../shared/domain.js';
import { principal } from './access.js';
import { tokenHash, type AuthProvider } from './auth.js';
import { threadStatuses, type Board } from './board.js';
import { HttpError } from './http-error.js';
import { json, readJson } from './http-io.js';
import { inboxStatuses, type Multiplayer } from './multiplayer.js';
import type { RunService } from './runs.js';
import type { Workspace } from './workspace.js';
import { surfaceCreate, surfaceUpdate, type SurfaceService } from './surfaces.js';
import { blockSchema } from './widgets.js';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const sessionLifetime = 60 * 60 * 1000;
const loopbackHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const identifier = z.string().min(1).max(200).regex(/^[^\0]+$/);
const content = z.string().max(110000).regex(/^[^\0]*$/).optional();
const uiBlocks = z.array(blockSchema).max(32).optional();
const params = z.record(z.string(), z.unknown());
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string().min(1),
  params: params.optional(),
});
const call = z.object({ name: z.string(), arguments: params.optional() });
const initialize = z.object({
  protocolVersion: z.string(),
  capabilities: params,
  clientInfo: z.object({ name: z.string(), version: z.string() }),
});

function tool<T extends z.ZodType>(name: string, description: string, schema: T, run: (scope: Scope, input: z.infer<T>) => unknown) {
  const { $schema: _schema, ...inputSchema } = z.toJSONSchema(schema);
  return { definition: { name, description, inputSchema }, invoke: (scope: Scope, data: unknown) => run(scope, schema.parse(data)) };
}

function boardTools(workspace: Workspace, board: Board, runs: RunService, multiplayer: Multiplayer, surfaces: SurfaceService) {
  return [
    tool('board_whoami', 'Identify the current workspace actor and channel scope.', z.strictObject({}), scope => principal(scope)),
    tool('board_list_channels', 'List the channels available to the current actor.', z.strictObject({}), scope => workspace.channels(scope)),
    tool('board_list_threads', 'List channel threads by resolution status.', z.strictObject({ channelId: identifier, status: z.enum(threadStatuses).optional() }),
      (scope, { channelId, status = 'open' }) => board.threads(scope, channelId, status)),
    tool('board_read_thread', 'Read a thread root, a page of replies and current widget states.', z.strictObject({
      threadId: identifier, before: identifier.optional(), limit: z.number().int().min(1).max(100).optional(),
    }), async (scope, { threadId, before, limit }) => {
      const { messages: replies, ...page } = await board.messages(scope, threadId, before, limit, false, true);
      return { ...page, replies };
    }),
    tool('board_post_message', 'Start a thread with text or validated UI blocks.', z.strictObject({ channelId: identifier, content, uiBlocks }),
      (scope, input) => runs.post(scope, { ...input, content: input.content ?? '' })),
    tool('board_post_reply', 'Reply to a thread with text or validated UI blocks.', z.strictObject({ threadId: identifier, content, uiBlocks }),
      (scope, input) => runs.post(scope, { ...input, content: input.content ?? '' })),
    tool('board_resolve_thread', 'Resolve or reopen a thread.', z.strictObject({ threadId: identifier, resolved: z.boolean() }),
      (scope, { threadId, resolved }) => board.resolve(scope, threadId, resolved)),
    tool('board_interact_widget', 'Apply a validated action to an interactive widget.', z.strictObject({
      threadId: identifier, blockId: identifier, action: z.enum(widgetActions), patch: params, summary: z.string().trim().min(1).max(500).optional(),
    }), (scope, { threadId, blockId, ...input }) => runs.interact(scope, threadId, blockId, input)),
    tool('board_list_surfaces', 'List persistent surfaces on a channel.', z.strictObject({ channelId: identifier }),
      (scope, { channelId }) => surfaces.list(scope, channelId)),
    tool('board_upsert_surface', 'Create or update a whiteboard, HTML app, or microrepo preview. Whiteboard patches accept items (upserts), removeIds, and clear.',
      surfaceCreate.extend({
        channelId: identifier, surfaceId: identifier.optional(), kind: z.enum(['whiteboard', 'html_app', 'microrepo']),
        expectedVersion: surfaceUpdate.shape.expectedVersion,
      }), (scope, { channelId, surfaceId, kind, expectedVersion, ...input }) => surfaceId
        ? surfaces.update(scope, channelId, surfaceId, { ...input, expectedVersion }, kind)
        : surfaces.create(scope, channelId, { ...input, kind })),
    tool('board_get_inbox', 'List mentions of external agents available to the current actor.', z.strictObject({
      agentId: identifier.optional(), status: z.enum(inboxStatuses).optional(),
    }), (scope, { agentId, status }) => multiplayer.inbox(scope, agentId, status)),
    tool('board_ack_inbox', 'Acknowledge an external agent inbox item.', z.strictObject({ inboxId: identifier }),
      (scope, { inboxId }) => multiplayer.ackInbox(scope, inboxId)),
  ];
}

function controlPlaneTools(store: Store, workers: WorkerTaskService) {
  function run(scope: Scope, command: AgentCommand) {
    return store.atomic(async writer => {
      await proactiveLock(writer);
      return executeAgentCommand(writer, {
        scope, grant: { kind: 'interactive', audience: 'owner_only', emitTopics: [] },
      }, command);
    });
  }
  const envelope = () => ({ v: 1 as const, opId: randomUUID() });
  return [
    tool('memory_list', 'List memory documents for the authorized owner.', commandArgs['memory.list'],
      (scope, args) => run(scope, { ...envelope(), op: 'memory.list', args })),
    tool('memory_read', 'Read an authorized memory document.', commandArgs['memory.read'],
      (scope, args) => run(scope, { ...envelope(), op: 'memory.read', args })),
    tool('memory_update', 'Update an authorized memory document at its current version.', commandArgs['memory.update'],
      (scope, args) => run(scope, { ...envelope(), op: 'memory.update', args })),
    tool('subscription_list', 'List the authorized owner’s subscriptions.', commandArgs['subscriptions.list'],
      (scope, args) => run(scope, { ...envelope(), op: 'subscriptions.list', args })),
    tool('subscription_create', 'Create one subscription or a linked group.', commandArgs['subscriptions.create'],
      (scope, args) => run(scope, { ...envelope(), op: 'subscriptions.create', args })),
    tool('subscription_update', 'Update an authorized subscription.', commandArgs['subscriptions.update'],
      (scope, args) => run(scope, { ...envelope(), op: 'subscriptions.update', args })),
    tool('subscription_cancel', 'Cancel an authorized subscription or linked group.', commandArgs['subscriptions.cancel'],
      (scope, args) => run(scope, { ...envelope(), op: 'subscriptions.cancel', args })),
    tool('event_emit', 'Emit an event for an authorized topic.', commandArgs['events.emit'],
      (scope, args) => run(scope, { ...envelope(), op: 'events.emit', args })),
    tool('worker_delegate', 'Delegate a task from an active Main Agent thread run.', workerInputSchema,
      (scope, input) => workers.delegate(scope, input)),
    tool('worker_get_status', 'Read the status of an owned worker task.', z.strictObject({ id: identifier }),
      (scope, { id }) => workers.getTask(scope, id)),
  ];
}

const rpcError = (response: ServerResponse, id: string | number | null, code: number, message: string, status = 200) =>
  json(response, { jsonrpc: '2.0', id, error: { code, message } }, status);

function originFor(request: IncomingMessage, configured?: string) {
  if (configured) return new URL(configured).origin;
  const host = request.headers.host ?? 'localhost';
  const loopback = loopbackHost.test(host);
  return new URL(`${loopback ? 'http' : 'https'}://${host}`).origin;
}

export function createMcp(auth: AuthProvider, workspace: Workspace, board: Board, runs: RunService, multiplayer: Multiplayer,
  surfaces: SurfaceService, store: Store, workers: WorkerTaskService, configuredOrigin?: string) {
  const publicTools = boardTools(workspace, board, runs, multiplayer, surfaces);
  const privateTools = controlPlaneTools(store, workers);
  const sessions = new Map<string, { binding: string; ownerKey: string; version: string; expires: number }>();

  return async (request: IncomingMessage, response: ServerResponse, path: string) => {
    const origin = originFor(request, configuredOrigin);
    const metadata = `${origin}/.well-known/oauth-protected-resource`;
    if (path !== '/api/mcp' && request.method === 'GET') {
      return json(response, { resource: `${origin}/api/mcp`, bearer_methods_supported: ['header'], resource_name: 'Personal Agent' });
    }
    if (request.headers.origin && (request.headers.origin !== origin ||
        (!request.headers.authorization && !configuredOrigin && !loopbackHost.test(request.headers.host ?? '')))) {
      return rpcError(response, null, -32000, 'Invalid MCP origin.', 403);
    }
    let scope: Scope | null;
    try {
      scope = await auth.authenticate(request);
    } catch (error) {
      if (error instanceof HttpError && (error.statusCode === 403 || error.statusCode === 503)) {
        return rpcError(response, null, -32000, error.message, error.statusCode);
      }
      throw error;
    }
    if (!scope) {
      response.setHeader('WWW-Authenticate', `Bearer resource_metadata="${metadata}"`);
      return rpcError(response, null, -32000, 'A valid workspace token is required.', 401);
    }
    const actor = principal(scope);
    const binding = tokenHash(JSON.stringify([actor.workspaceId, actor.ownerId, actor.actorId, request.headers.authorization]));
    const header = request.headers['mcp-session-id'];
    const sessionId = typeof header === 'string' ? header : undefined;
    const session = sessionId ? sessions.get(sessionId) : undefined;
    const version = request.headers['mcp-protocol-version'];
    if (sessionId && (!session || session.binding !== binding || session.expires <= Date.now())) {
      return rpcError(response, null, -32000, 'MCP session not found.', 404);
    }
    if (version !== undefined && (typeof version !== 'string' || !versions.includes(version) || (session && session.version !== version))) {
      return rpcError(response, null, -32600, 'Unsupported MCP protocol version.', 400);
    }
    if (request.method === 'DELETE') {
      if (!sessionId) return rpcError(response, null, -32000, 'An MCP session is required.', 400);
      sessions.delete(sessionId);
      response.writeHead(204).end();
      return;
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST, DELETE');
      return rpcError(response, null, -32000, 'This endpoint returns JSON responses over HTTP POST.', 405);
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      return rpcError(response, null, -32600, 'Content-Type must be application/json.', 415);
    }
    let input: unknown;
    try {
      input = await readJson(request, 128);
    } catch (error) {
      if (error instanceof HttpError) return rpcError(response, null, -32700, error.message, error.statusCode);
      throw error;
    }
    const parsed = rpc.safeParse(input);
    if (!parsed.success) return rpcError(response, null, -32600, 'Invalid JSON-RPC request.', 400);
    const { id, method, params: data } = parsed.data;
    const result = (value: unknown) => json(response, { jsonrpc: '2.0', id, result: value });

    if (method === 'initialize' && !sessionId && id !== undefined) {
      const info = initialize.safeParse(data);
      if (!info.success) return rpcError(response, id, -32602, 'Invalid initialization parameters.');
      const time = Date.now();
      for (const [key, active] of sessions) if (active.expires <= time) sessions.delete(key);
      const ownerKey = `${actor.workspaceId}:${actor.ownerId}`;
      let owned = 0;
      for (const active of sessions.values()) if (active.ownerKey === ownerKey) owned++;
      if (owned >= 64) return rpcError(response, id, -32000, 'MCP session limit reached for this account.', 429);
      if (sessions.size >= 2048) return rpcError(response, id, -32000, 'MCP session capacity reached.', 503);
      const version = versions.find(supported => supported === info.data.protocolVersion) ?? versions[0];
      const newSessionId = randomUUID();
      sessions.set(newSessionId, { binding, ownerKey, version, expires: time + sessionLifetime });
      response.setHeader('MCP-Session-Id', newSessionId);
      return result({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'personal-agent', version: '1.0.0' } });
    }
    if (!session) return rpcError(response, id ?? null, -32000, 'An MCP session is required.', 400);
    session.expires = Date.now() + sessionLifetime;
    if (id === undefined) {
      response.writeHead(202).end();
      return;
    }
    if (method === 'ping') return result({});
    const internal = actor.actorType === 'internal_agent' && actor.actorId === mainAgentId;
    const owner = actor.actorType === 'human' && Boolean(request.headers.authorization);
    const tools = actor.role === 'owner' && !actor.viaAgentToken && !actor.allowedChannelIds && (owner || internal)
      ? [...publicTools, ...privateTools] : publicTools;
    if (method === 'tools/list') return result({ tools: tools.map(tool => tool.definition) });
    if (method !== 'tools/call') return rpcError(response, id, -32601, 'Method not found.');
    const args = call.safeParse(data);
    if (!args.success) return rpcError(response, id, -32602, 'Invalid tool parameters.');
    const selected = tools.find(tool => tool.definition.name === args.data.name);
    if (!selected) return rpcError(response, id, -32602, 'Unknown tool.');
    try {
      const value = await selected.invoke(scope, args.data.arguments ?? {});
      return result({ content: [{ type: 'text', text: JSON.stringify(value) }] });
    } catch (error) {
      if (error instanceof z.ZodError) return rpcError(response, id, -32602, error.issues.map(issue => issue.message).join(' '));
      if (error instanceof BrainConflict) return result({
        isError: true, content: [{ type: 'text', text: error.message }], structuredContent: { current: error.current },
      });
      if (error instanceof HttpError) return result({ isError: true, content: [{ type: 'text', text: error.message }] });
      console.error('Personal Agent MCP tool failed', { tool: selected.definition.name, error: error instanceof Error ? error.name : 'Unknown' });
      return rpcError(response, id, -32603, 'Internal server error.');
    }
  };
}
