import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Card, CardContent } from '@jasonkeung/design-system/card';
import type { Session } from '@supabase/supabase-js';
import { createBrowserAuth, loadAuthConfig, readOAuthError, type BrowserAuth } from './auth.js';
import { Input } from '@jasonkeung/design-system/input';
import { ChevronLeft, Hash, PanelLeft, Sparkles } from 'lucide-react';
import type { Agent, AgentCreation, AgentUpdate, Channel, VoiceConfig } from '../shared/domain.js';
import { ApiError, createClient, errorMessage } from './api.js';
import { ResizeHandle } from './components/ResizeHandle.js';
import { Sidebar } from './components/Sidebar.js';
import { Thread } from './components/Thread.js';
import { usePanelLayout } from './panelWidths.js';
import { useTheme } from './theme.js';

const NotificationsMenu = lazy(() => import('./components/NotificationsMenu.js').then(module => ({ default: module.NotificationsMenu })));

function TokenForm({ onToken }: { onToken: (token: string) => void }) {
  const [draft, setDraft] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft.trim()) onToken(draft.trim());
  }
  return (
    <main className="workspace-gate">
      <form className="form-stack" onSubmit={submit}>
        <Brand />
        <h1>Unlock your workspace</h1>
        <Input className="w-full" type="password" aria-label="Workspace token" placeholder="Workspace token"
          value={draft} onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)} />
        <Button type="submit" disabled={!draft.trim()}>Connect</Button>
      </form>
    </main>
  );
}

const accessDenied = 'This Google account does not have access to this workspace.';

