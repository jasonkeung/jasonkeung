import { useEffect, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { mediaRequest, presignedUrl, visiblePersonPath } from './api';
import { formatTimestamp } from './format';

export default function VisualPeopleInbox({ token, revision, onReview }) {
  const [page, setPage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, '/people/visual-inbox', { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setPage(result); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load frame suggestions.'); });
    return () => controller.abort();
  }, [token, revision]);

  async function review(item, state) {
    setBusy(true);
    setError('');
    try {
      await mediaRequest(token, visiblePersonPath(item.asset_id, item.frame_ms, item.speaker_id), {
        method: 'PUT', body: { state },
      });
      setPage(null);
      onReview();
    } catch {
      setError('Could not save your review. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function loadMore() {
    setBusy(true);
    setError('');
    try {
      const result = await mediaRequest(token, `/people/visual-inbox?offset=${page.next_offset}`);
      setPage({ ...result, suggestions: [...page.suggestions, ...result.suggestions] });
    } catch {
      setError('Could not load more suggestions. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-6 space-y-3" aria-labelledby="visual-people-heading" aria-busy={busy}>
      <h2 id="visual-people-heading" className="text-2xl font-semibold">Visible in frames</h2>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!page && !error && <p role="status" className="text-sm text-muted-foreground">Loading frame suggestions…</p>}
      {page?.suggestions?.length === 0 && <p className="text-sm text-muted-foreground">No frames to review.</p>}
      <ul className="space-y-3">
        {page?.suggestions?.map((item) => {
          const key = `${item.asset_id}:${item.frame_ms}:${item.speaker_id}`;
          const url = presignedUrl(item.frame_url);
          return (
            <li key={key}>
              <Card className="flex-row flex-wrap items-center gap-4 p-4">
                {url && <img src={url} alt={`Frame from ${item.filename}`} referrerPolicy="no-referrer"
                  loading="lazy" decoding="async" className="aspect-video w-36 rounded-md bg-muted object-cover" />}
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold wrap-anywhere">{item.name}</h3>
                  <p className="font-mono text-xs text-muted-foreground wrap-anywhere">
                    {formatTimestamp(item.frame_ms)} · {item.filename}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy} onClick={() => review(item, 'confirmed')}>Confirm</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => review(item, 'rejected')}>Not them</Button>
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      {page?.next_offset != null && <Button variant="outline" disabled={busy} onClick={loadMore}>Load more</Button>}
    </section>
  );
}
