import type { BrowserAuth } from './auth.js';
import type { Agent } from '../shared/domain.js';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly current?: unknown) {
    super(message);
  }
}

async function readFrames(response: Response, onFrame: (frame: string[]) => void) {
  if (!response.body || !response.headers.get('Content-Type')?.includes('text/event-stream')) {
    throw new Error('Workspace event stream is unavailable.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary).split('\n');
        buffer = buffer.slice(boundary + 2);
        onFrame(frame);
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createClient(token: string, auth?: Pick<BrowserAuth, 'session' | 'refreshSessionToken'>) {
  async function request(path: string, options: RequestInit & { headers?: Record<string, string> }) {
    function send(value: string) {
      const headers = { ...options.headers, ...(value ? { Authorization: `Bearer ${value}` } : {}) };
      return fetch(path, { ...options, headers });
    }
    const session = auth?.session();
    const response = await send(session?.access_token ?? token);
    if (response.status !== 401 || !session || !auth || options.signal?.aborted) return response;
    const fresh = await auth.refreshSessionToken(session.access_token, session.user.id);
    if (!fresh || options.signal?.aborted || auth.session()?.user.id !== session.user.id) return response;
    void response.body?.cancel().catch(() => undefined);
    return send(fresh);
  }

  async function check(response: Response) {
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      throw new ApiError(response.status, body?.error ?? `Request failed (${response.status}).`, body?.current);
    }
    return response;
  }

  return {
    async agents(signal: AbortSignal) {
      const response = await check(await request('/api/agents', { signal }));
      const agents: Agent[] = await response.json();
      return { agents, ownerId: response.headers.get('X-Workspace-User') ?? undefined,
        canProvision: response.headers.get('X-Workspace-Role') !== 'member',
        boatMode: response.headers.get('X-Agent-Mode') === 'boat' };
    },
    async request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
      const response = await check(await request(`/api${path}`, {
        method, signal,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }));
      return response.json();
    },
    async boardEvents(after: string | undefined, signal: AbortSignal, onEvent: (type: string, id?: string) => void) {
      const response = await check(await request('/api/events', {
        headers: { Accept: 'text/event-stream', ...(after ? { 'Last-Event-ID': after } : {}) },
        signal,
      }));
      await readFrames(response, frame => {
        const type = frame.find(line => line.startsWith('event: '))?.slice(7);
        const id = frame.find(line => line.startsWith('id: '))?.slice(4);
        if (type) onEvent(type, id);
      });
    },
  };
}

export type Client = ReturnType<typeof createClient>;

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
