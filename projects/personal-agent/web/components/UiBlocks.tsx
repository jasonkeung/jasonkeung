import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Checkbox } from '@jasonkeung/design-system/checkbox';
import { Input } from '@jasonkeung/design-system/input';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { FileText, Maximize2 } from 'lucide-react';
import { checklistItemId, widgetBlockId, type Data, type Message, type UiBlock, type WidgetInteractionInput, type WidgetStateSnapshot } from '../../shared/domain.js';
import { errorMessage } from '../api.js';
import type { Theme } from '../theme.js';
import { Choice } from './Choice.js';
import { HtmlWidget, type HtmlBlock } from './HtmlWidget.js';

export type WidgetInteraction = (blockId: string, input: WidgetInteractionInput) => Promise<void>;
export type ExpandWidget = (block: HtmlBlock, id: string, opener: HTMLElement) => void;

type BlockProps = {
  block: UiBlock; id: string; snapshot?: WidgetStateSnapshot; userId: string; theme: Theme;
  onInteract: WidgetInteraction; onExpand?: ExpandWidget;
};

const fieldText = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const mapValue = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;

function FormFields({ block, initial, pending, submit }: {
  block: Extract<UiBlock, { type: 'form_card' }>; initial: unknown; pending: boolean; submit: (values: Data) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Data>({});
  const value = (name: string) => Object.hasOwn(draft, name) ? draft[name] : mapValue(initial, name);
  const change = (name: string, next: unknown) => setDraft(previous => ({ ...previous, [name]: next }));

  function send(event: FormEvent) {
    event.preventDefault();
    submit(Object.fromEntries(block.fields.map(field => [field.name, value(field.name) ??
      (field.kind === 'checkbox' ? false : '')])));
  }

  return <form className="form-stack" onSubmit={send}>
    {block.description && <p>{block.description}</p>}
    {block.fields.map(field => {
      const fieldId = `${id}-${field.name}`;
      const text = fieldText(value(field.name));
      const changeText = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const next = event.target.value;
        change(field.name, field.kind === 'number' && next ? Number(next) : next);
      };
      if (field.kind === 'checkbox') return <label className="widget-option" key={field.name}>
        <Checkbox className="widget-checkbox" name={field.name} checked={value(field.name) === true} required={field.required} disabled={pending}
          onCheckedChange={(checked: boolean) => change(field.name, checked)} /> {field.label}
      </label>;
      return <div className="widget-field" key={field.name}>
        <label htmlFor={field.kind === 'select' ? undefined : fieldId}>{field.label}{field.required && ' (required)'}</label>
        {field.kind === 'select' ? <Choice label={field.label} value={text || null} disabled={pending}
          valueContent={text || field.placeholder || 'Choose an option'}
          options={(field.options ?? []).map(option => ({ value: option, label: option }))}
          onChange={next => change(field.name, next)} /> : field.kind === 'textarea' ?
          <Textarea id={fieldId} name={field.name} value={text} onChange={changeText} required={field.required}
            placeholder={field.placeholder} disabled={pending} /> :
          <Input id={fieldId} name={field.name} type={field.kind} step={field.kind === 'number' ? 'any' : undefined}
            value={text} onChange={changeText} required={field.required} placeholder={field.placeholder} disabled={pending} />}
      </div>;
    })}
    <Button size="sm" type="submit" disabled={pending || block.fields.some(field => field.kind === 'select' && field.required && !value(field.name))}>
      {block.submitLabel ?? 'Submit'}
    </Button>
  </form>;
}

