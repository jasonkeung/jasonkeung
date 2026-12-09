import { useEffect, useId, useRef, useState } from 'react';
import { FolderPlus } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { collectionPages, collectionPath, mediaRequest } from './api';

export default function CollectionPicker({ token, assetId }) {
  const panel = useId();
  const trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const [collections, setCollections] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    collectionPages(token, '/collections', 'collections', {
      query: { asset_id: assetId }, signal: controller.signal,
    }).then(({ collections: rows }) => {
      if (!controller.signal.aborted) setCollections(rows);
    }, () => {
      if (!controller.signal.aborted) setError('Could not load collections.');
    });
    return () => controller.abort();
  }, [open, token, assetId, attempt]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  async function change(collection, name) {
    setBusy(collection?.id ?? 'new');
    setError('');
    setStatus('');
    try {
      if (collection) {
        const remove = collection.contains_asset;
        await mediaRequest(token, `${collectionPath(collection.id)}/items/${encodeURIComponent(assetId)}`, {
          method: remove ? 'DELETE' : 'PUT',
        });
        setCollections((rows) => rows.map((row) => row.id === collection.id
          ? { ...row, contains_asset: !remove } : row));
        setStatus(remove ? `Removed from ${collection.name}.` : `Added to ${collection.name}.`);
      } else {
        const created = await mediaRequest(token, '/collections', { method: 'POST', body: { name, asset_ids: [assetId] } });
        setCollections((rows) => [{ ...created, contains_asset: true }, ...rows]);
        setStatus(`Created ${created.name} and added this clip.`);
        return true;
      }
    } catch {
      setError('Could not update the collection. Try again.');
    } finally {
      setBusy('');
    }
    return false;
  }

  return (
    <section>
      <Button ref={trigger} variant="outline" disabled={Boolean(busy)} aria-expanded={open} aria-controls={open ? panel : undefined}
        onClick={() => {
          if (open) close();
          else {
            setCollections(null);
            setError('');
            setOpen(true);
          }
        }}><FolderPlus aria-hidden="true" /> Add to collection</Button>
      <p role="status" className={status ? 'mt-2 text-sm' : 'sr-only'}>{status}</p>
      {open && <div id={panel} className="mt-3 grid gap-3 rounded-xl border border-border bg-card p-4">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {collections === null && (error ? <Button variant="outline" className="justify-self-start" onClick={() => {
          setError('');
          setAttempt((value) => value + 1);
        }}>Try again</Button> : <p role="status">Loading collections…</p>)}
        {collections && <>
          {collections.length > 0 && <ul className="max-h-56 divide-y divide-border overflow-y-auto">
            {collections.map((collection) => <li key={collection.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 break-words">{collection.name}</span>
              <Button variant="outline" size="sm" disabled={Boolean(busy)}
                aria-label={`${collection.contains_asset ? 'Remove from' : 'Add to'} ${collection.name}`}
                onClick={() => change(collection)}>
                {busy === collection.id ? 'Updating…' : collection.contains_asset ? 'Remove' : 'Add'}
              </Button>
            </li>)}
          </ul>}
          <form className="flex flex-wrap items-end gap-2" onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const name = new FormData(form).get('name').trim();
            if (name && await change(null, name)) form.reset();
          }}>
            <label className="grid min-w-0 flex-1 gap-1.5 text-sm">New collection name
              <Input name="name" required maxLength={200} disabled={Boolean(busy)} />
            </label>
            <Button type="submit" disabled={Boolean(busy)}>{busy === 'new' ? 'Creating…' : 'Create and add'}</Button>
          </form>
        </>}
        <Button variant="ghost" className="justify-self-start" disabled={Boolean(busy)} onClick={close}>Done</Button>
      </div>}
    </section>
  );
}
