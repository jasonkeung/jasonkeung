import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { SegmentedControl, SegmentedControlItem } from '@jasonkeung/design-system/segmented-control';
import { Activity, Check, ChevronLeft, FileText, Loader2, PanelRight, Phone, RotateCcw, Square, X } from 'lucide-react';
import {
  isActive, widgetBlockId, type Agent, type Channel, type ChannelAccess, type ChannelPrefs, type Message, type MuteLevel,
  type Run, type ThreadMessagePage, type ThreadSummary, type WidgetStateSnapshot,
} from '../../shared/domain.js';
import { ApiError, errorMessage, type Client } from '../api.js';
import { ChannelAccessModal } from './ChannelAccessModal.js';
import { Choice } from './Choice.js';
import { Composer, agentHandle } from './Composer.js';
import type { ExpandWidget, WidgetInteraction } from './UiBlocks.js';
import type { HtmlBlock } from './HtmlWidget.js';
import type { PanelSelection } from './SidePanel.js';
import { VoiceCallBar, useVoiceCall } from './VoiceCallBar.js';
import type { PanelResize } from '../panelWidths.js';
import { ResizeHandle } from './ResizeHandle.js';
import type { Theme } from '../theme.js';

const SidePanel = lazy(() => import('./SidePanel.js').then(module => ({ default: module.SidePanel })));
const MessageMarkdown = lazy(() => import('./MessageMarkdown.js'));
const UiBlocks = lazy(() => import('./UiBlocks.js').then(module => ({ default: module.UiBlocks })));
const WidgetCard = lazy(() => import('./UiBlocks.js').then(module => ({ default: module.WidgetCard })));
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const gutterClock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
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

function mergeWidgetStates(previous: Map<string, WidgetStateSnapshot> | undefined, updates: WidgetStateSnapshot[]) {
  const merged = new Map(previous);
  for (const snapshot of updates) {
    if ((merged.get(snapshot.blockId)?.version ?? 0) <= snapshot.version) merged.set(snapshot.blockId, snapshot);
  }
  return merged;
}

function groupActivity(messages: Message[]) {
  const groups: (Message | Message[])[] = [];
  for (const message of messages) {
    const last = groups.at(-1);
    if (message.kind !== 'widget_event') groups.push(message);
    else if (Array.isArray(last)) last.push(message);
    else groups.push([message]);
  }
  return groups;
}

function continuesMessage(previous: Message | Message[] | undefined, message: Message) {
  if (!previous || Array.isArray(previous) || previous.kind === 'call' || message.kind === 'call') return false;
  const elapsed = Date.parse(message.createdAt) - Date.parse(previous.createdAt);
  return elapsed >= 0 && elapsed <= 5 * 60_000
    && Boolean(previous.actorId) && previous.actorId === message.actorId
    && previous.actorType === message.actorType && previous.ownerUserId === message.ownerUserId
    && previous.authorType === message.authorType && previous.authorName === message.authorName;
}

const dispatchAlertLabels = {
  steer_failed: 'Could not steer',
  queued_inbox: 'Inbox queued',
  forbidden: 'Owner only',
} as const;

function authorName(message: Message) {
  return message.actorType === 'external_agent'
    ? message.authorName.replace(/ \(via (.*)\)$/, ' · via $1')
    : message.authorName;
}

function DispatchNotes({ message }: { message: Message }) {
  const alerts = message.dispatchedAgents.filter((dispatch): dispatch is typeof dispatch & { status: keyof typeof dispatchAlertLabels } =>
    dispatch.status in dispatchAlertLabels);
  if (!alerts.length) return null;
  return <p className="dispatch-notes">{alerts.map((dispatch, index) =>
    <span key={dispatch.agentId} data-warning={dispatch.status === 'forbidden' || dispatch.status === 'steer_failed'} title={dispatch.error}>
      {index > 0 && ' · '}{dispatchAlertLabels[dispatch.status]} @{dispatch.handle}
    </span>)}</p>;
}

function ActivityStrip({ events }: { events: Message[] }) {
  return <li className="widget-activity">
    <details>
      <summary><span><Activity size={15} aria-hidden="true" />
        {events.length === 1 ? events[0].content : `${events.length} widget updates`}</span></summary>
      <ul>{events.map(event => <li key={event.id}>
        <time dateTime={event.createdAt}>{clock.format(new Date(event.createdAt))}</time>
        <span><strong>{authorName(event)}</strong> · {event.content}</span>
        <DispatchNotes message={event} />
      </li>)}</ul>
    </details>
  </li>;
}

