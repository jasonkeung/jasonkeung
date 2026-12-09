import { useEffect, useRef, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { mediaRequest, presignedUrl } from './api';

const portraitStatus = {
  pending: 'Processing…',
  ready: 'Ready',
  unusable: 'Needs a clearer face',
};

export default function PersonPortraits({ token, person, onChange }) {
  const path = `/speakers/${encodeURIComponent(person.id)}/portraits`;
  const input = useRef(null);
  const [portraits, setPortraits] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = portraits.some((portrait) => portrait.status === 'pending');

  useEffect(() => {
    if (!person.portrait_count) return;
    const controller = new AbortController();
    async function read() {
      try {
        const result = await mediaRequest(token, path, { signal: controller.signal });
        if (!controller.signal.aborted) setPortraits(result.portraits);
      } catch {
        if (!controller.signal.aborted) setError('Could not load reference portraits.');
      }
    }
    const timer = pending ? setInterval(read, 5000) : null;
    read();
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [token, path, person.portrait_count, pending]);

  async function upload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    if (file.size > 10 * 1024 ** 2) {
      setError('Choose an image up to 10 MiB.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const portrait = await mediaRequest(token, path, { method: 'POST', body });
      setPortraits((previous) => [...previous, portrait]);
      onChange();
    } catch (failure) {
      setError(failure.status === 413 ? 'Choose an image up to 10 MiB and 25 megapixels.' : 'Could not add the portrait. Try another image.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id) {
    setError('');
    setBusy(true);
    try {
      await mediaRequest(token, `${path}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setPortraits((previous) => previous.filter((item) => item.id !== id));
      onChange();
    } catch {
      setError('Could not remove the portrait. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2 border-t border-border pt-3" aria-label={`Reference portraits for ${person.name}`} aria-busy={busy}>
      <h3 className="text-sm font-semibold">Reference portraits</h3>
      {portraits.length > 0 && (
        <ul className="space-y-2">
          {portraits.map((portrait) => {
            const url = presignedUrl(portrait.url);
            return (
              <li key={portrait.id} className="flex flex-wrap items-center gap-3">
                {url && <img alt={`Reference portrait of ${person.name}`} src={url} referrerPolicy="no-referrer"
                  loading="lazy" decoding="async" className="size-12 rounded-md bg-muted object-cover" />}
                <div className="min-w-0 flex-1 text-sm">
                  <p aria-live="polite">{portraitStatus[portrait.status]}</p>
                  {portrait.error && <p className="text-xs text-muted-foreground">{portrait.error}</p>}
                </div>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => remove(portrait.id)}>Remove</Button>
              </li>
            );
          })}
        </ul>
      )}
      <Input ref={input} type="file" name="file" accept="image/*" hidden className="hidden"
        aria-label={`Add portrait for ${person.name}`} onChange={upload} disabled={busy} />
      <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>Add portrait</Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
