import { useEffect, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@jasonkeung/design-system/select';
import { assetPath, mediaRequest, visiblePersonPath } from './api';
import { formatTimestamp } from './format';

export default function ClipPeople({ token, assetId }) {
  const path = `${assetPath(assetId)}/people`;
  const [people, setPeople] = useState(null);
  const [directory, setDirectory] = useState(null);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setPeople(result); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load people in this clip.'); });
    return () => controller.abort();
  }, [token, path, revision]);

  async function loadDirectory() {
    if (directory) return;
    try {
      const { speakers } = await mediaRequest(token, '/speakers');
      setDirectory(speakers.map(({ id, name }) => ({ value: id, label: name })));
    } catch {
      setError('Could not load the people directory. Try again.');
    }
  }

  async function review(frame, speaker, state) {
    setBusy(true);
    setError('');
    try {
      await mediaRequest(token, visiblePersonPath(assetId, frame, speaker),
        state ? { method: 'PUT', body: { state } } : { method: 'DELETE' });
      setSelected(null);
      setRevision((value) => value + 1);
    } catch {
      setError('Could not update this appearance. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const visible = people?.visible ?? [];
  const heard = people?.heard ?? [];
  const suggestions = people?.suggestions ?? [];

  return (
    <section className="mt-5 space-y-3 border-t border-border pt-3" aria-label="People in this clip" aria-busy={busy}>
      <h2 className="text-base font-semibold">People in this clip</h2>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!people && !error && <p role="status" className="text-sm text-muted-foreground">Loading people…</p>}
      {people && (
        <>
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <h3 className="font-semibold">Visible in frame</h3>
              {visible.length === 0 && <p className="text-muted-foreground">No confirmed appearances.</p>}
              <ul>
                {visible.map((row) => (
                  <li key={`${row.frame_ms}:${row.speaker_id}`} className="flex flex-wrap items-center gap-2">
                    <span>{row.name}</span>
                    <time className="font-mono text-xs text-muted-foreground">{formatTimestamp(row.frame_ms)}</time>
                    <Button size="sm" variant="ghost" aria-label={`Remove appearance of ${row.name} at ${formatTimestamp(row.frame_ms)}`}
                      disabled={busy} onClick={() => review(row.frame_ms, row.speaker_id)}>Remove</Button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="font-semibold">Heard speaking</h3>
              {heard.length ? <ul>{heard.map((row) => <li key={row.speaker_id}>{row.name}</li>)}</ul>
                : <p className="text-muted-foreground">No named speakers.</p>}
            </div>
          </div>
          {suggestions.length > 0 && (
            <ul aria-label="Suggested appearances" className="space-y-2">
              {suggestions.map((row) => (
                <li key={`${row.frame_ms}:${row.speaker_id}`} className="flex flex-wrap items-center gap-2 text-sm">
                  <span>{row.name}</span>
                  <time className="font-mono text-xs text-muted-foreground">{formatTimestamp(row.frame_ms)}</time>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => review(row.frame_ms, row.speaker_id, 'confirmed')}>Confirm</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => review(row.frame_ms, row.speaker_id, 'rejected')}>Not them</Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Select items={directory ?? []} value={selected} onValueChange={setSelected}
              onOpenChange={(open) => { if (open) loadDirectory(); }} placeholder="Choose a person">
              <SelectTrigger aria-label="Choose a person to tag"><SelectValue /></SelectTrigger>
              <SelectContent>
                {directory?.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                {directory?.length === 0 && <p className="p-2 text-sm text-muted-foreground">Add a person in People first.</p>}
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" disabled={busy || !selected}
              onClick={() => review(0, selected, 'confirmed')}>Tag as visible at 0:00</Button>
          </div>
        </>
      )}
    </section>
  );
}