function AuthGate({ auth, deniedEmail, denied, initialError, onSignOut }: {
  auth: BrowserAuth; deniedEmail?: string; denied: boolean; initialError: string; onSignOut: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (denied) await onSignOut();
      else await auth.signInWithGoogle();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return <main className="workspace-gate">
    <Card className="w-full max-w-sm">
      <CardContent className="form-stack">
        <Brand />
        <h1>{denied ? 'Access denied' : 'Sign in'}</h1>
        <p>{denied ? accessDenied : 'Sign in with Google to open your workspace.'}</p>
        {deniedEmail && <p className="break-all text-muted-foreground">{deniedEmail}</p>}
        <Button size="lg" className="mt-2 min-h-11" disabled={busy} onClick={submit}>
          {denied ? (busy ? 'Signing out…' : 'Sign out') : (busy ? 'Opening Google…' : 'Sign in with Google')}
        </Button>
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  </main>;
}

function JoinForm({ code, onJoin }: { code: string; onJoin: (result: { token: string; channelId: string }) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      onJoin(await createClient('').request('/invites/accept', 'POST', { code, name: name.trim() }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <main className="workspace-gate">
    <form className="form-stack" onSubmit={join}>
      <Brand />
      <h1>Join channel</h1>
      <label>Display name
        <Input className="w-full" name="name" autoComplete="nickname" value={name} maxLength={100} required
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => setName(event.target.value)} />
      </label>
      <Button type="submit" disabled={busy || !name.trim()}>{busy ? 'Joining…' : 'Join channel'}</Button>
      {error && <p role="alert">{error}</p>}
    </form>
  </main>;
}

function Brand() {
  return <div className="brand"><span><Sparkles size={17} aria-hidden="true" /></span>Personal Agent</div>;
}

interface WorkspaceData {
  channels: Channel[];
  agents: Agent[];
  boatMode?: boolean;
  ownerId?: string;
  canProvision?: boolean;
}

const tokenKey = 'personal-agent-token';

function readToken() {
  const { hash, pathname, search } = window.location;
  if (hash.startsWith('#token=')) {
    window.history.replaceState(null, '', pathname + search);
    try {
      const token = decodeURIComponent(hash.slice('#token='.length));
      if (token) localStorage.setItem(tokenKey, token);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
    }
  }
  return localStorage.getItem(tokenKey) ?? '';
}

const emptyWorkspace: WorkspaceData = { channels: [], agents: [] };
const mobileQuery = '(width < 768px)';

function readDestination() {
  const params = new URLSearchParams(window.location.search);
  return { channel: params.get('channel') ?? '', thread: params.get('thread') ?? undefined };
}

function cleanupPushSubscription(activeClient?: ReturnType<typeof createClient>) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  void navigator.serviceWorker.ready
    .then(registration => registration.pushManager.getSubscription())
    .then(async subscription => {
      if (!subscription) return;
      if (activeClient) {
        await activeClient.request('/push/subscriptions', 'DELETE', { endpoint: subscription.endpoint }).catch(() => undefined);
      }
      await subscription.unsubscribe().catch(() => undefined);
    })
    .catch(() => undefined);
}

export function App() {
  const [theme, changeTheme] = useTheme();
  const [storedToken, setToken] = useState<string>();
  const [auth, setAuth] = useState<{ mode: 'token' } | { mode: 'supabase'; browser: BrowserAuth }>();
  const [authRetry, setAuthRetry] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const [oauthError, setOAuthError] = useState('');
  const [authError, setAuthError] = useState('');
  const [denied, setDenied] = useState(false);
  const browser = auth?.mode === 'supabase' ? auth.browser : undefined;
  const supabaseSession = browser && !storedToken ? session : null;
  const token = storedToken || supabaseSession?.access_token || '';
  const sessionUserId = supabaseSession?.user.id;
  const authReady = !!auth && storedToken !== undefined;
  const ready = authReady && (!browser || !!token);
  useLayoutEffect(() => {
    setToken(readToken());
    const signInError = readOAuthError();
    if (signInError) setOAuthError(signInError);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('channel') && !url.searchParams.has('thread')) return;
    url.searchParams.delete('channel');
    url.searchParams.delete('thread');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, [ready]);
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.search).get('invite'));
  const joining = !!invite && authReady && (!token || denied);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(emptyWorkspace);
  const openingWorkspace = !authReady || (!!supabaseSession && !denied && data === emptyWorkspace && !error);
  const workspaceVisible = !openingWorkspace && !joining && !locked && !denied && (!browser || !!token);
  const [destination, setDestination] = useState(readDestination);
  const [revision, setRevision] = useState(0);
  const [sidebar, setSidebar] = useState(true);
  const [mobile, setMobile] = useState(() => window.matchMedia?.(mobileQuery).matches ?? false);
  const [showChannels, setShowChannels] = useState(false);
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig>();
  const [surfaceRevision, setSurfaceRevision] = useState(0);
  const [boardRevision, setBoardRevision] = useState(0);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const workspace = useRef<HTMLDivElement>(null);
  const { style, resizePanel, setBoardLayout } = usePanelLayout(workspace, sidebar);
  const mobileHeading = useRef<HTMLHeadingElement>(null);
  const previousView = useRef(showChannels);
  const previousSessionUserId = useRef<string | undefined>(undefined);
  const client = useMemo(() => createClient(storedToken ?? '', storedToken ? undefined : browser), [browser, storedToken]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setAuthError('');
    void loadAuthConfig(signal).then(async config => {
      if (signal.aborted) return;
      if (config.mode === 'token') {
        setAuth(config);
        return;
      }
      const browser = await createBrowserAuth(config.supabaseUrl, config.supabaseAnonKey, setSession, signal);
      if (!signal.aborted) setAuth({ mode: 'supabase', browser });
    }).catch(failure => {
      if (signal.aborted) return;
      setAuthError(errorMessage(failure));
      controller.abort();
    });
    return () => controller.abort();
  }, [authRetry]);

  useEffect(() => {
    if (previousSessionUserId.current && !sessionUserId) cleanupPushSubscription();
    previousSessionUserId.current = sessionUserId;
    setDenied(false);
    setData(emptyWorkspace);
  }, [sessionUserId, storedToken]);

  useEffect(() => {
    const query = window.matchMedia?.(mobileQuery);
    if (!query) return;
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const shell = workspace.current;
    if (!mobile || !viewport || !shell) return;
    // Safari can resize only the visual viewport when its keyboard opens.
    const resize = () => {
      if (viewport.scale === 1) shell.style.setProperty('--visible-height', `${viewport.height}px`);
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      shell.style.removeProperty('--visible-height');
    };
  }, [mobile, workspaceVisible]);

  useLayoutEffect(() => {
    if (mobile && previousView.current !== showChannels) mobileHeading.current?.focus({ preventScroll: true });
    previousView.current = showChannels;
  }, [mobile, showChannels]);

  const signOut = useCallback(async (preserveDestination = false) => {
    const activeToken = storedToken || browser?.session()?.access_token || '';
    cleanupPushSubscription(activeToken ? createClient(activeToken) : undefined);
    if (browser && (!preserveDestination || !storedToken)) await browser.signOutSupabase();
    localStorage.removeItem(tokenKey);
    setToken('');
    setData(emptyWorkspace);
    if (!preserveDestination) setDestination({ channel: '', thread: undefined });
    setError('');
    setOAuthError('');
    setDenied(false);
    setLocked(!browser);
    setShowChannels(false);
  }, [browser, storedToken]);

  useEffect(() => {
    if (!invite || !token || !authReady || locked || denied || (supabaseSession && data === emptyWorkspace)) return;
    let active = true;
    void client.request<{ channelId: string }>('/invites/accept', 'POST', { code: invite }).then(
      ({ channelId }) => {
        if (!active) return;
        const url = new URL(window.location.href);
        url.searchParams.delete('invite');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        setInvite(null);
        setDestination({ channel: channelId, thread: undefined });
        refresh();
      },
      failure => {
        if (!active) return;
        setInvite(null);
        setError(errorMessage(failure));
      },
    );
    return () => { active = false; };
  }, [authReady, client, data, denied, invite, locked, refresh, supabaseSession, token]);

  useEffect(() => {
    if (locked || joining || !ready || denied) return;
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([
      client.request<Channel[]>('/channels', 'GET', undefined, signal),
      client.agents(signal),
    ]).then(([channels, agentList]) => {
      if (!signal.aborted) {
        setData({ channels, ...agentList });
        setError('');
      }
    }, failure => {
      if (signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 403 && sessionUserId) setDenied(true);
      else if (failure instanceof ApiError && failure.status === 401 && !sessionUserId) void signOut(true);
      else setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, denied, locked, joining, ready, revision, sessionUserId, signOut]);

  useEffect(() => {
    if (locked || joining || !ready || denied) return;
    const controller = new AbortController();
    client.request<VoiceConfig>('/voice/config', 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setVoiceConfig(result);
    }, () => { if (!controller.signal.aborted) setVoiceConfig(undefined); });
    return () => controller.abort();
  }, [client, denied, joining, locked, ready, sessionUserId]);

  useEffect(() => {
    if (locked || joining || !ready || denied) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let lastId: string | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let batch: ReturnType<typeof setTimeout> | undefined;
    let workspaceDirty = false;
    let boardDirty = false;
    let surfacesDirty = false;
    let notificationsDirty = false;

    function receive(type: string, id?: string) {
      if (signal.aborted) return;
      lastId = id ?? lastId;
      workspaceDirty ||= type === 'ready' || type === 'channel.updated' || type === 'agent.updated';
      notificationsDirty ||= type === 'ready' || type.startsWith('notification.');
      surfacesDirty ||= type === 'surface.updated' || type === 'ready';
      boardDirty ||= type !== 'surface.updated' && !type.startsWith('notification.');
      batch ??= setTimeout(() => {
        if (workspaceDirty) refresh();
        workspaceDirty = false;
        if (surfacesDirty) setSurfaceRevision(value => value + 1);
        surfacesDirty = false;
        if (boardDirty) setBoardRevision(value => value + 1);
        if (notificationsDirty) setNotificationRevision(value => value + 1);
        boardDirty = false;
        notificationsDirty = false;
        batch = undefined;
      }, 30);
    }

    async function connect() {
      try {
        await client.boardEvents(lastId, signal, receive);
      } catch (failure) {
        if (!signal.aborted && failure instanceof ApiError && failure.status === 401) {
          if (!sessionUserId) void signOut(true);
          return;
        }
      }
      if (!signal.aborted) retry = setTimeout(() => void connect(), 1500);
    }

    void connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
      clearTimeout(batch);
    };
  }, [client, denied, locked, joining, ready, refresh, sessionUserId, signOut]);

  const relock = useCallback(() => { if (!sessionUserId) void signOut(true); }, [sessionUserId, signOut]);

  function navigate(channel: string, thread?: string) {
    setDestination({ channel, thread });
    setShowChannels(false);
  }

  if (invite && joining) return <JoinForm code={invite} onJoin={({ token: next, channelId }) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('invite');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    localStorage.setItem(tokenKey, next);
    setInvite(null);
    setToken(next);
    setDenied(false);
    setLocked(false);
    navigate(channelId);
  }} />;

  if (authError && !authReady) return <main className="workspace-gate">
    <div className="form-stack">
      <Brand />
      <p role="alert">{authError}</p>
      <Button type="button" variant="outline" onClick={() => setAuthRetry(value => value + 1)}>Try again</Button>
    </div>
  </main>;
  if (openingWorkspace) {
    return <main className="workspace-gate"><p role="status">Opening workspace…</p></main>;
  }
  if (browser && (!token || denied)) return <AuthGate key={denied ? 'denied' : 'sign-in'} auth={browser}
    denied={denied} deniedEmail={denied ? supabaseSession?.user.email : undefined}
    initialError={denied ? '' : oauthError} onSignOut={() => signOut()} />;
  if (locked) return <TokenForm onToken={next => {
    localStorage.setItem(tokenKey, next);
    setToken(next);
    setLocked(false);
  }} />;

  const channel = data.channels.find(item => item.id === destination.channel)
    ?? data.channels.find(item => item.slug === 'inbox') ?? data.channels[0];
  const navigation = {
    channels: data.channels, ownerId: data.ownerId, canProvision: data.canProvision, client, current: channel?.id ?? '', agents: data.agents, boatMode: data.boatMode,
    onChannel: (id: string) => navigate(id),
    onSignOut: token ? () => { void signOut().catch(failure => setError(errorMessage(failure))); } : undefined,
    onCreateAgent: async (fields: AgentCreation) => {
      const created = await client.request<Agent>('/agents', 'POST', fields);
      setData(current => ({ ...current, agents: [...current.agents, created] }));
      refresh();
    },
    onEditAgent: async (id: string, fields: AgentUpdate) => {
      const updated = await client.request<Agent>(`/agents/${id}`, 'PATCH', fields);
      setData(current => ({ ...current, agents: current.agents.map(item => item.id === id ? updated : item) }));
      refresh();
    },
    onCreate: async (name: string) => {
      const created = await client.request<Channel>('/channels', 'POST', { name });
      setData(current => ({ ...current, channels: [...current.channels, created] }));
      navigate(created.id);
    },
  };

  const bell = <Suspense fallback={null}>
    <NotificationsMenu client={client} revision={notificationRevision} navigate={navigate} />
  </Suspense>;
  return (
    <div className="workspace" ref={workspace} data-sidebar={sidebar} style={style}>
      {mobile ? <header className="mobile-bar" data-view={showChannels ? 'home' : 'thread'}>
        {showChannels ? (
          <div className="mobile-home-title">
            <Brand />
            <h1 ref={mobileHeading} tabIndex={-1}>Channels</h1>
          </div>
        ) : <>
          <Button type="button" className="mobile-bar-action" size="icon" variant="ghost"
            aria-label="Back to channels" aria-controls="workspace-sidebar" onClick={() => setShowChannels(true)}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <div className="mobile-channel">
            <h1 ref={mobileHeading} tabIndex={-1}><Hash aria-hidden="true" /><span>{channel?.name ?? 'Workspace'}</span></h1>
          </div>
        </>}
        {bell}
      </header> : <header className="workspace-bar">
        <div className="workspace-brand">
          <Button className="desktop-toggle" variant="ghost" size="icon" aria-label={sidebar ? 'Hide navigation' : 'Show navigation'}
            title={sidebar ? 'Hide navigation' : 'Show navigation'}
            aria-expanded={sidebar} aria-controls="workspace-sidebar" onClick={() => setSidebar(!sidebar)}>
            <PanelLeft aria-hidden="true" />
          </Button>
          <Brand />
        </div>
        <div className="channel-title"><Hash size={20} aria-hidden="true" /><h1>{channel?.name ?? 'Workspace'}</h1></div>
        {bell}
      </header>}
      {error && <div className="workspace-error" role="alert">{error} <Button size="sm" variant="outline" onClick={refresh}>Retry</Button></div>}
      <div className="workspace-grid">
        <Sidebar {...navigation} theme={theme} onThemeChange={changeTheme}
          mobile={mobile} hidden={mobile ? !showChannels : !sidebar} />
        {!mobile && sidebar && <ResizeHandle label="Resize sidebar" controls="workspace-sidebar" size={resizePanel('sidebar')} />}
        {channel ? <Thread key={channel.id} channel={channel} agents={data.agents} client={client} boardRevision={boardRevision}
          ownerId={data.ownerId} workspaceOwner={data.canProvision} surfaceRevision={surfaceRevision}
          voiceEnabled={voiceConfig?.enabled === true} mobile={mobile} hidden={mobile && showChannels} onUnauthorized={relock} theme={theme}
          threadListResize={resizePanel('threadList')} sidePanelResize={resizePanel('sidePanel')} onLayoutChange={setBoardLayout}
          requestedThread={channel.id === destination.channel ? destination : undefined} />
          : (!mobile || !showChannels) && <main className="workspace-placeholder" role="status">{error ? 'Workspace unavailable' : data.boatMode === undefined ? 'Opening workspace…' : 'No channels available.'}</main>}
      </div>
    </div>
  );
}
