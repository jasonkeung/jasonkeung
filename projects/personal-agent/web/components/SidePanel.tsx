import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Checkbox } from '@jasonkeung/design-system/checkbox';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';
import { Input } from '@jasonkeung/design-system/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@jasonkeung/design-system/tabs';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { ExternalLink, X } from 'lucide-react';
import type { Agent, ChannelSurface, Data, Run } from '../../shared/domain.js';
import { htmlAppState, httpsUrl, microrepoState, type SurfaceKind } from '../../shared/surfaces.js';
import { errorMessage, type Client } from '../api.js';
import type { Theme } from '../theme.js';
import { Choice } from './Choice.js';
import { HtmlWidget } from './HtmlWidget.js';
import { WhiteboardSurface } from './WhiteboardSurface.js';

const RunTranscript = lazy(() => import('./RunsPanel.js'));

export type SurfaceTab = 'transcript' | 'whiteboard' | 'apps' | 'computer';
export type PanelSelection = { tab: SurfaceTab; runId?: string; widget?: { title: string; render: ReactNode } };

export function SidePanel({ channelId, client, selection, select, close, revision, agents, ownerId, workspaceOwner, theme, docked, focusToken, resizeHandle }: {
  channelId: string; client: Client; selection: PanelSelection; select: (next: PanelSelection) => void; close: () => void;
  revision: number; agents: Agent[]; ownerId?: string; workspaceOwner?: boolean; theme: Theme; docked: boolean; focusToken?: number; resizeHandle?: ReactNode;
}) {
  const [surfaces, setSurfaces] = useState<ChannelSurface[]>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const path = `/channels/${channelId}/surfaces`;
  const tab = selection.tab;
  const title = selection.widget?.title ?? (selection.runId && tab === 'transcript' ? 'Run transcript' : 'Channel surfaces');
  const drawerCloseLabel = selection.widget ? 'Close dialog' : selection.runId && tab === 'transcript' ? 'Close transcript' : 'Close side panel';
  useEffect(() => {
    const controller = new AbortController();
    client.request<ChannelSurface[]>(path, 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setSurfaces(result);
        setError('');
      }
    }, failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, path, revision, reload]);
  useEffect(() => { if (docked) titleRef.current?.focus(); }, [docked, focusToken]);

  async function write(method: string, input: unknown, id?: string) {
    const result = await client.request<ChannelSurface>(id ? `${path}/${id}` : path, method, input);
    setSurfaces(previous => {
      const current = previous?.find(item => item.id === result.id);
      if (!current) return [...previous ?? [], result];
      if (current.version > result.version) return previous;
      return previous?.map(item => item.id === result.id ? result : item);
    });
    setReload(value => value + 1);
    return result;
  }

  const whiteboards = surfaces?.filter(item => item.kind === 'whiteboard') ?? [];
  const [boardId, setBoardId] = useState<string>();
  const board = whiteboards.find(item => item.id === boardId) ?? whiteboards[0];
  const body = <Tabs value={tab} onValueChange={(value: string | null) => {
    if (value === 'transcript' || value === 'whiteboard' || value === 'apps' || value === 'computer') select({ tab: value, runId: selection.runId });
  }} className="surface-tabs">
    <TabsList aria-label="Channel surfaces" variant="line" className="surface-tab-list">
      <TabsTrigger value="transcript">Transcript</TabsTrigger>
      <TabsTrigger value="whiteboard">Whiteboard</TabsTrigger>
      <TabsTrigger value="apps">Apps &amp; previews</TabsTrigger>
      <TabsTrigger value="computer">Computer</TabsTrigger>
    </TabsList>
    {error && <p className="surface-error" role="alert">{error} <Button size="sm" onClick={() => setReload(value => value + 1)}>Retry</Button></p>}
    <TabsContent value="transcript" className="surface-content">
      <TranscriptList channelId={channelId} client={client} revision={revision} runId={selection.runId}
        onRun={runId => select({ tab: 'transcript', runId })} />
    </TabsContent>
    <TabsContent value="whiteboard" className="surface-content">
      {surfaces ? <>
        {whiteboards.length > 1 && <Choice label="Whiteboard" value={board?.id ?? null} onChange={setBoardId}
          options={whiteboards.map(item => ({ value: item.id, label: item.title }))} />}
        <WhiteboardSurface key={board?.id ?? 'new'} board={board} create={() => write('POST', { kind: 'whiteboard', title: 'Whiteboard' })}
          update={(id, patch, expectedVersion) => write('PATCH', { patch, expectedVersion }, id)} />
      </> : !error && <p role="status">Loading whiteboards…</p>}
    </TabsContent>
    <TabsContent value="apps" className="surface-content">
      {selection.widget ? <div className="surface-stack">
        <Button size="sm" variant="ghost" onClick={() => select({ tab: 'apps', runId: selection.runId })}>Back to channel apps</Button>
        {selection.widget.render}
      </div> : surfaces ? <AppsAndPreviews items={surfaces.filter(item => item.kind === 'html_app' || item.kind === 'microrepo')}
        theme={theme} write={write} /> : !error && <p role="status">Loading previews…</p>}
    </TabsContent>
    <TabsContent value="computer" className="surface-content">
      <ComputerPanel client={client} channelId={channelId}
        agents={agents.filter(agent => agent.actorKind === 'internal_agent' && (workspaceOwner || ownerId && agent.ownerUserId === ownerId))}
        onPin={() => setReload(value => value + 1)} />
    </TabsContent>
  </Tabs>;

  if (docked) return <aside id="surface-dock" className="surface-dock" aria-label={title} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented) close();
  }}>
    {resizeHandle}
    <header className="surface-heading"><h2 ref={titleRef} tabIndex={-1}>{title}</h2>
      <Button size="icon" variant="ghost" aria-label="Close side panel" title="Close side panel" onClick={close}><X aria-hidden="true" /></Button>
    </header>
    {body}
  </aside>;

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="transcript-drawer surface-drawer" showCloseButton={false} initialFocus="content">
      <header className="surface-heading"><DialogTitle>{title}</DialogTitle>
        <DialogClose className="surface-close" aria-label={drawerCloseLabel} title={drawerCloseLabel}
          variant="ghost" size="icon"><X aria-hidden="true" /></DialogClose>
      </header>
      {body}
    </DialogContent>
  </Dialog>;
}

