import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AuthPrincipal, Scope } from '../shared/domain.js';
import { HttpError } from './http-error.js';
import { verifySupabase, type SupabaseAuthConfig } from './supabase-auth.js';
import { localPrincipal, now, type Store } from './store.js';

export interface AuthProvider {
  authenticate(request: IncomingMessage): Promise<Scope | null>;
}

export const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex');
export const secret = (prefix: string) => prefix + randomBytes(32).toString('base64url');

export function bearerAuth(token?: string, store?: Store, supabase?: SupabaseAuthConfig): AuthProvider {
  const configured = token?.trim();
  const expected = configured ? Buffer.from(tokenHash(configured), 'hex') : undefined;
  const verify = supabase && verifySupabase(supabase);
  return {
    async authenticate(request) {
      const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '');
      if (!match) return !expected && !supabase && !request.headers.authorization ? localPrincipal : null;
      const hash = tokenHash(match[1]);
      if (expected && timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return localPrincipal;
      if (supabase && verify && !match[1].startsWith('pa_usr_') && !match[1].startsWith('pa_agt_')) {
        const sub = await verify(match[1], hash);
        if (!sub) return null;
        if (sub.toLowerCase() !== supabase.ownerId.toLowerCase()) {
          throw new HttpError(403, 'This Google account does not have access to this workspace.');
        }
        return localPrincipal;
      }
      if (!store) return null;
      if (match[1].startsWith('pa_usr_')) {
        const user = await store.query(reader => reader.one('workspaceUsers', { tokenHash: hash, revokedAt: null }));
        return user ? {
          workspaceId: user.workspaceId, ownerId: user.id, actorType: 'human',
          actorId: user.id, actorName: user.name, role: user.role,
        } satisfies AuthPrincipal : null;
      }
      if (!match[1].startsWith('pa_agt_')) return null;
      const result = await store.query(async reader => {
        const record = await reader.one('agentTokens', { tokenHash: hash, revokedAt: null });
        if (!record) return;
        const agent = await reader.one('targets', {
          id: record.targetId, workspaceId: record.workspaceId, ownerUserId: record.ownerUserId, enabled: true,
        });
        const owner = await reader.one('workspaceUsers', {
          id: record.ownerUserId, workspaceId: record.workspaceId, revokedAt: null,
        });
        if (agent && owner) return { agent, owner, record };
      });
      if (!result) return null;
      const { record, agent, owner } = result;
      if (!record.lastUsedAt || Date.now() - Date.parse(record.lastUsedAt) >= 60_000) void store.atomic(async writer => {
        const current = await writer.one('agentTokens', { id: record.id, revokedAt: null }, { lock: true });
        if (current && (!current.lastUsedAt || Date.now() - Date.parse(current.lastUsedAt) >= 60_000)) {
          await writer.save('agentTokens', { ...current, lastUsedAt: now() });
        }
      }).catch(() => undefined);
      return {
        workspaceId: record.workspaceId, ownerId: owner.id, actorType: agent.actorKind ?? 'internal_agent',
        actorId: agent.id, actorName: `${agent.name} (via ${owner.name})`, role: owner.role,
        allowedChannelIds: record.allowedChannelIds, viaAgentToken: true,
      } satisfies AuthPrincipal;
    },
  };
}
