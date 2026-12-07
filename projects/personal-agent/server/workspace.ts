import { randomUUID } from 'node:crypto';
import type { Agent, AgentCreation, AgentUpdate, Channel, Run, Scope } from '../shared/domain.js';
import { allowedChannels, requireHuman } from './access.js';
import type { HarnessAdapter } from './boat.js';
import { HttpError } from './http-error.js';
import { attributeLegacyMessages, requireChannel } from './board.js';
import { agentHandleLock, isSeedAgent, now, ownerMembership, scopeOf, timestampKey, visibleAgent, type Store, type StoreReader, type StoreWriter, type StoredAgent } from './store.js';

type ChannelFields = Pick<Channel, 'name' | 'description'>;

async function requireUniqueAgentName(reader: StoreReader, scope: Scope, name: string, exceptId?: string) {
  const agents = await reader.find('targets', { workspaceId: scope.workspaceId });
  if (agents.some(agent => agent.id !== exceptId && agent.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, 'An agent with that name already exists.');
  }
}

function publicAgent({ seedOverrides: _seedOverrides, ...agent }: StoredAgent): Agent {
  return agent;
}

const seedOrder = ['fake-local', 'main-personal-agent', 'main-dev'];

export async function ensurePersonalChannel(writer: StoreWriter, scope: Scope) {
  requireHuman(scope);
  const owner = scopeOf(scope);
  await writer.lockKey(['personal-channel', owner.workspaceId, owner.ownerId]);
  const existing = await writer.one('channels', { ...owner, personalOnly: true });
  if (existing) return existing;
  const timestamp = now();
  const channel: Channel = {
    ...owner, id: randomUUID(), slug: 'personal', name: 'Personal', description: '',
    personalOnly: true, createdAt: timestamp, updatedAt: timestamp,
  };
  await writer.save('channels', channel);
  await writer.save('channelMembers', ownerMembership(channel));
  writer.emit({ ...owner, type: 'channel.updated', entityId: channel.id, channelId: channel.id });
  return channel;
}

export class Workspace {
  private readonly creating = new Set<string>();

  constructor(
    private readonly store: Store,
    readonly mode: Run['adapter'] = 'fake',
    private readonly boat?: HarnessAdapter,
  ) {}

  channels(scope: Scope) {
    return this.store.query(async reader => reader.find('channels', { workspaceId: scope.workspaceId, id: await allowedChannels(reader, scope) }));
  }

  ensurePersonalChannel(scope: Scope) {
    return this.store.atomic(writer => ensurePersonalChannel(writer, scope));
  }

  createChannel(scope: Scope, slug: string, fields: ChannelFields) {
    requireHuman(scope);
    return this.store.atomic(async writer => {
      if (await writer.one('channels', { ...scopeOf(scope), slug, personalOnly: false })) {
        throw new HttpError(409, 'Channel slug already exists.');
      }
      const timestamp = now();
      const channel: Channel = {
        ...scopeOf(scope), ...fields, id: randomUUID(), slug, personalOnly: false, createdAt: timestamp, updatedAt: timestamp,
      };
      await writer.save('channels', channel);
      await writer.save('channelMembers', ownerMembership(channel));
      writer.emit({ ...scopeOf(scope), type: 'channel.updated', entityId: channel.id, channelId: channel.id });
      return channel;
    });
  }

  messages(scope: Scope, id: string) {
    return this.store.query(async reader => {
      await requireChannel(reader, scope, id);
      const messages = await attributeLegacyMessages(reader, await reader.find('messages', { channelId: id }));
      return messages.sort((a, b) => timestampKey(a.createdAt).localeCompare(timestampKey(b.createdAt)) ||
        Number(a.authorType === 'agent') - Number(b.authorType === 'agent'));
    });
  }

  agents(scope: Scope) {
    return this.store.query(async reader => (await reader.find('targets', { workspaceId: scope.workspaceId }))
      .filter(agent => visibleAgent(agent, scope, this.mode)).map(agent => agent.ownerUserId === scope.ownerId && (!scope.actorType || scope.actorType === 'human')
        ? publicAgent(agent)
        : publicAgent({ ...agent, sandboxId: undefined, credentialProfile: undefined, config: {} })).sort((a, b) => {
        const rank = (id: string) => isSeedAgent(id) ? seedOrder.indexOf(id) : seedOrder.length;
        return rank(a.id) - rank(b.id);
      }));
  }

