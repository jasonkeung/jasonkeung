import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound, LogOut, Moon, Sun } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Card, CardContent } from '@jasonkeung/design-system/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@jasonkeung/design-system/tabs';
import { Toaster, toast } from '@jasonkeung/design-system/toast';
import { useSupabase } from '@/contexts/SupabaseContext';
import GoogleSignIn from '@/pages/media/GoogleSignIn';
import HealthIndicators from './HealthIndicators';
import InferencePanel from './InferencePanel';
import TrafficPanel from './TrafficPanel';

const heading = 'font-(family-name:--font-display) font-semibold tracking-tight uppercase';
const THEME_KEY = 'jk-design-theme';
const VALID_TABS = new Set(['traffic', 'inference']);
const VALID_DAYS = new Set(['7', '30', '90']);

function getInitialTheme() {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem(THEME_KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function SignedOut({ signIn }) {
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <Card className="w-full max-w-sm p-8 text-center">
        <CardContent className="px-0">
          <KeyRound aria-hidden="true" className="mx-auto mb-5 size-9 text-(--accent-primary-hover)" />
          <h1 className={`${heading} text-5xl`}>Admin</h1>
          <div className="mt-6">
            <GoogleSignIn signIn={signIn} />
          </div>
          <p className="mt-5 text-sm">
            <Link className="underline" to="/">Back to Jason Keung</Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

function SignedIn({ token, email, signOut, theme, onToggleTheme }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [authError, setAuthError] = useState(null);

  const rawTab = searchParams.get('tab');
  const activeTab = VALID_TABS.has(rawTab) ? rawTab : 'traffic';

  const rawDays = searchParams.get('days');
  const days = VALID_DAYS.has(rawDays) ? rawDays : '30';
  const app = searchParams.get('app') || '';
  const label = app ? (searchParams.get('label') || '') : '';

  const updateParams = useCallback((updates) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(updates)) {
        if (!value || (key === 'tab' && value === 'traffic') || (key === 'days' && value === '30')) {
          next.delete(key);
        } else {
          next.set(key, value);
        }
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const handleAuthError = useCallback((error) => {
    setAuthError((prev) => prev || error);
  }, []);

  if (authError) {
    const forbidden = authError.status === 403;
    const unauthorized = authError.status === 401;
    return (
      <main className="mx-auto grid min-h-dvh max-w-sm content-center gap-4 px-5">
        <h1 className={`${heading} text-4xl`}>Admin</h1>
        <p role="alert">
          {forbidden
            ? 'This Google account does not have access to Admin.'
            : unauthorized
              ? 'Your session expired. Sign in again.'
              : 'Could not verify Admin access.'}
        </p>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={signOut}>Sign out</Button>
        </div>
      </main>
    );
  }

  return (
    <>
      <a href="#admin-main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-card focus:p-3">
        Skip to content
      </a>
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-3">
          <div className="flex flex-wrap items-center gap-5">
            <div className="flex items-center gap-4">
              <Link to="/admin" className={`${heading} text-2xl text-foreground`}>Admin</Link>
              <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">Home</Link>
            </div>
            <HealthIndicators enabled />
          </div>
          <div className="flex items-center gap-2">
            {email && <span className="hidden text-sm text-muted-foreground md:inline">{email}</span>}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={onToggleTheme}
            >
              {theme === 'dark' ? <Sun aria-hidden="true" className="size-4" /> : <Moon aria-hidden="true" className="size-4" />}
            </Button>
            <Button variant="ghost" size="sm" onClick={signOut}>
              <LogOut aria-hidden="true" className="size-4" /> Sign out
            </Button>
          </div>
        </div>
      </header>

      <main id="admin-main" tabIndex={-1} className="mx-auto max-w-5xl px-6 py-8">
        <Tabs
          value={activeTab}
          onValueChange={(next) => {
            if (next) updateParams({ tab: next });
          }}
        >
          <TabsList variant="line" aria-label="Admin sections" className="mb-8 w-full justify-start border-b border-border">
            <TabsTrigger value="traffic" className="flex-none px-4">Traffic</TabsTrigger>
            <TabsTrigger value="inference" className="flex-none px-4">Inference</TabsTrigger>
          </TabsList>

          <TabsContent value="traffic">
            <TrafficPanel
              token={token}
              days={days}
              app={app}
              label={label}
              onFilterChange={updateParams}
              onAuthError={handleAuthError}
            />
          </TabsContent>

          <TabsContent value="inference">
            <InferencePanel token={token} onAuthError={handleAuthError} />
          </TabsContent>
        </Tabs>
      </main>
    </>
  );
}

export default function AdminApp() {
  const { supabase, auth } = useSupabase();
  const [session, setSession] = useState(undefined);
  const [container, setContainer] = useState(null);
  const [theme, setTheme] = useState(getInitialTheme);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, current) => {
      setSession(current);
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    window.localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Admin — Jason Keung';
    return () => { document.title = previous; };
  }, []);

  async function signIn() {
    return auth.signInWithGoogle(`${window.location.origin}/admin`);
  }

  async function signOut() {
    try {
      await auth.signOut();
    } catch {
      toast.error('Could not sign out. Try again.');
    }
  }

  function toggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  return (
    <div
      ref={setContainer}
      id="admin-app"
      data-theme={theme}
      className="jk-design min-h-dvh bg-background text-foreground"
    >
      {container && <Toaster container={container} side="bottom" align="center" />}
      {session === undefined ? (
        <main className="grid min-h-dvh place-items-center">
          <p role="status" className="text-sm text-muted-foreground">Loading…</p>
        </main>
      ) : session?.access_token ? (
        <SignedIn
          key={session.user?.id}
          token={session.access_token}
          email={session.user?.email}
          signOut={signOut}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
      ) : (
        <SignedOut signIn={signIn} />
      )}
    </div>
  );
}
