import type { Agent, RunEvent } from '../shared/domain.js';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function createClient(token: string) {
  const authorization: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  async function check(response: Response) {
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      throw new ApiError(response.status, body?.error ?? `Request failed (${response.status}).`);
    }
    return response;
  }

  return {
    async agents(signal: AbortSignal) {
      const response = await check(await fetch('/api/agents', { headers: authorization, signal }));
      return { agents: await response.json() as Agent[], boatMode: response.headers.get('X-Agent-Mode') === 'boat' };
    },
    async request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
      const response = await check(await fetch(`/api${path}`, {
        method, signal,
        headers: body === undefined ? authorization : { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }));
      return response.json();
    },
    async stream(id: string, after: number, signal: AbortSignal, onEvent: (event: RunEvent) => void) {
      const response = await check(await fetch(`/api/runs/${id}/events?after=${after}`, {
        signal, headers: { ...authorization, Accept: 'text/event-stream' },
      }));
      if (!response.body) throw new Error('Run stream is unavailable.');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += value;
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            if (frame.startsWith('event: run-end')) return;
            const data = frame.split('\n').find(line => line.startsWith('data: '));
            if (data) onEvent(JSON.parse(data.slice(6)));
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
  };
}

export type Client = ReturnType<typeof createClient>;

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
