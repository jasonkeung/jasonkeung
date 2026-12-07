import type { Session } from '@supabase/supabase-js';
import { z } from 'zod';

const configSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('token') }),
  z.object({ mode: z.literal('supabase'), supabaseUrl: z.url(), supabaseAnonKey: z.string().min(1) }),
]);

export async function loadAuthConfig(signal: AbortSignal): Promise<z.infer<typeof configSchema>> {
  const response = await fetch('/api/auth/config', { signal, cache: 'no-store' });
  if (response.status === 404) return { mode: 'token' };
  if (!response.ok) throw new Error(`Could not load workspace sign-in settings (${response.status}).`);
  const parsed = configSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error('Could not load workspace sign-in settings.');
  return parsed.data;
}

export function readOAuthError() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const hasFragmentError = fragment.has('error') || fragment.has('error_description');
  let message = '';
  for (const params of [url.searchParams, fragment]) {
    if (!params.has('error') && !params.has('error_description')) continue;
    message ||= params.get('error_description') || 'Could not sign in. Try again.';
    for (const key of ['error', 'error_code', 'error_description']) params.delete(key);
  }
  if (message) {
    if (hasFragmentError) url.hash = fragment.toString();
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
  return message;
}

export type BrowserAuth = Awaited<ReturnType<typeof createBrowserAuth>>;

function isRetryableRefreshError(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  if ('status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') return status === 0 || status === 429 || status >= 500;
  }
  return error instanceof TypeError || (error instanceof Error && error.name === 'AuthRetryableFetchError');
}

export async function createBrowserAuth(url: string, key: string, onSession: (session: Session | null) => void, signal: AbortSignal) {
  const { createClient } = await import('@supabase/supabase-js');
  signal.throwIfAborted();
  const { auth } = createClient(url, key, { auth: { flowType: 'pkce' } });
  let current: Session | null = null;
  let receivedEvent = false;
  let signingOut = false;
  let refreshing: Promise<string | undefined> | undefined;

  function publish(session: Session | null) {
    current = session;
    if (!signal.aborted) onSession(session);
  }

  const { data: { subscription } } = auth.onAuthStateChange((_event, session) => {
    receivedEvent = true;
    if (!signingOut) publish(session);
  });
  signal.addEventListener('abort', () => {
    subscription.unsubscribe();
    void auth.dispose();
  }, { once: true });
  const result = await auth.getSession();
  if (!receivedEvent) publish(result.data.session);

  async function signOutSupabase() {
    signingOut = true;
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      if (error) throw error;
      publish(null);
    } finally {
      signingOut = false;
    }
  }

  async function refresh(rejected: string, userId: string) {
    try {
      const { data, error } = await auth.refreshSession();
      if (signingOut || signal.aborted) return;
      if (current && current.user.id !== userId) return;
      if (!error && data.session?.user.id === userId && data.session.access_token !== rejected) {
        publish(data.session);
        return data.session.access_token;
      }
      if (isRetryableRefreshError(error)) return;
    } catch (error) {
      if (isRetryableRefreshError(error)) return;
    }
    if (signingOut || signal.aborted || (current && current.user.id !== userId)) return;
    publish(null);
    await signOutSupabase().catch(() => undefined);
  }

  return {
    session: () => current,
    async signInWithGoogle() {
      const { origin, pathname, search } = window.location;
      const { error } = await auth.signInWithOAuth({
        provider: 'google', options: { redirectTo: origin + pathname + search },
      });
      if (error) throw error;
    },
    signOutSupabase,
    refreshSessionToken(rejected: string, userId: string) {
      if (!current || current.user.id !== userId || signingOut || signal.aborted) return;
      if (current.access_token !== rejected) return current.access_token;
      refreshing ??= refresh(rejected, userId).finally(() => { refreshing = undefined; });
      return refreshing;
    },
  };
}
