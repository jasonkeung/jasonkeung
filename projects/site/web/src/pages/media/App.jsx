import { lazy, Suspense, useEffect, useState } from 'react';
import { Clapperboard, Images, Library, Settings2, Users } from 'lucide-react';
import { Toaster, toast } from '@jasonkeung/design-system/toast';
import { Card, CardContent } from '@jasonkeung/design-system/card';
import { useSupabase } from '@/contexts/SupabaseContext';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { mediaSearch, useMediaRoute } from './routes';
import { mediaRequest } from './api';
import GoogleSignIn from './GoogleSignIn';
import SharedEdits from './SharedEdits';
import CameraBanner from './CameraBanner';
import EditsView from './EditsView';
import LibraryTimeline from './LibraryTimeline';
import MediaSettings from './MediaSettings';
import { Button } from '@jasonkeung/design-system/button';

const PeopleView = lazy(() => import('./PeopleView'));
const heading = 'font-(family-name:--font-display) font-semibold tracking-tight uppercase';

function SignedOut({ signIn }) {
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <Card className="w-full max-w-sm p-8 text-center">
        <CardContent className="px-0">
          <Images aria-hidden="true" className="mx-auto mb-5 size-10 text-(--accent-primary-hover)" />
          <h1 className={`${heading} text-5xl`}>Media</h1>
          <p className="mt-3 text-muted-foreground">A private library for your photos and videos.</p>
          <div className="mt-6"><GoogleSignIn signIn={signIn} /></div>
          <p className="mt-5 text-sm"><Link className="underline" to="?tab=public">Browse public films</Link></p>
        </CardContent>
      </Card>
    </main>
  );
}

function SignedIn({ token, bridge, signOut }) {
  const { view, pathFor } = useMediaRoute();
  const [access, setAccess] = useState(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, '/devices', { signal: controller.signal })
      .then(({ devices }) => {
        if (!controller.signal.aborted) setAccess({ devices });
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setAccess({ error: failure.status || true });
      });
    return () => controller.abort();
  }, [token, retry]);

  if (!access?.devices) return (
    <main className="mx-auto grid min-h-dvh max-w-sm content-center gap-4 px-5">
      <h1 className={`${heading} text-4xl`}>Media</h1>
      <p role={access ? 'alert' : 'status'}>
        {!access ? 'Opening your library…' : access.error === 403 ? 'This Google account does not have access to Media.' : 'Could not open your library.'}
      </p>
      {access && <div className="flex gap-2">
        {access.error !== 403 && <Button variant="outline" onClick={() => { setAccess(null); setRetry((value) => value + 1); }}>Try again</Button>}
        <Button variant="ghost" onClick={signOut}>Sign out</Button>
      </div>}
    </main>
  );

  return (
    <>
      <a href="#media-main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-card focus:p-3">Skip to content</a>
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-8">
          <Button variant="ghost" render={<Link to={pathFor('library')} />} className={`${heading} gap-2 px-2 text-2xl`}>
            <Images aria-hidden="true" className="size-5 text-(--accent-primary-hover)" /> Media
          </Button>
          <nav aria-label="Media" className="flex flex-wrap gap-1">
            <Button variant={view === 'library' ? 'secondary' : 'ghost'} aria-current={view === 'library' ? 'page' : undefined} render={<Link to={pathFor('library')} />}>
              <Library aria-hidden="true" /> Library
            </Button>
            <Button variant={view === 'edits' ? 'secondary' : 'ghost'} aria-current={view === 'edits' ? 'page' : undefined} render={<Link to={pathFor('edits')} />}>
              <Clapperboard aria-hidden="true" /> Edits
            </Button>
            <Button variant="ghost" render={<Link to="?tab=public" />}>Public films</Button>
            <Button variant={view === 'people' ? 'secondary' : 'ghost'} aria-current={view === 'people' ? 'page' : undefined} render={<Link to={pathFor('people')} />}>
              <Users aria-hidden="true" /> People
            </Button>
            <Button variant={view === 'settings' ? 'secondary' : 'ghost'} aria-current={view === 'settings' ? 'page' : undefined} render={<Link to={pathFor('settings')} />}>
              <Settings2 aria-hidden="true" /> Settings
            </Button>
          </nav>
        </div>
      </header>
      <main id="media-main" tabIndex={-1} className="mx-auto max-w-7xl px-4 pb-16 sm:px-8">
        {bridge && <CameraBanner bridge={bridge} />}
        {view === 'settings' ? (
          <MediaSettings token={token} bridge={bridge} devices={access.devices} signOut={signOut}
            updateDevice={(device) => setAccess((previous) => previous?.devices
              ? { devices: previous.devices.map((entry) => entry.id === device.id ? device : entry) } : previous)} />
        ) : view === 'edits' ? (
          <EditsView token={token} />
        ) : view === 'people' ? (
          <Suspense fallback={<p role="status" className="pt-8">Loading people…</p>}>
            <PeopleView token={token} />
          </Suspense>
        ) : <LibraryTimeline token={token} devices={access.devices} />}
      </main>
    </>
  );
}