function TranscriptList({ channelId, client, revision, runId, onRun }: {
  channelId: string; client: Client; revision: number; runId?: string; onRun: (id?: string) => void;
}) {
  const [runs, setRuns] = useState<Run[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (runId) return;
    const controller = new AbortController();
    client.request<Run[]>(`/runs?channelId=${encodeURIComponent(channelId)}`, 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setRuns(result);
    }, failure => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [channelId, client, revision, runId]);
  return runId ? <div className="surface-stack">
    <Button size="sm" variant="ghost" onClick={() => onRun()}>Back to channel runs</Button>
    <Suspense fallback={<p role="status">Loading transcript…</p>}>
      <RunTranscript key={runId} id={runId} client={client} revision={revision} />
    </Suspense>
  </div> : <div className="surface-stack">
    {error && <p role="alert">{error}</p>}
    {!runs && !error && <p role="status">Loading channel runs…</p>}
    {runs?.length === 0 && <p className="muted">No agent runs in this channel.</p>}
    {runs?.length ? <ul className="surface-run-list">{runs.map(run => <li key={run.id}>
      <Button type="button" variant="outline" onClick={() => onRun(run.id)}><span>{run.input}</span><small>{run.status}</small></Button>
    </li>)}</ul> : null}
  </div>;
}

