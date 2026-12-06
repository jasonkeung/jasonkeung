import { randomUUID } from 'node:crypto';
import type { BoardEvent, Scope } from '../shared/domain.js';

export type BoardChange = Omit<BoardEvent, 'id'>;

export class BoardEventBus {
  private readonly instanceId = randomUUID();
  private sequence = 0;
  private history: BoardEvent[] = [];
  private listeners = new Set<(event: BoardEvent) => void>();

  private localListeners = new Set<(event: BoardEvent) => void>();

  onLocalChange(listener: (event: BoardEvent) => void) {
    this.localListeners.add(listener);
    return () => this.localListeners.delete(listener);
  }

  publish(change: BoardChange, local = true) {
    const event = { ...change, id: `${this.instanceId}:${++this.sequence}` };
    this.history.push(event);
    if (this.history.length > 256) this.history.shift();
    for (const listener of this.listeners) listener(event);
    if (local) for (const listener of this.localListeners) listener(event);
  }

  subscribe(scope: Scope, after: string | undefined, send: (event: BoardEvent) => void, workspace = false) {
    const inScope = (event: BoardEvent) => event.workspaceId === scope.workspaceId && (workspace || event.ownerId === scope.ownerId);
    if (after) {
      const cursor = this.history.findIndex(event => event.id === after && inScope(event));
      if (cursor >= 0) {
        for (const event of this.history.slice(cursor + 1)) {
          if (inScope(event)) send(event);
        }
      }
    }
    const listener = (event: BoardEvent) => {
      if (inScope(event)) send(event);
    };
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
