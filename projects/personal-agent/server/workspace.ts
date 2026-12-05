import { randomUUID } from 'node:crypto';
import type { Agent, AgentCreation, AgentUpdate, Channel, Scope } from '../shared/domain.js';
import type { HarnessAdapter } from './boat.js';
import { HttpError } from './runs.js';
import { isSeedAgent, now, owns, visibleAgent, type State, type Store, type StoredAgent } from './store.js';

type ChannelFields = Pick<Channel, 'name' | 'description'>;

function requireChannel(state: Readonly<State>, scope: Scope, id: string) {
  const channel = state.channels.find(item => item.id === id && owns(scope, item));
  if (!channel) throw new HttpError(404, 'Channel not found.');
  return channel;
}

function requireUniqueAgentName(state: Readonly<State>, scope: Scope, name: string, exceptId?: string) {
  if (state.targets.some(agent => agent.workspaceId === scope.workspaceId && agent.id !== exceptId &&
      agent.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, 'An agent with that name already exists.');
  }
}

function publicAgent({ seedOverrides: _seedOverrides, ...agent }: StoredAgent): Agent {
  return agent;
}

export class Workspace {
  constructor(
    private readonly store: Store,
    readonly mode: Agent['adapter'] = 'fake',
    private readonly boat?: HarnessAdapter,
  ) {}

  channels(scope: Scope) {
    return this.store.read(state => state.channels.filter(channel => owns(scope, channel)));
  }

  createChannel(scope: Scope, slug: string, fields: ChannelFields) {
    return this.store.transact(state => {
      if (state.channels.some(channel => owns(scope, channel) && channel.slug === slug)) {
        throw new HttpError(409, 'Channel slug already exists.');
      }
      const timestamp = now();
      const channel: Channel = {
        ...scope, ...fields, id: randomUUID(), slug, createdAt: timestamp, updatedAt: timestamp,
      };
      state.channels.push(channel);
      return channel;
    });
  }

  messages(scope: Scope, id: string) {
    return this.store.read(state => {
      requireChannel(state, scope, id);
      return state.messages.filter(message => message.channelId === id);
    });
  }

  agents(scope: Scope) {
    return this.store.read(state => state.targets.filter(agent => visibleAgent(agent, scope, this.mode)).map(publicAgent));
  }

  createAgent(scope: Scope, fields: AgentCreation) {
    return this.store.transact(async state => {
      requireUniqueAgentName(state, scope, fields.name);
      let sandboxId: string | undefined;
      if (this.mode === 'boat') {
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
      const timestamp = now();
      const agent: Agent = {
        id: randomUUID(), workspaceId: scope.workspaceId, name: fields.name, description: fields.description ?? '',
        harness: fields.harness ?? 'codex', adapter: this.mode, enabled: true, maxDepth: 2,
        config: fields.model ? { model: fields.model } : {}, createdAt: timestamp, updatedAt: timestamp,
        ...(sandboxId ? { sandboxId } : {}),
      };
      state.targets.push(agent);
      return agent;
    });
  }

  updateAgent(scope: Scope, id: string, patch: AgentUpdate) {
    return this.store.transact(state => {
      const agent = state.targets.find(item => item.id === id && visibleAgent(item, scope, this.mode));
      if (!agent) throw new HttpError(404, 'Agent not found.');
      const { config, ...fields } = patch;
      if (fields.name !== undefined) requireUniqueAgentName(state, scope, fields.name, id);
      Object.assign(agent, fields, { updatedAt: now() });
      for (const [key, value] of Object.entries(config ?? {})) {
        if (value === null) delete agent.config[key];
        else agent.config[key] = value;
      }
      if (isSeedAgent(id)) {
        if (fields.name !== undefined) (agent.seedOverrides ??= {}).name = true;
        if (fields.description !== undefined) (agent.seedOverrides ??= {}).description = true;
        if (fields.enabled !== undefined) (agent.seedOverrides ??= {}).enabled = fields.enabled;
      }
      return publicAgent(agent);
    });
  }
}
