import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@jasonkeung/design-system/dialog';
import { Input } from '@jasonkeung/design-system/input';
import { Toggle } from '@jasonkeung/design-system/toggle';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { ArrowUp, Box, Check, ChevronDown, Circle, CornerDownRight, FileText, Hash, Sparkles, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isActive, type Channel, type Message, type Run, type RunEvent, type Agent, type UiBlock } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { Choice } from './Choice.js';
import { RunStatusBadge } from './RunStatusBadge.js';

const clockTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function dayLabel(date: Date, today: string, yesterday: string) {
  const day = date.toDateString();
  if (day === today) return 'Today';
  if (day === yesterday) return 'Yesterday';
  return shortDate.format(date);
}

function Block({ block }: { block: UiBlock }) {
  return (
    <Card className="response-card">
      <strong>{block.type === 'artifact_preview' && <FileText size={16} aria-hidden="true" />} {block.title}</strong>
      {block.type === 'status_card' && <p>{block.detail}</p>}
      {block.type === 'artifact_preview' && <pre>{block.text}</pre>}
      {block.type === 'checklist' && (
        <ul>{block.items.map(item => (
          <li key={item.label}>{item.done ? <Check size={16} aria-label="Done" /> : <Circle size={16} aria-label="Pending" />}{item.label}</li>
        ))}</ul>
      )}
    </Card>
  );
}

