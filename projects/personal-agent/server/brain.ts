import { brainSlugSchema, type Audience, type BrainDoc, type BrainSlug, type Scope, type brainUpdateSchema } from '../shared/domain.js';
import type { z } from 'zod';
import { requireWorkspaceOwner } from './access.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, type Store, type StoreReader } from './store.js';

export class BrainConflict extends HttpError {
  constructor(readonly current: BrainDoc) {
    super(409, 'This document changed since you opened it.');
  }
}

export class BrainService {
  constructor(private readonly store: Store) {}

  list(scope: Scope) {
    requireWorkspaceOwner(scope);
    return this.store.atomic(async writer => {
      const owner = scopeOf(scope);
      await writer.lockKey(['brain', owner.workspaceId, owner.ownerId]);
      const existing = await writer.find('brainDocs', owner);
      const docs: BrainDoc[] = [];
      for (const slug of brainSlugSchema.options) {
        docs.push(existing.find(doc => doc.slug === slug) ?? await writer.save('brainDocs', {
          ...owner, slug, content: '', version: 1, audience: 'owner_only', updatedBy: owner.ownerId, updatedAt: now(),
        }));
      }
      return docs;
    });
  }

  async get(scope: Scope, slug: BrainSlug) {
    const doc = (await this.list(scope)).find(item => item.slug === slug);
    if (!doc) throw new HttpError(404, 'Brain document not found.');
    return doc;
  }

  async update(scope: Scope, slug: BrainSlug, { expectedVersion, content, audience }: z.infer<typeof brainUpdateSchema>) {
    const actor = requireWorkspaceOwner(scope);
    await this.list(scope);
    return this.store.atomic(async writer => {
      const owner = scopeOf(scope);
      await writer.lockKey(['brain', owner.workspaceId, owner.ownerId]);
      const current = await writer.one('brainDocs', { ...owner, slug });
      if (!current) throw new HttpError(404, 'Brain document not found.');
      if (current.version !== expectedVersion) throw new BrainConflict(current);
      const doc = await writer.save('brainDocs', {
        ...current, content, audience, version: current.version + 1, updatedAt: now(), updatedBy: actor.actorId,
      });
      writer.emit({ ...owner, type: 'brain.updated', entityId: slug });
      return doc;
    });
  }

  static docsForPrompt(reader: StoreReader, scope: Scope, audience: Audience) {
    return reader.find('brainDocs', { ...scopeOf(scope), ...(audience === 'shared_safe' ? { audience } : {}) });
  }
}
