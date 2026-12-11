import { useEffect, useState } from 'react';
import { ArrowLeft, Images, MapPin } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Input } from '@jasonkeung/design-system/input';
import { Textarea } from '@jasonkeung/design-system/textarea';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger,
} from '@jasonkeung/design-system/alert-dialog';
import { assetPath, collectionPages, collectionPath, mediaRequest, presignedUrl } from './api';
import { displayDate } from './format';
import { assetLink, useMediaRoute } from './routes';
import MediaViewer from './MediaViewer';

const heading = 'font-(family-name:--font-display) text-3xl font-semibold uppercase';

function Cover({ value, assetId, token }) {
  const [replacement, setReplacement] = useState(undefined);
  const url = replacement === undefined ? presignedUrl(value) : replacement;

  async function renew() {
    setReplacement(null);
    if (replacement !== undefined || !assetId || !token) return;
    try {
      const { url: signed } = await mediaRequest(token, `${assetPath(assetId)}/url?kind=thumbnail`);
      setReplacement(presignedUrl(signed));
    } catch {}
  }

  return (
    <div className="grid aspect-video place-items-center overflow-hidden bg-muted text-muted-foreground">
      {url ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={renew} className="size-full object-cover" />
        : <Images aria-hidden="true" className="size-7" />}
    </div>
  );
}

function TripMetadata({ item }) {
  return (
    <>
      {item.start_date && <p className="font-mono text-xs text-muted-foreground">
        {displayDate(item.start_date, true)}
        {item.end_date !== item.start_date && ` – ${displayDate(item.end_date, true)}`}
      </p>}
      {item.locations.length > 0 && <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
        <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span className="break-words">{item.locations.join(' · ')}</span>
      </p>}
    </>
  );
}

function CollectionForm({ item, busy, onSubmit, onCancel }) {
  return (
    <form className="grid max-w-lg gap-3 rounded-xl border border-border bg-card p-4" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const name = fields.get('name').trim();
      if (name) onSubmit({ name, description: fields.get('description') });
    }}>
      <label className="grid gap-1.5 text-sm">Name
        <Input name="name" required maxLength={200} defaultValue={item?.name ?? ''} disabled={busy} />
      </label>
      <label className="grid gap-1.5 text-sm">Description (optional)
        <Textarea name="description" maxLength={2000} defaultValue={item?.description ?? ''} disabled={busy} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : item ? 'Save changes' : 'Create collection'}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function CollectionSection({ title, items, token, onOpen, onSave, pending }) {
  if (!items.length) return null;
  return (
    <section className="grid gap-3">
      <h3 className={heading}>{title}</h3>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <Card key={item.id ?? item.key} className="relative gap-0 overflow-hidden py-0">
            <Cover key={item.cover_thumbnail_url ?? item.cover_asset_id} value={item.cover_thumbnail_url} assetId={item.cover_asset_id} token={token} />
            <div className="grid gap-2 p-4">
              <h4 className="break-words text-lg font-semibold">
                {onOpen ? <Button variant="link" className="h-auto justify-start p-0 text-left text-lg whitespace-normal after:absolute after:inset-0" onClick={() => onOpen(item.id)}>{item.name}</Button> : item.name}
              </h4>
              {item.kind !== 'collection' && <TripMetadata item={item} />}
              {item.description && <p className="break-words text-sm text-muted-foreground">{item.description}</p>}
              <p className="text-sm text-muted-foreground">{item.item_count} {item.item_count === 1 ? 'clip' : 'clips'}</p>
              {onSave && <Button className="justify-self-start" disabled={Boolean(pending)} onClick={() => onSave(item)}>
                {pending === item.key ? 'Saving trip…' : 'Save trip'}
              </Button>}
            </div>
          </Card>
        ))}
      </div>
    </section>
  );
}

