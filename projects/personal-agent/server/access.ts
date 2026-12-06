import type { AuthPrincipal, Scope } from '../shared/domain.js';
import { HttpError } from './http-error.js';
import { localOwner, localPrincipal, type RowLock, type StoreReader } from './store.js';

export function principal(scope: Scope): AuthPrincipal {
  if (scope.actorType) return scope;
  const owner = scope.ownerId === localOwner.ownerId && scope.workspaceId === localOwner.workspaceId;
  return { ...scope, actorType: 'human', actorId: scope.ownerId, actorName: owner ? localPrincipal.actorName : scope.ownerId, role: owner ? 'owner' : 'member' };
}

export function requireHuman(scope: Scope) {
  const actor = principal(scope);
  if (actor.actorType !== 'human') throw new HttpError(403, 'A human workspace token is required.');
  return actor;
}

export async function allowedChannels(reader: StoreReader, scope: Scope) {
  const { allowedChannelIds } = principal(scope);
  const memberships = await reader.find('channelMembers', { userId: scope.ownerId });
  return memberships.map(item => item.channelId).filter(id => !allowedChannelIds || allowedChannelIds.includes(id));
}

export async function channelMembership(reader: StoreReader, scope: Scope, channelId: string, lock: RowLock = false) {
  const { allowedChannelIds } = principal(scope);
  if (allowedChannelIds && !allowedChannelIds.includes(channelId)) return;
  return reader.one('channelMembers', { channelId, userId: scope.ownerId }, { lock });
}
