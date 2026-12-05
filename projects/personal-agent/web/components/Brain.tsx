import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@jasonkeung/design-system/tabs';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { FileText, GitBranch, NotebookPen, PanelRightClose } from 'lucide-react';
import { isActive, type Channel, type Note, type Run, type RunEvent, type Target } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { Choice } from './Choice.js';

function SaveForm({ children, label, onSave, disabled, submitClass }: {
  children: ReactNode; label: string; onSave: () => Promise<void>; disabled?: boolean; submitClass?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; message: string }>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setStatus(undefined);
    try {
      await onSave();
      setStatus({ error: false, message: 'Saved' });
    } catch (failure) {
      setStatus({ error: true, message: errorMessage(failure) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <fieldset className="editor-form" disabled={busy}>
        {children}
        <div className="save-row">
          <Button type="submit" className={submitClass ?? ''} variant="outline" disabled={disabled || busy}>{label}</Button>
          {status && <span role={status.error ? 'alert' : 'status'}>{status.message}</span>}
        </div>
      </fieldset>
    </form>
  );
}

function SurfaceEditor({ channel, save }: { channel: Channel; save: (fields: Partial<Channel>) => Promise<void> }) {
  const [typeDraft, setType] = useState<Channel['surfaceType']>();
  const [textDraft, setText] = useState<string>();
  const type = typeDraft ?? channel.surfaceType;
  const text = textDraft ?? (typeof channel.surfaceState.text === 'string' ? channel.surfaceState.text : '');
  const options = [{ value: 'doc', label: 'Document' }, { value: 'whiteboard', label: 'Whiteboard notes' }, { value: 'none', label: 'No surface' }];
  const label = type === 'whiteboard' ? 'Whiteboard notes' : 'Live document';
  return (
    <SaveForm label="Save surface" disabled={typeDraft === undefined && textDraft === undefined} onSave={async () => {
      await save({ surfaceType: type, surfaceState: { ...channel.surfaceState, text } });
      setType(undefined);
      setText(undefined);
    }}>
      <Choice label="Surface type" value={type} options={options} onChange={value => setType(value as Channel['surfaceType'])} />
      {type !== 'none' && <Textarea className="document-editor" aria-label={label} placeholder="Start writing here…" rows={12} value={text}
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setText(event.target.value)} />}
    </SaveForm>
  );
}

function Instructions({ channel, save }: { channel: Channel; save: (fields: Partial<Channel>) => Promise<void> }) {
  const [draft, setDraft] = useState<string>();
  return (
    <SaveForm label="Save instructions" disabled={draft === undefined} onSave={async () => {
      await save({ instructions: draft });
      setDraft(undefined);
    }}>
      <label htmlFor="instructions">Channel instructions</label>
      <Textarea id="instructions" className="edit-area" placeholder="How should agents work in this channel?" rows={4} value={draft ?? channel.instructions}
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value)} />
    </SaveForm>
  );
}

function NoteEditor({ note, save }: { note?: Note; save: (fields: { title: string; body: string; version?: number }) => Promise<void> }) {
  const [draft, setDraft] = useState<{ title: string; body: string; version?: number }>();
  const fields = draft ?? { title: note?.title ?? '', body: note?.body ?? '', version: note?.version };
  return (
    <SaveForm label={note ? 'Save note' : 'Add note'} disabled={!draft || !fields.title.trim()} onSave={async () => {
      await save(fields);
      setDraft(undefined);
    }}>
      <Input className="w-full" aria-label={note ? `Title of ${note.title}` : 'New note title'} placeholder="Note title" maxLength={200} value={fields.title}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...fields, title: event.target.value })} />
      <Textarea className="edit-area" aria-label={note ? `Body of ${note.title}` : 'New note content'} placeholder="What should the agent remember?" rows={3} value={fields.body}
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft({ ...fields, body: event.target.value })} />
      {draft?.version !== undefined && note?.version !== draft.version && (
        <Button type="button" className="self-start" variant="ghost" onClick={() => setDraft(undefined)}>Load latest note</Button>
      )}
    </SaveForm>
  );
}

