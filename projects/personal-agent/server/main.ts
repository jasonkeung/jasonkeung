import { EventHandler } from './handler.js';
import { BrainService } from './brain.js';
import { CommitmentService } from './commitments.js';
import { WorkerTaskService } from './workers.js';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { ComputerService } from './computer.js';
import { SurfaceService } from './surfaces.js';
import { VoiceService, type VoiceOptions } from './voice.js';
import { Board } from './board.js';
import { BoatHarnessAdapter, FakeHarnessAdapter, type HarnessAdapter } from './boat.js';
import { readSupabaseAuthConfig } from './supabase-auth.js';
import { bearerAuth, type AuthProvider } from './auth.js';
import { createApi } from './http.js';
import { json } from './http-io.js';
import { createMcp } from './mcp.js';
import { Multiplayer } from './multiplayer.js';
import { NotificationService } from './notifications.js';
import { HttpError, RunService } from './runs.js';
import { createStore, type Store } from './store.js';
import { Worker } from './worker.js';
import { Workspace } from './workspace.js';

const webDirectory = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../dist/web/' : '../web/', import.meta.url));
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

async function serveWeb(response: ServerResponse, root: string, pathname: string, head: boolean) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'Invalid path.');
  }
  const directory = resolve(root);
  let file = resolve(directory, `.${decoded}`);
  if (decoded.includes('\0') || (file !== directory && !file.startsWith(directory + sep))) {
    throw new HttpError(404, 'File not found.');
  }
  let info = await stat(file).catch(() => undefined);
  if (!info?.isFile() && !extname(decoded) && !decoded.startsWith('/assets/')) {
    file = resolve(directory, 'index.html');
    info = await stat(file).catch(() => undefined);
  }
  if (!info?.isFile()) throw new HttpError(404, 'File not found.');
  response.writeHead(200, {
    'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': file.startsWith(resolve(directory, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (head) response.end();
  else await pipeline(createReadStream(file), response);
}

export async function createApp(options: {
  env?: NodeJS.ProcessEnv;
  store?: Store;
  auth?: AuthProvider;
  fake?: FakeHarnessAdapter;
  boat?: HarnessAdapter;
  webRoot?: string;
  voice?: VoiceOptions;
} = {}) {
  const env = options.env ?? process.env;
  const token = env.PERSONAL_AGENT_AUTH_TOKEN;
  const supabase = readSupabaseAuthConfig(env);
  if (!options.auth && env.NODE_ENV === 'production' && !token?.trim() && !supabase &&
      env.PERSONAL_AGENT_ALLOW_INSECURE_LOCAL_AUTH !== '1') {
    throw new Error('Production requires PERSONAL_AGENT_AUTH_TOKEN or Supabase Auth (SUPABASE_URL, SUPABASE_ANON_KEY or SUPABASE_PUBLISHABLE_KEY, and PERSONAL_AGENT_OWNER_ID or SUPABASE_OWNER_ID). Set PERSONAL_AGENT_ALLOW_INSECURE_LOCAL_AUTH=1 only for local unauthenticated runs.');
  }
  const harness = env.PERSONAL_AGENT_HARNESS ?? 'fake';
  if (harness !== 'fake' && harness !== 'boat') throw new Error('PERSONAL_AGENT_HARNESS must be fake or boat.');
  const store = options.store ?? await createStore(env);
  const boat = options.boat ?? new BoatHarnessAdapter(env);
  const adapters = { fake: options.fake ?? new FakeHarnessAdapter(), boat };
  const runs = new RunService(store, adapters, harness);
  const brain = new BrainService(store);
  const commitments = new CommitmentService(store);
  const workers = new WorkerTaskService(store);
  const controlPlane = { brain, commitments, workers };
  const handler = new EventHandler(store, env);
  const worker = new Worker(runs, harness === 'boat' ? 1000 : 100, handler);
  let notifications: NotificationService | undefined;
  try {
    notifications = new NotificationService(store, env);
    await runs.reconcileInFlightRuns();
  } catch (error) {
    await notifications?.close();
    if (!options.store) await store.close?.();
    throw error;
  }
  const auth = options.auth ?? bearerAuth(token, store, supabase);
  const workspace = new Workspace(store, harness, boat);
  const board = new Board(store);
  const multiplayer = new Multiplayer(store, harness);
  const surfaces = new SurfaceService(store);
  const computer = new ComputerService(store, surfaces, adapters, harness);
  const voice = new VoiceService(store, runs, surfaces, harness, env, options.voice);
  const api = createApi(auth, workspace, runs, board, notifications, multiplayer, surfaces, computer, voice, workers, supabase);
  const mcp = createMcp(auth, workspace, board, runs, multiplayer, surfaces, store, workers, env.PERSONAL_AGENT_PUBLIC_ORIGIN);

  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === '/healthz' && request.method === 'GET') {
        return json(response, { ok: true, service: 'personal-agent', harness, store: store.kind });
      }
      if (url.pathname === '/api/mcp' || url.pathname === '/.well-known/oauth-protected-resource' ||
          url.pathname === '/.well-known/oauth-protected-resource/api/mcp') {
        return await mcp(request, response, url.pathname);
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await api(request, response, url);
      if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      await serveWeb(response, options.webRoot ?? webDirectory, url.pathname, request.method === 'HEAD');
    } catch (error) {
      if (response.headersSent || response.destroyed) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) return json(response, { error: error.message }, error.statusCode);
      console.error(error);
      json(response, { error: 'Internal server error.' }, 500);
    }
  });
  voice.attach(server, auth);
  return { server, store, worker, handler, notifications, voice, ...controlPlane };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { server, store, worker, notifications, voice } = await createApp();
  const host = process.env.HOST ?? '0.0.0.0';
  const port = Number(process.env.PORT ?? 3030);
  server.listen(port, host, () => {
    worker.start();
    console.log(`Personal Agent listening on http://${host}:${port}`);
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeIdleConnections();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), 10_000);
    });
    try {
      const workerStopped = worker.stop().catch(error => console.error('Personal Agent worker shutdown failed:', error));
      const voiceStopped = voice.close().catch(error => console.error('Personal Agent voice shutdown failed:', error));
      const drained = Promise.all([closed, workerStopped, voiceStopped]);
      if (await Promise.race([drained, timeout]) === 'timeout') {
        console.warn('Personal Agent shutdown exceeded 10 seconds.');
        server.closeAllConnections();
        await closed;
      }
    } finally {
      clearTimeout(timer);
      await notifications.close();
      await store.close?.();
    }
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