export function WidgetCard({ block, id, snapshot, userId, theme, onInteract, onExpand }: BlockProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const state: Data | undefined = snapshot?.state ?? ('state' in block ? block.state : undefined);

  async function send(input: WidgetInteractionInput) {
    setError('');
    if (input.action !== 'patch_state') setPending(true);
    try {
      await onInteract(id, input);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      if (input.action !== 'patch_state') setPending(false);
    }
  }

  function contents() {
    switch (block.type) {
      case 'stop_watching': return state?.stopped === true ? <p role="status">Watching stopped</p> :
        <Button type="button" size="sm" variant="outline" disabled={pending}
          onClick={() => void send({ action: 'stop_watching', patch: {} })}>{block.label ?? 'Stop watching'}</Button>;
      case 'status_card': return <p>{block.detail}</p>;
      case 'artifact_preview': return <pre data-language={block.language}>{block.text}</pre>;
      case 'metric_grid': return <dl className="widget-metrics">{block.items.map(({ label, value, delta }, index) =>
        <div key={`${label}-${index}`}><dt>{label}</dt><dd>{value}{delta && <small>{delta}</small>}</dd></div>)}</dl>;
      case 'checklist': return <ul>{block.items.map((item, index) => {
        const itemId = checklistItemId(item, index);
        const done = mapValue(state?.done, itemId);
        return <li key={itemId}><label className="widget-option">
          <Checkbox className="widget-checkbox" checked={typeof done === 'boolean' ? done : item.done} disabled={pending}
            onCheckedChange={(checked: boolean) => void send({ action: 'toggle_checklist', patch: { itemId, done: checked } })} />
          {item.label}
        </label></li>;
      })}</ul>;
      case 'poll': {
        const votes = state?.votes;
        const selections = votes && typeof votes === 'object' ? Object.values(votes) : [];
        const selected = mapValue(votes, userId);
        return <>
          {block.description && <p>{block.description}</p>}
          <ul>{block.options.map(option => {
            const count = selections.filter(value => Array.isArray(value) && value.includes(option.id)).length;
            return <li key={option.id} className="widget-poll-option">
              <Button variant="outline" type="button" size="sm" aria-pressed={Array.isArray(selected) && selected.includes(option.id)}
                disabled={pending} onClick={() => void send({ action: 'vote', patch: { optionId: option.id } })}>
                {option.label}<span aria-label={`${count} votes`}>{count}</span>
              </Button>
              {option.detail && <small>{option.detail}</small>}
            </li>;
          })}</ul>
        </>;
      }
      case 'approval_card': {
        const decision = state?.decision;
        return <>
          <p>{block.detail}</p>
          {decision === 'approved' || decision === 'rejected' ?
            <div className="board-chips"><Badge>{decision === 'approved' ? 'Approved' : 'Rejected'}</Badge>
              {typeof state?.note === 'string' && <span>{state.note}</span>}</div> :
            <div className="board-chips">
              <Button type="button" size="sm" disabled={pending}
                onClick={() => void send({ action: 'decide', patch: { decision: 'approved' } })}>{block.approveLabel ?? 'Approve'}</Button>
              <Button type="button" size="sm" variant="outline" disabled={pending}
                onClick={() => void send({ action: 'decide', patch: { decision: 'rejected' } })}>{block.rejectLabel ?? 'Reject'}</Button>
            </div>}
        </>;
      }
      case 'form_card': return <>
        <FormFields key={snapshot?.version ?? 0} block={block} initial={state?.values} pending={pending}
          submit={values => void send({ action: 'submit_form', patch: { values } })} />
        {typeof state?.submittedAt === 'string' && <p role="status">Submitted</p>}
      </>;
      case 'html_widget': return <HtmlWidget block={block} state={state} theme={theme}
        onPatch={(patch, summary) => void send({ action: 'patch_state', patch, summary })} />;
      default: {
        const exhaustive: never = block;
        return exhaustive;
      }
    }
  }

  return <Card className="response-card" data-tone={block.type === 'status_card' ? block.tone : undefined} aria-busy={pending}>
    {(block.title || onExpand && block.type === 'html_widget') && <div className="widget-heading">
      <strong>{block.type === 'artifact_preview' && <FileText size={16} aria-hidden="true" />} {block.title}</strong>
      {onExpand && block.type === 'html_widget' && <Button variant="ghost" size="sm" type="button"
        onClick={event => onExpand(block, id, event.currentTarget)}><Maximize2 aria-hidden="true" />Expand</Button>}
    </div>}
    {contents()}
    {error && <p role="alert" className="widget-error">{error}</p>}
  </Card>;
}

export function UiBlocks({ message, snapshots, ...props }: Omit<BlockProps, 'block' | 'id' | 'snapshot'> & {
  message: Message; snapshots: Map<string, WidgetStateSnapshot>;
}) {
  return message.uiBlocks.map((block, index) => {
    const id = widgetBlockId(message.id, block, index);
    return <WidgetCard key={id} id={id} block={block} snapshot={snapshots.get(id)} {...props} />;
  });
}
