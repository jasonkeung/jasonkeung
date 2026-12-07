import { randomUUID } from 'node:crypto';
import type { AgentToken, Channel, ChannelAccess, InboxItem, InvokePolicy, Scope } from '../shared/domain.js';
import { allowedChannels, principal, requireHuman } from './access.js';
import { secret, tokenHash } from './auth.js';
import { requireChannel } from './board.js';
import { HttpError } from './http-error.js';
import { handleFor, now, scopeOf, visibleAgent, type Store, type StoreReader } from './store.js';
import type { Workspace } from './workspace.js';

export const ownerOnly = 'Only the agent owner can invoke this agent in this channel.';
export const inboxStatuses = ['pending', 'acked', 'all'] as const;

export async function canInvoke(reader: StoreReader, scope: Scope, channelId: string,
  agent: { id: string; invokePolicy?: InvokePolicy; ownerUserId?: string }) {
  const channel = await reader.one('channels', { id: channelId, workspaceId: scope.workspaceId });
  if (channel?.personalOnly) return agent.ownerUserId === channel.ownerId && scope.ownerId === channel.ownerId;
  const override = await reader.one('channelAgents', { channelId, targetId: agent.id });
  return (override?.invokePolicy ?? agent.invokePolicy) === 'channel_members' || agent.ownerUserId === scope.ownerId;
}

async function managedChannel(reader: StoreReader, scope: Scope, channelId: string) {
  const actor = requireHuman(scope);
  const channel = await requireChannel(reader, scope, channelId, 'noKeyUpdate');
  if (actor.role !== 'owner' && channel.ownerId !== scope.ownerId) throw new HttpError(403, 'Only a channel or workspace owner can manage access.');
  return channel;
}

async function ownedAgent(reader: StoreReader, scope: Scope, id: string) {
  requireHuman(scope);
  const agent = await reader.one('targets', { id, workspaceId: scope.workspaceId, ownerUserId: scope.ownerId });
  if (!agent) throw new HttpError(404, 'Agent not found.');
  return agent;
}

function requireShareable(channel: Channel) {
  if (channel.personalOnly) throw new HttpError(403, 'Personal channels cannot be shared.');
}

export class Multiplayer {
  constructor(private readonly store: Store, private readonly mode: Workspace['mode']) {}

  requireShareableChannel(scope: Scope, channelId: string) {
    return this.store.query(async reader => requireShareable(await requireChannel(reader, scope, channelId)));
  }

  access(scope: Scope, channelId: string) {
    return this.store.query(async reader => {
      const channel = await requireChannel(reader, scope, channelId);
      const actor = principal(scope);
      const canManage = !channel.personalOnly && actor.actorType === 'human' && (actor.role === 'owner' || channel.ownerId === scope.ownerId);
      const memberships = await reader.find('channelMembers', { channelId });
      const overrides = await reader.find('channelAgents', { channelId });
      const targets = await reader.find('targets', { workspaceId: scope.workspaceId, actorKind: 'internal_agent' });
      const invites = canManage ? await reader.find('channelInvites', { channelId, revokedAt: null }) : [];
      const users = await reader.find('workspaceUsers', { workspaceId: scope.workspaceId,
        id: memberships.map(item => item.userId), revokedAt: null });
      const names = new Map(users.map(user => [user.id, user]));
      const policies = new Map(overrides.map(policy => [policy.targetId, policy.invokePolicy]));
      return {
        canManage,
        members: memberships.flatMap(member => {
          const user = names.get(member.userId);
          return user ? [{ ...member, name: user.name, handle: user.handle }] : [];
        }),
        invites: invites.filter(invite => invite.uses < invite.maxUses && (!invite.expiresAt || Date.parse(invite.expiresAt) > Date.now()))
          .map(({ codeHash: _codeHash, ...invite }) => invite),
        agentPolicies: targets.filter(agent => visibleAgent(agent, scope, this.mode)).map(agent => ({
          targetId: agent.id, name: agent.name, invokePolicy: policies.get(agent.id) ?? agent.invokePolicy ?? 'owner_only',
          canEdit: actor.actorType === 'human' && (actor.role === 'owner' || agent.ownerUserId === actor.ownerId),
        })),
      } satisfies ChannelAccess;
    });
  }

