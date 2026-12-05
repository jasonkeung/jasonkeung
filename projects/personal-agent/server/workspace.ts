import { randomUUID } from 'node:crypto';
import type { Channel, Scope } from '../shared/domain.js';
import { HttpError } from './runs.js';
import { now, owns, type State, type Store } from './store.js';

type ChannelFields = Pick<Channel, 'name' | 'description'>;

function requireChannel(state: Readonly<State>, scope: Scope, id: string) {
  const channel = state.channels.find(item => item.id === id && owns(scope, item));
  if (!channel) throw new HttpError(404, 'Channel not found.');
  return channel;
}

export class Workspace {
  constructor(private readonly store: Store) {}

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

  targets(scope: Scope) {
    return this.store.read(state => state.targets.filter(target => target.workspaceId === scope.workspaceId));
  }
}