type SurfaceWrite = (method: string, input: unknown, id?: string) => Promise<ChannelSurface>;
function AppsAndPreviews({ items, theme, write }: { items: ChannelSurface[]; theme: Theme; write: SurfaceWrite }) {
  const [selected, setSelected] = useState<string>();
  const [create, setCreate] = useState<SurfaceKind>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const item = items.find(surface => surface.id === selected) ?? items[0];
  const html = item?.kind === 'html_app' ? htmlAppState.safeParse(item.state).data : undefined;
  const preview = item?.kind === 'microrepo' ? microrepoState.safeParse(item.state).data : undefined;
  const kind = create ?? (editing && item ? item.kind : undefined);
  const app = html?.html !== undefined && item ? { type: 'html_widget' as const, title: item.title, html: html.html,
    height: html.height, state: html.state } : undefined;
  return <div className="surface-stack">
    {items.length > 0 && <Choice label="App or preview" value={item?.id ?? null} options={items.map(surface => ({
      value: surface.id, label: surface.title,
    }))} onChange={id => { setSelected(id); setEditing(false); setCreate(undefined); }} />}
    {!items.length && !kind && <p className="muted">Add an HTML app or pin a hosted preview.</p>}
    <div className="board-controls">
      <Button size="sm" variant="outline" onClick={() => { setEditing(false); setCreate('html_app'); }}>New HTML app</Button>
      <Button size="sm" variant="outline" onClick={() => { setEditing(false); setCreate('microrepo'); }}>New preview</Button>
      {item && <Button size="sm" variant="ghost" onClick={() => { setCreate(undefined); setEditing(true); }}>Edit</Button>}
    </div>
    {(kind === 'html_app' || kind === 'microrepo') && <SurfaceEditor key={create ? kind : item?.id} kind={kind}
      item={editing ? item : undefined} onCancel={() => { setCreate(undefined); setEditing(false); }}
      onSave={async (title, state) => {
        const edit = kind === 'html_app' ? { patch: state } : { state };
        const saved = editing && item ? await write('PATCH', { title, ...edit, expectedVersion: item.version }, item.id)
          : await write('POST', { title, kind, state });
        setSelected(saved.id);
        setCreate(undefined);
        setEditing(false);
      }} />}
    {app && item && <HtmlWidget key={`${item.id}:${app.html}`} block={app} theme={theme} onPatch={async state => {
      try { await write('PATCH', { patch: { state } }, item.id); setError(''); }
      catch (failure) { setError(errorMessage(failure)); }
    }} />}
    {preview?.url && item && <>
      <a className="surface-link" href={preview.url} target="_blank" rel="noreferrer">Open preview <ExternalLink size={14} aria-hidden="true" /></a>
      <iframe title={item.title} className="surface-preview" src={preview.url} sandbox="allow-scripts" referrerPolicy="no-referrer"
        loading="lazy" />
    </>}
    {preview && <dl className="surface-metadata">
      {Object.entries({ Repository: preview.repo, Branch: preview.branch, Commit: preview.commit, Port: preview.port })
        .filter(([, value]) => value !== undefined).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function SurfaceEditor({ kind, item, onSave, onCancel }: {
  kind: 'html_app' | 'microrepo'; item?: ChannelSurface; onSave: (title: string, state: Data) => Promise<void>; onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const html = htmlAppState.safeParse(item?.state).data;
  const preview = microrepoState.safeParse(item?.state).data;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const read = (name: string) => String(fields.get(name) ?? '').trim();
    setBusy(true);
    setError('');
    try {
      const port = read('port');
      const state = kind === 'html_app' ? { html: String(fields.get('html') ?? '') } : {
        url: httpsUrl.parse(read('url')), repo: read('repo') || undefined, branch: read('branch') || undefined,
        commit: read('commit') || undefined, port: port ? Number(port) : undefined,
      };
      await onSave(read('title'), state);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <form className="surface-editor surface-stack" onSubmit={save} aria-label={item ? 'Edit surface' : 'Create surface'}>
    <label>Title<Input name="title" defaultValue={item?.title} maxLength={100} required /></label>
    {kind === 'html_app' ? <label>HTML<Textarea name="html" rows={6} defaultValue={html?.html} maxLength={100000} required /></label> : <>
      <label>Preview URL<Input name="url" type="url" defaultValue={preview?.url} placeholder="https://" required /></label>
      <div className="surface-metadata-fields">
        <label>Repository<Input name="repo" defaultValue={preview?.repo} maxLength={300} /></label>
        <label>Branch<Input name="branch" defaultValue={preview?.branch} maxLength={300} /></label>
        <label>Commit<Input name="commit" defaultValue={preview?.commit} maxLength={300} /></label>
        <label>Port<Input name="port" type="number" min={1} max={65535} defaultValue={preview?.port?.toString()} /></label>
      </div>
    </>}
    <div className="board-controls">
      <Button size="sm" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save surface'}</Button>
      <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function ComputerPanel({ client, channelId, agents, onPin }: {
  client: Client; channelId: string; agents: Agent[]; onPin: () => void;
}) {
  const [selected, setSelected] = useState<string>();
  const agent = agents.find(item => item.id === selected) ?? agents[0];
  if (!agent) return <p className="muted">Only a workspace or agent owner can open an agent computer.</p>;
  return <div className="surface-stack">
    <Choice label="Agent computer" value={agent.id} options={agents.map(item => ({ value: item.id, label: item.name }))}
      onChange={setSelected} />
    <ComputerSession key={agent.id} id={agent.id} client={client} channelId={channelId} onPin={onPin} />
  </div>;
}

type ComputerStatus = { state: string; desktopAvailable: boolean };
function ComputerSession({ id, client, channelId, onPin }: { id: string; client: Client; channelId: string; onPin: () => void }) {
  const [status, setStatus] = useState<ComputerStatus>();
  const [desktop, setDesktop] = useState<string>();
  const [hosted, setHosted] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [publicPort, setPublicPort] = useState(false);
  const [pin, setPin] = useState(false);
  const [error, setError] = useState('');
  const path = `/agents/${id}/computer`;

  useEffect(() => {
    const controller = new AbortController();
    client.request<ComputerStatus>(path, 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setStatus(result);
    }, failure => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [client, path]);

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (failure) { setError(errorMessage(failure)); } finally { setBusy(false); }
  }

  return <div className="surface-stack">
    <p role="status">{status ? `Sandbox: ${status.state}` : error ? 'Sandbox unavailable' : 'Checking sandbox…'}</p>
    <div className="board-controls">
      {status?.state === 'archived' && <Button size="sm" disabled={busy} onClick={() => void act(async () => {
        setStatus(await client.request<ComputerStatus>(path + '/wake', 'POST'));
      })}>Wake</Button>}
      {status?.desktopAvailable && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => {
        const result = await client.request<{ url: string }>(path + '/desktop', 'POST');
        setDesktop(httpsUrl.parse(result.url));
      })}>Open desktop</Button>}
    </div>
    {desktop && <a className="surface-link" href={desktop} target="_blank" rel="noreferrer">Launch desktop <ExternalLink size={14} aria-hidden="true" /></a>}
    {status && <form className="surface-editor surface-stack" aria-label="Expose port" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void act(async () => {
        const result = await client.request<{ url: string }>(path + '/host-port', 'POST', {
          port: Number(fields.get('port')), title: String(fields.get('title') ?? '').trim() || undefined,
          localhost: fields.has('localhost'), public: publicPort, channelId: publicPort && pin ? channelId : undefined,
        });
        setHosted(httpsUrl.parse(result.url));
        if (publicPort && pin) onPin();
      });
    }}>
      <label>Port<Input name="port" type="number" min={1} max={65535} required /></label>
      <label>Preview title<Input name="title" maxLength={100} /></label>
      <label className="widget-option"><Checkbox className="shrink-0" name="localhost" />Service listens on localhost</label>
      <label className="widget-option"><Checkbox className="shrink-0" checked={publicPort} onCheckedChange={setPublicPort} />Anyone with the URL can open this port</label>
      {publicPort && <label className="widget-option"><Checkbox className="shrink-0" checked={pin} onCheckedChange={setPin} />Pin preview to this channel</label>}
      <Button size="sm" type="submit" disabled={busy}>Expose port</Button>
    </form>}
    {hosted && <a className="surface-link" href={hosted} target="_blank" rel="noreferrer">Open hosted port <ExternalLink size={14} aria-hidden="true" /></a>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
