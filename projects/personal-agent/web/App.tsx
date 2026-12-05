import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { ChevronLeft, GitBranch, Hash, House, MessageCircle, PanelLeft, PanelRight, Sparkles } from 'lucide-react';
import type { Agent, AgentCreation, AgentUpdate, Channel, Message, Run } from '../shared/domain.js';
import { ApiError, createClient, errorMessage } from './api.js';
import { RunsPanel } from './components/RunsPanel.js';
import { Sidebar } from './components/Sidebar.js';
import { Thread } from './components/Thread.js';
import { useTheme } from './theme.js';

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

function Brand() {
  return <div className="brand"><span><Sparkles size={17} aria-hidden="true" /></span>Personal Agent</div>;
}

interface WorkspaceData {
  channelId?: string;
  channels: Channel[];
  messages: Message[];
  agents: Agent[];
  boatMode?: boolean;
  runs: Run[];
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

const emptyWorkspace: WorkspaceData = { channels: [], messages: [], agents: [], runs: [] };

type MobileView = 'home' | 'thread' | 'runs';
const mobileQuery = '(width < 768px)';
const mobileTabs = [
  { view: 'home', title: 'Home', Icon: House },
  { view: 'thread', title: 'Chat', Icon: MessageCircle },
  { view: 'runs', title: 'Runs', Icon: GitBranch },
] as const;

export function App() {
  const [theme, changeTheme] = useTheme();
  const [token, setToken] = useState<string>();
  useLayoutEffect(() => { setToken(readToken()); }, []);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(emptyWorkspace);
  const [requestedChannel, setRequestedChannel] = useState('');
  const [requestedAgent, setRequestedAgent] = useState('main-personal-agent');
  const [revision, setRevision] = useState(0);
  const [sidebar, setSidebar] = useState(true);
  const [showRuns, setShowRuns] = useState(true);
  const [mobile, setMobile] = useState(() => window.matchMedia?.(mobileQuery).matches ?? false);
  const [mobileView, setMobileView] = useState<MobileView>('thread');
  const workspace = useRef<HTMLDivElement>(null);
  const mobileHeading = useRef<HTMLHeadingElement>(null);
  const previousView = useRef(mobileView);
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
    if (mobile && previousView.current !== mobileView) mobileHeading.current?.focus({ preventScroll: true });
    previousView.current = mobileView;
  }, [mobile, mobileView]);

  const signOut = useCallback(() => {
    localStorage.removeItem(tokenKey);
    setToken('');
    setData(emptyWorkspace);
    setRequestedChannel('');
    setRequestedAgent('main-personal-agent');
    setError('');
    setLocked(true);
    setMobileView('thread');
  }, []);

  useEffect(() => {
    if (locked || token === undefined) return;
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      const signal = controller.signal;
      try {
        const [channels, agentList, runs] = await Promise.all([
          client.request<Channel[]>('/channels', 'GET', undefined, signal),
          client.agents(signal),
          client.request<Run[]>('/runs', 'GET', undefined, signal),
        ]);
        const channelId = channels.find(channel => channel.id === requestedChannel)?.id
          ?? channels.find(channel => channel.slug === 'inbox')?.id ?? channels[0]?.id;
        const messages = channelId
          ? await client.request<Message[]>(`/channels/${channelId}/messages`, 'GET', undefined, signal)
          : [];
        if (!signal.aborted) {
          setData({ channelId, channels, messages, ...agentList, runs });
          setError('');
        }
      } catch (failure) {
        if (signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) {
          signOut();
        } else {
          setError(errorMessage(failure));
        }
      } finally {
        loading = false;
      }
    }
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [client, locked, requestedChannel, revision, signOut, token]);

  if (locked) return <TokenForm onToken={next => {
    localStorage.setItem(tokenKey, next);
    setToken(next);
    setLocked(false);
  }} />;

  const channel = data.channels.find(item => item.id === requestedChannel)
    ?? data.channels.find(item => item.id === data.channelId);
  const open = Boolean(channel && channel.id === data.channelId);
  const agentId = data.agents.find(item => item.id === requestedAgent && item.enabled)?.id
    ?? data.agents.find(item => item.enabled)?.id ?? '';
  const agent = data.agents.find(item => item.id === agentId);
  const runs = data.runs.filter(run => run.channelId === channel?.id);
  const navigation = {
    channels: data.channels, current: channel?.id ?? '', agents: data.agents, boatMode: data.boatMode, agentId,
    onChannel: (id: string) => { setRequestedChannel(id); setMobileView('thread'); },
    onAgent: setRequestedAgent,
    onSignOut: token ? signOut : undefined,
    onCreateAgent: async (fields: AgentCreation) => {
      const created = await client.request<Agent>('/agents', 'POST', fields);
      setData(current => ({ ...current, agents: [...current.agents, created] }));
      setRequestedAgent(created.id);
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
      setRequestedChannel(created.id);
      setMobileView('thread');
    },
  };

  return (
    <div className="workspace" ref={workspace} data-sidebar={sidebar} data-runs={showRuns}>
      {mobile ? <header className="mobile-bar" data-view={mobileView}>
        {mobileView === 'home' ? (
          <div className="mobile-home-title">
            <Brand />
            <h1 ref={mobileHeading} tabIndex={-1}>Home</h1>
          </div>
        ) : (
          <>
            <Button type="button" className="mobile-bar-action" size="icon" variant="ghost"
              aria-label={mobileView === 'runs' ? 'Back to chat' : 'Back to channels'}
              aria-controls={mobileView === 'runs' ? (open ? 'channel-thread' : undefined) : 'workspace-sidebar'}
              onClick={() => setMobileView(mobileView === 'runs' ? 'thread' : 'home')}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <div className="mobile-channel">
              <h1 ref={mobileHeading} tabIndex={-1}><Hash aria-hidden="true" />
                <span>{channel?.name ?? 'Workspace'}{mobileView === 'runs' && ' · Runs'}</span>
              </h1>
              {mobileView === 'thread' && agent && <p>{agent.name} · <span className="technical">{agent.harness}</span></p>}
            </div>
            {mobileView === 'thread' && (
              <Button type="button" className="mobile-bar-action" variant="ghost" size="icon" aria-label="Open runs"
                aria-controls={open ? 'channel-runs' : undefined} disabled={!channel} onClick={() => setMobileView('runs')}><GitBranch aria-hidden="true" /></Button>
            )}
          </>
        )}
      </header> : <header className="workspace-bar">
        <div className="workspace-brand">
          <Button className="desktop-toggle" variant="ghost" size="icon" aria-label={sidebar ? 'Hide navigation' : 'Show navigation'} aria-expanded={sidebar} aria-controls="workspace-sidebar"
            onClick={() => setSidebar(!sidebar)}><PanelLeft aria-hidden="true" /></Button>
          <Brand />
        </div>
        <div className="channel-title">
          <Hash size={20} aria-hidden="true" />
          <h1>{channel?.name ?? 'Workspace'}</h1>
        </div>
        <div className="workspace-actions">
          <Button className="desktop-toggle" variant="ghost" size="icon" aria-label={showRuns ? 'Toggle runs panel' : 'Open runs'}
            aria-expanded={showRuns} aria-controls={open ? 'channel-runs' : undefined} disabled={!open}
            onClick={() => setShowRuns(!showRuns)}><PanelRight aria-hidden="true" /></Button>
        </div>
      </header>}
      {error && <div className="workspace-error" role="alert">{error} <Button size="sm" variant="outline" onClick={refresh}>Retry</Button></div>}
      <div className="workspace-grid">
        <Sidebar {...navigation} theme={theme} onThemeChange={changeTheme}
          mobile={mobile} hidden={mobile ? mobileView !== 'home' : !sidebar} />
        {channel && open ? (
          <>
            <Thread key={`thread-${channel.id}`} channel={channel} messages={data.messages} runs={runs} agents={data.agents} agentId={agentId}
              onAgent={setRequestedAgent} client={client} refresh={refresh} mobile={mobile} hidden={mobile && mobileView !== 'thread'} />
            <RunsPanel key={`runs-${channel.id}`} runs={runs} lineage={data.runs} agents={data.agents} client={client}
              onClose={mobile ? undefined : () => setShowRuns(false)}
              hidden={mobile ? mobileView !== 'runs' : !showRuns}
            />
          </>
        ) : (!mobile || mobileView !== 'home') && <main className="workspace-placeholder" role="status">{error ? 'Workspace unavailable' : 'Opening workspace…'}</main>}
      </div>
      {mobile && (
        <nav className="mobile-tabs" aria-label="Workspace views">
          {mobileTabs.map(({ view, title, Icon }) => (
            <Button key={view} type="button" variant="ghost" aria-current={mobileView === view ? 'page' : undefined}
              aria-controls={view === 'home' ? 'workspace-sidebar'
                : open ? (view === 'thread' ? 'channel-thread' : 'channel-runs') : undefined}
              disabled={view === 'runs' && !channel} onClick={() => setMobileView(view)}>
              <Icon aria-hidden="true" />{title}
            </Button>
          ))}
        </nav>
      )}
    </div>
  );
}
