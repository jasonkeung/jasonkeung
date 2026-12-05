import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { ChevronLeft, Hash, House, MessageCircle, NotebookPen, PanelLeft, PanelRight, Sparkles } from 'lucide-react';
import type { Channel, Message, Note, Run, Target } from '../shared/domain.js';
import { ApiError, createClient, errorMessage } from './api.js';
import { Brain } from './components/Brain.js';
import { Sidebar } from './components/Sidebar.js';
import { Thread } from './components/Thread.js';

function TokenForm({ onToken }: { onToken: (token: string) => void }) {
  const [draft, setDraft] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft.trim()) onToken(draft.trim());
  }
  return (
    <main className="workspace-gate">
      <form className="editor-form" onSubmit={submit}>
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
  targets: Target[];
  runs: Run[];
  notes: Note[];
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

const emptyWorkspace: WorkspaceData = { channels: [], messages: [], targets: [], runs: [], notes: [] };

type MobileView = 'home' | 'thread' | 'brain';
const mobileQuery = '(width < 768px)';
const mobileTabs = [
  { view: 'home', title: 'Home', Icon: House },
  { view: 'thread', title: 'Chat', Icon: MessageCircle },
  { view: 'brain', title: 'Brain', Icon: NotebookPen },
] as const;

export function App() {
  const [token, setToken] = useState<string>();
  useLayoutEffect(() => { setToken(readToken()); }, []);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(emptyWorkspace);
  const [requestedChannel, setRequestedChannel] = useState('');
  const [requestedTarget, setRequestedTarget] = useState('main-personal-agent');
  const [revision, setRevision] = useState(0);
  const [sidebar, setSidebar] = useState(true);
  const [brain, setBrain] = useState(true);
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
        const [channels, targets, runs] = await Promise.all([
          client.request<Channel[]>('/channels', 'GET', undefined, signal),
          client.request<Target[]>('/targets', 'GET', undefined, signal),
          client.request<Run[]>('/runs', 'GET', undefined, signal),
        ]);
        const channelId = channels.find(channel => channel.id === requestedChannel)?.id
          ?? channels.find(channel => channel.slug === 'inbox')?.id ?? channels[0]?.id;
        const [messages, notes] = channelId ? await Promise.all([
          client.request<Message[]>(`/channels/${channelId}/messages`, 'GET', undefined, signal),
          client.request<Note[]>(`/notes?channelId=${encodeURIComponent(channelId)}`, 'GET', undefined, signal),
        ]) : [[], []];
        if (!signal.aborted) {
          setData({ channelId, channels, messages, targets, runs, notes });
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
  const open = channel?.id === data.channelId;
  const targetId = data.targets.find(item => item.id === requestedTarget && item.enabled)?.id
    ?? data.targets.find(item => item.enabled)?.id ?? '';
  const target = data.targets.find(item => item.id === targetId);
  const runs = data.runs.filter(run => run.channelId === channel?.id);
  const navigation = {
    channels: data.channels, current: channel?.id ?? '', targets: data.targets, targetId,
    onChannel: (id: string) => { setRequestedChannel(id); setMobileView('thread'); },
    onTarget: setRequestedTarget,
    onSignOut: token ? signOut : undefined,
    onCreate: async (name: string) => {
      const created = await client.request<Channel>('/channels', 'POST', { name, surfaceType: 'doc' });
      setData(current => ({ ...current, channels: [...current.channels, created] }));
      setRequestedChannel(created.id);
      setMobileView('thread');
    },
  };

  return (
    <div className="workspace" ref={workspace} data-sidebar={sidebar} data-brain={brain} data-mobile-view={mobileView}>
      {mobile ? <header className="mobile-bar" data-view={mobileView}>
        {mobileView === 'home' ? (
          <div className="mobile-home-title">
            <Brand />
            <h1 ref={mobileHeading} tabIndex={-1}>Home</h1>
          </div>
        ) : (
          <>
            <Button type="button" className="mobile-bar-action" size="icon" variant="ghost"
              aria-label={mobileView === 'brain' ? 'Back to chat' : 'Back to channels'}
              onClick={() => setMobileView(mobileView === 'brain' ? 'thread' : 'home')}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <div className="mobile-channel">
              <h1 ref={mobileHeading} tabIndex={-1}><Hash aria-hidden="true" />
                <span>{channel?.name ?? 'Workspace'}{mobileView === 'brain' && ' · Brain'}</span>
              </h1>
              {mobileView === 'thread' && target && <p>{target.name} · {target.harness}</p>}
            </div>
            {mobileView === 'thread' && (
              <Button type="button" className="mobile-bar-action" variant="ghost" size="icon" aria-label="Open channel brain"
                disabled={!channel} onClick={() => setMobileView('brain')}><NotebookPen aria-hidden="true" /></Button>
            )}
          </>
        )}
      </header> : <header className="workspace-bar">
        <div className="workspace-brand">
          <Button className="desktop-toggle" variant="ghost" size="icon" aria-label={sidebar ? 'Hide navigation' : 'Show navigation'} aria-expanded={sidebar}
            onClick={() => setSidebar(!sidebar)}><PanelLeft aria-hidden="true" /></Button>
          <Brand />
        </div>
        <div className="channel-title">
          <Hash size={20} aria-hidden="true" />
          <h1>{channel?.name ?? 'Workspace'}</h1>
        </div>
        <div className="workspace-actions">
          <Button className="desktop-toggle" variant="ghost" size="icon" aria-label={brain ? 'Close channel brain' : 'Open channel brain'} aria-expanded={brain}
            onClick={() => setBrain(!brain)}><PanelRight aria-hidden="true" /></Button>
        </div>
      </header>}
      {error && <div className="workspace-error" role="alert">{error} <Button size="sm" variant="outline" onClick={refresh}>Retry</Button></div>}
      <div className="workspace-grid">
        <Sidebar {...navigation} mobile={mobile} hidden={mobile ? mobileView !== 'home' : !sidebar} />
        {channel && open ? (
          <>
            <Thread key={`thread-${channel.id}`} channel={channel} messages={data.messages} runs={runs} targets={data.targets} targetId={targetId}
              onTarget={setRequestedTarget} client={client} refresh={refresh} mobile={mobile} hidden={mobile && mobileView !== 'thread'} />
            <Brain key={`brain-${channel.id}`} channel={channel} notes={data.notes} runs={runs} lineage={data.runs} targets={data.targets} client={client} refresh={refresh}
              onClose={mobile ? undefined : () => setBrain(false)}
              hidden={mobile ? mobileView !== 'brain' : !brain}
              onChannelSaved={saved => setData(current => ({
                ...current, channels: current.channels.map(item => item.id === saved.id ? saved : item),
              }))}
              onNoteSaved={saved => setData(current => {
                if (current.channelId !== channel.id) return current;
                const notes = current.notes.some(note => note.id === saved.id)
                  ? current.notes.map(note => note.id === saved.id ? saved : note) : [...current.notes, saved];
                return { ...current, notes };
              })}
            />
          </>
        ) : (!mobile || mobileView !== 'home') && <main className="workspace-placeholder" role="status">{error ? 'Workspace unavailable' : 'Opening workspace…'}</main>}
      </div>
      {mobile && mobileView !== 'thread' && (
        <nav className="mobile-tabs" aria-label="Workspace views">
          {mobileTabs.map(({ view, title, Icon }) => (
            <Button key={view} type="button" variant="ghost" aria-current={mobileView === view ? 'page' : undefined}
              disabled={view === 'brain' && !channel} onClick={() => setMobileView(view)}>
              <Icon aria-hidden="true" />{title}
            </Button>
          ))}
        </nav>
      )}
    </div>
  );
}