function CollectionDetail({ token, id, devices, back, onDelete }) {
  const [detail, setDetail] = useState(null);
  const [reload, setReload] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { itemId: selected, openItem, closeItem } = useMediaRoute();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = collectionPath(id);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, `${path}?limit=50&offset=0`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setDetail(result);
    }, () => {
      if (!controller.signal.aborted) setError('Could not load this collection.');
    });
    return () => controller.abort();
  }, [token, path, reload]);

  async function loadMore() {
    if (!detail || detail.next_offset == null || loadingMore) return;
    setLoadingMore(true);
    setError('');
    try {
      const page = await mediaRequest(token, `${path}?limit=50&offset=${detail.next_offset}`);
      setDetail((current) => current && ({
        ...page,
        assets: [...new Map([...current.assets, ...page.assets].map((asset) => [asset.id, asset])).values()],
      }));
    } catch {
      setError('Could not load more clips.');
    } finally {
      setLoadingMore(false);
    }
  }

  async function mutate(subpath, method, body, done) {
    setBusy(true);
    setError('');
    try {
      const result = await mediaRequest(token, subpath, { method, body });
      done(result);
    } catch {
      setError('Could not save your change. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const assets = detail?.assets ?? [];
  const index = assets.findIndex((asset) => asset.id === selected);
  return (
    <section className="grid gap-5 pt-6">
      <Button variant="ghost" className="justify-self-start" onClick={back}><ArrowLeft aria-hidden="true" /> Trips &amp; Collections</Button>
      {!detail && (error ? <div>
        <p role="alert">{error}</p>
        <Button onClick={() => { setError(''); setReload((value) => value + 1); }}>Try again</Button>
      </div> : <p role="status">Loading collection…</p>)}
      {detail && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className={`${heading} break-words`}>{detail.name}</h2>
            {detail.kind === 'trip' && <TripMetadata item={detail} />}
            {detail.description && <p className="mt-2 break-words text-muted-foreground">{detail.description}</p>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" aria-expanded={editing} disabled={busy} onClick={() => setEditing(!editing)}>Edit</Button>
            <AlertDialog open={deleting} onOpenChange={setDeleting} dismissible={!busy} container={document.getElementById('media-app')}>
              <AlertDialogTrigger render={<Button variant="outline" disabled={busy} />} onClick={() => setError('')}>Delete</AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogTitle>Delete {detail.name}?</AlertDialogTitle>
                <AlertDialogDescription>Its clips will stay in your library.</AlertDialogDescription>
                {error && <p role="alert" className="text-destructive">{error}</p>}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" disabled={busy} onClick={() => mutate(path, 'DELETE', undefined, onDelete)}>
                    {busy ? 'Deleting…' : 'Delete collection'}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
        {error && !deleting && <p role="alert" className="text-destructive">{error}</p>}
        {editing && <CollectionForm item={detail} busy={busy} onCancel={() => setEditing(false)}
          onSubmit={(body) => mutate(path, 'PATCH', body, (updated) => {
            setDetail((current) => ({ ...current, ...updated }));
            setEditing(false);
          })} />}
        {assets.length === 0 && <p className="text-muted-foreground">Add clips to this collection from the media viewer.</p>}
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {assets.map((asset) => (
            <li key={asset.id} className="grid overflow-hidden rounded-xl border border-border bg-card">
              <button type="button" className="text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" onClick={() => openItem(assetLink(asset))}>
                <Cover key={asset.derivatives?.thumbnail?.url ?? asset.id} value={asset.derivatives?.thumbnail?.url} assetId={asset.id} token={token} />
                <span className="block break-all px-3 py-2">{asset.filename}</span>
              </button>
              <Button variant="ghost" size="sm" className="m-2 justify-self-start" disabled={busy} aria-label={`Remove ${asset.filename}`}
                onClick={() => mutate(`${path}/items/${encodeURIComponent(asset.id)}`, 'DELETE', undefined, () => {
                  setDetail((current) => ({ ...current, assets: current.assets.filter((item) => item.id !== asset.id) }));
                  setReload((value) => value + 1);
                })}>Remove</Button>
            </li>
          ))}
        </ul>
        {detail.next_offset != null && (
          <Button variant="outline" className="justify-self-start" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? 'Loading more…' : 'Load more clips'}
          </Button>
        )}
        {index >= 0 && <MediaViewer token={token} asset={assets[index]} devices={devices} close={() => {
          closeItem();
          setReload((value) => value + 1);
        }} previous={index > 0 ? () => openItem(assetLink(assets[index - 1])) : null}
        next={index + 1 < assets.length ? () => openItem(assetLink(assets[index + 1])) : null} />}
      </>}
    </section>
  );
}

export default function TripsView({ token, devices, back }) {
  const [overview, setOverview] = useState(null);
  const [selected, setSelected] = useState(null);
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (selected) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([
      collectionPages(token, '/collections', 'collections', options),
      mediaRequest(token, '/trips/suggestions', options),
    ]).then(([{ collections }, { suggestions }]) => {
      if (!controller.signal.aborted) setOverview({ collections, suggestions });
    }, () => {
      if (!controller.signal.aborted) setError('Could not load trips and collections.');
    });
    return () => controller.abort();
  }, [token, selected, reload]);

  async function save(item, body) {
    setPending(item?.key ?? 'new');
    setError('');
    setStatus('');
    try {
      const result = await mediaRequest(token, item ? '/trips/suggestions/save' : '/collections', {
        method: 'POST', body: item ? { key: item.key, revision: item.revision, name: item.name } : body,
      });
      setOverview((current) => current && ({
        collections: [result, ...current.collections.filter(({ id }) => id !== result.id)],
        suggestions: current.suggestions.filter(({ key }) => key !== item?.key),
      }));
      setCreating(false);
      setStatus(item ? 'Trip saved.' : 'Collection created.');
      setReload((value) => value + 1);
    } catch (failure) {
      setError(failure.status === 409 ? 'This suggestion changed. Review the refreshed trips.' : 'Could not save. Try again.');
      if (failure.status === 409) setReload((value) => value + 1);
    } finally {
      setPending('');
    }
  }

  if (selected) return <CollectionDetail key={selected} id={selected} token={token} devices={devices}
    back={() => setSelected(null)} onDelete={() => {
      setOverview((current) => ({ ...current, collections: current.collections.filter(({ id }) => id !== selected) }));
      setStatus('Collection deleted.');
      setSelected(null);
    }} />;

  return (
    <section className="grid gap-6 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" onClick={back}><ArrowLeft aria-hidden="true" /> Timeline</Button>
        <Button aria-expanded={creating} disabled={Boolean(pending)} onClick={() => setCreating(!creating)}>New collection</Button>
      </div>
      <h2 className={heading}>Trips &amp; Collections</h2>
      {creating && <CollectionForm busy={Boolean(pending)} onSubmit={(body) => save(null, body)} onCancel={() => setCreating(false)} />}
      <p role="status" className={status ? 'text-sm' : 'sr-only'}>{status}</p>
      {error && <div>
        <p role="alert" className="text-destructive">{error}</p>
        {!overview && <Button onClick={() => { setError(''); setReload((value) => value + 1); }}>Try again</Button>}
      </div>}
      {!overview && !error && <p role="status">Loading trips and collections…</p>}
      {overview && <>
        <CollectionSection title="Suggested trips" items={overview.suggestions} token={token} pending={pending} onSave={save} />
        <CollectionSection title="Saved trips" items={overview.collections.filter((item) => item.kind === 'trip')} token={token} onOpen={setSelected} />
        <CollectionSection title="Collections" items={overview.collections.filter((item) => item.kind === 'collection')} token={token} onOpen={setSelected} />
        {overview.suggestions.length === 0 && overview.collections.length === 0 &&
          <p className="rounded-xl border border-dashed border-input p-6 text-muted-foreground">No trips or collections yet. Create a collection to group clips from your library.</p>}
      </>}
    </section>
  );
}
