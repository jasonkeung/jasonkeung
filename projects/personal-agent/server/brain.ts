import { brainSlugSchema, type Audience, type BrainDoc, type BrainSlug, type Scope, type brainUpdateSchema } from '../shared/domain.js';
import type { z } from 'zod';
import { requireWorkspaceOwner } from './access.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, type Store, type StoreReader, type StoreWriter } from './store.js';

export class BrainConflict extends HttpError {
  constructor(readonly current: BrainDoc) {
    super(409, 'This document changed since you opened it.');
  }
}

export class BrainService {
  constructor(private readonly store: Store) {}

  list(scope: Scope) {
    requireWorkspaceOwner(scope);
    return this.store.atomic(writer => BrainService.listForWriter(writer, scope, 'owner_only'));
  }

  get(scope: Scope, slug: BrainSlug) {
    requireWorkspaceOwner(scope);
    return this.store.atomic(writer => BrainService.getForWriter(writer, scope, 'owner_only', slug));
  }

  update(scope: Scope, slug: BrainSlug, input: z.infer<typeof brainUpdateSchema>) {
    requireWorkspaceOwner(scope);
    return this.store.atomic(writer => BrainService.updateForWriter(writer, scope, 'owner_only', slug, input));
  }

  static async listForWriter(writer: StoreWriter, scope: Scope, audience: Audience) {
    const owner = scopeOf(scope);
    await writer.lockKey(['brain', owner.workspaceId, owner.ownerId]);
    const existing = await this.docsForPrompt(writer, owner, audience);
    if (audience === 'shared_safe') return existing;
    const docs: BrainDoc[] = [];
    for (const slug of brainSlugSchema.options) {
      docs.push(existing.find(doc => doc.slug === slug) ?? {
        ...owner, slug, content: '', version: 1, audience: 'owner_only', updatedBy: owner.ownerId, updatedAt: now(),
      });
    }
    return docs;
  }

  static async getForWriter(writer: StoreWriter, scope: Scope, audience: Audience, slug: BrainSlug) {
    const doc = (await this.listForWriter(writer, scope, audience)).find(item => item.slug === slug);
    if (!doc) throw new HttpError(404, 'Memory document not found.');
    return doc;
  }

  static async updateForWriter(writer: StoreWriter, scope: Scope, access: Audience, slug: BrainSlug,
    { expectedVersion, content, audience }: z.infer<typeof brainUpdateSchema>) {
    if (access === 'shared_safe' && audience !== 'shared_safe') throw new HttpError(403, 'This turn can only update shared memory.');
    const current = await this.getForWriter(writer, scope, access, slug);
    if (current.version !== expectedVersion) throw new BrainConflict(current);
    return writer.save('brainDocs', {
      ...current, content, audience, version: current.version + 1, updatedAt: now(), updatedBy: scope.ownerId,
    });
  }

  static docsForPrompt(reader: StoreReader, scope: Scope, audience: Audience) {
    return reader.find('brainDocs', { ...scopeOf(scope), ...(audience === 'shared_safe' ? { audience } : {}) });
  }
}
