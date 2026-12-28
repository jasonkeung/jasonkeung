import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  ExternalLink,
  Film,
  FolderPlus,
  Loader2,
  LogOut,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Card, CardContent } from '@jasonkeung/design-system/card';
import { Input } from '@jasonkeung/design-system/input';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { Toaster, toast } from '@jasonkeung/design-system/toast';
import { useSupabase } from '@/contexts/SupabaseContext';
import GoogleSignIn from '@/pages/media/GoogleSignIn';
import { formatTimestamp, readableMetadata } from '@/pages/media/format';
import {
  ACCEPTED_VIDEO_INPUT,
  DEFAULT_FORMAT_COLLECTION,
  DRIVE_ORIGIN,
  createContentCollection,
  fetchContentVideos,
  isSupportedVideoFile,
  listContentCollections,
  presignedUrl,
  searchContentVideos,
  uploadMediaVideo,
} from './api';
import ContentViewer from './ContentViewer';

const heading = 'font-(family-name:--font-display) font-semibold tracking-tight uppercase';
const THEME_KEY = 'jk-design-theme';

function getInitialTheme() {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem(THEME_KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isAssetPending(asset) {
  const thumb = asset?.derivatives?.thumbnail?.status;
  const proxy = asset?.derivatives?.proxy?.status;
  return !['ready', 'failed'].includes(thumb) || !['ready', 'failed'].includes(proxy);
}

function SignedOut({ signIn }) {
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <Card className="w-full max-w-sm p-8 text-center">
        <CardContent className="px-0">
          <Film aria-hidden="true" className="mx-auto mb-5 size-10 text-(--accent-primary-hover)" />
          <h1 className={`${heading} text-5xl`}>Content</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Owner-only reference video uploader backed by Jason Keung Drive.
          </p>
          <div className="mt-6">
            <GoogleSignIn signIn={signIn} />
          </div>
          <p className="mt-5 text-sm">
            <Link className="underline" to="/">Back to Jason Keung</Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

function VideoCard({ asset, onSelect }) {
  const thumbUrl = presignedUrl(asset.derivatives?.thumbnail?.url);
  const proxyStatus = asset.derivatives?.proxy?.status ?? 'pending';
  const meta = readableMetadata(asset);
  const ready = proxyStatus === 'ready';

  return (
    <button
      type="button"
      onClick={() => onSelect(asset)}
      className="group flex flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <span className="relative block aspect-video w-full overflow-hidden bg-muted">
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="size-full object-cover transition-transform motion-safe:group-hover:scale-105"
          />
        ) : (
          <span className="grid size-full place-content-center justify-items-center gap-1.5 px-3 text-center text-xs text-muted-foreground">
            <Film aria-hidden="true" className="size-5" />
            {isAssetPending(asset) ? 'Processing in Drive…' : 'Preview unavailable'}
          </span>
        )}
        <span className="absolute top-2 left-2">
          <Badge variant={ready ? 'secondary' : 'outline'} className="bg-black/75 text-white border-white/15">
            {ready ? 'Ready' : 'Indexing…'}
          </Badge>
        </span>
        <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-xs text-white">
          <Play aria-hidden="true" className="size-3 fill-current" />
          {meta.duration ?? 'Video'}
        </span>
      </span>
      <span className="flex flex-1 flex-col gap-1 p-3">
        <span className="line-clamp-2 text-sm font-medium break-words">{asset.filename}</span>
        <span className="text-xs text-muted-foreground">
          {[meta.resolution, formatBytes(asset.size_bytes)].filter(Boolean).join(' · ')}
        </span>
      </span>
    </button>
  );
}

function SignedIn({ token, email, signOut, theme, onToggleTheme }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCollectionId = searchParams.get('collection') || '';

  const [accessState, setAccessState] = useState('loading');
  const [collections, setCollections] = useState([]);
  const [assets, setAssets] = useState([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assetsError, setAssetsError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColDesc, setNewColDesc] = useState('');
  const [savingCollection, setSavingCollection] = useState(false);

  const [uploadCollectionId, setUploadCollectionId] = useState(activeCollectionId);
  const [uploadNote, setUploadNote] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploads, setUploads] = useState([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchState, setSearchState] = useState({ active: false, loading: false, query: '', results: [], error: '' });

  const [selectedAsset, setSelectedAsset] = useState(null);
  const [selectedTimeMs, setSelectedTimeMs] = useState(null);

  const fileInputRef = useRef(null);
  const uploadTargetId = useId();

  useEffect(() => {
    setUploadCollectionId(activeCollectionId);
  }, [activeCollectionId]);

  const setActiveCollection = useCallback((collectionId) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (collectionId) next.set('collection', collectionId);
      else next.delete('collection');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const loadCollections = useCallback(async (signal) => {
    const data = await listContentCollections(token, { signal });
    const rows = data.collections || [];
    setCollections(rows);
    setAccessState('ready');
    return rows;
  }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    setAccessState('loading');
    loadCollections(controller.signal).catch((error) => {
      if (controller.signal.aborted) return;
      if (error?.status === 403) setAccessState('forbidden');
      else setAccessState('error');
    });
    return () => controller.abort();
  }, [loadCollections]);

  useEffect(() => {
    if (accessState !== 'ready') return undefined;
    const controller = new AbortController();
    setLoadingAssets(true);
    setAssetsError('');
    fetchContentVideos(token, { collectionId: activeCollectionId || null, signal: controller.signal })
      .then(({ assets: rows }) => {
        if (controller.signal.aborted) return;
        setAssets(rows);
        setSelectedAsset((prev) => (prev ? rows.find((item) => item.id === prev.id) || prev : null));
      })
      .catch(() => {
        if (!controller.signal.aborted) setAssetsError('Could not load videos from Drive.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingAssets(false);
      });
    return () => controller.abort();
  }, [accessState, token, activeCollectionId, refreshTick]);

  // Poll Drive while any displayed video is still generating its thumbnail or 720p proxy.
  const hasPendingAssets = useMemo(() => assets.some(isAssetPending), [assets]);
  useEffect(() => {
    if (accessState !== 'ready' || !hasPendingAssets) return undefined;
    const timer = window.setTimeout(() => setRefreshTick((tick) => tick + 1), 5000);
    return () => window.clearTimeout(timer);
  }, [accessState, hasPendingAssets, assets]);

  const hasDefaultFormatCollection = useMemo(
    () => collections.some((col) => col.name.toLowerCase() === DEFAULT_FORMAT_COLLECTION.toLowerCase()),
    [collections],
  );

  async function handleCreateCollection(name, description = '') {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSavingCollection(true);
    try {
      const created = await createContentCollection(token, { name: trimmed, description });
      setCollections((prev) => [created, ...prev]);
      setActiveCollection(created.id);
      setUploadCollectionId(created.id);
      setNewColName('');
      setNewColDesc('');
      setCreatingCollection(false);
      toast.success(`Created collection "${created.name}".`);
    } catch {
      toast.error('Could not create collection. Try again.');
    } finally {
      setSavingCollection(false);
    }
  }

  async function enqueueFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;

    const valid = [];
    for (const file of incoming) {
      if (!isSupportedVideoFile(file)) {
        toast.error(`Unsupported file "${file.name}". Upload MP4, MOV, M4V, or WebM videos.`);
        continue;
      }
      valid.push(file);
    }
    if (!valid.length) return;

    const targetCollection = uploadCollectionId || activeCollectionId || null;
    const noteToAttach = uploadNote.trim();
    const batch = valid.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}`,
      file,
      name: file.name,
      size: file.size,
      progress: 0,
      status: 'uploading',
      error: '',
      alreadyExists: false,
      assetId: null,
    }));

    setUploads((prev) => [...batch, ...prev]);

    let uploadedAny = false;
    for (const item of batch) {
      try {
        const result = await uploadMediaVideo(token, {
          file: item.file,
          collectionId: targetCollection,
          note: noteToAttach,
          onProgress: (pct) => {
            setUploads((prev) => prev.map((entry) => (
              entry.id === item.id ? { ...entry, progress: pct } : entry
            )));
          },
        });
        uploadedAny = true;
        setUploads((prev) => prev.map((entry) => (
          entry.id === item.id
            ? {
                ...entry,
                progress: 100,
                status: 'done',
                alreadyExists: Boolean(result?.already_exists),
                assetId: result?.asset?.id ?? null,
              }
            : entry
        )));
        if (result?.asset) {
          setAssets((prev) => {
            const exists = prev.some((existing) => existing.id === result.asset.id);
            if (exists) return prev.map((existing) => (existing.id === result.asset.id ? result.asset : existing));
            if (!activeCollectionId || activeCollectionId === targetCollection) {
              return [result.asset, ...prev];
            }
            return prev;
          });
        }
      } catch (error) {
        const message = error?.status === 403
          ? 'Only the owner account can upload videos.'
          : (error?.message || 'Upload failed.');
        setUploads((prev) => prev.map((entry) => (
          entry.id === item.id ? { ...entry, status: 'error', error: message } : entry
        )));
        toast.error(`Failed to upload ${item.name}: ${message}`);
      }
    }

    if (uploadedAny) {
      setUploadNote('');
      setRefreshTick((tick) => tick + 1);
      loadCollections().catch(() => {});
    }
  }

  async function handleSearch(event) {
    event.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchState({ active: false, loading: false, query: '', results: [], error: '' });
      return;
    }
    setSearchState({ active: true, loading: true, query: q, results: [], error: '' });
    try {
      const data = await searchContentVideos(token, {
        query: q,
        collectionId: activeCollectionId || null,
      });
      setSearchState({ active: true, loading: false, query: q, results: data.results || [], error: '' });
    } catch {
      setSearchState({ active: true, loading: false, query: q, results: [], error: 'Search failed. Try again.' });
    }
  }

  function clearSearch() {
    setSearchQuery('');
    setSearchState({ active: false, loading: false, query: '', results: [], error: '' });
  }

  function openSearchResult(result) {
    const existing = assets.find((item) => item.id === result.asset_id);
    const fallbackAsset = existing || {
      id: result.asset_id,
      filename: result.filename || 'Video',
      media_type: 'video',
      size_bytes: 0,
      derivatives: {
        proxy: result.proxy_url ? { status: 'ready', url: result.proxy_url } : { status: 'pending', url: null },
        thumbnail: result.thumbnail_url ? { status: 'ready', url: result.thumbnail_url } : { status: 'pending', url: null },
      },
    };
    setSelectedAsset(fallbackAsset);
    setSelectedTimeMs(typeof result.start_ms === 'number' ? result.start_ms : null);
  }

  if (accessState === 'loading') {
    return (
      <main className="grid min-h-dvh place-items-center">
        <p role="status" className="text-sm text-muted-foreground">Opening Content Studio…</p>
      </main>
    );
  }

  if (accessState === 'forbidden') {
    return (
      <main className="mx-auto grid min-h-dvh max-w-sm content-center gap-4 px-5">
        <h1 className={`${heading} text-4xl`}>Content</h1>
        <p role="alert">This Google account does not have access to Content.</p>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={signOut}>Sign out</Button>
          <Button variant="outline" render={<Link to="/" />}>Back to Home</Button>
        </div>
      </main>
    );
  }

  if (accessState === 'error') {
    return (
      <main className="mx-auto grid min-h-dvh max-w-sm content-center gap-4 px-5">
        <h1 className={`${heading} text-4xl`}>Content</h1>
        <p role="alert">Could not connect to Drive. Try again.</p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => loadCollections().catch(() => setAccessState('error'))}>
            Try again
          </Button>
          <Button variant="ghost" onClick={signOut}>Sign out</Button>
        </div>
      </main>
    );
  }

  const activeCollection = collections.find((col) => col.id === activeCollectionId) || null;
  const activeUploadsCount = uploads.filter((u) => u.status === 'uploading').length;

  return (
    <>
      <a href="#content-main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-card focus:p-3">
        Skip to content
      </a>

      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-3">
          <div className="flex flex-wrap items-center gap-4">
            <Link to="/content" className={`${heading} inline-flex items-center gap-2 text-2xl text-foreground`}>
              <Film aria-hidden="true" className="size-5 text-(--accent-primary-hover)" />
              Content
            </Link>
            <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">Home</Link>
            <a
              href={DRIVE_ORIGIN}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              Drive <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          </div>
          <div className="flex items-center gap-2">
            {email && <span className="hidden text-sm text-muted-foreground md:inline">{email}</span>}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={onToggleTheme}
            >
              {theme === 'dark' ? <Sun aria-hidden="true" className="size-4" /> : <Moon aria-hidden="true" className="size-4" />}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={signOut}>
              <LogOut aria-hidden="true" className="size-4" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main id="content-main" tabIndex={-1} className="mx-auto max-w-6xl space-y-8 px-6 py-8">
        <section className="space-y-3" aria-label="Format collections">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className={`${heading} text-3xl`}>Reference Library</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Upload reference videos directly into your Drive so we can watch, search, and build repeatable formats.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!hasDefaultFormatCollection && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={savingCollection}
                  onClick={() => handleCreateCollection(
                    DEFAULT_FORMAT_COLLECTION,
                    '2D geometric physics-based simulation reference videos',
                  )}
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Create “{DEFAULT_FORMAT_COLLECTION}”
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreatingCollection((open) => !open)}
              >
                <FolderPlus aria-hidden="true" className="size-4" />
                New collection
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Collections">
            <Button
              type="button"
              role="tab"
              aria-selected={!activeCollectionId}
              size="sm"
              variant={!activeCollectionId ? 'default' : 'outline'}
              onClick={() => setActiveCollection('')}
            >
              All videos
            </Button>
            {collections.map((col) => (
              <Button
                key={col.id}
                type="button"
                role="tab"
                aria-selected={activeCollectionId === col.id}
                size="sm"
                variant={activeCollectionId === col.id ? 'default' : 'outline'}
                onClick={() => setActiveCollection(col.id)}
              >
                {col.name}
                {typeof col.item_count === 'number' && (
                  <span className="ml-1.5 opacity-75">{col.item_count}</span>
                )}
              </Button>
            ))}
          </div>

          {creatingCollection && (
            <Card className="p-4">
              <form
                className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
                onSubmit={(event) => {
                  event.preventDefault();
                  handleCreateCollection(newColName, newColDesc);
                }}
              >
                <Input
                  aria-label="Collection name"
                  placeholder="Collection name (e.g. Geometric Physics 2D)"
                  value={newColName}
                  onValueChange={setNewColName}
                  required
                  maxLength={200}
                  disabled={savingCollection}
                />
                <Input
                  aria-label="Collection description"
                  placeholder="Optional description"
                  value={newColDesc}
                  onValueChange={setNewColDesc}
                  maxLength={2000}
                  disabled={savingCollection}
                />
                <div className="flex gap-2">
                  <Button type="submit" disabled={savingCollection || !newColName.trim()}>
                    {savingCollection ? 'Creating…' : 'Create'}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setCreatingCollection(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            </Card>
          )}
        </section>

        <section aria-label="Upload videos">
          <Card className="p-5 sm:p-6">
            <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_VIDEO_INPUT}
                  multiple
                  className="sr-only"
                  aria-label="Upload video files"
                  onChange={(event) => {
                    enqueueFiles(event.target.files);
                    event.target.value = '';
                  }}
                />
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    enqueueFiles(event.dataTransfer?.files);
                  }}
                  className={`flex min-h-44 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                    dragging
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-muted/30 hover:border-primary/60'
                  }`}
                >
                  <Upload aria-hidden="true" className="mb-3 size-7 text-(--accent-primary-hover)" />
                  <p className="text-sm font-semibold">
                    Drop reference videos here, or click to browse
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    MP4, MOV, M4V, or WebM (up to 512 MB each) · Stored privately in your Drive
                  </p>
                </div>
              </div>

              <div className="flex flex-col justify-between gap-3">
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label htmlFor={uploadTargetId} className="block text-xs font-medium text-muted-foreground">
                      Add uploads to collection
                    </label>
                    <select
                      id={uploadTargetId}
                      value={uploadCollectionId}
                      onChange={(event) => setUploadCollectionId(event.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                    >
                      <option value="">Drive library only (no collection)</option>
                      {collections.map((col) => (
                        <option key={col.id} value={col.id}>{col.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-muted-foreground">
                      Optional study note / source URL (attached to uploaded videos)
                    </span>
                    <Textarea
                      aria-label="Upload study note"
                      placeholder="Source link, hook, physics rule, pacing notes…"
                      value={uploadNote}
                      onValueChange={setUploadNote}
                      rows={3}
                      maxLength={2000}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {activeUploadsCount > 0
                      ? `Uploading ${activeUploadsCount} video${activeUploadsCount === 1 ? '' : 's'}…`
                      : 'Drive automatically creates proxies, keyframes, and transcripts for review.'}
                  </span>
                </div>
              </div>
            </div>

            {uploads.length > 0 && (
              <div className="mt-5 border-t border-border pt-4">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Recent uploads
                  </h2>
                  {activeUploadsCount === 0 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setUploads([])}>
                      Clear list
                    </Button>
                  )}
                </div>
                <ul className="space-y-2">
                  {uploads.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{item.name}</p>
                        {item.status === 'uploading' && (
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full bg-primary transition-all"
                              style={{ width: `${item.progress}%` }}
                            />
                          </div>
                        )}
                        {item.error && <p role="alert" className="mt-1 text-xs text-destructive">{item.error}</p>}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        {item.status === 'uploading' && (
                          <span className="inline-flex items-center gap-1">
                            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                            {item.progress}%
                          </span>
                        )}
                        {item.status === 'done' && (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 aria-hidden="true" className="size-3.5" />
                            {item.alreadyExists ? 'Already in Drive' : 'Uploaded to Drive'}
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        </section>

        <section aria-label="Uploaded reference videos" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">
                {activeCollection ? activeCollection.name : 'All Drive videos'}
              </h2>
              {activeCollection?.description && (
                <p className="text-xs text-muted-foreground">{activeCollection.description}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <form className="flex items-center gap-1.5" onSubmit={handleSearch}>
                <Input
                  aria-label="Search moments and notes"
                  placeholder={activeCollection ? `Search in ${activeCollection.name}…` : 'Search moments & notes…'}
                  value={searchQuery}
                  onValueChange={setSearchQuery}
                  className="w-56 sm:w-64"
                />
                <Button type="submit" variant="outline" size="sm" disabled={searchState.loading}>
                  <Search aria-hidden="true" className="size-4" />
                  Search
                </Button>
                {searchState.active && (
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear search" onClick={clearSearch}>
                    <X aria-hidden="true" className="size-4" />
                  </Button>
                )}
              </form>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRefreshTick((tick) => tick + 1)}
              >
                <RefreshCw aria-hidden="true" className="size-4" />
                Refresh
              </Button>
            </div>
          </div>

          {searchState.active && (
            <Card className="p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  {searchState.loading
                    ? `Searching for “${searchState.query}”…`
                    : `${searchState.results.length} match${searchState.results.length === 1 ? '' : 'es'} for “${searchState.query}”`}
                </p>
                <Button type="button" variant="ghost" size="sm" onClick={clearSearch}>
                  Close search
                </Button>
              </div>
              {searchState.error && <p role="alert" className="text-sm text-destructive">{searchState.error}</p>}
              {!searchState.loading && !searchState.error && searchState.results.length === 0 && (
                <p className="text-sm text-muted-foreground">No indexed moments matched yet.</p>
              )}
              {searchState.results.length > 0 && (
                <ul className="divide-y divide-border">
                  {searchState.results.map((result) => (
                    <li key={result.id} className="py-2.5">
                      <button
                        type="button"
                        onClick={() => openSearchResult(result)}
                        className="flex w-full items-start justify-between gap-3 text-left hover:text-primary"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{result.filename}</p>
                          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{result.description}</p>
                        </div>
                        <Badge variant="outline" className="shrink-0">
                          {formatTimestamp(result.start_ms) ?? '0:00'}
                        </Badge>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {assetsError && <p role="alert" className="text-sm text-destructive">{assetsError}</p>}

          {loadingAssets && assets.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">Loading videos…</p>
          ) : assets.length === 0 ? (
            <Card className="p-8 text-center">
              <p className="text-sm text-muted-foreground">
                {activeCollection
                  ? `No videos in "${activeCollection.name}" yet. Drop a video above to add the first reference.`
                  : 'No videos uploaded yet. Drop a video above to get started.'}
              </p>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {assets.map((asset) => (
                <VideoCard
                  key={asset.id}
                  asset={asset}
                  onSelect={(item) => {
                    setSelectedAsset(item);
                    setSelectedTimeMs(null);
                  }}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      {selectedAsset && (
        <ContentViewer
          token={token}
          asset={selectedAsset}
          initialTimeMs={selectedTimeMs}
          onClose={() => {
            setSelectedAsset(null);
            setSelectedTimeMs(null);
          }}
        />
      )}
    </>
  );
}

export default function ContentApp() {
  const { supabase, auth } = useSupabase();
  const [session, setSession] = useState(undefined);
  const [container, setContainer] = useState(null);
  const [theme, setTheme] = useState(getInitialTheme);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, current) => {
      setSession(current);
    });
    return () => subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    window.localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Content — Jason Keung';
    return () => { document.title = previous; };
  }, []);

  async function signIn() {
    return auth.signInWithGoogle(`${window.location.origin}/content`);
  }

  async function signOut() {
    try {
      await auth.signOut();
    } catch {
      toast.error('Could not sign out. Try again.');
    }
  }

  function toggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  return (
    <div
      ref={setContainer}
      id="content-app"
      data-theme={theme}
      className="jk-design min-h-dvh bg-background text-foreground"
    >
      {container && <Toaster container={container} side="bottom" align="center" />}
      {session === undefined ? (
        <main className="grid min-h-dvh place-items-center">
          <p role="status" className="text-sm text-muted-foreground">Loading…</p>
        </main>
      ) : session?.access_token ? (
        <SignedIn
          key={session.user?.id}
          token={session.access_token}
          email={session.user?.email}
          signOut={signOut}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
      ) : (
        <SignedOut signIn={signIn} />
      )}
    </div>
  );
}