export default function MediaApp({ returnPath = '/' }) {
  const { supabase, auth } = useSupabase();
  const [session, setSession] = useState(undefined);
  const [container, setContainer] = useState(null);
  const bridge = window.dummiMacBridge;
  const { search } = useLocation();
  const route = mediaSearch(search);
  const navigate = useNavigate();
  const returnKey = 'media.returnSearch';
  const [pendingReturn] = useState(() => {
    if (bridge || route.search) return '';
    try {
      return mediaSearch(sessionStorage.getItem(returnKey)).search;
    } catch {
      return '';
    }
  });
  const [restoring, setRestoring] = useState(Boolean(pendingReturn && !route.search));

  useEffect(() => {
    if (!session?.access_token || bridge) return;
    if (restoring) {
      sessionStorage.removeItem(returnKey);
      setRestoring(false);
      if (!route.search) navigate({ search: pendingReturn }, { replace: true });
    }
  }, [session, route.search, navigate, bridge, restoring, pendingReturn]);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, current) => setSession(current));
    return () => subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Media';
    return () => { document.title = previous; };
  }, []);

  async function signIn() {
    if (!bridge) {
      const saved = mediaSearch(search).search;
      sessionStorage.removeItem(returnKey);
      if (saved) sessionStorage.setItem(returnKey, saved);
      try {
        return await auth.signInWithGoogle(`${window.location.origin}${returnPath}`);
      } catch (error) {
        sessionStorage.removeItem(returnKey);
        throw error;
      }
    }
    const { access_token, refresh_token } = await bridge.signInWithGoogle();
    if (typeof access_token !== 'string' || !access_token || typeof refresh_token !== 'string' || !refresh_token) {
      throw new Error('Mac sign-in did not return a session');
    }
    const { error } = await supabase.auth.setSession({ access_token, refresh_token });
    if (error) throw error;
  }

  async function signOut() {
    try {
      await auth.signOut();
    } catch {
      toast.error('Could not sign out. Try again.');
    }
  }

  return (
    <div ref={setContainer} id="media-app" className="jk-design min-h-dvh bg-background text-foreground">
      <meta name="description" content="Media is your private library for photos and videos." />
      <meta name="application-name" content="Media" />
      {container && <Toaster container={container} side="bottom" align="center" />}
      {session === undefined || (session?.access_token && restoring) ? <main className="grid min-h-dvh place-items-center"><p role="status">Opening your library…</p></main>
        : route.view === 'watch' || route.view === 'public' ? (
          <SharedEdits editId={route.itemId} session={session} signIn={signIn} signOut={signOut} />
        ) : session?.access_token ? <SignedIn key={session.user?.id} token={session.access_token} bridge={bridge} signOut={signOut} />
          : <SignedOut signIn={signIn} />}
    </div>
  );
}
