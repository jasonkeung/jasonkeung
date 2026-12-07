import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { CommandReceipt, Run } from '../shared/domain.js';
import { channelMembership } from './access.js';
import { BrainConflict, BrainService } from './brain.js';
import { emitAgentEvent, matchesTopic } from './events.js';
import type { AgentCommand } from './harness.js';
import { HttpError } from './http-error.js';
import { now, scopeOf, type StoreWriter } from './store.js';
import {
  cancelSubscriptions, createSubscriptions, listSubscriptions, updateSubscription, type SubscriptionAuthority,
} from './subscriptions.js';

export async function executeAgentCommand(writer: StoreWriter, authority: SubscriptionAuthority, command: AgentCommand, run?: Run) {
  const { scope, grant, channelId } = authority;
  if (channelId && !await channelMembership(writer, scope, channelId, 'keyShare')) throw new HttpError(403, 'Channel access was revoked.');
  const denied = () => new HttpError(403, 'This operation is outside the authority for this turn.');
  switch (command.op) {
    case 'memory.list':
      if (grant.kind !== 'interactive') throw denied();
      return (await BrainService.listForWriter(writer, scope, grant.audience))
        .map(({ slug, version, audience }) => ({ slug, version, audience }));
    case 'memory.read':
      if (grant.kind !== 'interactive') throw denied();
      return BrainService.getForWriter(writer, scope, grant.audience, command.args.slug);
    case 'memory.update':
      if (grant.kind !== 'interactive') throw denied();
      return BrainService.updateForWriter(writer, scope, grant.audience, command.args.slug, command.args);
    case 'subscriptions.list': return listSubscriptions(writer, authority, command.args);
    case 'subscriptions.create': return createSubscriptions(writer, authority, command.args);
    case 'subscriptions.update': return updateSubscription(writer, authority, command.args);
    case 'subscriptions.cancel': return cancelSubscriptions(writer, authority, command.args);
    case 'events.emit': {
      const topics = grant.kind === 'interactive'
        ? (await listSubscriptions(writer, authority, { status: 'active' })).map(sub => sub.topicPattern)
        : grant.emitTopics;
      if (!topics.some(pattern => matchesTopic(pattern, command.args.topic)) || (run?.chainDepth ?? 0) >= 3 ||
          (run?.purpose === 'wake_main' && !run.causationEventId)) throw denied();
      if (run && grant.kind === 'subscription') {
        const subscription = await writer.one('subscriptions', { id: grant.subscriptionId, status: 'active' });
        if (!subscription) throw denied();
      }
      const { id } = await emitAgentEvent(writer, {
        ...scopeOf(scope), ...command.args, runId: run?.id, sourceKey: run ? `command/${run.id}/${command.opId}` : `mcp/${randomUUID()}`,
        causationEventId: run?.causationEventId, chainDepth: run?.causationEventId ? (run.chainDepth ?? 0) + 1 : 0,
        provenance: { origin: 'main', audience: grant.audience },
      });
      return { id };
    }
  }
}

export async function commandReceipt(writer: StoreWriter, run: Run, command: AgentCommand, round: number): Promise<CommandReceipt> {
  const { opId } = command;
  const previous = await writer.one('runCommands', { runId: run.id, opId });
  if (previous) return isDeepStrictEqual(previous.request, command) ? previous.receipt
    : { v: 1, opId, ok: false, status: 409, error: 'op_id_reused' };
  let receipt: CommandReceipt;
  try {
    if (!run.runGrant) throw new HttpError(403, 'This turn cannot execute private commands.');
    const result = await executeAgentCommand(writer, {
      scope: scopeOf(run), grant: run.runGrant, channelId: run.channelId, threadId: run.threadId, runId: run.id,
    }, command, run);
    receipt = { v: 1, opId, ok: true, result };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    receipt = { v: 1, opId, ok: false, status: error.statusCode, error: error instanceof BrainConflict
      ? 'version_conflict: read the current document before retrying' : error.message };
  }
  await writer.save('runCommands', { runId: run.id, opId, round, request: command, receipt, createdAt: now() });
  return receipt;
}