function RunActivity({ run, client, refresh }: { run: Run; client: Client; refresh: () => void }) {
  const [event, setEvent] = useState<RunEvent>();
  const [steering, setSteering] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = isActive(run);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let cursor = 0;
    async function watch() {
      while (!controller.signal.aborted) {
        try {
          await client.stream(run.id, cursor, controller.signal, next => {
            cursor = next.seq;
            if (next.kind === 'progress') setEvent(next);
          });
          if (!controller.signal.aborted) refresh();
        } catch {
          if (!controller.signal.aborted) refresh();
        }
        if (!controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 750));
      }
    }
    void watch();
    return () => controller.abort();
  }, [active, client, refresh, run.id]);

  async function act(action: 'steer' | 'cancel') {
    setBusy(true);
    setError('');
    try {
      await client.request(`/runs/${run.id}/${action}`, 'POST', action === 'steer' ? { message } : undefined);
      setSteering(false);
      setMessage('');
      refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  if (run.status === 'completed') return null;
  return (
    <Card className="run-activity">
      <div className="run-status" role="status">
        <RunStatusBadge run={run} />
        {active && typeof event?.payload.message === 'string' && <span>{event.payload.message}</span>}
      </div>
      {(error || run.error) && <p role="alert">{error || run.error}</p>}
      {active && (
        <div className="run-actions">
          <Button type="button" size="sm" variant="outline" disabled={busy || run.status !== 'running'} aria-expanded={steering} onClick={() => setSteering(!steering)}>Steer</Button>
          <Button type="button" size="sm" variant="ghost" aria-label="Cancel run" disabled={busy || run.status === 'dispatching'} onClick={() => void act('cancel')}>Cancel</Button>
        </div>
      )}
      {active && steering && (
        <form className="inline-form" onSubmit={submit => { submit.preventDefault(); void act('steer'); }}>
          <Input className="w-full" aria-label="Steering message" value={message} onChange={(change: React.ChangeEvent<HTMLInputElement>) => setMessage(change.target.value)} />
          <Button type="submit" disabled={busy || !message.trim()}>Send steering</Button>
        </form>
      )}
    </Card>
  );
}

function ComposerOptions({ agents, agentId, onAgent, newConversation, onNewConversation }: {
  agents: Agent[]; agentId: string; onAgent: (id: string) => void; newConversation: boolean;
  onNewConversation: (value: boolean) => void;
}) {
  return (
    <DialogContent showCloseButton={false}>
      <DialogTitle>Composer options</DialogTitle>
      <div>
        <h3 className="sheet-heading">Agent</h3>
        <ul className="sheet-agents">
          {agents.map(item => (
            <li key={item.id}>
              <Button className="sheet-agent" type="button" variant="ghost"
                aria-pressed={item.id === agentId} onClick={() => onAgent(item.id)}>
                <Box aria-hidden="true" />
                <span className="sheet-agent-details">{item.name}<Badge>{item.harness}</Badge></span>
                {item.id === agentId && <Check className="agent-check" aria-hidden="true" />}
              </Button>
            </li>
          ))}
          {!agents.length && <li className="sheet-empty">No agents available</li>}
        </ul>
      </div>
      <Toggle className="sheet-conversation" variant="outline" pressed={newConversation} onPressedChange={onNewConversation}>
        New conversation {newConversation && <Check aria-hidden="true" />}
      </Toggle>
      <DialogClose className="w-full" type="button" variant="default" size="default">Done</DialogClose>
    </DialogContent>
  );
}

export function Thread({ channel, messages, runs, agents, agentId, onAgent, client, refresh, mobile, hidden }: {
  channel: Channel; messages: Message[]; runs: Run[]; agents: Agent[]; agentId: string;
  onAgent: (id: string) => void; client: Client; refresh: () => void; mobile: boolean; hidden: boolean;
}) {
  const [input, setInput] = useState('');
  const [newConversation, setNewConversation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const retry = useRef<{ input: string; agent: string; newConversation: boolean; key: string } | null>(null);
  const composerOptions = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const runsById = new Map(runs.map(run => [run.id, run]));
  const enabledAgents = agents.filter(agent => agent.enabled);
  const options = enabledAgents.map(agent => ({
    value: agent.id, label: `${agent.name} · ${agent.harness}`,
  }));
  const agentLabel = options.find(option => option.value === agentId)?.label ?? 'Choose agent';
  const agentBadge = <Badge><span className="truncate">{agentLabel}</span></Badge>;

  function updateScroll(element: HTMLDivElement) {
    const { scrollHeight, scrollTop, clientHeight } = element;
    follow.current = scrollHeight - scrollTop - clientHeight < 96;
    setAwayFromBottom(!follow.current);
  }

  useLayoutEffect(() => {
    const element = scroller.current;
    if (hidden || !element) return;
    const keepFollowing = () => {
      if (follow.current) element.scrollTop = element.scrollHeight;
      else updateScroll(element);
    };
    keepFollowing();
    if (typeof ResizeObserver === 'undefined' || !list.current) return;
    const observer = new ResizeObserver(keepFollowing);
    observer.observe(element);
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [hidden, messages.length]);

  function scrollToLatest() {
    const element = scroller.current;
    if (!element) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    element.scrollTo({ top: element.scrollHeight, behavior: reduceMotion ? 'instant' : 'smooth' });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const prompt = input.trim();
    if (!prompt || !agentId || busy) return;
    if (retry.current?.input !== prompt || retry.current?.agent !== agentId || retry.current?.newConversation !== newConversation) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
      retry.current = { input: prompt, agent: agentId, newConversation, key };
    }
    setBusy(true);
    setError('');
    try {
      await client.request('/runs', 'POST', {
        channelId: channel.id, agentId, input: prompt, idempotencyKey: retry.current.key,
        ...(newConversation ? { newConversation: true } : {}),
      });
      setInput('');
      setNewConversation(false);
      retry.current = null;
      follow.current = true;
      setAwayFromBottom(false);
      if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
      refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const now = new Date();
  const today = now.toDateString();
  now.setDate(now.getDate() - 1);
  const yesterday = now.toDateString();

  return (
    <section id="channel-thread" className="thread" aria-label="Channel thread" hidden={hidden}>
      <div className="feed">
        <div className="message-scroll" ref={scroller} onScroll={event => updateScroll(event.currentTarget)}>
          <div className="message-list" ref={list}>
            {!messages.length && (
              <div className="channel-intro">
                <div className="intro-icon"><Hash size={27} aria-hidden="true" /></div>
                <h2>{channel.name}</h2>
                {channel.description && <p>{channel.description}</p>}
              </div>
            )}
            {messages.map((message, index) => {
              const run = message.authorType === 'user' ? runsById.get(message.runId) : undefined;
              const previous = messages[index - 1];
              const previousRun = previous?.authorType === 'user' ? runsById.get(previous.runId) : undefined;
              const date = new Date(message.createdAt);
              const previousDate = new Date(previous?.createdAt ?? NaN);
              const startsDay = date.toDateString() !== previousDate.toDateString();
              const elapsed = date.getTime() - previousDate.getTime();
              const grouped = !startsDay && previous?.authorType === message.authorType && previous.authorName === message.authorName
                && elapsed >= 0 && elapsed <= 5 * 60_000 && !(run && isActive(run)) && !(previousRun && isActive(previousRun));
              const time = clockTime.format(date);
              return (
                <Fragment key={message.id}>
                  {startsDay && <h2 className="day-divider">{dayLabel(date, today, yesterday)}</h2>}
                  <article className="message" data-grouped={grouped} aria-label={grouped ? `${message.authorName}, ${time}` : undefined}>
                    {!grouped && <span className="avatar" data-author={message.authorType} aria-hidden="true">
                      {message.authorType === 'agent' ? <Sparkles size={16} /> : message.authorName.slice(0, 1)}
                    </span>}
                    <div className="message-body">
                      {!grouped && <div className="message-meta">
                        <strong>{message.authorName}</strong>
                        <time dateTime={message.createdAt}>{time}</time>
                      </div>}
                      <div className="markdown">
                        <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
                          table: ({ node: _node, ...props }) => <div className="markdown-table"><table {...props} /></div>,
                        }}>{message.content}</Markdown>
                      </div>
                      {message.uiBlocks.map((block, index) => <Block key={`${message.id}-${block.type}-${block.title}-${index}`} block={block} />)}
                      {run && <RunActivity run={run} client={client} refresh={refresh} />}
                    </div>
                  </article>
                </Fragment>
              );
            })}
          </div>
        </div>
        {awayFromBottom && (
          <Button type="button" className="scroll-latest" size="icon" variant="outline" aria-label="Scroll to latest messages" onClick={scrollToLatest}>
            <ChevronDown aria-hidden="true" />
          </Button>
        )}
      </div>
      <div className="composer-wrap">
        <Dialog presentation="sheet">
          <form className="composer" onSubmit={submit}>
            {mobile && newConversation && (
              <Button className="conversation-chip" type="button" variant="ghost" size="sm" aria-label="Remove new conversation"
                onClick={() => {
                  setNewConversation(false);
                  composerOptions.current?.focus();
                }} disabled={busy}>
                <Badge variant="accent">New conversation <X aria-hidden="true" /></Badge>
              </Button>
            )}
            <Textarea className="composer-input" aria-label={`Message ${channel.name}`} placeholder={`Message #${channel.slug}`}
              rows={mobile ? 1 : 2} autoResize={mobile} submitShortcut={mobile ? undefined : 'mod+enter'}
              value={input} disabled={busy} onValueChange={setInput} />
            <div className="composer-bar">
              {mobile ? (
                <DialogTrigger ref={composerOptions} type="button" className="composer-agent" render={<Button variant="ghost" size="sm" />}
                  aria-label="Composer options" aria-description={newConversation ? `${agentLabel}, new conversation` : agentLabel} disabled={busy}>
                  <Box aria-hidden="true" />
                  {agentBadge}
                  {newConversation && <Badge variant="accent">New</Badge>}
                  <ChevronDown aria-hidden="true" />
                </DialogTrigger>
              ) : (
                <>
                  <Choice label="Agent" value={agentId || null} options={options} onChange={onAgent}
                    disabled={busy || !options.length} valueContent={agentBadge} />
                  <Toggle className="new-conversation" variant="default" size="sm" pressed={newConversation} onPressedChange={setNewConversation} disabled={busy}>
                    New conversation
                  </Toggle>
                </>
              )}
              <Button className="send-button" type="submit" size="icon" aria-label="Send prompt" disabled={busy || !agentId || !input.trim()}>
                <ArrowUp aria-hidden="true" />
              </Button>
            </div>
          </form>
          {mobile && <ComposerOptions agents={enabledAgents} agentId={agentId} onAgent={onAgent}
            newConversation={newConversation} onNewConversation={setNewConversation} />}
        </Dialog>
        {error && <p className="composer-error" role="alert"><CornerDownRight size={16} aria-hidden="true" />{error}</p>}
      </div>
    </section>
  );
}
