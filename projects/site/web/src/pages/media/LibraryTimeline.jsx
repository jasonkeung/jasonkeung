import { useEffect, useRef, useState } from 'react';
import { Film, Images, MapPin, Play, RefreshCw, Upload } from 'lucide-react';
import { Card } from '@jasonkeung/design-system/card';
import { assetPath, mediaRequest, presignedUrl } from './api';
import { displayDate, mediaGroups, readableMetadata } from './format';
import { assetLink, useMediaRoute } from './routes';
import MediaViewer from './MediaViewer';
import TripsView from './TripsView';
import NoteEditor from './NoteEditor';
import SearchBar from './SearchBar';
import SearchResults from './SearchResults';
import UploadDialog from './UploadDialog';
import { Button } from '@jasonkeung/design-system/button';

const filters = [['all', 'All'], ['video', 'Videos'], ['image', 'Photos']];
const emptySearch = { active: false, query: '', source: 'all', results: null, mode: null, loading: false, error: null };
const galleryTypes = new Set(['video', 'image']);
const preloadDistance = 600;

function Thumbnail({ asset, token }) {
  const [replacement, setReplacement] = useState(undefined);
  const url = replacement === undefined ? presignedUrl(asset.derivatives?.thumbnail?.url) : replacement;
  const video = asset.media_type === 'video';
  const time = readableMetadata(asset).duration;
  const pending = !['failed', 'ready'].includes(asset.derivatives?.thumbnail?.status);
  const Icon = video ? Film : Images;

  // A signed URL can expire before a lazy image enters the viewport.
  async function renew() {
    setReplacement(null);
    if (replacement !== undefined) return;
    try {
      const { url: signed } = await mediaRequest(token, `${assetPath(asset.id)}/url?kind=thumbnail`);
      setReplacement(presignedUrl(signed));
    } catch {}
  }

  return (
    <span className="relative block aspect-[4/3] overflow-hidden rounded-xl bg-muted">
      {url
        ? <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={renew} className="size-full object-cover transition-transform motion-safe:group-hover:scale-105" />
        : <span className="grid size-full place-content-center justify-items-center gap-1 px-2 text-center text-xs text-muted-foreground">
          <Icon aria-hidden="true" className="size-5" />
          {pending ? 'Processing preview…' : 'Preview unavailable'}
        </span>}
      {video && <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-xs text-white">
        <Play aria-hidden="true" className="size-3 fill-current" /> {time ?? <span className="sr-only">Video</span>}
      </span>}
    </span>
  );
}

function DayNotes({ day, note, token, updateNote }) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const trigger = useRef(null);

  function closeEditor() {
    setEditing(false);
    trigger.current?.focus();
  }

  return (
    <div className="mb-3 max-w-prose space-y-1">
      {note?.auto_summary && <p className="text-sm leading-relaxed wrap-anywhere">{note.auto_summary}</p>}
      {note?.user_note && !editing && <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground">{note.user_note}</p>}
      <Button ref={trigger} size="sm" variant="ghost" aria-expanded={editing}
        onClick={() => { setSaved(false); setEditing(!editing); }} className="-ml-2">
        {note?.user_note ? 'Edit note' : 'Add note'}
      </Button>
      {saved && <span role="status" className="ml-2 text-sm text-muted-foreground">Note saved</span>}
      {editing && <NoteEditor token={token} path={`/days/${day}/note`} note={note} label="Day note"
        onCancel={closeEditor} onSave={(updated) => { updateNote(updated); setSaved(true); closeEditor(); }} />}
    </div>
  );
}

