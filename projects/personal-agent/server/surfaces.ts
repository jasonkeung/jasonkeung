import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Channel, ChannelSurface, Data, Scope } from '../shared/domain.js';
import {
  computerSurfaceState, htmlAppState, microrepoState, surfaceData, surfaceKinds, surfaceTitle,
  whiteboardItem, whiteboardPatch, whiteboardState, type SurfaceKind, type WhiteboardItem,
} from '../shared/surfaces.js';
import { principal } from './access.js';
import { requireChannel } from './board.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, type Store, type StoreWriter } from './store.js';
import { validWidgetData } from './widgets.js';

export const surfaceUpdate = z.strictObject({
  title: surfaceTitle.optional(), state: surfaceData.optional(), patch: surfaceData.optional(),
  expectedVersion: z.number().int().min(1).max(2147483647).optional(),
});
export const surfaceCreate = z.strictObject({
  kind: z.enum(surfaceKinds), title: surfaceTitle, state: surfaceData.optional(), patch: surfaceData.optional(),
});

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new HttpError(400, result.error.issues.map(issue =>
    [issue.path.join('.'), issue.message].filter(Boolean).join(': ')).join(' '));
  return result.data;
}

function applyState(kind: SurfaceKind, state: Data, patch: Data = {}): Data {
  switch (kind) {
    case 'whiteboard': {
      const current = parseInput(whiteboardState, state);
      const next = parseInput(whiteboardPatch, patch);
      const items = new Map((next.clear ? [] : current.items ?? []).map(item => [item.id, item]));
      for (const id of next.removeIds ?? []) items.delete(id);
      for (const item of next.items ?? []) items.set(item.id, item);
      const merged = parseInput(whiteboardState, { items: [...items.values()] });
      if (Buffer.byteLength(JSON.stringify(merged)) > 512 * 1024) throw new HttpError(400, 'The whiteboard exceeds 512 KiB.');
      return merged;
    }
    case 'html_app': {
      const current = parseInput(htmlAppState, state);
      const next = parseInput(htmlAppState, patch);
      const values = { ...current.state, ...next.state };
      if (!validWidgetData(values)) throw new HttpError(400, 'HTML app data must be valid JSON within 64 KiB.');
      return { ...current, ...next, state: values };
    }
    case 'microrepo':
      return parseInput(microrepoState, { ...state, ...patch });
    case 'boat_computer':
      return parseInput(computerSurfaceState, { ...state, ...patch });
  }
}

async function saveSurface(writer: StoreWriter, channel: Channel, surface: ChannelSurface) {
  await writer.save('surfaces', surface);
  emit(writer, channel, surface.id);
  return surface;
}

function emit(writer: StoreWriter, channel: Channel, id: string) {
  writer.emit({ ...scopeOf(channel), channelId: channel.id, type: 'surface.updated', entityId: id });
}

function createSurface(scope: Scope, channel: Channel, input: z.infer<typeof surfaceCreate>): ChannelSurface {
  const timestamp = now();
  const actor = principal(scope).actorId;
  return { id: randomUUID(), workspaceId: channel.workspaceId, channelId: channel.id, kind: input.kind, title: input.title,
    state: applyState(input.kind, input.state ?? {}, input.patch), version: 1, createdBy: actor, updatedBy: actor,
    createdAt: timestamp, updatedAt: timestamp };
}

async function requireSurface(writer: StoreWriter, channel: Channel, id: string) {
  const surface = await writer.one('surfaces', { workspaceId: channel.workspaceId, channelId: channel.id, id }, { lock: true });
  if (!surface) throw new HttpError(404, 'Surface not found.');
  return surface;
}

function updateSurface(scope: Scope, surface: ChannelSurface, input: z.infer<typeof surfaceUpdate>): ChannelSurface {
  if (input.expectedVersion !== undefined && input.expectedVersion !== surface.version) {
    throw new HttpError(409, 'The surface changed. Reload it and try again.');
  }
  return { ...surface, title: input.title ?? surface.title, state: applyState(surface.kind, input.state ?? surface.state, input.patch),
    version: surface.version + 1, updatedAt: now(), updatedBy: principal(scope).actorId };
}

export class SurfaceService {
  private static readonly maxPerChannel = 25;

  constructor(private readonly store: Store) {}

  list(scope: Scope, channelId: string) {
    return this.store.query(async reader => {
      await requireChannel(reader, scope, channelId);
      return (await reader.find('surfaces', { workspaceId: scope.workspaceId, channelId })).slice(0, SurfaceService.maxPerChannel);
    });
  }

  create(scope: Scope, channelId: string, input: z.infer<typeof surfaceCreate>) {
    return this.store.atomic(async writer => {
      const channel = await requireChannel(writer, scope, channelId, 'noKeyUpdate');
      const existing = await writer.find('surfaces', { workspaceId: scope.workspaceId, channelId });
      if (existing.length >= SurfaceService.maxPerChannel) {
        throw new HttpError(409, `A channel can hold at most ${SurfaceService.maxPerChannel} surfaces.`);
      }
      return saveSurface(writer, channel, createSurface(scope, channel, input));
    });
  }

  update(scope: Scope, channelId: string, id: string, input: z.infer<typeof surfaceUpdate>, kind?: SurfaceKind) {
    return this.store.atomic(async writer => {
      const channel = await requireChannel(writer, scope, channelId, 'keyShare');
      const surface = await requireSurface(writer, channel, id);
      if (kind && kind !== surface.kind) throw new HttpError(409, 'The surface kind cannot change.');
      return saveSurface(writer, channel, updateSurface(scope, surface, input));
    });
  }

  remove(scope: Scope, channelId: string, id: string) {
    return this.store.atomic(async writer => {
      const channel = await requireChannel(writer, scope, channelId, 'keyShare');
      await requireSurface(writer, channel, id);
      await writer.removeSurface(id);
      emit(writer, channel, id);
      return { id };
    });
  }

  async addNote(writer: StoreWriter, scope: Scope, channel: Channel, input: Pick<Extract<WhiteboardItem, { kind: 'note' }>, 'text' | 'title' | 'color'>) {
    await writer.lockKey(['voice-whiteboard', channel.id]);
    const current = await writer.one('surfaces', { workspaceId: channel.workspaceId, channelId: channel.id, kind: 'whiteboard' },
      { order: ['createdAt', 'id'], lock: true });
    const count = current ? parseInput(whiteboardState, current.state).items?.length ?? 0 : 0;
    const note = parseInput(whiteboardItem, { ...input, id: randomUUID(), kind: 'note', x: 16 + count % 4 * 116, y: 16 + Math.floor(count % 16 / 4) * 86 });
    const patch = { items: [note] };
    return saveSurface(writer, channel, current ? updateSurface(scope, current, { patch }) :
      createSurface(scope, channel, { kind: 'whiteboard', title: 'Whiteboard', patch }));
  }
}
