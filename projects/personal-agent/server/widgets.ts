import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checklistItemId, type Data, type UiBlock, type WidgetInteractionInput } from '../shared/domain.js';
import { HttpError } from './http-error.js';

export const hasPrivateFence = (text: string) => /(?:`{3,}|~{3,})\s*pa-(?:cmd|receipt|outcome)\b/i.test(text);

const key = z.string().regex(/^[\w-]{1,128}$/);
const title = z.string().trim().min(1).max(240);
const text = z.string().max(65536).refine(value => !value.includes('\0'));
const valueMap = z.record(z.string(), z.unknown());

function boundedJson(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return !value.includes('\0');
  if (Array.isArray(value)) return value.every(item => boundedJson(item, depth + 1));
  return typeof value === 'object' && value !== null && Object.entries(value)
    .every(([key, item]) => !key.includes('\0') && boundedJson(item, depth + 1));
}

export function validWidgetData(value: Data, limit = 64 * 1024) {
  return boundedJson(value) && Buffer.byteLength(JSON.stringify(value)) <= limit;
}

const widgetData = valueMap.refine(validWidgetData, 'Widget data must be valid JSON within 64 KiB.');
const trigger = z.string().regex(/^@?[a-z0-9][a-z0-9_-]*$/i).max(128).optional();
const id = key.optional();
const description = text.optional();
const votesSchema = z.record(z.string(), z.array(key).max(50));
const decisionSchema = z.enum(['approved', 'rejected']);
const field = z.object({
  name: key, label: title, kind: z.enum(['text', 'textarea', 'number', 'select', 'checkbox']),
  options: z.array(title).min(1).max(50).optional(), placeholder: title.optional(), required: z.boolean().optional(),
}).refine(value => value.kind === 'select' ? !!value.options && unique(value.options) : value.options === undefined,
  'Select fields require distinct options.');

function unique(values: string[]) {
  return new Set(values).size === values.length;
}

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ id, type: z.literal('status_card'), title, detail: text, tone: z.enum(['neutral', 'success', 'warning', 'danger']).optional() }),
  z.object({ id, type: z.literal('checklist'), title, items: z.array(z.object({ id, label: title, done: z.boolean() })).max(100) }),
  z.object({ id, type: z.literal('poll'), title, description, multiple: z.boolean().optional(),
    options: z.array(z.object({ id: key, label: title, detail: description })).min(2).max(50),
    state: z.object({ votes: votesSchema }).optional() }),
  z.object({ id, type: z.literal('approval_card'), title, detail: text, approveLabel: title.optional(), rejectLabel: title.optional(),
    triggersMention: trigger, state: z.object({ decision: decisionSchema.optional(), decidedBy: text.optional(),
      decidedAt: z.iso.datetime().optional(), note: text.optional() }).optional() }),
  z.object({ id, type: z.literal('form_card'), title, description, submitLabel: title.optional(), triggersMention: trigger,
    fields: z.array(field).min(1).max(50),
    state: z.object({ values: widgetData, submittedBy: text.optional(), submittedAt: z.iso.datetime().optional() }).optional() }),
  z.object({ id, type: z.literal('metric_grid'), title: title.optional(),
    items: z.array(z.object({ label: title, value: title, delta: title.optional() })).min(1).max(50) }),
  z.object({ id, type: z.literal('artifact_preview'), title, text, language: title.optional() }),
  z.object({ id, type: z.literal('html_widget'), title, html: text.refine(html => Buffer.byteLength(html) <= 64 * 1024),
    height: z.number().finite().optional(), state: widgetData.optional() }),
]).superRefine((block, context) => {
  function issue(message: string) { context.addIssue({ code: 'custom', message }); }
  if (block.type === 'checklist' && !unique(block.items.map(checklistItemId))) issue('Checklist item IDs must be unique.');
  if (block.type === 'form_card' && !unique(block.fields.map(item => item.name))) issue('Form field names must be unique.');
  if (block.type === 'poll') {
    const ids = block.options.map(option => option.id);
    if (!unique(ids)) issue('Poll option IDs must be unique.');
    if (Object.values(block.state?.votes ?? {}).some(options => !validVote(ids, options, block.multiple))) {
      issue('Poll votes must use valid options.');
    }
  }
});

export const widgetInstructions = [
  'For inline Board UI, use a Markdown code fence named board-ui with a JSON block or array of blocks.',
  'Example:\n```board-ui\n{"type":"checklist","title":"Review","items":[{"label":"Check the results","done":false}]}\n```',
  'Available types: status_card, checklist, poll, approval_card, form_card, metric_grid, artifact_preview, html_widget.',
  'Or include a fenced board-html block with HTML and an optional leading <!-- title: Widget title -->.',
  'HTML widgets can use window.board.getState(), onStateChange(fn), updateState(patch, summary), and resize(height).',
].join('\n');

export function normalizeMessage(content: string, uiBlocks: unknown = [], fallback = false) {
  const blocks: UiBlock[] = [];
  function add(value: unknown) {
    for (const raw of Array.isArray(value) ? value : [value]) {
      const result = blockSchema.safeParse(raw);
      if (!result.success) {
        if (fallback) continue;
        throw new HttpError(400, `Invalid UI block. ${result.error.issues[0]?.message ?? ''}`);
      }
      if (blocks.length >= 32) {
        if (fallback) break;
        throw new HttpError(400, 'A message can contain up to 32 blocks.');
      }
      const block = result.data;
      if (block.id && blocks.some(other => other.id === block.id)) {
        if (fallback) continue;
        throw new HttpError(400, 'Block IDs must be unique in a message.');
      }
      blocks.push({ ...block, id: block.id ?? `blk_${randomUUID()}` });
    }
  }

  if (!Array.isArray(uiBlocks) && !fallback) throw new HttpError(400, 'uiBlocks must be an array.');
  add(uiBlocks);
  const prose: string[] = [];
  const lines = content.split(/\r?\n/);
  let delimiter = '';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (fence && fence[1][0] === delimiter[0] && fence[1].length >= delimiter.length && !fence[2].trim()) delimiter = '';
    } else if (fence) {
      const language = fence[2].trim();
      if (language === 'board-ui' || language === 'board-html') {
        const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
        let end = index + 1;
        while (end < lines.length && !close.test(lines[end])) end++;
        if (end < lines.length) {
          const value = lines.slice(index + 1, end).join('\n');
          if (language === 'board-ui') {
            let parsed: unknown;
            try { parsed = JSON.parse(value); } catch {
              if (!fallback) throw new HttpError(400, 'Invalid JSON in board-ui fence.');
            }
            if (parsed !== undefined) add(parsed);
          } else {
            const header = /^(?:[ \t]*\n)*(?:[ \t]*<!--\s*title:\s*([^\n]*?)\s*-->[ \t]*|[ \t]*(?:# |title:[ \t]*)([^\n]+))[ \t]*\n?/i.exec(value);
            add({ type: 'html_widget', title: header?.[1] || header?.[2] || 'HTML widget', html: header ? value.slice(header[0].length) : value });
          }
          index = end;
          if (prose.at(-1) === '' && lines[index + 1] === '') index++;
          continue;
        }
      }
      delimiter = fence[1];
    }
    prose.push(line);
  }
  return { content: prose.join('\n').trim(), uiBlocks: blocks };
}

function validVote(ids: string[], selected: string[], multiple?: boolean) {
  return (multiple || selected.length <= 1) && unique(selected) && selected.every(option => ids.includes(option));
}

function patchObject(value: unknown) {
  const result = valueMap.safeParse(value);
  return result.success ? result.data : undefined;
}

function mergePatch(state: Data, patch: Data): Data {
  const entries = Object.entries(patch).map(([key, value]) => {
    const before = Object.hasOwn(state, key) ? patchObject(state[key]) : undefined;
    const next = patchObject(value);
    return [key, next ? mergePatch(before ?? {}, next) : value];
  });
  return { ...state, ...Object.fromEntries(entries) };
}

function fieldValue(field: Extract<UiBlock, { type: 'form_card' }>['fields'][number], value: unknown) {
  if (value === undefined || value === null || value === '') return !field.required;
  switch (field.kind) {
    case 'checkbox': return typeof value === 'boolean' && (!field.required || value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'select': return typeof value === 'string' && field.options?.includes(value);
    default: return typeof value === 'string' && value.length <= 10000 && (!field.required || !!value.trim());
  }
}

export function mergeWidget({ block, current, input, actor, time }: {
  block: UiBlock; current?: Data; input: WidgetInteractionInput; actor: string; time: string;
}): { state: Data; summary: string; triggersMention?: string } {
  const { action, patch, summary } = input;
  if (block.type === 'stop_watching' || action === 'stop_watching') throw new HttpError(400, 'This action requires a server-authored watch.');
  if (!validWidgetData(patch)) throw new HttpError(400, 'Widget patch must be valid JSON within 64 KiB.');
  if (block.type === 'checklist' && action === 'toggle_checklist') {
    const itemIndex = block.items.findIndex((item, index) => checklistItemId(item, index) === patch.itemId);
    if (itemIndex < 0) throw new HttpError(400, 'Checklist item not found.');
    const item = block.items[itemIndex];
    const itemId = checklistItemId(item, itemIndex);
    const done = patchObject(current?.done) ?? {};
    const previous = Object.hasOwn(done, itemId) ? done[itemId] : item.done;
    if (patch.done !== undefined && typeof patch.done !== 'boolean') throw new HttpError(400, 'Invalid checklist value.');
    const checked = typeof patch.done === 'boolean' ? patch.done : !previous;
    return { state: { done: { ...done, [itemId]: checked } }, summary: summary ?? `${checked ? 'Checked' : 'Unchecked'} ${item.label}` };
  }
  if (block.type === 'poll' && action === 'vote') {
    const votes = votesSchema.safeParse(current?.votes ?? block.state?.votes ?? {});
    const previous = votes.success ? votes.data : {};
    const existing = Object.hasOwn(previous, actor) ? previous[actor] : [];
    const optionId = patch.optionId;
    const vote = z.array(key).max(50).safeParse(patch.optionIds ?? (typeof optionId === 'string'
      ? existing.includes(optionId) ? existing.filter(id => id !== optionId)
        : block.multiple ? [...existing, optionId] : [optionId]
      : undefined));
    if (!vote.success || !validVote(block.options.map(option => option.id), vote.data, block.multiple)) {
      throw new HttpError(400, 'Invalid poll vote.');
    }
    return { state: { votes: { ...previous, [actor]: vote.data } }, summary: summary ?? `Updated vote in ${block.title}` };
  }
  if (block.type === 'approval_card' && action === 'decide') {
    const decision = decisionSchema.safeParse(patch.decision);
    const note = z.string().max(1000).optional().safeParse(patch.note);
    if (!decision.success || !note.success) throw new HttpError(400, 'Invalid decision.');
    if (current?.decision || block.state?.decision) throw new HttpError(409, 'This approval has already been decided.');
    const label = decision.data === 'approved' ? 'Approved' : 'Rejected';
    return { state: { decision: decision.data, decidedBy: actor, decidedAt: time, ...(note.data ? { note: note.data } : {}) },
      summary: summary ?? `${label} ${block.title}`, triggersMention: block.triggersMention };
  }
  if (block.type === 'form_card' && action === 'submit_form') {
    const values = patchObject(patch.values);
    if (!values || Object.keys(values).some(name => !block.fields.some(field => field.name === name)) ||
        block.fields.some(field => !fieldValue(field, Object.hasOwn(values, field.name) ? values[field.name] : undefined))) {
      throw new HttpError(400, 'Invalid form values.');
    }
    return { state: { values, submittedBy: actor, submittedAt: time }, summary: summary ?? `Submitted ${block.title}`,
      triggersMention: block.triggersMention };
  }
  if (block.type === 'html_widget' && action === 'patch_state') {
    return { state: mergePatch(current ?? block.state ?? {}, patch), summary: summary ?? `Updated ${block.title}` };
  }
  throw new HttpError(400, 'This action is unavailable for the widget.');
}
