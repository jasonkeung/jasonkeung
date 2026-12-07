import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@jasonkeung/design-system/dialog';
import { Input } from '@jasonkeung/design-system/input';
import { SegmentedControl, SegmentedControlItem } from '@jasonkeung/design-system/segmented-control';
import { Textarea } from '@jasonkeung/design-system/textarea';
import type { Audience, CommitmentInput, CommitmentView, ThreadSummary } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { AudienceChoice, Choice } from './Choice.js';

const labels = {
  active: 'Active', paused: 'Paused', waiting_on_human: 'Waiting on you', done: 'Done', cancelled: 'Cancelled',
};
const actions = { check_now: 'Check now', pause: 'Pause', resume: 'Resume', complete: 'Done', cancel: 'Cancel' };
type Action = keyof typeof actions;
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const isHistory = (item: CommitmentView) => item.status === 'done' || item.status === 'cancelled';

function availableActions(item: CommitmentView): Action[] {
  if (isHistory(item)) return [];
  if (item.status !== 'active') return ['resume', 'complete', 'cancel'];
  return [...(item.kind === 'watch' ? ['check_now' as const] : []), 'pause', 'complete', 'cancel'];
}

export default function CommitmentsDialog({ client, ownerId, channelId, selectedThread, revision, onJump }: {
  client: Client; ownerId?: string; channelId?: string; selectedThread?: string; revision: number;
  onJump: (channel: string, thread: string) => void;
}) {
  const [items, setItems] = useState<CommitmentView[]>();
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadId, setThreadId] = useState(selectedThread);
  const [history, setHistory] = useState(false);
  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState<CommitmentInput['kind']>('reminder');
  const [audience, setAudience] = useState<Audience>('owner_only');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const request = useRef<{ key: string; input: string } | undefined>(undefined);
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void client.request<CommitmentView[]>('/commitments', 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setItems(result);
    }, failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, revision, refresh]);

  useEffect(() => {
    if (!creating || audience !== 'shared_safe' || !channelId) return;
    const controller = new AbortController();
    void client.request<ThreadSummary[]>(`/channels/${channelId}/threads?status=all`, 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setThreads(result);
    }, failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [audience, channelId, client, creating]);

  async function mutate(work: () => Promise<void>, success: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    setStatus('');
    try {
      await work();
      setStatus(success);
      setRefresh(previous => previous + 1);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const due = new Date(String(form.get('due')));
    if (!Number.isFinite(due.valueOf())) {
      setError('Choose a due date and time.');
      return;
    }
    const fields = {
      audience, title: String(form.get('title')), instructions: String(form.get('instructions')),
      nextDueAt: due.toISOString(), threadId: audience === 'shared_safe' ? threadId : undefined,
    };
    const input = JSON.stringify({ ...fields, kind, intervalSeconds: kind === 'watch' ? Number(form.get('interval')) * 60 : undefined });
    if (request.current?.input !== input) request.current = { input, key: crypto.randomUUID() };
    const requestKey = request.current.key;
    const payload: CommitmentInput = kind === 'watch'
      ? { ...fields, kind, intervalSeconds: Number(form.get('interval')) * 60, requestKey }
      : { ...fields, kind, requestKey };
    void mutate(async () => {
      await client.request('/commitments', 'POST', payload);
      setCreating(false);
      setHistory(false);
      request.current = undefined;
    }, 'Commitment created.');
  }

  const visible = items?.filter(item => isHistory(item) === history);
  return <DialogContent className="sm:max-w-2xl">
    <DialogHeader className="min-w-0">
      <DialogTitle>Commitments</DialogTitle>
      <DialogDescription className="max-w-prose">Schedule reminders and get updates when something changes.</DialogDescription>
    </DialogHeader>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <SegmentedControl aria-label="Commitment filter" value={history ? 'history' : 'active'}
        onValueChange={value => setHistory(value === 'history')}>
        <SegmentedControlItem value="active">Active</SegmentedControlItem>
        <SegmentedControlItem value="history">History</SegmentedControlItem>
      </SegmentedControl>
      <Button variant="outline" aria-expanded={creating} disabled={pending} onClick={() => setCreating(value => !value)}>
        {creating ? 'Close form' : 'New commitment'}
      </Button>
    </div>
    {error && <p role="alert" className="access-error">{error}</p>}
    {status && <p role="status">{status}</p>}
    {creating && <form className="form-stack rounded-lg border border-border p-3" aria-label="New commitment" onSubmit={create}>
      <SegmentedControl aria-label="Commitment kind" value={kind}
        onValueChange={value => { if (value === 'reminder' || value === 'watch') setKind(value); }}>
        <SegmentedControlItem value="reminder">Reminder</SegmentedControlItem>
        <SegmentedControlItem value="watch">Watch</SegmentedControlItem>
      </SegmentedControl>
      <div className="form-stack">
        <span>Audience</span>
        <AudienceChoice label="Audience" value={audience} onChange={setAudience} />
        {audience === 'owner_only' ? <p className="text-sm text-muted-foreground">Creates a thread in Personal.</p> : <>
          <span>Destination thread</span>
          <Choice label="Destination thread" value={threadId ?? null} onChange={setThreadId}
            options={threads.map(thread => ({ value: thread.id, label: thread.title || thread.rootSnippet || 'Untitled thread' }))} />
          {!threads.length && <p className="text-sm text-muted-foreground">Choose a channel with a thread to use as the shared destination.</p>}
        </>}
      </div>
      <label>Title<Input className="w-full" name="title" maxLength={200} required /></label>
      <label>Instructions<Textarea name="instructions" maxLength={16000} required /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Due date and time <small>({time.resolvedOptions().timeZone})</small>
          <Input className="w-full" name="due" type="datetime-local" required />
        </label>
        {kind === 'watch' && <label>Interval (minutes)
          <Input className="w-full" name="interval" type="number" min={1} max={35_791_394} step={1} defaultValue="60" required />
        </label>}
      </div>
      <Button type="submit" disabled={pending || (audience === 'shared_safe' && !threads.some(thread => thread.id === threadId))}>
        {pending ? 'Saving…' : 'Create commitment'}
      </Button>
    </form>}
    {!items && !error && <p role="status">Loading commitments…</p>}
    {visible?.length === 0 && <p className="text-sm text-muted-foreground">{history ? 'No completed or cancelled commitments.' : 'No active commitments.'}</p>}
    {!!visible?.length && <ul className="grid gap-2">
      {visible.map(item => {
        const warning = item.status === 'waiting_on_human';
        const label = warning && item.lastOutcome?.kind === 'could_not_verify' ? "Couldn't verify" : labels[item.status];
        return <li key={item.id} className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="font-semibold break-words">{item.title}</h3>
            <Badge variant={warning ? 'warning' : item.status === 'active' ? 'accent' : 'default'}>{label}</Badge>
          </div>
          <p className="text-sm text-muted-foreground break-words">
            {item.kind === 'reminder' ? 'Reminder' : 'Watch'} · {item.channelName}{item.threadTitle && ` / ${item.threadTitle}`}
          </p>
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <div><dt className="text-muted-foreground">Last checked</dt><dd>{item.lastCheckedAt ? time.format(new Date(item.lastCheckedAt)) : '—'}</dd></div>
            <div><dt className="text-muted-foreground">Next due</dt><dd>{item.nextDueAt ? time.format(new Date(item.nextDueAt)) : '—'}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="outline" onClick={() => onJump(item.channelId, item.threadId)}>Jump to thread</Button>
            {(!ownerId || ownerId === item.ownerId) && availableActions(item).map(action =>
              <Button key={action} size="sm" variant="ghost" disabled={pending}
                data-agent-confirm={action === 'cancel' ? `Cancels ${item.title}` : undefined}
                onClick={() => void mutate(async () => {
                  await client.request(`/commitments/${item.id}/actions`, 'POST', {
                    action, ...(action === 'check_now' ? { requestKey: crypto.randomUUID() } : {}),
                  });
                }, action === 'check_now' ? 'Check requested.' : 'Commitment updated.')}>{actions[action]}</Button>)}
          </div>
        </li>;
      })}
    </ul>}
  </DialogContent>;
}
