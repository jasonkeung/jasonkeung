import { useEffect, useState } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { PanelRightClose } from 'lucide-react';
import type { Run, RunEvent, Agent } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { Choice } from './Choice.js';
import { RunStatusBadge } from './RunStatusBadge.js';

const eventTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });

export function RunsPanel({ runs, lineage, agents, client, onClose, hidden }: {
  runs: Run[]; lineage: Run[]; agents: Agent[]; client: Client; onClose?: () => void; hidden: boolean;
}) {
  const [selection, select] = useState('');
  const [result, setResult] = useState<{ id: string; events: RunEvent[]; error?: string }>();
  const run = lineage.find(item => item.id === selection) ?? runs.at(-1);
  const id = run?.id;
  const activity = result && result.id === id ? result : undefined;
  const updatedAt = run?.updatedAt;
  useEffect(() => {
    if (hidden || !id) return;
    const controller = new AbortController();
    client.request<RunEvent[]>(`/runs/${id}/events`, 'GET', undefined, controller.signal).then(events => {
      if (!controller.signal.aborted) setResult({ id, events });
    }, error => {
      if (!controller.signal.aborted) setResult({ id, events: [], error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [client, hidden, id, updatedAt]);

  const parent = lineage.find(item => item.id === run?.parentRunId);
  const children = lineage.filter(item => run && item.parentRunId === run.id);
  const options = [...runs].reverse().map(item => ({ value: item.id, label: item.input.slice(0, 60) }));
  if (run && !options.some(option => option.value === run.id)) options.push({ value: run.id, label: run.input.slice(0, 60) });
  return (
    <aside id="channel-runs" className="runs-panel" aria-label="Channel runs" hidden={hidden}>
      {onClose && (
        <div className="runs-heading">
          <h2>Runs</h2>
          <Button type="button" size="icon" variant="ghost" aria-label="Hide runs" onClick={onClose}><PanelRightClose aria-hidden="true" /></Button>
        </div>
      )}
      {run ? (
        <div className="inspector">
          <Choice label="Inspect run" value={run.id} options={options} onChange={select} />
          <p className="inspector-prompt">{run.input}</p>
          <dl>
            <dt>Status</dt><dd><RunStatusBadge run={run} /></dd>
            <dt>Agent</dt><dd>{agents.find(agent => agent.id === run.targetId)?.name ?? <code>{run.targetId}</code>}</dd>
            <dt>Harness</dt><dd><Badge>{run.harness}</Badge></dd>
            <dt>Depth</dt><dd>{run.depth}</dd>
            <dt>Run ID</dt><dd><code>{run.id}</code></dd>
            {run.remoteRun?.conversationId && <><dt>Conversation ID</dt><dd><code>{run.remoteRun.conversationId}</code></dd></>}
          </dl>
          {run.parentRunId && (
            <div className="lineage"><h3>Parent run</h3>{parent
              ? <Button variant="ghost" onClick={() => select(parent.id)}>{parent.input.slice(0, 45)}</Button>
              : <code>{run.parentRunId}</code>}</div>
          )}
          {!!children.length && (
            <div className="lineage"><h3>Child runs</h3>{children.map(child => <Button variant="ghost" key={child.id} onClick={() => select(child.id)}>{child.input.slice(0, 45)}</Button>)}</div>
          )}
          <h3>Activity</h3>
          {!activity && <p className="muted" role="status">Loading activity…</p>}
          {activity?.error && <p role="alert">{activity.error}</p>}
          {activity && !activity.error && (
            activity.events.length ? (
              <ol className="event-list">
                {activity.events.map(event => {
                  const detail = event.payload.message ?? event.payload.error;
                  return (
                    <li key={event.id}>
                      <div><strong>{event.kind}</strong> <time dateTime={event.createdAt}>{eventTime.format(new Date(event.createdAt))}</time></div>
                      {typeof detail === 'string' && detail && <span>{detail}</span>}
                    </li>
                  );
                })}
              </ol>
            ) : <p className="muted">No activity yet.</p>
          )}
        </div>
      ) : <p className="inspector muted">Runs appear here after you send a prompt.</p>}
    </aside>
  );
}
