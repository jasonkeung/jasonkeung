import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Dialog } from '@jasonkeung/design-system/dialog';
import { SegmentedControl, SegmentedControlItem } from '@jasonkeung/design-system/segmented-control';
import { Check, ChevronLeft, Circle, FileText } from 'lucide-react';
import {
  isActive, type Agent, type Channel, type ChannelPrefs, type Message, type MuteLevel,
  type Run, type ThreadSummary, type UiBlock,
} from '../../shared/domain.js';
import { ApiError, errorMessage, type Client } from '../api.js';
import { Choice } from './Choice.js';
import { Composer, agentHandle } from './Composer.js';

const MessageMarkdown = lazy(() => import('./MessageMarkdown.js'));
const RunsPanel = lazy(() => import('./RunsPanel.js'));
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const pageSize = 50;
const muteOptions = [
  { value: 'all', label: 'All' }, { value: 'mentions', label: 'Mentions' }, { value: 'none', label: 'None' },
];

function mergeMessages(earlier: Message[], later: Message[]) {
  return [...new Map([...earlier, ...later].map(message => [message.id, message])).values()];
}

function relativeTime(value: string) {
  const minutes = Math.round((Date.parse(value) - Date.now()) / 60_000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  return Math.abs(hours) < 24 ? relative.format(hours, 'hour') : relative.format(Math.round(hours / 24), 'day');
}

function Block({ block }: { block: UiBlock }) {
  return <Card className="response-card">
    <strong>{block.type === 'artifact_preview' && <FileText size={16} aria-hidden="true" />} {block.title}</strong>
    {block.type === 'status_card' && <p>{block.detail}</p>}
    {block.type === 'artifact_preview' && <pre>{block.text}</pre>}
    {block.type === 'checklist' && <ul>{block.items.map(item => (
      <li key={item.label}>{item.done ? <Check size={16} aria-label="Done" /> : <Circle size={16} aria-label="Pending" />}{item.label}</li>
    ))}</ul>}
  </Card>;
}

function MessageItem({ message, onTranscript }: { message: Message; onTranscript: (id: string, button: HTMLElement) => void }) {
  const runId = message.authorType === 'agent' ? message.runId : undefined;
  return <li className="message">
    <span className="avatar" data-author={message.authorType} aria-hidden="true">{message.authorName.slice(0, 1)}</span>
    <article className="message-body">
      <div className="message-meta">
        <strong>{message.authorName}</strong>
        <time dateTime={message.createdAt}>{clock.format(new Date(message.createdAt))}</time>
      </div>
      <div className="markdown">
        <Suspense fallback={<p>{message.content}</p>}><MessageMarkdown content={message.content} /></Suspense>
      </div>
      {message.uiBlocks.map(block => <Block key={`${block.type}-${block.title}`} block={block} />)}
      {(Boolean(message.dispatchedAgents.length) || runId) && <div className="board-chips message-chips">
        {message.dispatchedAgents.map(dispatch => <Badge key={dispatch.agentId} variant="info" title={dispatch.error}>
          {dispatch.status === 'received' ? 'Received by' : dispatch.status === 'steered' ? 'Steered' :
            dispatch.status === 'steering' ? 'Steering' : 'Could not steer'} @{dispatch.handle}
        </Badge>)}
        {runId && <Button variant="outline" type="button" size="sm"
          onClick={event => onTranscript(runId, event.currentTarget)}><FileText aria-hidden="true" />Transcript</Button>}
      </div>}
    </article>
  </li>;
}

function MuteChoice({ label, value, disabled, onChange }: {
  label: string; value: MuteLevel; disabled?: boolean; onChange: (level: MuteLevel) => void;
}) {
  return <Choice label={label} options={muteOptions} value={value} disabled={disabled}
    onChange={next => { if (next === 'all' || next === 'mentions' || next === 'none') onChange(next); }}
    valueContent={`Mute: ${muteOptions.find(option => option.value === value)?.label}`} />;
}

function ThreadDetail({ thread, agents, client, revision, refresh, goBack }: {
  thread: ThreadSummary; agents: Agent[]; client: Client; revision: number; refresh: () => void; goBack: () => void;
}) {
  const id = thread.id;
  const [detail, setDetail] = useState<{ messages: Message[]; root?: Message; runs: Run[]; end: boolean }>();
  const newestSeen = useRef<string>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [transcript, setTranscript] = useState<string>();
  const transcriptButton = useRef<HTMLElement>(null);
  const markRead = useRef('');
  const scroll = useRef<HTMLDivElement>(null);
  const keepEnd = useRef(true);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      const [newest, runs] = await Promise.all([
        client.request<Message[]>(`/threads/${id}/messages?limit=${pageSize}`, 'GET', undefined, signal),
        client.request<Run[]>(`/runs?threadId=${encodeURIComponent(id)}&active=1`, 'GET', undefined, signal),
      ]);
      const previousNewest = newestSeen.current;
      const pages = [newest];
      let page = newest;
      while (!signal.aborted && previousNewest && page.length === pageSize && !page.some(item => item.id === previousNewest)) {
        page = await client.request<Message[]>(
          `/threads/${id}/messages?limit=${pageSize}&before=${encodeURIComponent(page[0].id)}`, 'GET', undefined, signal,
        );
        pages.push(page);
      }
      const messages = pages.reverse().flat();
      const root = messages.find(message => message.id === thread.rootMessageId) ??
        (await client.request<Message[]>(`/threads/${id}/messages?root=1`, 'GET', undefined, signal))[0];
      if (signal.aborted) return;
      newestSeen.current = newest.at(-1)?.id;
      setDetail(previous => ({
        messages: mergeMessages(previous?.messages ?? [], messages), root, runs,
        end: previous?.end ?? newest.length < pageSize,
      }));
    }
    void load().catch(failure => { if (!signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [client, id, revision, thread.rootMessageId]);

  useEffect(() => {
    if (keepEnd.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [detail]);

  const seen = detail?.messages.at(-1)?.createdAt;
  useEffect(() => {
    if (!thread.unread || !seen || markRead.current === seen) return;
    markRead.current = seen;
    void client.request(`/threads/${id}/prefs`, 'PATCH', { lastReadAt: seen }).then(refresh, () => {
      if (markRead.current === seen) markRead.current = '';
    });
  }, [client, id, refresh, seen, thread.unread]);

  async function act(path: string, method: 'POST' | 'PATCH' = 'POST', body?: unknown) {
    setPending(true);
    setError('');
    try {
      await client.request(path, method, body);
      refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  async function loadOlder() {
    const before = detail?.messages[0]?.id;
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    setError('');
    try {
      const items = await client.request<Message[]>(`/threads/${id}/messages?limit=${pageSize}&before=${encodeURIComponent(before)}`);
      keepEnd.current = false;
      setDetail(previous => previous && {
        ...previous, messages: mergeMessages(items, previous.messages), end: items.length < pageSize,
      });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setLoadingOlder(false);
    }
  }

  const active = detail?.runs.filter(isActive) ?? [];
  const loaded = mergeMessages(detail?.root ? [detail.root] : [], detail?.messages ?? []);
  const canLoadOlder = detail && !detail.end && detail.messages[0]?.id !== thread.rootMessageId;

  return <section className="board-detail" aria-label="Thread">
    <header className="board-toolbar">
      <Button type="button" variant="ghost" size="sm" onClick={goBack}><ChevronLeft aria-hidden="true" />Back to threads</Button>
      <div className="board-controls">
        <MuteChoice label="Thread mute" value={thread.muteLevel} disabled={pending}
          onChange={muteLevel => void act(`/threads/${id}/prefs`, 'PATCH', { muteLevel })} />
        <Button type="button" variant="outline" size="sm" disabled={pending}
          onClick={() => void act(`/threads/${id}/${thread.resolvedAt ? 'reopen' : 'resolve'}`)}>
          {thread.resolvedAt ? 'Reopen' : 'Resolve'}
        </Button>
      </div>
    </header>
    {active.length > 0 && <div className="board-active" aria-label="Active agents">{active.map(run => {
      const agent = agents.find(item => item.id === run.targetId);
      const handle = agent ? agentHandle(agent) : run.targetId;
      return <div key={run.id} className="board-chips">
        <Badge variant="info">@{handle} {run.status === 'running' ? 'running' : 'connecting'}</Badge>
        <Button type="button" variant="ghost" size="sm" aria-label={`Stop @${handle}`}
          disabled={pending || run.status === 'dispatching'} onClick={() => void act(`/runs/${run.id}/cancel`)}>Stop</Button>
      </div>;
    })}</div>}
    {error && <p className="workspace-error" role="alert">{error}</p>}
    <div className="message-scroll board-scroll" ref={scroll} onScroll={event => {
      const element = event.currentTarget;
      keepEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72;
    }}>
      {!detail && !error && <p className="board-empty" role="status">Opening thread…</p>}
      {canLoadOlder && <div className="board-pagination"><Button variant="outline" type="button" size="sm" disabled={loadingOlder}
        onClick={() => void loadOlder()}>{loadingOlder ? 'Loading…' : 'Load earlier replies'}</Button></div>}
      <ol className="message-list" aria-label="Thread messages">
        {loaded.map(message => <MessageItem key={message.id} message={message} onTranscript={(id, button) => {
          transcriptButton.current = button;
          setTranscript(id);
        }} />)}
      </ol>

    </div>
    <Composer label="Reply to this thread…" action="Reply" agents={agents}
      running={active.filter(run => run.status === 'running').map(run => run.targetId)} onPost={async content => {
        await client.request(`/threads/${id}/messages`, 'POST', { content });
        keepEnd.current = true;
        refresh();
      }} />
    <Dialog open={Boolean(transcript)} onOpenChange={open => {
      if (!open) {
        setTranscript(undefined);
        requestAnimationFrame(() => transcriptButton.current?.focus());
      }
    }}>
      {transcript && <Suspense fallback={null}><RunsPanel key={transcript} id={transcript} client={client} revision={revision} /></Suspense>}
    </Dialog>
  </section>;
}

export function Thread({ channel, agents, client, boardRevision, mobile, hidden, onUnauthorized }: {
  channel: Channel; agents: Agent[]; client: Client; boardRevision: number; mobile: boolean; hidden: boolean; onUnauthorized: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{ threads: ThreadSummary[]; prefs: ChannelPrefs }>();
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [selected, setSelected] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    if (hidden) return;
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([
      client.request<ThreadSummary[]>(`/channels/${channel.id}/threads?status=all`, 'GET', undefined, signal),
      client.request<ChannelPrefs>(`/channels/${channel.id}/prefs`, 'GET', undefined, signal),
    ]).then(([threads, prefs]) => {
      if (!signal.aborted) {
        setSnapshot({ threads, prefs });
        setError('');
      }
    }, failure => {
      if (signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) onUnauthorized();
      else setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [boardRevision, channel.id, client, hidden, onUnauthorized, revision]);

  const thread = snapshot?.threads.find(item => item.id === selected);
  const list = snapshot?.threads.filter(item => Boolean(item.resolvedAt) === (filter === 'resolved')) ?? [];

  async function setChannelMute(muteLevel: MuteLevel) {
    setPending(true);
    try {
      const prefs = await client.request<ChannelPrefs>(`/channels/${channel.id}/prefs`, 'PATCH', { muteLevel });
      setSnapshot(previous => previous && { ...previous, prefs });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return <main className="board" id="channel-board" hidden={hidden} data-selected={Boolean(thread)}>
    <section className="board-list" hidden={mobile && Boolean(thread)}>
      <header className="board-toolbar">
        <h2 tabIndex={-1} ref={heading}>Threads</h2>
        <div className="board-controls">
          <SegmentedControl aria-label="Thread status" value={filter}
            onValueChange={value => { if (value === 'open' || value === 'resolved') setFilter(value); }}>
            <SegmentedControlItem value="open">Open</SegmentedControlItem>
            <SegmentedControlItem value="resolved">Resolved</SegmentedControlItem>
          </SegmentedControl>
          <MuteChoice label="Channel mute" value={snapshot?.prefs.muteLevel ?? 'all'} disabled={!snapshot || pending}
            onChange={level => void setChannelMute(level)} />
        </div>
      </header>
      {error && <div className="workspace-error" role="alert">{error} <Button size="sm" variant="outline" onClick={refresh}>Retry</Button></div>}
      <div className="board-scroll">
        {!snapshot && !error && <p className="board-empty" role="status">Loading threads…</p>}
        {snapshot && !list.length && <p className="board-empty">{filter === 'open' ? 'No open threads.' : 'No resolved threads.'}</p>}
        <ul className="board-thread-list" aria-label="Channel threads">
          {list.map(item => <li key={item.id}>
            <Button type="button" variant="ghost" className="board-thread-row" aria-pressed={selected === item.id}
              onClick={() => setSelected(item.id)}>
              <span className="board-thread-head"><strong>{item.title || item.rootSnippet || 'Untitled thread'}</strong>
                <time dateTime={item.lastActivityAt}>{relativeTime(item.lastActivityAt)}</time></span>
              <span className="board-chips">
                <span>{item.replyCount} {item.replyCount === 1 ? 'reply' : 'replies'}</span>
                {item.participantIds.slice(0, 4).map(id => {
                  const agent = agents.find(candidate => candidate.id === id);
                  return <Badge key={id} variant="info">{agent ? `@${agentHandle(agent)}` : id === item.ownerId ? 'You' : id}</Badge>;
                })}
                {item.activeRunCount > 0 && <Badge>{item.activeRunCount} running</Badge>}
                {item.resolvedAt && <Badge>Resolved</Badge>}
                {item.unread && <Badge>Unread</Badge>}
              </span>
            </Button>
          </li>)}
        </ul>
      </div>
      <Composer label="Start a new thread…" action="Start thread" agents={agents} onPost={async content => {
        const message = await client.request<Message>(`/channels/${channel.id}/threads`, 'POST', { content });
        setSelected(message.threadId);
        setFilter('open');
        refresh();
      }} />
    </section>
    {thread && <ThreadDetail key={thread.id} thread={thread} agents={agents} client={client}
      revision={boardRevision + revision} refresh={refresh} goBack={() => {
        setSelected(undefined);
        requestAnimationFrame(() => heading.current?.focus());
      }} />}
  </main>;
}
