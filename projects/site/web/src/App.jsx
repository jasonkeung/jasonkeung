import { lazy, Suspense, useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { SupabaseProvider, useSupabase } from './contexts/SupabaseContext';
import { SimpleAuthProvider } from './contexts/SimpleAuthContext';
import { isOwnerOrOperator } from './auth/owner';
import { trackPageview } from './analytics/trackPageview';
import './index.css';

const Admin = lazy(() => import('./pages/admin/App'));
const Content = lazy(() => import('./pages/content/App'));
const Design = lazy(() => import('./design/App'));
const Games = lazy(() => import('./games/App'));
const Inference = lazy(() => import('./inference/App'));
const Media = lazy(() => import('./pages/media/App'));
const driveHost = 'drive.jasonkeung.com';
const driveURL = `https://${driveHost}/`;

const projects = [
  { path: '/media', name: 'Media', description: 'A private library for photos and videos.' },
  { path: '/games', name: 'Games', description: 'Play six games including Harvest Defense, Word Hunt, and Connections.' },
  { path: '/design', name: 'Design Field Guide', description: 'Explore the components, tokens, and patterns behind Jason Keung.' },
];

const ownerProjects = [
  { path: '/content', name: 'Content', description: 'Upload reference videos into Drive to study and build content formats.' },
  { path: '/inference', name: 'Inference', description: 'Personal ChatGPT and Gemini gateway, API keys, TPS, and usage.' },
  { path: '/admin', name: 'Admin', description: 'Owner console for inference keys and service administration.' },
  { path: 'https://tickr.nyc', name: 'Tickets', description: 'Event tickets and alerts on tickr.nyc.', external: true },
];

function Home({ mediaOnDrive }) {
  const { supabase } = useSupabase() || {};
  const [isOwner, setIsOwner] = useState(false);

  useEffect(() => {
    if (!supabase) return undefined;
    let alive = true;
    const sync = (user) => {
      if (alive) setIsOwner(isOwnerOrOperator(user?.email));
    };
    supabase.auth.getUser().then(({ data }) => sync(data?.user ?? null)).catch(() => sync(null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      sync(session?.user ?? null);
    });
    return () => {
      alive = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const cards = isOwner ? [...projects, ...ownerProjects] : projects;

  return (
    <main className="mx-auto max-w-4xl px-6 py-20">
      <h1 className="mb-10 text-5xl font-bold tracking-tight">Jason Keung</h1>
      <nav aria-label="Projects" className="grid gap-4 sm:grid-cols-3">
        {cards.map(({ name, path, description, external: isExternal }) => {
          const external = isExternal || (mediaOnDrive && path === '/media');
          const href = isExternal ? path : driveURL;
          const ProjectLink = external ? 'a' : Link;
          return (
            <ProjectLink key={path} {...(external ? { href } : { to: path })} className="rounded-xl border border-border bg-card p-5 hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2">
              <span className="flex items-center justify-between gap-2 text-lg font-semibold">{name}<ArrowUpRight size={16} aria-hidden="true" /></span>
              <span className="mt-2 block text-sm text-muted-foreground">{description}</span>
            </ProjectLink>
          );
        })}
      </nav>
    </main>
  );
}

function MediaRoute({ onDrive = false }) {
  const { supabase } = useSupabase();
  useEffect(() => {
    const previousTitle = document.title;
    const manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = onDrive ? '/assets/manifest-media-drive.json' : '/assets/manifest-media.json';
    document.title = 'Media';
    document.head.append(manifest);
    return () => {
      manifest.remove();
      document.title = previousTitle;
    };
  }, [onDrive]);
  return supabase ? <Media returnPath={onDrive ? '/' : '/media'} /> : (
    <main className="mx-auto max-w-xl px-6 py-20">
      <h1 className="text-3xl font-bold">Media</h1>
      <p className="mt-3">Connect your Supabase project to use the media library.</p>
      {!onDrive && <Link className="mt-4 inline-block underline" to="/">Back to Jason Keung</Link>}
    </main>
  );
}

function MediaOnDrive() {
  return (
    <main className="p-6">
      <h1>Media</h1>
      <a className="mt-4 inline-block underline" href={driveURL}>Open Media on Drive</a>
    </main>
  );
}

function AdminRoute() {
  const { supabase } = useSupabase();
  return supabase ? <Admin /> : (
    <main className="mx-auto max-w-xl px-6 py-20">
      <h1 className="text-3xl font-bold">Admin</h1>
      <p className="mt-3">Connect your Supabase project to use Admin.</p>
      <Link className="mt-4 inline-block underline" to="/">Back to Jason Keung</Link>
    </main>
  );
}

function ContentRoute() {
  const { supabase } = useSupabase();
  return supabase ? <Content /> : (
    <main className="mx-auto max-w-xl px-6 py-20">
      <h1 className="text-3xl font-bold">Content</h1>
      <p className="mt-3">Connect your Supabase project to use Content.</p>
      <Link className="mt-4 inline-block underline" to="/">Back to Jason Keung</Link>
    </main>
  );
}

function routeTrackingTarget(pathname, onDrive) {
  if (onDrive) return null;
  if (pathname === '/' || pathname === '') return { app: 'site', label: 'home' };
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return null;
  if (pathname === '/content' || pathname.startsWith('/content/')) return null;
  if (pathname === '/media' || pathname.startsWith('/media/')) return null;
  if (pathname === '/design' || pathname.startsWith('/design/')) return { app: 'site', label: 'design' };
  if (pathname === '/inference' || pathname.startsWith('/inference/')) return { app: 'inference', label: 'console' };
  if (pathname === '/games' || pathname === '/games/') return { app: 'games', label: 'home' };
  if (pathname.startsWith('/games/')) {
    const slug = pathname.slice('/games/'.length).split('/')[0];
    return { app: 'games', label: slug || 'home' };
  }
  return null;
}

function PageviewTracker({ onDrive }) {
  const { pathname } = useLocation();
  const { supabase } = useSupabase() || {};

  useEffect(() => {
    const target = routeTrackingTarget(pathname, onDrive);
    if (!target) return undefined;
    let active = true;
    const send = async () => {
      let token = null;
      if (supabase) {
        try {
          const { data } = await supabase.auth.getSession();
          token = data?.session?.access_token ?? null;
        } catch {
          token = null;
        }
      }
      if (active) {
        trackPageview({ ...target, path: pathname, token });
      }
    };
    send();
    return () => { active = false; };
  }, [pathname, onDrive, supabase]);

  return null;
}

export default function Site({ hostname = window.location.hostname } = {}) {
  const onDrive = hostname === driveHost;
  const onPublicSite = hostname === 'jasonkeung.com' || hostname === 'www.jasonkeung.com';
  return (
    <BrowserRouter>
      <SupabaseProvider>
        <PageviewTracker onDrive={onDrive} />
        <Suspense fallback={<p role="status" className="p-6">Loading…</p>}>
          <Routes>
            <Route index element={onDrive ? <MediaRoute onDrive /> : <Home mediaOnDrive={onPublicSite} />} />
            {!onDrive && <>
              <Route path="/admin" element={<AdminRoute />} />
              <Route path="/content" element={<ContentRoute />} />
              <Route path="/media" element={onPublicSite ? <MediaOnDrive /> : <MediaRoute />} />
              <Route path="/games/*" element={<SimpleAuthProvider><Games /></SimpleAuthProvider>} />
              <Route path="/design" element={<Design />} />
              <Route path="/inference" element={<Inference />} />
            </>}
            <Route path="*" element={<main className="p-6"><h1>Page not found</h1><Link to="/">Back to {onDrive ? 'Media' : 'Jason Keung'}</Link></main>} />
          </Routes>
        </Suspense>
      </SupabaseProvider>
    </BrowserRouter>
  );
}
