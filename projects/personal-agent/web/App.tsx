import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { ChevronLeft, Hash, PanelLeft, Sparkles } from 'lucide-react';
import type { Agent, AgentCreation, AgentUpdate, Channel, VoiceConfig } from '../shared/domain.js';
import { ApiError, createClient, errorMessage } from './api.js';
import { Sidebar } from './components/Sidebar.js';
import { Thread } from './components/Thread.js';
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
  canEditBrain?: boolean;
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

export function App() {
  const [theme, changeTheme] = useTheme();
  const [token, setToken] = useState<string>();
  useLayoutEffect(() => {
    setToken(readToken());
    const url = new URL(window.location.href);
    if (!url.searchParams.has('channel') && !url.searchParams.has('thread')) return;
    url.searchParams.delete('channel');
    url.searchParams.delete('thread');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, []);
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.search).get('invite'));
  const joining = !!invite && token === '';
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(emptyWorkspace);
  const [destination, setDestination] = useState(readDestination);
  const [revision, setRevision] = useState(0);
  const [sidebar, setSidebar] = useState(true);
  const [mobile, setMobile] = useState(() => window.matchMedia?.(mobileQuery).matches ?? false);
  const [showChannels, setShowChannels] = useState(false);
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig>();
  const [surfaceRevision, setSurfaceRevision] = useState(0);
  const [boardRevision, setBoardRevision] = useState(0);
  const [commitmentRevision, setCommitmentRevision] = useState(0);
  const [brainRevision, setBrainRevision] = useState(0);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const workspace = useRef<HTMLDivElement>(null);
  const mobileHeading = useRef<HTMLHeadingElement>(null);
  const previousView = useRef(showChannels);
  const client = useMemo(() => createClient(token ?? ''), [token]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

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
  }, [locked, mobile]);

  useLayoutEffect(() => {
    if (mobile && previousView.current !== showChannels) mobileHeading.current?.focus({ preventScroll: true });
    previousView.current = showChannels;
  }, [mobile, showChannels]);

  const signOut = useCallback((preserveDestination = false) => {
    const activeClient = client;
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      void navigator.serviceWorker.ready
        .then(registration => registration.pushManager.getSubscription())
        .then(async subscription => {
          if (!subscription) return;
          await activeClient.request('/push/subscriptions', 'DELETE', { endpoint: subscription.endpoint }).catch(() => undefined);
          await subscription.unsubscribe().catch(() => undefined);
        })
        .catch(() => undefined);
    }
    localStorage.removeItem(tokenKey);
    setToken('');
    setData(emptyWorkspace);
    if (!preserveDestination) setDestination({ channel: '', thread: undefined });
    setError('');
    setLocked(true);
    setShowChannels(false);
  }, [client]);

  useEffect(() => {
    if (!invite || !token || locked) return;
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
  }, [client, invite, locked, refresh, token]);

  useEffect(() => {
    if (locked || joining || token === undefined) return;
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
      if (failure instanceof ApiError && failure.status === 401) signOut(true);
      else setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, locked, joining, revision, signOut, token]);

  useEffect(() => {
    if (locked || joining || token === undefined) return;
    const controller = new AbortController();
    client.request<VoiceConfig>('/voice/config', 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setVoiceConfig(result);
    }, () => { if (!controller.signal.aborted) setVoiceConfig(undefined); });
    return () => controller.abort();
  }, [client, joining, locked, token]);

  useEffect(() => {
    if (locked || joining || token === undefined) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let lastId: string | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let batch: ReturnType<typeof setTimeout> | undefined;
    let workspaceDirty = false;
    let boardDirty = false;
    let surfacesDirty = false;
    let notificationsDirty = false;
    let commitmentsDirty = false;
    let brainDirty = false;

    function receive(type: string, id?: string) {
      if (signal.aborted) return;
      lastId = id ?? lastId;
      workspaceDirty ||= type === 'ready' || type === 'channel.updated' || type === 'agent.updated';
      notificationsDirty ||= type === 'ready' || type.startsWith('notification.');
      surfacesDirty ||= type === 'surface.updated' || type === 'ready';
      commitmentsDirty ||= type === 'commitment.updated' || type === 'ready';
      brainDirty ||= type === 'brain.updated' || type === 'ready';
      boardDirty ||= type !== 'commitment.updated' && type !== 'brain.updated' &&
        type !== 'surface.updated' && !type.startsWith('notification.');
      batch ??= setTimeout(() => {
        if (workspaceDirty) refresh();
        workspaceDirty = false;
        if (surfacesDirty) setSurfaceRevision(value => value + 1);
        surfacesDirty = false;
        if (boardDirty) setBoardRevision(value => value + 1);
        if (commitmentsDirty) setCommitmentRevision(value => value + 1);
        if (brainDirty) setBrainRevision(value => value + 1);
        commitmentsDirty = false;
        brainDirty = false;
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
          signOut(true);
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
  }, [client, locked, joining, refresh, signOut, token]);

  const relock = useCallback(() => signOut(true), [signOut]);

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
    setLocked(false);
    navigate(channelId);
  }} />;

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
    onSignOut: token ? () => signOut() : undefined,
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

  const bell = token === undefined ? null : <Suspense fallback={null}>
    <NotificationsMenu client={client} revision={notificationRevision} navigate={navigate} />
  </Suspense>;
  return (
    <div className="workspace" ref={workspace} data-sidebar={sidebar}>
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
          mobile={mobile} hidden={mobile ? !showChannels : !sidebar} canEditBrain={data.canEditBrain}
          selectedThread={destination.thread} commitmentRevision={commitmentRevision} brainRevision={brainRevision}
          onJump={(channelId, threadId) => { navigate(channelId, threadId); refresh(); }} />
        {channel ? <Thread key={channel.id} channel={channel} agents={data.agents} client={client} boardRevision={boardRevision}
          ownerId={data.ownerId} workspaceOwner={data.canProvision} surfaceRevision={surfaceRevision}
          voiceEnabled={voiceConfig?.enabled === true} mobile={mobile} hidden={mobile && showChannels} onUnauthorized={relock} theme={theme}
          requestedThread={channel.id === destination.channel ? destination : undefined} />
          : (!mobile || !showChannels) && <main className="workspace-placeholder" role="status">{error ? 'Workspace unavailable' : data.boatMode === undefined ? 'Opening workspace…' : 'No channels available.'}</main>}
      </div>
    </div>
  );
}
