import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { isActive, type Data, type Scope } from '../shared/domain.js';
import { HttpError, type RunService } from './runs.js';
import { localOwner } from './store.js';
import type { Workspace } from './workspace.js';

export interface AuthProvider {
  authenticate(request: IncomingMessage): Promise<Scope | null>;
}

export function bearerAuth(token?: string): AuthProvider {
  const hash = (value: string) => createHash('sha256').update(value).digest();
  const expected = token ? hash(`Bearer ${token}`) : null;
  return {
    async authenticate(request) {
      return !expected || timingSafeEqual(expected, hash(request.headers.authorization ?? '')) ? localOwner : null;
    },
  };
}

export function json(response: ServerResponse, value: unknown, statusCode = 200) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function object(value: unknown): Data {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object.');
  return value as Data;
}

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  let oversized = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) oversized = true;
    if (!oversized) chunks.push(chunk);
  }
  if (oversized) throw new HttpError(413, 'Request body exceeds 64 KiB.');
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
  return object(value);
}

function textField(data: Data, key: string, { allowEmpty = false, max = 50000 } = {}) {
  const value = data[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) {
    throw new HttpError(400, `Invalid ${key}.`);
  }
  return allowEmpty ? value : value.trim();
}

function required(data: Data, key: string, max?: number) {
  const value = textField(data, key, { max });
  if (value === undefined) throw new HttpError(400, `${key} is required.`);
  return value;
}

function integer(value: unknown, key: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, `Invalid ${key}.`);
  }
  return value;
}

async function streamEvents(
  response: ServerResponse, runs: RunService, scope: Scope, id: string, after: number,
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
        response.write(`event: run-end\ndata: ${JSON.stringify(snapshot.run)}\n\n`);
        break;
      }
      if (Date.now() - heartbeat >= 15000) {
        response.write(': heartbeat\n\n');
        heartbeat = Date.now();
      }
      await setTimeout(100, undefined, { signal: closed.signal });
      snapshot = await runs.events(scope, id, after);
    }
  } catch (error) {
    if (!closed.signal.aborted) throw error;
  } finally {
    response.end();
  }
}

export function createApi(auth: AuthProvider, workspace: Workspace, runs: RunService) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    const scope = await auth.authenticate(request);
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
      case 'channels':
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
        if (subresource && action === 'messages' && method === 'GET') {
          return json(response, await workspace.messages(scope, id));
        }
        break;
      case 'targets':
        if (collection && method === 'GET') return json(response, await workspace.targets(scope));
        break;
      case 'runs':
        if (collection && method === 'GET') {
          return json(response, await runs.list(scope, {
            channelId: url.searchParams.get('channelId') ?? undefined,
            parentRunId: url.searchParams.get('parentRunId') ?? undefined,
            status: url.searchParams.get('status') ?? undefined,
          }));
        }
        if (collection && method === 'POST') {
          const data = await body(request);
          if (data.newConversation !== undefined && typeof data.newConversation !== 'boolean') {
            throw new HttpError(400, 'newConversation must be a boolean.');
          }
          return json(response, await runs.submitRun(scope, {
            newConversation: data.newConversation === true ? true : undefined,
            channelId: required(data, 'channelId', 100), input: required(data, 'input'),
            targetId: textField(data, 'targetId', { max: 100 }),
            parentRunId: textField(data, 'parentRunId', { max: 100 }),
            idempotencyKey: textField(data, 'idempotencyKey', { max: 200 }),
          }), 202);
        }
        if (item && method === 'GET') return json(response, await runs.get(scope, id));
        if (subresource && method === 'POST' && action === 'steer') {
          return json(response, await runs.steerRun(scope, id, required(await body(request), 'message')));
        }
        if (subresource && method === 'POST' && action === 'cancel') {
          return json(response, await runs.cancelRun(scope, id));
        }
        if (subresource && method === 'GET' && action === 'events') {
          const streaming = url.searchParams.get('stream') === '1' || request.headers.accept?.includes('text/event-stream');
          const after = integer(Number(url.searchParams.get('after') ?? (streaming ? request.headers['last-event-id'] : undefined) ?? 0), 'event cursor');
          if (streaming) return streamEvents(response, runs, scope, id, after);
          return json(response, (await runs.events(scope, id, after)).events);
        }
        break;
    }
    throw new HttpError(404, 'API route not found.');
  };
}
