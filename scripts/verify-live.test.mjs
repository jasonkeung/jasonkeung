import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import {
  buildWebMcpInitScript,
  parseArgs,
  shaMatches,
  signInSupabase,
  supabaseStorageKey,
  waitForSha,
} from './verify-live.mjs';

test('shaMatches accepts full or prefix matches and rejects unknown', () => {
  assert.equal(shaMatches('7bf6de20abcdef123456', '7bf6de2'), true);
  assert.equal(shaMatches('7bf6de2', '7bf6de20abcdef123456'), true);
  assert.equal(shaMatches('7bf6de2', '7BF6DE2'), true);
  assert.equal(shaMatches('unknown', '7bf6de2'), false);
  assert.equal(shaMatches('aaaaaaa', 'bbbbbbb'), false);
});

test('supabaseStorageKey derives the sb-<ref>-auth-token key', () => {
  assert.equal(supabaseStorageKey('https://abc123xyz.supabase.co'), 'sb-abc123xyz-auth-token');
});

test('parseArgs collects sha urls, route urls, and flags', () => {
  const opts = parseArgs([
    '--expect-sha', '7bf6de2',
    '--sha-url', 'https://jasonkeung.com/version.json',
    '--url', 'https://jasonkeung.com/',
    '--auth',
    '--require-webmcp',
  ]);
  assert.equal(opts.expectSha, '7bf6de2');
  assert.deepEqual(opts.shaUrls, ['https://jasonkeung.com/version.json']);
  assert.deepEqual(opts.urls, ['https://jasonkeung.com/']);
  assert.equal(opts.auth, true);
  assert.equal(opts.requireWebMcp, true);
});

test('waitForSha polls until expected git_sha is live', async ({ mock }) => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    const sha = calls < 2 ? 'oldsha1' : '7bf6de20abcdef';
    return { ok: true, status: 200, json: async () => ({ status: 'ok', git_sha: sha }) };
  };
  const pending = waitForSha('https://jasonkeung.com/version.json', '7bf6de2', {
    waitMs: 500,
    pollMs: 10,
    fetchImpl,
  });
  await setImmediate();
  assert.equal(calls, 1);
  mock.timers.tick(10);
  const res = await pending;
  assert.equal(res.ok, true);
  assert.equal(res.git_sha, '7bf6de20abcdef');
  assert.equal(calls, 2);
});

test('signInSupabase exchanges email/password for storage key and session', async () => {
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'https://projref.supabase.co/auth/v1/token?grant_type=password');
    assert.equal(init.method, 'POST');
    return { ok: true, status: 200, json: async () => ({ access_token: 'tok', user: { email: 'jason.keungg+test@gmail.com' } }) };
  };
  const result = await signInSupabase({
    supabaseUrl: 'https://projref.supabase.co/',
    anonKey: 'anon',
    email: 'jason.keungg+test@gmail.com',
    password: 'secret',
    fetchImpl,
  });
  assert.equal(result.key, 'sb-projref-auth-token');
  assert.equal(result.session.access_token, 'tok');
});

test('buildWebMcpInitScript embeds session injection when provided', () => {
  const script = buildWebMcpInitScript({ key: 'sb-ref-auth-token', session: { access_token: 'tok' } });
  assert.match(script, /__liveWebMcpTools/);
  assert.match(script, /sb-ref-auth-token/);
});