function Timeline({ groups, select, token, notes, updateNote }) {
  return groups.map(([day, assets], index) => {
    const locations = [...new Set(assets.map((asset) => readableMetadata(asset).location).filter(Boolean))];
    return (
      <section key={day ?? 'undated'} aria-labelledby={`media-day-${index}`} className="mt-8">
        <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id={`media-day-${index}`} className="font-(family-name:--font-display) text-2xl font-semibold tracking-tight uppercase">
            {displayDate(day)}
          </h2>
          {locations.length === 1 && <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
            <MapPin aria-hidden="true" className="size-3.5" /> {locations[0]}
          </span>}
        </div>
        {day && notes && <DayNotes day={day} note={notes[day]} token={token} updateNote={updateNote} />}
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
          {assets.map((asset) => (
            <li key={asset.id} className="min-w-0">
              <button type="button" onClick={() => select(asset)} aria-haspopup="dialog" className="group block w-full cursor-pointer rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
                <Thumbnail key={asset.derivatives?.thumbnail?.url} asset={asset} token={token} />
                <span className="mt-1.5 block truncate px-0.5 text-sm text-muted-foreground" title={asset.filename}>{asset.filename}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  });
}

function LinkedAsset({ token, id, devices, close }) {
  const [asset, setAsset] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, assetPath(id), { signal: controller.signal })
      .then((item) => { if (!controller.signal.aborted) setAsset(item); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [token, id]);

  if (asset) return <MediaViewer token={token} asset={asset} devices={devices} close={close} loaded />;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {failed ? <p role="alert">This item is unavailable.</p> : <p role="status">Opening item…</p>}
      <Button variant="outline" onClick={close}>Back to library</Button>
    </div>
  );
}

export default function LibraryTimeline({ token, devices }) {
  const [request, setRequest] = useState({ filter: 'all', offset: 0, revision: 0, attempt: 0 });
  const { filter, offset, revision, attempt } = request;
  const { itemId: selectedId, openItem, closeItem } = useMediaRoute();
  const select = (asset) => openItem(assetLink(asset));
  const [result, setResult] = useState(null);
  const [notes, setNotes] = useState(null);
  const [notesError, setNotesError] = useState(false);
  const [showTrips, setShowTrips] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [search, setSearch] = useState(emptySearch);
  const [moment, setMoment] = useState(null);
  const [momentBusy, setMomentBusy] = useState(false);
  const [momentError, setMomentError] = useState(false);
  const searchRequest = useRef(null);
  const momentRequest = useRef(null);
  const pendingMomentIndex = useRef(null);
  const sentinel = useRef(null);

  useEffect(() => () => {
    searchRequest.current?.abort();
    momentRequest.current?.abort();
  }, []);
  const accessToken = useRef(token);
  const current = result?.filter === filter && result.revision === revision;
  const assets = current ? result.assets : [];
  const nextOffset = current ? result.nextOffset : null;
  const loading = !current || result.offset !== offset || result.attempt !== attempt;
  const error = !loading && result.error;
  const canPreload = !loading && !error && nextOffset !== null;
  const groups = mediaGroups(assets);
  const ordered = groups.flatMap(([, items]) => items);
  const selection = ordered.findIndex(({ id }) => id === selectedId);

  // Token rotation should not refetch a page or implicitly retry a failed page.
  useEffect(() => { accessToken.current = token; }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(accessToken.current, '/days/notes', { signal: controller.signal })
      .then(({ notes: days }) => {
        if (controller.signal.aborted) return;
        setNotes(Object.fromEntries(days.map((day) => [day.day_date, day])));
        setNotesError(false);
      })
      .catch(() => { if (!controller.signal.aborted) setNotesError(true); });
    return () => controller.abort();
  }, [revision]);

  function updateNote(note) {
    setNotes((previous) => ({ ...previous, [note.day_date]: note }));
  }

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ limit: '50', offset: String(offset) });
    if (filter !== 'all') query.set('media_type', filter);
    mediaRequest(accessToken.current, `/assets?${query}`, { signal: controller.signal })
      .then(({ assets: page, next_offset: next }) => {
        if (controller.signal.aborted) return;
        const entries = page.filter((item) => galleryTypes.has(item.media_type));
        setResult((previous) => {
          const retained = offset && previous?.filter === filter && previous.revision === revision
            ? previous.assets : [];
          const combined = new Map([...retained, ...entries].map((item) => [item.id, item]));
          return {
            filter, revision, offset, attempt, assets: [...combined.values()],
            nextOffset: Number.isSafeInteger(next) && next > offset ? next : null,
          };
        });
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        setResult((previous) => ({
          filter, revision, offset, attempt, error: failure.status || true,
          assets: offset && previous?.filter === filter && previous.revision === revision ? previous.assets : [],
          nextOffset: null,
        }));
      });
    return () => controller.abort();
  }, [filter, offset, revision, attempt]);

  useEffect(() => {
    const target = sentinel.current;
    if (!canPreload || !target) return;

    let active = true;
    function advance() {
      if (!active) return;
      active = false;
      setRequest((currentRequest) => currentRequest === request ? { ...request, offset: nextOffset } : currentRequest);
    }

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) advance();
      }, { rootMargin: `0px 0px ${preloadDistance}px 0px` });
      observer.observe(target);
      return () => { active = false; observer.disconnect(); };
    }

    function checkPosition() {
      if (target.getBoundingClientRect().top <= window.innerHeight + preloadDistance) advance();
    }
    window.addEventListener('scroll', checkPosition, { passive: true });
    window.addEventListener('resize', checkPosition);
    checkPosition();
    return () => {
      active = false;
      window.removeEventListener('scroll', checkPosition);
      window.removeEventListener('resize', checkPosition);
    };
  }, [canPreload, nextOffset, request]);

  function choose(nextFilter) {
    if (nextFilter === filter) return;
    refresh(nextFilter);
  }

  function refresh(nextFilter = filter) {
    setRequest((previous) => ({ filter: nextFilter, offset: 0, revision: previous.revision + 1, attempt: 0 }));
  }

  async function runSearch(query, source = search.source, people = search.people) {
    searchRequest.current?.abort();
    const controller = new AbortController();
    searchRequest.current = controller;
    const pending = { ...emptySearch, active: true, query, source, people, loading: true };
    setSearch(pending);
    closeMoment();
    const params = new URLSearchParams({ q: query, limit: 20 });
    if (source !== 'all') params.set('source_kind', source);
    if (people?.person && people.person !== 'anyone') {
      params.set('person_id', people.person);
      params.set('presence', people.presence);
    }
    try {
      const { results, mode } = await mediaRequest(token, `/search?${params}`, { signal: controller.signal });
      if (!controller.signal.aborted) setSearch({ ...pending, results, mode, loading: false });
    } catch (failure) {
      if (!controller.signal.aborted) setSearch({ ...pending, loading: false, error: failure.status || true });
    }
  }

  function clearSearch() {
    searchRequest.current?.abort();
    setSearch(emptySearch);
    closeMoment();
  }

  function closeMoment() {
    momentRequest.current?.abort();
    pendingMomentIndex.current = null;
    setMoment(null);
    setMomentBusy(false);
    setMomentError(false);
  }

  async function playMoment(index) {
    const item = search.results?.[index];
    if (!item) return;
    momentRequest.current?.abort();
    pendingMomentIndex.current = index;
    setMomentError(false);
    const existing = moment?.asset.id === item.asset_id ? moment.asset : ordered.find(({ id }) => id === item.asset_id);
    if (existing) {
      pendingMomentIndex.current = null;
      select(existing);
      setMoment({ asset: existing, index, id: item.id, initialTimeMs: item.start_ms });
      setMomentBusy(false);
      return;
    }
    const controller = new AbortController();
    momentRequest.current = controller;
    setMomentBusy(true);
    try {
      const asset = await mediaRequest(token, assetPath(item.asset_id), { signal: controller.signal });
      if (!controller.signal.aborted) {
        pendingMomentIndex.current = null;
        select(asset);
        setMoment({ asset, index, id: item.id, initialTimeMs: item.start_ms });
      }
    } catch {
      if (!controller.signal.aborted) {
        pendingMomentIndex.current = null;
        setMomentError(true);
      }
    } finally {
      if (!controller.signal.aborted) setMomentBusy(false);
    }
  }

  useEffect(() => {
    if (!selectedId && moment) closeMoment();
  }, [selectedId, moment]);

  function stepMoment(delta) {
    const base = pendingMomentIndex.current ?? moment?.index;
    if (base == null || !search.results) return;
    const nextIndex = base + delta;
    if (nextIndex >= 0 && nextIndex < search.results.length) playMoment(nextIndex);
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4 pt-8 sm:pt-12">
        <div>
          <h1 className="font-(family-name:--font-display) text-5xl leading-none font-semibold tracking-tight uppercase sm:text-6xl">Library</h1>
          <p className="mt-2 text-muted-foreground">Your photos and videos, together.</p>
        </div>
        <SearchBar token={token} onSearch={runSearch} onClear={clearSearch} searching={search.loading} active={search.active} />
      </div>
      {selectedId && !showTrips && selection < 0 && !moment && (
        <LinkedAsset key={selectedId} id={selectedId} token={token} devices={devices} close={closeItem} />
      )}
      {!search.active && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-4">
          {!showTrips && <div className="flex items-center gap-1.5" role="group" aria-label="Media type">
            {filters.map(([value, label]) => (
              <Button key={value} size="sm" variant={filter === value ? 'secondary' : 'ghost'} className="rounded-full px-4" aria-pressed={filter === value} onClick={() => choose(value)}>
                {label}
              </Button>
            ))}
          </div>}
          <div className="ml-auto flex gap-1">
            <Button variant="outline" size="sm" onClick={() => setUploadOpen(true)}>
              <Upload aria-hidden="true" /> Upload
            </Button>
            <Button variant={showTrips ? 'secondary' : 'ghost'} size="sm" aria-pressed={showTrips}
              onClick={() => setShowTrips(!showTrips)}>Trips</Button>
            {!showTrips && <Button variant="ghost" size="icon" aria-label="Refresh library" onClick={() => refresh()} disabled={loading} title="Refresh library"><RefreshCw aria-hidden="true" /></Button>}
          </div>
        </div>
      )}
      {search.active ? (
        <SearchResults search={search} onSearch={runSearch} openMoment={playMoment}
          momentBusy={momentBusy && !moment} openingError={momentError && !moment} />
      ) : showTrips ? (
        <TripsView token={token} devices={devices} back={() => setShowTrips(false)} />
      ) : (
        <>
          {notesError && <p role="status" className="mt-3 text-sm text-muted-foreground">Could not load day notes. Refresh the library to try again.</p>}
          <Timeline groups={groups} select={select} token={token} notes={notes} updateNote={updateNote} />
          <p role="status" className={loading ? 'mt-8 text-sm text-muted-foreground' : 'sr-only'}>
            {loading ? `Loading ${offset ? 'more items' : 'your library'}…` : ''}
          </p>
          {error && <Card className="mt-8 items-start gap-3 p-5">
            <p role="alert">{error === 403 ? 'This Google account does not have access to Media.'
              : offset ? 'Could not load more items.' : 'Could not load your library.'}</p>
            {(offset > 0 || error !== 403) && (
              <Button variant="outline" onClick={() => setRequest((previous) => previous === request
                ? { ...previous, attempt: previous.attempt + 1 } : previous)}>Try again</Button>
            )}
          </Card>}
          {!loading && !error && assets.length === 0 && nextOffset === null && (
            <Card className="mt-12 grid justify-items-center gap-2 border-dashed border-input p-10 text-center shadow-none">
              <Images aria-hidden="true" className="size-8 text-(--accent-primary-hover)" />
              <h2 className="text-lg font-semibold">{filter === 'all' ? 'Your library is empty' : `No ${filter === 'video' ? 'videos' : 'photos'} yet`}</h2>
              <p className="text-sm text-muted-foreground">{filter === 'all' ? 'Photos and videos will appear here after your first backup.' : 'Try the All filter to see everything in your library.'}</p>
            </Card>
          )}
          {canPreload && <div ref={sentinel} aria-hidden="true" className="h-px" />}
          {!loading && !error && assets.length > 0 && nextOffset === null && (
            <p className="mt-8 text-sm text-muted-foreground">End of library</p>
          )}
        </>
      )}
      {selection >= 0 && !showTrips && !moment && (
        <MediaViewer token={token} asset={ordered[selection]} devices={devices} close={closeItem}
          previous={selection > 0 ? () => select(ordered[selection - 1]) : null}
          next={selection < ordered.length - 1 ? () => select(ordered[selection + 1]) : null} />
      )}
      {moment && selectedId && (
        <MediaViewer token={token} asset={moment.asset} devices={devices} close={closeItem} initialTimeMs={moment.initialTimeMs} seekKey={moment.id}
          previous={moment.index > 0 ? () => stepMoment(-1) : null}
          next={moment.index < search.results.length - 1 ? () => stepMoment(1) : null}
          navigationBusy={momentBusy} navigationError={momentError} />
      )}
      {uploadOpen && (
        <UploadDialog
          token={token}
          onClose={() => setUploadOpen(false)}
          onUploaded={() => refresh()}
        />
      )}
    </>
  );
}