  async createAgent(scope: Scope, fields: AgentCreation) {
    const actor = requireHuman(scope);
    if (fields.actorKind !== 'external_agent' && actor.role !== 'owner') {
      throw new HttpError(403, 'Only the workspace owner can provision a Boat agent.');
    }
    const key = JSON.stringify([scope.workspaceId, fields.name.toLowerCase()]);
    if (this.creating.has(key)) throw new HttpError(409, 'An agent with that name is being created.');
    this.creating.add(key);
    try {
      return await this.provisionAgent(scope, fields);
    } finally {
      this.creating.delete(key);
    }
  }

  private async provisionAgent(scope: Scope, fields: AgentCreation) {
    await this.store.query(reader => requireUniqueAgentName(reader, scope, fields.name));
    let sandboxId: string | undefined;
    const external = fields.actorKind === 'external_agent';
    if (!external && this.mode === 'boat') {
      if (fields.sandboxMode === 'existing') {
        sandboxId = fields.sandboxId;
        if (!sandboxId) throw new HttpError(400, 'sandboxId is required to attach an existing Boat sandbox.');
      } else {
        if (!this.boat?.createSandbox) throw new HttpError(503, 'Boat sandbox provisioning is unavailable.');
        try {
          ({ sandboxId } = await this.boat.createSandbox({
            name: fields.name, type: fields.machineType ?? 'default', ttlSeconds: 3600,
          }));
        } catch (error) {
          throw new HttpError(502, error instanceof Error ? error.message : 'Boat sandbox provisioning failed.');
        }
      }
    }
    return this.store.atomic(async writer => {
      await writer.lockKey(agentHandleLock(scope.workspaceId));
      await requireUniqueAgentName(writer, scope, fields.name);
      const timestamp = now();
      const id = randomUUID();
      const agent: Agent = {
        id, actorKind: external ? 'external_agent' : 'internal_agent', ownerUserId: scope.ownerId, invokePolicy: 'owner_only', workspaceId: scope.workspaceId, name: fields.name, description: fields.description ?? '',
        harness: external ? 'mcp' : fields.harness ?? 'codex', adapter: external ? 'external' : this.mode, enabled: true, maxDepth: 2,
        config: !external && fields.model ? { model: fields.model } : {}, createdAt: timestamp, updatedAt: timestamp,
        ...(sandboxId ? { sandboxId } : {}),
      };
      const saved = await writer.save('targets', agent);
      writer.emit({ ...scopeOf(scope), type: 'agent.updated', entityId: agent.id });
      return saved;
    });
  }

  updateAgent(scope: Scope, id: string, patch: AgentUpdate) {
    const actor = requireHuman(scope);
    if (actor.role !== 'owner' && (patch.sandboxId || patch.harness)) {
      throw new HttpError(403, 'Only the workspace owner can change a Boat connection.');
    }
    return this.store.atomic(async writer => {
      await writer.lockKey(agentHandleLock(scope.workspaceId));
      const agent = await writer.one('targets', { id, workspaceId: scope.workspaceId }, { lock: 'noKeyUpdate' });
      if (!agent || agent.ownerUserId !== scope.ownerId || !visibleAgent(agent, scope, this.mode)) throw new HttpError(404, 'Agent not found.');
      const { config, ...fields } = patch;
      if (agent.adapter === 'external' && (fields.harness || fields.sandboxId || Object.keys(config ?? {}).length)) {
        throw new HttpError(400, 'External agents use MCP and do not have a Boat configuration.');
      }
      if (fields.name !== undefined) await requireUniqueAgentName(writer, scope, fields.name, id);
      Object.assign(agent, fields, { updatedAt: now() });
      for (const [key, value] of Object.entries(config ?? {})) {
        if (value === null) delete agent.config[key];
        else agent.config[key] = value;
      }
      if (isSeedAgent(id)) {
        if (fields.name !== undefined) (agent.seedOverrides ??= {}).name = true;
        if (fields.description !== undefined) (agent.seedOverrides ??= {}).description = true;
        if (fields.harness !== undefined) (agent.seedOverrides ??= {}).harness = true;
        if (fields.enabled !== undefined) (agent.seedOverrides ??= {}).enabled = fields.enabled;
      }
      const saved = await writer.save('targets', agent);
      writer.emit({ ...scopeOf(scope), type: 'agent.updated', entityId: id });
      return publicAgent(saved);
    });
  }
}
