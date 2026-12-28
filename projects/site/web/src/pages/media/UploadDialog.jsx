import { useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, FolderPlus, Loader2, Upload, X } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';
import { Input } from '@jasonkeung/design-system/input';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { toast } from '@jasonkeung/design-system/toast';
import {
  SUPPORTED_MEDIA_INPUT,
  collectionPages,
  isSupportedMediaFile,
  mediaRequest,
  uploadMediaFile,
} from './api';

export default function UploadDialog({ token, onClose, onUploaded }) {
  const [collections, setCollections] = useState([]);
  const [collectionId, setCollectionId] = useState('');
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [savingCollection, setSavingCollection] = useState(false);
  const [note, setNote] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploads, setUploads] = useState([]);

  const fileInputRef = useRef(null);
  const collectionSelectId = useId();
  const activeCount = uploads.filter((item) => item.status === 'uploading').length;

  useEffect(() => {
    const controller = new AbortController();
    collectionPages(token, '/collections', 'collections', {
      query: { kind: 'collection', limit: '100' },
      signal: controller.signal,
    })
      .then(({ collections: rows }) => {
        if (!controller.signal.aborted) setCollections(rows || []);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [token]);

  async function createCollection(event) {
    event.preventDefault();
    const trimmed = newCollectionName.trim();
    if (!trimmed) return;
    setSavingCollection(true);
    try {
      const created = await mediaRequest(token, '/collections', {
        method: 'POST',
        body: { name: trimmed, kind: 'collection', description: '' },
      });
      setCollections((prev) => [created, ...prev]);
      setCollectionId(created.id);
      setNewCollectionName('');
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
      if (!isSupportedMediaFile(file)) {
        toast.error(`Unsupported file "${file.name}".`);
        continue;
      }
      valid.push(file);
    }
    if (!valid.length) return;

    const targetCollection = collectionId || null;
    const noteText = note.trim();
    const batch = valid.map((file, index) => ({
      id: `${Date.now()}-${index}-${file.name}`,
      file,
      name: file.name,
      progress: 0,
      status: 'uploading',
      error: '',
      alreadyExists: false,
    }));
    setUploads((prev) => [...batch, ...prev]);

    let uploadedAny = false;
    for (const item of batch) {
      try {
        const result = await uploadMediaFile(token, {
          file: item.file,
          collectionId: targetCollection,
          note: noteText,
          onProgress: (pct) => {
            setUploads((prev) => prev.map((entry) => (
              entry.id === item.id ? { ...entry, progress: pct } : entry
            )));
          },
        });
        uploadedAny = true;
        setUploads((prev) => prev.map((entry) => (
          entry.id === item.id
            ? { ...entry, progress: 100, status: 'done', alreadyExists: Boolean(result?.already_exists) }
            : entry
        )));
      } catch (error) {
        const message = error?.status === 403
          ? 'Only the owner account can upload.'
          : (error?.message || 'Upload failed.');
        setUploads((prev) => prev.map((entry) => (
          entry.id === item.id ? { ...entry, status: 'error', error: message } : entry
        )));
        toast.error(`Failed to upload ${item.name}: ${message}`);
      }
    }

    if (uploadedAny) {
      setNote('');
      onUploaded?.();
    }
  }

  return (
    <Dialog
      defaultOpen
      container={document.getElementById('media-app')}
      closeOnOutsidePress={activeCount === 0}
      onOpenChange={(open) => { if (!open && activeCount === 0) onClose(); }}
    >
      <DialogContent initialFocus="#media-close-upload" showCloseButton={false} className="max-w-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <DialogTitle className="text-xl font-semibold">Upload to Drive</DialogTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Add videos, photos, or audio directly to your library.
            </p>
          </div>
          <DialogClose
            id="media-close-upload"
            variant="ghost"
            size="icon"
            aria-label="Close upload dialog"
            disabled={activeCount > 0}
          >
            <X aria-hidden="true" />
          </DialogClose>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={SUPPORTED_MEDIA_INPUT}
          multiple
          className="sr-only"
          aria-label="Upload media files"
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
          className={`flex min-h-36 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
            dragging
              ? 'border-primary bg-primary/5'
              : 'border-border bg-muted/30 hover:border-primary/60'
          }`}
        >
          <Upload aria-hidden="true" className="mb-2 size-6 text-(--accent-primary-hover)" />
          <p className="text-sm font-semibold">Drop files here, or click to browse</p>
          <p className="mt-1 text-xs text-muted-foreground">
            MP4, MOV, M4V, WebM, JPG, PNG, HEIC, DNG, M4A, WAV, MP3 (up to 512 MB each)
          </p>
        </div>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={collectionSelectId} className="text-xs font-medium text-muted-foreground">
                Collection (optional)
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setCreatingCollection((open) => !open)}
              >
                <FolderPlus aria-hidden="true" className="size-3.5" />
                New collection
              </Button>
            </div>
            <select
              id={collectionSelectId}
              value={collectionId}
              onChange={(event) => setCollectionId(event.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              <option value="">Library only (no collection)</option>
              {collections.map((col) => (
                <option key={col.id} value={col.id}>{col.name}</option>
              ))}
            </select>
          </div>

          {creatingCollection && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={createCollection}>
              <Input
                aria-label="New collection name"
                placeholder="Collection name"
                value={newCollectionName}
                onValueChange={setNewCollectionName}
                required
                maxLength={200}
                disabled={savingCollection}
                className="min-w-0 flex-1"
              />
              <Button type="submit" size="sm" disabled={savingCollection || !newCollectionName.trim()}>
                {savingCollection ? 'Creating…' : 'Create'}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setCreatingCollection(false)}>
                Cancel
              </Button>
            </form>
          )}

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground">Note (optional)</span>
            <Textarea
              aria-label="Upload note"
              placeholder="Optional note, link, or context…"
              value={note}
              onValueChange={setNote}
              rows={2}
              maxLength={2000}
            />
          </div>
        </div>

        {uploads.length > 0 && (
          <ul className="max-h-48 space-y-2 overflow-y-auto border-t border-border pt-3">
            {uploads.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{item.name}</p>
                  {item.status === 'uploading' && (
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div className="h-full bg-primary transition-all" style={{ width: `${item.progress}%` }} />
                    </div>
                  )}
                  {item.error && <p role="alert" className="mt-1 text-xs text-destructive">{item.error}</p>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {item.status === 'uploading' && (
                    <span className="inline-flex items-center gap-1">
                      <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                      {item.progress}%
                    </span>
                  )}
                  {item.status === 'done' && (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      {item.alreadyExists ? 'Already in Drive' : 'Uploaded'}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
