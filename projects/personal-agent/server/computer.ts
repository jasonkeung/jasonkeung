import { z } from 'zod';
import type { Scope } from '../shared/domain.js';
import { previewPort, surfaceTitle } from '../shared/surfaces.js';
import { requireHuman } from './access.js';
import type { HarnessAdapter } from './boat.js';
import { requireChannel } from './board.js';
import { HttpError } from './http-error.js';
import { visibleAgent, type Store } from './store.js';
import type { SurfaceService } from './surfaces.js';
import type { Workspace } from './workspace.js';

export const hostPortInput = z.strictObject({
  port: previewPort, title: surfaceTitle.optional(), public: z.boolean().optional(), localhost: z.boolean().optional(),
  channelId: z.string().min(1).max(100).optional(),
});

export class ComputerService {
  constructor(private readonly store: Store, private readonly surfaces: SurfaceService,
    private readonly adapters: Record<Workspace['mode'], HarnessAdapter>, private readonly mode: Workspace['mode']) {}

  private async target(scope: Scope, id: string, channelId?: string) {
    const actor = requireHuman(scope);
    const agent = await this.store.query(async reader => {
      const current = await reader.one('targets', { workspaceId: scope.workspaceId, id });
      if (!current || !visibleAgent(current, scope, this.mode) || current.adapter === 'external' ||
          current.actorKind !== 'internal_agent') throw new HttpError(404, 'Internal agent not found.');
      if (actor.role !== 'owner' && current.ownerUserId !== actor.ownerId) {
        throw new HttpError(403, 'Only the workspace or agent owner can access this computer.');
      }
      if (channelId) await requireChannel(reader, scope, channelId);
      return current;
    });
    if (agent.adapter === 'external') throw new HttpError(404, 'Internal agent not found.');
    const sandboxId = agent.adapter === 'fake' ? `fake-${agent.id}` : agent.sandboxId;
    if (!sandboxId) throw new HttpError(409, 'This agent has no configured sandbox.');
    return { agent, sandboxId, adapter: this.adapters[agent.adapter] };
  }

  async inspect(scope: Scope, id: string) {
    const { adapter, sandboxId } = await this.target(scope, id);
    if (!adapter.inspectSandbox) throw new HttpError(503, 'Computer status is unavailable.');
    return this.request(async () => {
      const { state, desktopUrl } = await adapter.inspectSandbox?.(sandboxId) ?? { state: 'unknown' };
      return { sandboxId, state, desktopAvailable: Boolean(adapter.desktopSession || desktopUrl) };
    }, 'Could not inspect the agent computer.');
  }

  async desktop(scope: Scope, id: string, wakeOnly: boolean) {
    const { adapter, agent } = await this.target(scope, id);
    return this.request(async () => {
      const { sandboxId } = await adapter.ensureReady(agent);
      if (wakeOnly) return { sandboxId, state: (await adapter.inspectSandbox?.(sandboxId))?.state ?? 'ready',
        desktopAvailable: Boolean(adapter.desktopSession) };
      if (adapter.desktopSession) return adapter.desktopSession(sandboxId);
      const url = (await adapter.inspectSandbox?.(sandboxId))?.desktopUrl;
      if (!url) throw new HttpError(503, 'This sandbox does not expose a desktop URL.');
      return { sandboxId, url };
    }, 'Could not open the desktop. Boat may not expose a desktop for this sandbox.');
  }

  async host(scope: Scope, id: string, { channelId, port, ...options }: z.infer<typeof hostPortInput>) {
    const { adapter, sandboxId } = await this.target(scope, id, channelId);
    if (channelId && !options.public) throw new HttpError(400, 'Make the port public before pinning it to a channel.');
    if (!adapter.exposePort) throw new HttpError(503, 'Port hosting is unavailable.');
    const hosted = await this.request(async () => adapter.exposePort?.(sandboxId, port, options), 'Could not expose the port.');
    if (!hosted) throw new HttpError(503, 'Port hosting is unavailable.');
    const surface = channelId ? await this.surfaces.create(scope, channelId, {
      kind: 'microrepo', title: options.title ?? `Port ${port}`, state: { url: hosted.url, port },
    }) : undefined;
    return { ...hosted, surface };
  }

  private async request<T>(work: () => Promise<T>, message: string) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, message);
    }
  }
}