  removeMember(scope: Scope, channelId: string, userId: string) {
    return this.store.atomic(async writer => {
      const channel = await managedChannel(writer, scope, channelId);
      if (channel.ownerId === userId) throw new HttpError(409, 'The channel owner cannot be removed.');
      await writer.removeChannelMember(channelId, userId);
      writer.emit({ workspaceId: scope.workspaceId, ownerId: userId, type: 'channel.updated', entityId: 'access' });
      writer.emit({ ...scopeOf(scope), type: 'channel.updated', entityId: channelId, channelId });
      return { removed: true };
    });
  }

  createInvite(scope: Scope, channelId: string, maxUses: number, expiresInHours?: number) {
    return this.store.atomic(async writer => {
      const channel = await managedChannel(writer, scope, channelId);
      requireShareable(channel);
      const code = secret('pa_inv_');
      const invite = await writer.save('channelInvites', {
        id: randomUUID(), workspaceId: scope.workspaceId, channelId, codeHash: tokenHash(code), createdBy: scope.ownerId,
        role: 'member', maxUses, uses: 0, createdAt: now(),
        expiresAt: expiresInHours === undefined ? undefined : new Date(Date.now() + expiresInHours * 3_600_000).toISOString(),
      });
      const { codeHash: _codeHash, ...record } = invite;
      return { code, invite: record };
    });
  }

  revokeInvite(scope: Scope, channelId: string, id: string) {
    return this.store.atomic(async writer => {
      await managedChannel(writer, scope, channelId);
      const invite = await writer.one('channelInvites', { id, channelId }, { lock: true });
      if (!invite) throw new HttpError(404, 'Invite not found.');
      if (!invite.revokedAt) await writer.save('channelInvites', { ...invite, revokedAt: now() });
      return { revoked: true };
    });
  }

  acceptInvite(code: string, name?: string, existingScope?: Scope) {
    return this.store.atomic(async writer => {
      const invite = await writer.one('channelInvites', { codeHash: tokenHash(code), revokedAt: null }, { lock: true });
      if (!invite || invite.uses >= invite.maxUses || (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now())) {
        throw new HttpError(404, 'This invite is invalid, expired, or used up.');
      }
      const { workspaceId, channelId } = invite;
      if ((await writer.one('channels', { id: channelId, workspaceId }, { lock: 'keyShare' }))?.personalOnly) {
        throw new HttpError(403, 'Personal channels cannot be joined.');
      }
      if (existingScope) {
        const actor = requireHuman(existingScope);
        if (actor.workspaceId !== workspaceId) throw new HttpError(403, 'This invite belongs to a different workspace.');
        const existingUser = await writer.one('workspaceUsers', { workspaceId, id: actor.ownerId });
        const user = existingUser ?? { id: actor.ownerId, workspaceId, name: actor.actorName, handle: actor.ownerId, role: actor.role, createdAt: now() };
        const existingMember = await writer.one('channelMembers', { channelId, userId: actor.ownerId });
        if (!existingMember) {
          await writer.save('channelMembers', { channelId, userId: actor.ownerId, role: 'member', addedBy: invite.createdBy, createdAt: now() });
          await writer.save('channelInvites', { ...invite, uses: invite.uses + 1 });
          writer.emit({ workspaceId, ownerId: invite.createdBy, type: 'channel.updated', entityId: channelId, channelId });
        }
        return { user, channelId };
      }
      if (!name?.trim()) throw new HttpError(400, 'name is required.');
      await writer.lockKey(['workspace-user-handles', workspaceId]);
      const base = handleFor(name).slice(0, 60) || 'member';
      const handles = new Set((await writer.find('workspaceUsers', { workspaceId })).map(user => user.handle));
      let handle = base;
      for (let suffix = 2; handles.has(handle); suffix++) handle = `${base}-${suffix}`;
      const token = secret('pa_usr_');
      const user = { id: randomUUID(), workspaceId, name: name.trim(), handle, role: 'member', createdAt: now() } as const;
      await writer.save('workspaceUsers', { ...user, tokenHash: tokenHash(token) });
      await writer.save('channelMembers', { channelId, userId: user.id, role: 'member', addedBy: invite.createdBy, createdAt: now() });
      await writer.save('channelInvites', { ...invite, uses: invite.uses + 1 });
      writer.emit({ workspaceId, ownerId: invite.createdBy, type: 'channel.updated', entityId: channelId, channelId });
      return { token, user, channelId };
    });
  }

