import type { AuthPrincipal, Channel, Scope } from '../shared/domain.js';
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

export function requireWorkspaceOwner(scope: Scope) {
  const actor = requireHuman(scope);
  if (actor.role !== 'owner') throw new HttpError(403, 'Only the workspace owner can access the Markdown Brain.');
  return actor;
}

export async function canAccessPersonalChannel(reader: StoreReader, scope: Scope, channel: Channel) {
  if (!channel.personalOnly) return true;
  const actor = principal(scope);
  if (actor.ownerId !== channel.ownerId || actor.viaAgentToken) return false;
  if (actor.actorType === 'human') return true;
  return actor.actorType === 'internal_agent' && Boolean(await reader.one('targets', {
    id: actor.actorId, workspaceId: channel.workspaceId, ownerUserId: channel.ownerId,
    actorKind: 'internal_agent', enabled: true,
  }));
}

export async function allowedChannels(reader: StoreReader, scope: Scope) {
  const { allowedChannelIds } = principal(scope);
  const memberships = await reader.find('channelMembers', { userId: scope.ownerId });
  const channels = await reader.find('channels', {
    workspaceId: scope.workspaceId,
    id: memberships.map(item => item.channelId).filter(id => !allowedChannelIds || allowedChannelIds.includes(id)),
  });
  const permitted = await Promise.all(channels.map(channel => canAccessPersonalChannel(reader, scope, channel)));
  return channels.filter((_, index) => permitted[index]).map(channel => channel.id);
}

export async function channelMembership(reader: StoreReader, scope: Scope, channelId: string, lock: RowLock = false) {
  const { allowedChannelIds } = principal(scope);
  if (allowedChannelIds && !allowedChannelIds.includes(channelId)) return;
  const channel = await reader.one('channels', { id: channelId, workspaceId: scope.workspaceId });
  if (!channel || !await canAccessPersonalChannel(reader, scope, channel)) return;
  return reader.one('channelMembers', { channelId, userId: scope.ownerId }, { lock });
}