type ActiveMessageRun = { run: Run; handle: string };

function MessageItem({ message, continuation, activeRuns, stopDisabled, onStopRun, onTranscript, ...widgets }: Omit<Parameters<typeof UiBlocks>[0], 'blocks'> & {
  message: Message;
  continuation: boolean;
  activeRuns: ActiveMessageRun[];
  stopDisabled: boolean;
  onStopRun: (runId: string) => void;
  onTranscript: (id: string, button: HTMLElement) => void;
}) {
  const runId = message.authorType === 'agent' ? message.runId : undefined;
  const created = new Date(message.createdAt);
  const blocks = message.uiBlocks.flatMap((block, index) => {
    const legacyToolChecklist = Boolean(runId) && block.type === 'checklist' && block.title === 'Tools used'
      && !block.id && block.items.every(item => !item.id);
    return legacyToolChecklist ? [] : [{ block, id: widgetBlockId(message.id, block, index) }];
  });
  const hasMetaActions = Boolean(runId || activeRuns.length);
  return <li className="message" data-continuation={continuation}>
    {continuation
      ? <time className="message-time-gutter" dateTime={message.createdAt}>{gutterClock.format(created)}</time>
      : <span className="avatar" data-author={message.authorType} aria-hidden="true">{message.authorName.slice(0, 1)}</span>}
    <article className="message-body">
      {(!continuation || hasMetaActions) && <div className="message-meta">
        {!continuation && <><strong>{authorName(message)}</strong><time dateTime={message.createdAt}>{clock.format(created)}</time></>}
        {activeRuns.map(({ run, handle }) => (
          <Button key={run.id} className="message-run-control" variant="ghost" type="button" size="icon"
            aria-label={`Stop @${handle}`} title={`Stop @${handle}`}
            disabled={stopDisabled || run.status === 'dispatching'} onClick={() => onStopRun(run.id)}>
            <Loader2 className="run-spinner-icon" size={14} aria-hidden="true" />
            <Square className="run-stop-icon" size={10} fill="currentColor" aria-hidden="true" />
          </Button>
        ))}
        {runId && <Button className="message-transcript" variant="ghost" type="button" size="icon"
          aria-label="Transcript" title="View run transcript"
          onClick={event => onTranscript(runId, event.currentTarget)}><FileText aria-hidden="true" /></Button>}
      </div>}
      <div className="message-content">
        {message.kind === 'call' && message.callMeta ? <CallCard message={message} /> : message.content && <div className="markdown">
          <Suspense fallback={<p>{message.content}</p>}><MessageMarkdown content={message.content} /></Suspense>
        </div>}
        {blocks.length > 0 && <Suspense fallback={<p role="status">Loading widgets…</p>}>
          <UiBlocks blocks={blocks} {...widgets} />
        </Suspense>}
        <DispatchNotes message={message} />
      </div>
    </article>
  </li>;
}

function CallCard({ message }: { message: Message }) {
  const call = message.callMeta;
  if (!call) return null;
  const seconds = call.endedAt ? Math.max(0, Math.round((Date.parse(call.endedAt) - Date.parse(call.startedAt)) / 1000)) : undefined;
  const duration = seconds === undefined ? undefined : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return <div className="voice-card">
    <strong><Phone size={15} aria-hidden="true" />Voice call with {call.agentName}</strong>
    <p className="technical">{call.status === 'active' ? 'In progress' : call.status === 'failed' ? 'Call interrupted' : 'Call ended'}
      {duration && ` · ${duration}`}</p>
    {call.status !== 'active' && <details><summary>Transcript recap</summary>
      {call.transcript.length ? <ol>{call.transcript.map((line, index) => <li key={`${line.at}:${index}`}>
        <strong>{line.speaker === 'agent' ? call.agentName : message.authorName}</strong> {line.text}
      </li>)}</ol> : <p>No speech was transcribed.</p>}
    </details>}
  </div>;
}

function MuteChoice({ label, value, disabled, onChange }: {
  label: string; value: MuteLevel; disabled?: boolean; onChange: (level: MuteLevel) => void;
}) {
  return <Choice label={label} options={muteOptions} value={value} disabled={disabled}
    onChange={next => { if (next === 'all' || next === 'mentions' || next === 'none') onChange(next); }}
    valueContent={`Mute: ${muteOptions.find(option => option.value === value)?.label}`} />;
}

