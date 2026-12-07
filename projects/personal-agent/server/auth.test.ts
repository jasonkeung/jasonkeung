import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from './main.js';
import { localPrincipal } from './store.js';

const owner = '586916a6-17eb-48e8-bf3a-b873ddf04243';
const member = 'af4c9d5a-8e2b-4d6c-8465-3911ee0e1e3d';
const workspaceToken = 'workspace-token';
const jwtSecret = 'test-secret';
const publicKey = 'sb_publishable_test_key_123';
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected HTTP server port.');
  return `http://127.0.0.1:${address.port}`;
}

async function start(env: NodeJS.ProcessEnv) {
  const directory = await mkdtemp(join(tmpdir(), 'pa-auth-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const app = await createApp({ env: { NODE_ENV: 'production', PERSONAL_AGENT_DATA_DIR: directory, ...env } });
  cleanups.push(() => app.notifications.close());
  const base = await listen(app.server);
  return (path: string, token?: string, data?: unknown) => fetch(base + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(data),
  });
}

function config(url: string) {
  return { SUPABASE_URL: url, SUPABASE_ANON_KEY: publicKey, PERSONAL_AGENT_OWNER_ID: owner };
}

function jwt(url: string, claims: Record<string, unknown> = {}, header: Record<string, unknown> = { alg: 'HS256' },
  signature = (data: string) => createHmac('sha256', jwtSecret).update(data).digest()) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = `${encode(header)}.${encode({
    iss: `${url}/auth/v1`, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 60, sub: owner, ...claims,
  })}`;
  return `${data}.${signature(data).toString('base64url')}`;
}

it('advertises only the public runtime config, rejects partial or invalid Supabase config, and disables anonymous access', async () => {
  const unconfigured = await start({ PERSONAL_AGENT_AUTH_TOKEN: workspaceToken });
  expect(await (await unconfigured('/api/auth/config')).json()).toEqual({ mode: 'token' });
  await expect(start({ PERSONAL_AGENT_AUTH_TOKEN: workspaceToken, ...config('https://auth.example'), PERSONAL_AGENT_OWNER_ID: 'invalid' }))
    .rejects.toThrow(/UUID/);
  await expect(start({ SUPABASE_URL: 'https://auth.example' })).rejects.toThrow(/Incomplete Supabase Auth/);
  await expect(start({ ...config('https://user:pass@auth.example') })).rejects.toThrow(/without credentials/);
  await expect(start({ ...config('https://auth.example'), SUPABASE_ANON_KEY: 'opaque-not-a-key' })).rejects.toThrow(/publishable key or anon JWT/);
  const request = await start({
    SUPABASE_URL: ' https://auth.example/ ', SUPABASE_ANON_KEY: ' ', SUPABASE_PUBLISHABLE_KEY: publicKey,
    SUPABASE_OWNER_ID: owner, SUPABASE_JWT_SECRET: jwtSecret,
  });
  const response = await request('/api/auth/config');
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ mode: 'supabase', supabaseUrl: 'https://auth.example', supabaseAnonKey: publicKey });
  expect((await request('/api/agents')).status).toBe(401);
});

it('verifies HS256 claims, rejects invalid signatures, and reports a verified non-owner to HTTP and MCP', async () => {
  const url = 'https://auth.example';
  const request = await start({ ...config(url), PERSONAL_AGENT_OWNER_ID: owner.toUpperCase(), SUPABASE_JWT_SECRET: jwtSecret });
  const response = await request('/api/agents', jwt(url, { aud: ['other', 'authenticated'] }));
  expect(response.status).toBe(200);
  expect(response.headers.get('X-Workspace-User')).toBe(localPrincipal.actorId);
  const nonOwner = jwt(url, { sub: member });
  const forbidden = await request('/api/agents', nonOwner);
  expect(forbidden.status).toBe(403);
  const { error } = await forbidden.json();
  expect(error).toBe('This Google account does not have access to this workspace.');
  const mcp = await request('/api/mcp', nonOwner, { jsonrpc: '2.0', id: 1, method: 'initialize' });
  expect(mcp.status).toBe(403);
  expect(await mcp.json()).toMatchObject({ jsonrpc: '2.0', error: { message: error } });
  for (const claims of [{ exp: 1 }, { exp: undefined }, { iss: 'https://other.example' }, { aud: ['anon'] },
    { sub: 'invalid' }, { nbf: Date.now() / 1000 + 60 }]) {
    expect((await request('/api/agents', jwt(url, claims))).status).toBe(401);
  }
  expect((await request('/api/agents', jwt(url, {}, { alg: 'HS256' }, () => Buffer.alloc(32)))).status).toBe(401);
  expect((await request('/api/agents', 'YmFk.e30.invalid')).status).toBe(401);
});