  setPolicy(scope: Scope, channelId: string, targetId: string, invokePolicy: InvokePolicy) {
    const actor = requireHuman(scope);
    return this.store.atomic(async writer => {
      await requireChannel(writer, scope, channelId, 'noKeyUpdate');
      const agent = await writer.one('targets', { workspaceId: scope.workspaceId, id: targetId, actorKind: 'internal_agent' });
      if (!agent) throw new HttpError(404, 'Internal agent not found.');
      if (actor.role !== 'owner' && agent.ownerUserId !== scope.ownerId) throw new HttpError(403, 'Only the agent or workspace owner can change invocation policy.');
      const policy = await writer.save('channelAgents', {
        channelId, targetId, invokePolicy, updatedBy: scope.ownerId, updatedAt: now(),
      });
      writer.emit({ ...scopeOf(scope), type: 'channel.updated', entityId: channelId, channelId });
      return policy;
    });
  }

  tokens(scope: Scope, id: string) {
    return this.store.query(async reader => {
      await ownedAgent(reader, scope, id);
      return (await reader.find('agentTokens', { targetId: id, ownerUserId: scope.ownerId, workspaceId: scope.workspaceId },
        { descending: true })).map(({ tokenHash: _tokenHash, ...record }) => record);
    });
  }

  mintToken(scope: Scope, targetId: string, label: string, allowedChannelIds?: string[]) {
    return this.store.atomic(async writer => {
      await ownedAgent(writer, scope, targetId);
      for (const channelId of allowedChannelIds ?? []) {
        const channel = await requireChannel(writer, scope, channelId, 'keyShare');
        if (channel.personalOnly) throw new HttpError(403, 'Agent tokens cannot access Personal channels.');
      }
      const token = secret('pa_agt_');
      const record: AgentToken = { id: randomUUID(), targetId, ownerUserId: scope.ownerId, workspaceId: scope.workspaceId,
        label, allowedChannelIds, createdAt: now() };
      await writer.save('agentTokens', { ...record, tokenHash: tokenHash(token) });
      return { token, record };
    });
  }

  revokeToken(scope: Scope, targetId: string, id: string) {
    return this.store.atomic(async writer => {
      await ownedAgent(writer, scope, targetId);
      const record = await writer.one('agentTokens', { id, targetId, ownerUserId: scope.ownerId, workspaceId: scope.workspaceId }, { lock: true });
      if (!record) throw new HttpError(404, 'Agent token not found.');
      if (!record.revokedAt) await writer.save('agentTokens', { ...record, revokedAt: now() });
      return { revoked: true };
    });
  }

  inbox(scope: Scope, agentId?: string, status: typeof inboxStatuses[number] = 'pending') {
    const actor = principal(scope);
    if (actor.actorType !== 'human' && agentId && agentId !== actor.actorId) throw new HttpError(404, 'Agent not found.');
    const targetId = actor.actorType === 'human' ? agentId : actor.actorId;
    return this.store.query(async reader => reader.find('inbox', {
      workspaceId: scope.workspaceId, ownerUserId: scope.ownerId, channelId: await allowedChannels(reader, scope),
      ...(targetId ? { targetId } : {}), ...(status === 'all' ? {} : { status }),
    }, { descending: true, limit: 100 }));
  }

  ackInbox(scope: Scope, id: string): Promise<InboxItem> {
    return this.store.atomic(async writer => {
      const actor = principal(scope);
      const item = await writer.one('inbox', {
        id, workspaceId: scope.workspaceId, ownerUserId: scope.ownerId,
        ...(actor.actorType === 'human' ? {} : { targetId: actor.actorId }),
      }, { lock: true });
      if (!item) throw new HttpError(404, 'Inbox item not found.');
      await requireChannel(writer, scope, item.channelId, 'keyShare');
      if (item.status === 'acked') return item;
      return writer.save('inbox', { ...item, status: 'acked', ackedAt: now() });
    });
  }
}
