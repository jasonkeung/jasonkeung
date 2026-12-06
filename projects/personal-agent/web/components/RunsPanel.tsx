import { useEffect, useState } from 'react';
import { DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';
import { X } from 'lucide-react';
import type { Run, RunEvent } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { RunStatusBadge } from './RunStatusBadge.js';

const eventTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });

export default function RunsPanel({ id, client, revision }: { id: string; client: Client; revision: number }) {
  const [result, setResult] = useState<{ run: Run; events: RunEvent[] }>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([
      client.request<Run>(`/runs/${id}`, 'GET', undefined, signal),
      client.request<RunEvent[]>(`/runs/${id}/events`, 'GET', undefined, signal),
    ]).then(([run, events]) => {
      if (!signal.aborted) {
        setResult({ run, events });
        setError('');
      }
    }, failure => {
      if (!signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, id, revision]);

  return <DialogContent className="transcript-drawer" showCloseButton={false} initialFocus="content">
    <header className="runs-heading">
      <DialogTitle>Run transcript</DialogTitle>
      <DialogClose className="transcript-close" aria-label="Close transcript" variant="ghost" size="icon"><X aria-hidden="true" /></DialogClose>
    </header>
    <div className="inspector">
      {error && <p role="alert">{error}</p>}
      {!result && !error && <p className="muted" role="status">Loading transcript…</p>}
      {result && <>
        <div><RunStatusBadge run={result.run} /></div>
        <p className="inspector-prompt">{result.run.input}</p>
        <ol className="event-list">
          {result.events.map(event => {
            const detail = event.payload.message ?? event.payload.error;
            return <li key={event.id}>
              <div><strong>{event.kind}</strong> <time dateTime={event.createdAt}>{eventTime.format(new Date(event.createdAt))}</time></div>
              {typeof detail === 'string' && detail && <span>{detail}</span>}
            </li>;
          })}
        </ol>
        {result.run.output && <><h3>Output</h3><div className="transcript-output">{result.run.output}</div></>}
      </>}
    </div>
  </DialogContent>;
}
