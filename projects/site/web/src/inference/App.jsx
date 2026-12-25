import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { useSupabase } from '../contexts/SupabaseContext';
import { getUrl } from '../api';
import { isOwnerOrOperator, OWNER_EMAIL } from '../auth/owner';

const BASE_URL = 'https://api.jasonkeung.com/inference/v1';

const formatCount = (n) => Number(n || 0).toLocaleString();
const formatTps = (n) => (typeof n === 'number' ? `${n.toFixed(1)} tok/s` : '—');
const formatUsd = (n) => `$${Number(n || 0).toFixed(n > 0 && n < 0.01 ? 4 : 2)}`;

export default function InferenceApp() {
  const { supabase, auth } = useSupabase();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState(null);
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const identity = useRef(null);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return undefined;
    }
    let alive = true;
    const updateUser = (value) => {
      if (!alive) return;
      const nextIdentity = value ? `${value.id}:${value.email}` : null;
      if (identity.current !== nextIdentity) {
        identity.current = nextIdentity;
        setSecret('');
        setStatus(null);
      }
      setUser(value);
    };
    supabase.auth.getUser()
      .then(({ data }) => updateUser(data?.user ?? null))
      .catch(() => { if (alive) setError('Your sign-in could not be checked. Try signing in again.'); })
      .finally(() => { if (alive) setLoading(false); });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      updateUser(session?.user ?? null);
    });
    return () => { alive = false; subscription.unsubscribe(); };
  }, [supabase]);

  const call = useCallback(async (path = '', method = 'GET', body) => {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    const base = await getUrl();
    const response = await fetch(`${base}/inference/admin${path}`, {
      method,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(typeof payload.detail === 'string' ? payload.detail : 'The request could not finish.');
    return payload;
  }, [supabase]);

  useEffect(() => {
    if (!isOwnerOrOperator(user?.email)) return undefined;
    let alive = true;
    call().then(data => { if (alive) setStatus(data); }).catch(() => {
      if (alive) setError('Inference settings could not be loaded. Refresh to try again.');
    });
    return () => { alive = false; };
  }, [user?.id, user?.email, call]);

  const act = async (action) => {
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); } catch (err) { setError(err.message || 'The request could not finish.'); }
    finally { setBusy(false); }
  };
  const refresh = async () => setStatus(await call());
  const copy = (text) => act(async () => { await navigator.clipboard.writeText(text); setNotice('Copied.'); });

  return (
    <main className="mx-auto max-w-4xl px-6 py-12 sm:py-16">
      <Link to="/" className="text-sm underline underline-offset-4">← Back home</Link>
      <p className="mt-10 font-mono text-xs uppercase tracking-widest text-muted-foreground">Private tools / inference</p>
      <h1 className="mt-3 text-5xl font-bold tracking-tight">My inference</h1>
      <p className="mt-4 max-w-2xl text-lg text-muted-foreground">Connect ChatGPT once, then use personal API keys with the Responses API.</p>
      {error && <p role="alert" className="mt-6 rounded-lg border border-destructive p-4">{error}</p>}
      {notice && <p role="status" className="mt-6 rounded-lg border border-border p-4">{notice}</p>}
      {loading ? <p className="mt-8">Checking sign-in…</p> : !supabase ? (
        <Card className="mt-10 p-6">
          <h2 className="text-2xl font-semibold">Owner access</h2>
          <p className="mt-3 text-muted-foreground">Connect your Supabase project to manage inference settings.</p>
        </Card>
      ) : !isOwnerOrOperator(user?.email) ? (
        <Card className="mt-10 p-6">
          <h2 className="text-2xl font-semibold">Owner access</h2>
          <p className="my-4">Only {OWNER_EMAIL} can connect an account or manage keys.</p>
          {user && <p className="mb-4">Signed in as {user.email}. Switch to the owner account to continue.</p>}
          <div>
            <Button disabled={busy} onClick={() => act(async () => {
              if (user) await auth.signOut();
              await auth.signInWithGoogle(`${window.location.origin}/inference`);
            })}>Sign in with Google</Button>
          </div>
        </Card>
      ) : (
        <>
          <div className="mt-8 flex flex-wrap items-center gap-4 text-sm">
            <span>{user.email}</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => auth.signOut())}>Sign out</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(refresh)}>Refresh status</Button>
          </div>
          {!status ? <p className="mt-6">Loading inference settings…</p> : (
            <div className="mt-8 grid gap-6">
              <Card className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <h2 className="text-2xl font-semibold">ChatGPT connection</h2>
                  <span className="font-mono text-sm">{status.plan_enabled ? 'Connected' : status.connected ? 'Plan permission needed' : 'Not connected'}</span>
                </div>
                {status.email && <p className="mt-2">{status.email}</p>}
                <p className="text-muted-foreground">Continue with ChatGPT using the local helper. It opens the official sign-in page and transfers the connection securely to the server.</p>
                <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-sm">projects/inference/.venv/bin/python projects/inference/scripts/inference-login.py</pre>
                <p className="text-sm text-muted-foreground">Run from your jasonkeung checkout with SSH access to jason-vps. After signing in, refresh this page. The server renews the connection automatically; reconnect here if access expires or is revoked.</p>
                <div className="flex flex-wrap items-center gap-4">
                  <a className="underline underline-offset-4" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">ChatGPT usage and limits ↗</a>
                  {status.connected && (
                    <Button variant="secondary" disabled={busy} onClick={() => act(async () => {
                      const result = await call('/disconnect', 'POST');
                      await refresh();
                      setNotice(result.remote_revocation_confirmed
                        ? 'Disconnected from ChatGPT.'
                        : 'Disconnected locally. Remote revocation was not confirmed; disconnect this app in ChatGPT settings too.');
                    })}>Disconnect ChatGPT</Button>
                  )}
                </div>
              </Card>
              <Card className="p-6">
                <h2 className="text-2xl font-semibold">API keys</h2>
                <p className="text-muted-foreground">Keys can call inference, but cannot manage this account. Revoking a key stops new requests immediately.</p>
                <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
                  event.preventDefault();
                  act(async () => {
                    const result = await call('/keys', 'POST', { name });
                    setSecret(result.key);
                    setName('');
                    await refresh();
                  });
                }}>
                  <label className="flex min-w-48 flex-1 flex-col gap-2 text-sm">Key name
                    <input className="rounded-lg border border-border bg-card px-3 py-3" required maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="My local app" />
                  </label>
                  <Button type="submit" disabled={busy || !name.trim()}>Create key</Button>
                </form>
                {secret && (
                  <div className="rounded-lg border border-primary p-4">
                    <p className="font-semibold">Copy this key now. It will not be shown again.</p>
                    <code className="my-3 block break-all select-all">{secret}</code>
                    <div className="flex gap-3">
                      <Button size="sm" onClick={() => copy(secret)}>Copy key</Button>
                      <Button size="sm" variant="ghost" onClick={() => setSecret('')}>Hide</Button>
                    </div>
                  </div>
                )}
                <ul className="divide-y divide-border">
                  {status.keys.map(key => (
                    <li key={key.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                      <div>
                        <p className="font-semibold">{key.name}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {key.prefix}… · {key.revoked_at ? 'Revoked' : key.last_used_at ? `Last used ${new Date(key.last_used_at * 1000).toLocaleString()}` : 'Never used'}
                        </p>
                      </div>
                      {!key.revoked_at && (
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(async () => {
                          await call(`/keys/${key.id}`, 'DELETE');
                          setSecret('');
                          await refresh();
                        })}>Revoke</Button>
                      )}
                    </li>
                  ))}
                  {!status.keys.length && <li className="py-4 text-muted-foreground">No API keys yet.</li>}
                </ul>
              </Card>
              <Card className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <h2 className="text-2xl font-semibold">Usage &amp; speed</h2>
                  <span className="font-mono text-sm">
                    {formatUsd(status.usage_totals?.estimated_cost_usd)} est. API value
                  </span>
                </div>
                {status.usage_totals?.requests ? (
                  <>
                    <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
                      <div>
                        <p className="font-mono text-xs uppercase text-muted-foreground">Requests</p>
                        <p className="mt-1 font-mono text-lg">{formatCount(status.usage_totals.requests)}</p>
                      </div>
                      <div>
                        <p className="font-mono text-xs uppercase text-muted-foreground">Output tokens</p>
                        <p className="mt-1 font-mono text-lg">{formatCount(status.usage_totals.output_tokens)}</p>
                      </div>
                      <div>
                        <p className="font-mono text-xs uppercase text-muted-foreground">Avg speed</p>
                        <p className="mt-1 font-mono text-lg">{formatTps(status.usage_totals.avg_tps)}</p>
                      </div>
                      <div>
                        <p className="font-mono text-xs uppercase text-muted-foreground">Est. API value</p>
                        <p className="mt-1 font-mono text-lg">{formatUsd(status.usage_totals.estimated_cost_usd)}</p>
                      </div>
                    </div>
                    <ul className="mt-4 divide-y divide-border">
                      {(status.usage_by_model || []).map(row => (
                        <li key={row.model} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                          <div>
                            <p className="font-mono font-semibold">{row.model}</p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {formatCount(row.requests)} req · {formatCount(row.input_tokens)} in / {formatCount(row.output_tokens)} out
                            </p>
                          </div>
                          <div className="text-right font-mono">
                            <p>{formatTps(row.avg_tps)} <span className="text-xs text-muted-foreground">(last {formatTps(row.last_tps)})</span></p>
                            <p className="text-xs text-muted-foreground">{formatUsd(row.estimated_cost_usd)} est.</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-muted-foreground">No inference requests recorded yet.</p>
                )}
              </Card>
              <Card className="p-6">
                <h2 className="text-2xl font-semibold">Use the endpoint</h2>
                <p className="text-sm">Base URL</p>
                <code className="block break-all">{BASE_URL}</code>
                <div><Button size="sm" variant="secondary" onClick={() => copy(BASE_URL)}>Copy base URL</Button></div>
                <p className="text-muted-foreground">Use your generated key as the bearer token. List models with GET /models, then send POST /responses or POST /chat/completions.</p>
                <p className="text-sm text-muted-foreground">ChatGPT subscription limits still apply. This service never falls back to separately billed API access. A streamed request succeeds only when it receives response.completed.</p>
              </Card>
            </div>
          )}
        </>
      )}
    </main>
  );
}
