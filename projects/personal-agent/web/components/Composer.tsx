import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@jasonkeung/design-system/dialog';
import { ArrowUp, Phone } from 'lucide-react';
import { mentionHandles, type Agent } from '../../shared/domain.js';
import { errorMessage } from '../api.js';

export const agentHandle = (agent: Agent) => agent.handle ?? agent.id;

export function Composer({ label, action, agents, running = [], onPost, voice }: {
  label: string;
  action: string;
  agents: Agent[];
  running?: string[];
  onPost: (content: string) => Promise<void>;
  voice: { agents: Agent[]; unavailable?: string; start: (id: string, name: string) => Promise<void> };
}) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const shiftEnter = useRef(false);
  const enterHandled = useRef(false);
  const [draft, setDraft] = useState('');
  const [caret, setCaret] = useState(0);
  const [choice, setChoice] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fragment = /(?<![\p{L}\p{N}_.%+@-])@([a-z0-9_-]*)$/iu.exec(draft.slice(0, caret));
  const options = fragment && !dismissed && !busy ? agents.filter(agent => agent.enabled &&
    agentHandle(agent).toLowerCase().startsWith(fragment[1].toLowerCase())).slice(0, 8) : [];
  const selected = options[choice] ?? options[0];
  const mentions = mentionHandles(draft);
  const steering = agents.filter(agent => running.includes(agent.id) &&
    (mentions.has(agentHandle(agent).toLowerCase()) || mentions.has(agent.id.toLowerCase())));

  function choose(agent: Agent) {
    if (!fragment) return;
    const mention = `@${agentHandle(agent)} `;
    const end = caret + (/^[a-z0-9_-]*/i.exec(draft.slice(caret))?.[0].length ?? 0);
    setDraft(draft.slice(0, fragment.index) + mention + draft.slice(end));
    const nextCaret = fragment.index + mention.length;
    setCaret(nextCaret);
    setDismissed(true);
    input.current?.focus();
    requestAnimationFrame(() => input.current?.setSelectionRange(nextCaret, nextCaret));
  }

  function keys(event: KeyboardEvent<HTMLTextAreaElement>) {
    shiftEnter.current = event.key === 'Enter' && event.shiftKey;
    enterHandled.current = false;
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      enterHandled.current = true;
      if (selected) choose(selected);
      else if (!busy && draft.trim()) event.currentTarget.form?.requestSubmit();
      return;
    }
    if (!options.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setChoice(index => ((index < options.length ? index : 0) + direction + options.length) % options.length);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDismissed(true);
    }
  }

  function beforeInput(event: FormEvent<HTMLTextAreaElement>) {
    const native = event.nativeEvent as InputEvent;
    if (native.inputType !== 'insertLineBreak') return;
    const allowLineBreak = shiftEnter.current;
    const alreadyHandled = enterHandled.current;
    shiftEnter.current = false;
    enterHandled.current = false;
    if (native.isComposing || allowLineBreak || alreadyHandled) return;
    event.preventDefault();
    if (selected) choose(selected);
    else if (!busy && draft.trim()) event.currentTarget.form?.requestSubmit();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !draft.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onPost(draft.trim());
      setDraft('');
      setCaret(0);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div className="composer-wrap">
    <form className="composer" onSubmit={submit}>
      <label className="sr-only" htmlFor={id}>{label}</label>
      <Textarea ref={input} id={id} name="content" className="composer-input" rows={1} autoResize maxLength={50000}
        placeholder={label} value={draft} readOnly={busy} aria-controls={options.length ? `${id}-mentions` : undefined}
        onChange={event => {
          setDraft(event.currentTarget.value);
          setCaret(event.currentTarget.selectionStart);
          setChoice(0);
          setDismissed(false);
        }}
        onBeforeInput={beforeInput}
        onClick={event => setCaret(event.currentTarget.selectionStart)} onKeyUp={event => setCaret(event.currentTarget.selectionStart)} onKeyDown={keys} />
      <span className="sr-only" aria-live="polite">
        {selected ? `Mention @${agentHandle(selected)}. Use arrow keys to browse and Enter to select.` : ''}
      </span>
      {options.length > 0 && <ul className="mention-picker" id={`${id}-mentions`} aria-label="Agent suggestions">
        {options.map(agent => <li key={agent.id}>
          <Button type="button" className="mention-option" variant={agent === selected ? 'secondary' : 'ghost'}
            aria-label={`@${agentHandle(agent)} ${agent.harness}`}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(agent)}>
            <span>@{agentHandle(agent)}</span><small className="technical">{agent.harness}</small>
          </Button>
        </li>)}
      </ul>}
      <div className="composer-bar">
        <div className="board-chips" aria-live="polite">
          {steering.map(agent => <Badge key={agent.id}>Steer @{agentHandle(agent)}</Badge>)}
        </div>
        <div className="composer-actions">
          <CallPicker voice={voice} />
          <Button type="submit" size="icon" aria-label={busy ? 'Sending…' : action} title={action} disabled={busy || !draft.trim()}>
            <ArrowUp aria-hidden="true" />
          </Button>
        </div>
      </div>
    </form>
    {error && <p className="composer-error" role="alert">{error}</p>}
  </div>;
}

function CallPicker({ voice }: { voice: Parameters<typeof Composer>[0]['voice'] }) {
  const hint = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog open={open} onOpenChange={next => {
    if (!busy) { setOpen(next); setError(''); }
  }}>
    <DialogTrigger render={<Button type="button" size="icon" variant="ghost" aria-label="Call" aria-disabled={Boolean(voice.unavailable)}
      aria-describedby={voice.unavailable ? hint : undefined} title={voice.unavailable ?? 'Call an agent'} />}
      onClick={event => { if (voice.unavailable) event.preventDefault(); }}><Phone aria-hidden="true" /></DialogTrigger>
    {voice.unavailable && <span id={hint} className="sr-only">{voice.unavailable}</span>}
    <DialogContent>
      <DialogTitle>Call an agent</DialogTitle>
      <ul className="voice-agent-picker">{voice.agents.map(agent => <li key={agent.id}>
        <Button type="button" variant="outline" disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try { await voice.start(agent.id, agent.name); setOpen(false); }
            catch (failure) { setError(errorMessage(failure)); }
            finally { setBusy(false); }
          }}>Call with {agent.name}</Button>
      </li>)}</ul>
      {busy && <p role="status">Connecting to microphone…</p>}
      {error && <p role="alert">{error}</p>}
    </DialogContent>
  </Dialog>;
}