function RunInspector({ runs, lineage, targets, client }: { runs: Run[]; lineage: Run[]; targets: Target[]; client: Client }) {
  const [selection, select] = useState('');
  const [result, setResult] = useState<{ id: string; events: RunEvent[]; error?: string }>();
  const run = lineage.find(item => item.id === selection) ?? runs.at(-1);
  const id = run?.id;
  const updatedAt = run?.updatedAt;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    client.request<RunEvent[]>(`/runs/${id}/events`, 'GET', undefined, controller.signal).then(events => {
      if (!controller.signal.aborted) setResult({ id, events });
    }, error => {
      if (!controller.signal.aborted) setResult({ id, events: [], error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [client, id, updatedAt]);

  if (!run) return <p className="muted">Runs appear here after you send a prompt.</p>;
  const parent = lineage.find(item => item.id === run.parentRunId);
  const children = lineage.filter(item => item.parentRunId === run.id);
  const options = [...runs].reverse().map(item => ({ value: item.id, label: item.input.slice(0, 60) }));
  if (!options.some(option => option.value === run.id)) options.push({ value: run.id, label: run.input.slice(0, 60) });
  return (
    <div className="inspector">
      <Choice label="Inspect run" value={run.id} options={options} onChange={select} />
      <p className="inspector-prompt">{run.input}</p>
      <dl>
        <dt>Status</dt><dd>{run.status}</dd>
        <dt>Target</dt><dd>{targets.find(target => target.id === run.targetId)?.name ?? run.targetId}</dd>
        <dt>Harness</dt><dd>{run.harness}</dd>
        <dt>Depth</dt><dd>{run.depth}</dd>
        <dt>Run ID</dt><dd><code>{run.id}</code></dd>
        {run.remoteRun && <><dt>Conversation</dt><dd><code>{run.remoteRun.conversationId}</code></dd></>}
      </dl>
      {run.parentRunId && (
        <div className="lineage"><h3>Parent run</h3>{parent
          ? <Button variant="ghost" onClick={() => select(parent.id)}>{parent.input.slice(0, 45)}</Button>
          : <code>{run.parentRunId}</code>}</div>
      )}
      {!!children.length && (
        <div className="lineage"><h3>Child runs</h3>{children.map(child => <Button variant="ghost" key={child.id} onClick={() => select(child.id)}>{child.input.slice(0, 45)}</Button>)}</div>
      )}
      <h3>Activity</h3>
      {result?.id === run.id && result.error && <p role="alert">{result.error}</p>}
      <ol className="event-list">
        {result?.id === run.id && result.events.map(event => (
          <li key={event.id}><strong>{event.kind}</strong>
            <span>{String(event.payload.message ?? event.payload.error ?? '')}</span>
          </li>
        ))}
      </ol>
      {isActive(run) && <p className="muted">Run in progress</p>}
    </div>
  );
}

export function Brain({ channel, notes, runs, lineage, targets, client, refresh, onChannelSaved, onNoteSaved, onClose, hidden }: {
  channel: Channel; notes: Note[]; runs: Run[]; lineage: Run[]; targets: Target[]; client: Client; refresh: () => void;
  onChannelSaved: (channel: Channel) => void; onNoteSaved: (note: Note) => void; onClose?: () => void; hidden: boolean;
}) {
  async function save(fields: Partial<Channel>) {
    onChannelSaved(await client.request<Channel>(`/channels/${channel.id}`, 'PATCH', fields));
    refresh();
  }

  return (
    <aside className="brain" aria-label="Channel brain" hidden={hidden}>
      {onClose && (
        <div className="brain-heading">
          <h2>Channel brain</h2>
          <Button size="icon" variant="ghost" aria-label="Hide channel brain" onClick={onClose}><PanelRightClose aria-hidden="true" /></Button>
        </div>
      )}
      <Tabs defaultValue="doc" className="brain-tabs">
        <TabsList variant="line" aria-label="Channel brain views" className="brain-tabs-list">
          <TabsTrigger value="doc"><FileText size={15} aria-hidden="true" /> Live doc</TabsTrigger>
          <TabsTrigger value="memory"><NotebookPen size={15} aria-hidden="true" /> Memory</TabsTrigger>
          <TabsTrigger value="runs"><GitBranch size={15} aria-hidden="true" /> Runs</TabsTrigger>
        </TabsList>
        <TabsContent value="doc" className="brain-panel" keepMounted>
          <SurfaceEditor channel={channel} save={save} />
        </TabsContent>
        <TabsContent value="memory" className="brain-panel" keepMounted>
          <Instructions channel={channel} save={save} />
          <div className="notes">
            <h3>Memory notes</h3>
            {notes.map(note => (
              <NoteEditor key={note.id} note={note} save={async fields => {
                onNoteSaved(await client.request<Note>(`/notes/${note.id}`, 'PATCH', fields));
                refresh();
              }} />
            ))}
            <NoteEditor save={async fields => {
              onNoteSaved(await client.request<Note>('/notes', 'POST', { ...fields, channelId: channel.id }));
              refresh();
            }} />
          </div>
        </TabsContent>
        <TabsContent value="runs" className="brain-panel">
          <RunInspector runs={runs} lineage={lineage} targets={targets} client={client} />
        </TabsContent>
      </Tabs>
    </aside>
  );
}