it('validates legacy HS256 through Supabase Auth and caches only verified subjects', async () => {
  const fetchUser = vi.fn<(token: string | undefined) => { id: string } | null>();
  const url = await listen(createServer((request, response) => {
    expect(request.url).toBe('/auth/v1/user');
    expect(request.method).toBe('GET');
    expect(request.headers.apikey).toBe(publicKey);
    const user = fetchUser(request.headers.authorization);
    response.writeHead(user ? 200 : 401, { 'Content-Type': 'application/json' }).end(JSON.stringify(user));
  }));
  const request = await start(config(url));
  const ownerToken = jwt(url);
  fetchUser.mockReturnValueOnce({ id: owner }).mockReturnValueOnce({ id: member }).mockReturnValueOnce(null)
    .mockReturnValueOnce({ id: owner });
  expect((await request('/api/agents', ownerToken)).status).toBe(200);
  expect((await request('/api/agents', ownerToken)).status).toBe(200);
  expect(fetchUser).toHaveBeenCalledExactlyOnceWith(`Bearer ${ownerToken}`);
  expect((await request('/api/agents', jwt(url, { sub: member }))).status).toBe(403);
  expect((await request('/api/agents', jwt(url, { jti: 'rejected' }))).status).toBe(401);
  expect((await request('/api/agents', jwt(url, { sub: member, jti: 'mismatched' }))).status).toBe(401);
  expect((await request('/api/agents', jwt(url, { exp: 1 }))).status).toBe(401);
  expect(fetchUser).toHaveBeenCalledTimes(4);
});

it('verifies asymmetric signatures and refreshes JWKS once for an unknown key', async () => {
  const first = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const second = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ed = generateKeyPairSync('ed25519');
  const jwks = vi.fn(() => ({
    keys: [
      { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa', alg: 'RS256' },
      { ...ed.publicKey.export({ format: 'jwk' }), kid: 'ed', alg: 'EdDSA' },
      { ...first.publicKey.export({ format: 'jwk' }), kid: 'first', alg: 'ES256' },
    ],
  }));
  const url = await listen(createServer((request, response) => {
    expect(request.url).toBe('/auth/v1/.well-known/jwks.json');
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(jwks()));
  }));
  const request = await start(config(url));
  const ec = (kid: string, pair: typeof first, sub = owner) => jwt(url, { sub }, { alg: 'ES256', kid },
    value => sign('sha256', Buffer.from(value), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }));
  expect((await request('/api/agents', ec('first', first))).status).toBe(200);
  expect((await request('/api/agents', ec('first', first, member))).status).toBe(403);
  expect((await request('/api/agents', ec('first', second))).status).toBe(401);
  expect((await request('/api/agents', jwt(url, {}, { alg: 'RS256', kid: 'rsa' },
    value => sign('sha256', Buffer.from(value), rsa.privateKey)))).status).toBe(200);
  expect((await request('/api/agents', jwt(url, {}, { alg: 'EdDSA', kid: 'ed' },
    value => sign(null, Buffer.from(value), ed.privateKey)))).status).toBe(200);
  jwks.mockReturnValueOnce({ keys: [{ ...second.publicKey.export({ format: 'jwk' }), kid: 'second', alg: 'ES256' }] });
  expect((await request('/api/agents', ec('second', second))).status).toBe(200);
  expect((await request('/api/agents', ec('unknown', second))).status).toBe(401);
  expect(jwks).toHaveBeenCalledTimes(2);
});

it('returns 503 when upstream Supabase /auth/v1/user fails with 5xx instead of forcing 401', async () => {
  const url = await listen(createServer((_request, response) => {
    response.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'bad gateway' }));
  }));
  const request = await start(config(url));
  const token = jwt(url);
  expect((await request('/api/agents', token)).status).toBe(503);
  expect((await request('/api/mcp', token, { jsonrpc: '2.0', id: 1, method: 'initialize' })).status).toBe(503);
});

it('keeps workspace, invite and agent credentials available alongside Supabase', async () => {
  const url = 'https://auth.example';
  const request = await start({ ...config(url), PERSONAL_AGENT_AUTH_TOKEN: workspaceToken, SUPABASE_JWT_SECRET: jwtSecret });
  expect((await request('/api/agents', workspaceToken)).status).toBe(200);
  const invite = await request('/api/channels/inbox/invites', workspaceToken, {});
  expect(invite.status).toBe(201);
  const { code } = await invite.json();
  const joined = await request('/api/invites/accept', jwt(url, { sub: member }), { code, name: 'Alex' });
  expect(joined.status).toBe(201);
  const { token } = await joined.json();
  expect(token).toMatch(/^pa_usr_/);
  expect((await request('/api/channels', token)).status).toBe(200);
  const agent = await request('/api/agents', workspaceToken, { name: 'External', actorKind: 'external_agent' });
  expect(agent.status).toBe(201);
  const { id } = await agent.json();
  const minted = await request(`/api/agents/${id}/tokens`, workspaceToken, { label: 'CLI', allowedChannelIds: ['inbox'] });
  expect(minted.status).toBe(201);
  const agentToken = (await minted.json()).token;
  expect(agentToken).toMatch(/^pa_agt_/);
  expect((await request('/api/channels', agentToken)).status).toBe(200);
});