function ThreadDetail({ thread, agents, client, revision, refresh, goBack, mobile, theme, panelToggle, openPanel, onTranscript, showPanel, voice, voiceBar }: {
  thread: ThreadSummary; agents: Agent[]; client: Client; revision: number; refresh: () => void; goBack: () => void; theme: Theme;
  mobile: boolean; panelToggle: ReactNode;
  openPanel: (button: HTMLElement, widget?: boolean) => void; onTranscript: (id: string, button: HTMLElement) => void;
  showPanel: (widget?: PanelSelection['widget']) => ReactNode; voice: Parameters<typeof Composer>[0]['voice']; voiceBar?: ReactNode;
}) {
  const id = thread.id;
  const [detail, setDetail] = useState<{ messages: Message[]; root?: Message; runs: Run[]; end: boolean; snapshots: Map<string, WidgetStateSnapshot> }>();
  const newestSeen = useRef<string>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [widget, setWidget] = useState<{ id: string; block: HtmlBlock }>();
  const markRead = useRef('');
  const scroll = useRef<HTMLDivElement>(null);
  const keepEnd = useRef(true);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      const [newest, runs] = await Promise.all([
        client.request<ThreadMessagePage>(`/threads/${id}/messages?limit=${pageSize}`, 'GET', undefined, signal),
        client.request<Run[]>(`/runs?threadId=${encodeURIComponent(id)}&active=1`, 'GET', undefined, signal),
      ]);
      const previousNewest = newestSeen.current;
      const pages = [newest];
      let page = newest;
      while (!signal.aborted && previousNewest && page.hasMore && !page.messages.some(item => item.id === previousNewest)) {
        page = await client.request<ThreadMessagePage>(
          `/threads/${id}/messages?limit=${pageSize}&before=${encodeURIComponent(page.messages[0].id)}`, 'GET', undefined, signal,
        );
        pages.push(page);
      }
      const messages = pages.reverse().flatMap(item => item.messages);
      const root = messages.find(message => message.id === thread.rootMessageId);
      const rootPage = root ? undefined :
        await client.request<ThreadMessagePage>(`/threads/${id}/messages?root=1`, 'GET', undefined, signal);
      if (signal.aborted) return;
      newestSeen.current = newest.messages.at(-1)?.id;
      setDetail(previous => ({
        messages: mergeMessages(previous?.messages ?? [], messages), root: root ?? rootPage?.messages[0], runs,
        end: previous?.end ?? !newest.hasMore,
        snapshots: mergeWidgetStates(previous?.snapshots, [...pages.flatMap(item => item.widgetStates), ...(rootPage?.widgetStates ?? [])]),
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
      const items = await client.request<ThreadMessagePage>(`/threads/${id}/messages?limit=${pageSize}&before=${encodeURIComponent(before)}`);
      keepEnd.current = false;
      setDetail(previous => previous && {
        ...previous, messages: mergeMessages(items.messages, previous.messages), end: !items.hasMore,
        snapshots: mergeWidgetStates(previous.snapshots, items.widgetStates),
      });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setLoadingOlder(false);
    }
  }

  const interact: WidgetInteraction = async (blockId, input) => {
    const event = await client.request<Message>(`/threads/${id}/widgets/${encodeURIComponent(blockId)}/interact`, 'POST', input);
    const meta = event.widgetMeta;
    if (meta) setDetail(previous => previous && {
      ...previous, snapshots: mergeWidgetStates(previous.snapshots, [{
        blockId, version: meta.version, state: meta.state, updatedAt: event.createdAt,
      }]),
    });
    refresh();
  };
  const expand: ExpandWidget = (block, blockId, button) => {
    setWidget({ id: blockId, block });
    openPanel(button, true);
  };
  const active = detail?.runs.filter(isActive) ?? [];
  const loaded = mergeMessages(detail?.root ? [detail.root] : [], detail?.messages ?? []);
  const activeByMessage = new Map<string, ActiveMessageRun[]>();
  const activeById = new Map(active.map(run => [run.id, run]));
  const latestMessageForRun = new Map<string, string>();
  for (const message of loaded) {
    for (const run of active) {
      if (run.triggerMessageId === message.id) latestMessageForRun.set(run.id, message.id);
    }
    for (const dispatch of message.dispatchedAgents) {
      if (dispatch.runId && activeById.has(dispatch.runId)) latestMessageForRun.set(dispatch.runId, message.id);
    }
  }
  for (const [runId, messageId] of latestMessageForRun) {
    const run = activeById.get(runId);
    if (!run) continue;
    const agent = agents.find(item => item.id === run.targetId);
    const handle = agent ? agentHandle(agent) : run.targetId;
    const list = activeByMessage.get(messageId) ?? [];
    list.push({ run, handle });
    activeByMessage.set(messageId, list);
  }
  const canLoadOlder = detail && !detail.end && detail.messages[0]?.id !== thread.rootMessageId;
  const groups = groupActivity(loaded);
  const BackIcon = mobile ? ChevronLeft : X;
  const ResolveIcon = thread.resolvedAt ? RotateCcw : Check;

  return <div className="board-detail-shell"><section className="board-detail" aria-label="Thread">
    <header className="board-toolbar thread-toolbar">
      {mobile && <Button type="button" variant="ghost" size="icon" aria-label="Back to threads" title="Back to threads" onClick={goBack}>
        <BackIcon aria-hidden="true" />
      </Button>}
      <h2>Thread</h2>
      <div className="board-controls">
        <MuteChoice label="Thread mute" value={thread.muteLevel} disabled={pending}
          onChange={muteLevel => void act(`/threads/${id}/prefs`, 'PATCH', { muteLevel })} />
        <Button type="button" variant="ghost" size="icon" disabled={pending}
          aria-label={thread.resolvedAt ? 'Reopen' : 'Resolve'} title={thread.resolvedAt ? 'Reopen thread' : 'Resolve thread'}
          onClick={() => void act(`/threads/${id}/${thread.resolvedAt ? 'reopen' : 'resolve'}`)}>
          <ResolveIcon aria-hidden="true" />
        </Button>
        {!mobile && <Button type="button" variant="ghost" size="icon" aria-label="Back to threads" title="Close thread" onClick={goBack}>
          <BackIcon aria-hidden="true" />
        </Button>}
        {panelToggle}
      </div>
    </header>
    {voiceBar}
    {error && <p className="workspace-error" role="alert">{error}</p>}
    <div className="message-scroll board-scroll" ref={scroll} onScroll={event => {
      const element = event.currentTarget;
      keepEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72;
    }}>
      {!detail && !error && <p className="board-empty" role="status">Opening thread…</p>}
      {canLoadOlder && <div className="board-pagination"><Button variant="outline" type="button" size="sm" disabled={loadingOlder}
        onClick={() => void loadOlder()}>{loadingOlder ? 'Loading…' : 'Load earlier replies'}</Button></div>}
      <ol className="message-list" aria-label="Thread messages">
        {detail && groups.map((group, index) => {
          if (Array.isArray(group)) return <ActivityStrip key={group[0].id} events={group} />;
          const previous = groups[index - 1];
          const continuation = !(canLoadOlder && previous === detail.root) && continuesMessage(previous, group);
          return <MessageItem key={group.id} message={group} continuation={continuation}
            activeRuns={activeByMessage.get(group.id) ?? []} stopDisabled={pending}
            onStopRun={runId => void act(`/runs/${runId}/cancel`)}
            snapshots={detail.snapshots} userId={thread.ownerId}
            onInteract={interact} onExpand={expand} theme={theme} onTranscript={onTranscript} />;
        })}
      </ol>

    </div>
    <Composer label="Reply to this thread…" action="Reply" agents={agents} voice={voice}
      running={active.filter(run => run.status === 'running').map(run => run.targetId)} onPost={async content => {
        await client.request(`/threads/${id}/messages`, 'POST', { content });
        keepEnd.current = true;
        refresh();
      }} />
  </section>
  {showPanel(widget && { title: widget.block.title, render: <Suspense fallback={<p role="status">Loading widget…</p>}>
    <WidgetCard key={widget.id} id={widget.id} block={widget.block} snapshot={detail?.snapshots.get(widget.id)}
      userId={thread.ownerId} theme={theme} onInteract={interact} />
  </Suspense> })}
  </div>;
}

export function Thread({ channel, agents, client, boardRevision, surfaceRevision, ownerId, workspaceOwner, voiceEnabled, mobile, hidden, onUnauthorized, requestedThread, theme,
  threadListResize, sidePanelResize, onLayoutChange }: {
  channel: Channel; agents: Agent[]; client: Client; boardRevision: number; surfaceRevision: number; ownerId?: string; workspaceOwner?: boolean; voiceEnabled: boolean; mobile: boolean; hidden: boolean; onUnauthorized: () => void; requestedThread?: { thread?: string }; theme: Theme;
  threadListResize: PanelResize; sidePanelResize: PanelResize; onLayoutChange: (layout: { selected: boolean; docked: boolean }) => void;
}) {
  const [snapshot, setSnapshot] = useState<{ threads: ThreadSummary[]; prefs: ChannelPrefs }>();
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [selection, setSelection] = useState({ request: requestedThread, id: requestedThread?.thread });
  const selected = selection.request === requestedThread ? selection.id : requestedThread?.thread;
  const setSelected = (id?: string) => setSelection({ request: requestedThread, id });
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

  const [panel, setPanel] = useState<(PanelSelection & { expanded?: boolean; focusToken?: number })>();
  const trigger = useRef<HTMLElement>(null);
  const panelToggleRef = useRef<HTMLButtonElement>(null);
  const focusCounter = useRef(0);
  const [docked, setDocked] = useState(() => window.matchMedia?.('(min-width: 1280px)').matches ?? false);
  const [access, setAccess] = useState<ChannelAccess>();
  const live = useVoiceCall(client, channel.id, refresh);

  useEffect(() => {
    const query = window.matchMedia?.('(min-width: 1280px)');
    if (!query) return;
    const update = () => setDocked(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!voiceEnabled || hidden) return;
    const controller = new AbortController();
    client.request<ChannelAccess>(`/channels/${channel.id}/members`, 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setAccess(result);
    }, () => { if (!controller.signal.aborted) setAccess(undefined); });
    return () => controller.abort();
  }, [boardRevision, channel.id, client, hidden, voiceEnabled]);

  function openPanel(button: HTMLElement, widget = false) {
    trigger.current = button;
    const focusToken = ++focusCounter.current;
    setPanel(previous => widget ? { tab: 'apps', expanded: true, runId: previous?.runId, focusToken }
      : previous ? undefined : { tab: 'transcript', focusToken });
  }

  const panelToggle = (!panel || !docked) && <Button ref={panelToggleRef} type="button" variant="ghost" size="icon"
    aria-label="Side panel" aria-expanded={Boolean(panel)} title="Open side panel" onClick={event => openPanel(event.currentTarget)}>
    <PanelRight aria-hidden="true" />
  </Button>;

  function showPanel(widget?: PanelSelection['widget']) {
    if (!panel || hidden) return null;
    const resizeHandle = docked && !mobile && <ResizeHandle label="Resize side panel" controls="surface-dock" edge="start" size={sidePanelResize} />;
    return <Suspense fallback={<p role="status">Opening side panel…</p>}><SidePanel channelId={channel.id} client={client} selection={{ ...panel, widget: panel.expanded ? widget : undefined }}
      select={next => setPanel(previous => ({ ...next, focusToken: previous?.focusToken }))} close={() => {
        setPanel(undefined);
        requestAnimationFrame(() => (trigger.current?.isConnected ? trigger.current : panelToggleRef.current)?.focus());
      }} revision={panel.tab === 'transcript' ? boardRevision + revision + surfaceRevision : surfaceRevision}
      agents={agents} ownerId={ownerId} workspaceOwner={workspaceOwner} theme={theme} docked={docked} focusToken={panel.focusToken} resizeHandle={resizeHandle} /></Suspense>;
  }

  const callable = agents.filter(agent => agent.enabled && agent.actorKind === 'internal_agent' &&
    access?.members.some(member => member.userId === agent.ownerUserId) &&
    (agent.ownerUserId === ownerId || access.agentPolicies.some(policy => policy.targetId === agent.id && policy.invokePolicy === 'channel_members')));
  function activeCall(threadId?: string) {
    if (!live.call) return null;
    const callThread = live.call.session.threadId;
    if (threadId !== callThread) return <div className="board-active">
      <span>Call with {live.call.agentName}</span>
      <Button size="sm" variant="outline" onClick={() => setSelected(callThread)}>Return to call</Button>
      <Button size="sm" variant="ghost" onClick={() => void live.end()}>End call</Button>
    </div>;
    return <VoiceCallBar call={live.call} onEnd={() => void live.end()} onMute={live.toggleMute} onNudge={live.nudge} />;
  }

  function voiceOptions(threadId?: string): Parameters<typeof Composer>[0]['voice'] {
    return {
      agents: callable,
      unavailable: !voiceEnabled ? 'Live voice is unavailable for this workspace.' : live.call || live.starting ?
        'End the current call before starting another.' : !callable.length ? 'No internal agents are available to call in this channel.' : undefined,
      start: async (agentId, name) => {
        const session = await live.start(agentId, name, threadId);
        if (!session) return;
        setSelected(session.threadId);
        setFilter('open');
        refresh();
      },
    };
  }

  const thread = snapshot?.threads.find(item => item.id === selected);
  const threadOpen = !mobile && Boolean(thread);
  const dockOpen = !mobile && Boolean(panel && docked);
  useLayoutEffect(() => {
    onLayoutChange({ selected: threadOpen, docked: dockOpen });
    return () => onLayoutChange({ selected: false, docked: false });
  }, [dockOpen, onLayoutChange, threadOpen]);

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

  return <main className="board" id="channel-board" hidden={hidden} data-selected={Boolean(thread)} data-surface-open={dockOpen}>
    <section id="board-list" className="board-list" hidden={mobile && Boolean(thread)}>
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
          <ChannelAccessModal channelId={channel.id} channelName={channel.name} client={client} revision={boardRevision} />
          {!thread && panelToggle}
        </div>
      </header>
      {error && <div className="workspace-error" role="alert">{error} <Button size="sm" variant="outline" onClick={refresh}>Retry</Button></div>}
      <div className="board-scroll">
        {!snapshot && !error && <p className="board-empty" role="status">Loading threads…</p>}
        {snapshot && !list.length && <p className="board-empty">{filter === 'open' ? 'No open threads.' : 'No resolved threads.'}</p>}
        <ul className="board-thread-list" aria-label="Channel threads">
          {list.map(item => {
            const participants = item.participantIds.slice(0, 4).flatMap(id => {
              const agent = agents.find(candidate => candidate.id === id);
              return agent ? [`@${agentHandle(agent)}`] : id === ownerId ? ['You'] : [];
            });
            const metadata = [`${item.replyCount} ${item.replyCount === 1 ? 'reply' : 'replies'}`, ...participants].join(' · ');
            return <li key={item.id}>
              <Button type="button" variant="ghost" className="board-thread-row" aria-pressed={selected === item.id}
                data-unread={item.unread} onClick={() => setSelected(item.id)}>
                <span className="board-thread-head">
                  {item.unread && <span className="sr-only">Unread</span>}
                  <span className="board-thread-title">{item.title || item.rootSnippet || 'Untitled thread'}</span>
                  <time dateTime={item.lastActivityAt}>{relativeTime(item.lastActivityAt)}</time>
                </span>
                <span className="board-thread-meta">
                  <span className="thread-participants">{metadata}</span>
                  {item.activeRunCount > 0 && <span className="thread-running"> · {item.activeRunCount} running</span>}
                  {item.resolvedAt && <span> · Resolved</span>}
                </span>
              </Button>
            </li>;
          })}
        </ul>
      </div>
      {!thread && activeCall()}
      {!thread && live.error && <p className="workspace-error" role="alert">{live.error}</p>}
      <Composer label="Start a new thread…" action="Start thread" agents={agents} voice={voiceOptions()} onPost={async content => {
        const message = await client.request<Message>(`/channels/${channel.id}/threads`, 'POST', { content });
        setSelected(message.threadId);
        setFilter('open');
        refresh();
      }} />
    </section>
    {threadOpen && <ResizeHandle label="Resize thread list" controls="board-list" size={threadListResize} />}
    {!thread && showPanel()}
    {thread && <ThreadDetail key={thread.id} thread={thread} agents={agents} client={client} theme={theme} mobile={mobile}
      panelToggle={panelToggle} openPanel={openPanel} showPanel={showPanel} onTranscript={(id, button) => {
        trigger.current = button;
        setPanel({ tab: 'transcript', runId: id, focusToken: ++focusCounter.current });
      }} voice={voiceOptions(thread.id)} voiceBar={<>
        {activeCall(thread.id)}
        {live.error && <p className="workspace-error" role="alert">{live.error}</p>}
      </>}
      revision={boardRevision + revision} refresh={refresh} goBack={() => {
        setSelected(undefined);
        requestAnimationFrame(() => heading.current?.focus());
      }} />}
  </main>;
}
