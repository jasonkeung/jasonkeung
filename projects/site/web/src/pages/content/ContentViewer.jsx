import { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Film, X } from 'lucide-react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';
import CollectionPicker from '@/pages/media/CollectionPicker';
import NoteEditor from '@/pages/media/NoteEditor';
import { readableMetadata } from '@/pages/media/format';
import { assetPath, driveVideoUrl, fetchAssetNote, fetchOriginalVideoUrl, presignedUrl } from './api';

export default function ContentViewer({ token, asset, initialTimeMs = null, onClose }) {
  const [originalUrl, setOriginalUrl] = useState(null);
  const [loadingOriginal, setLoadingOriginal] = useState(false);
  const [videoError, setVideoError] = useState(null);
  const [note, setNote] = useState(null);
  const [copiedId, setCopiedId] = useState(false);
  const videoRef = useRef(null);

  const proxyStatus = asset.derivatives?.proxy?.status ?? 'pending';
  const proxyUrl = presignedUrl(asset.derivatives?.proxy?.url);
  const activeSrc = originalUrl || proxyUrl;
  const meta = readableMetadata(asset);

  useEffect(() => {
    const controller = new AbortController();
    setNote(null);
    fetchAssetNote(token, asset.id, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setNote(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNote({ asset_id: asset.id, user_note: '', auto_summary: '' });
      });
    return () => controller.abort();
  }, [token, asset.id]);

  // If the 720p proxy isn't ready yet, immediately sign the original so Jason can watch right after upload.
  useEffect(() => {
    setOriginalUrl(null);
    setVideoError(null);
    if (proxyUrl) return undefined;

    const controller = new AbortController();
    setLoadingOriginal(true);
    fetchOriginalVideoUrl(token, asset.id, { signal: controller.signal })
      .then((url) => {
        if (!controller.signal.aborted) {
          if (url) setOriginalUrl(url);
          else setVideoError('Could not load a playable video URL.');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setVideoError('Could not load video stream.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingOriginal(false);
      });
    return () => controller.abort();
  }, [token, asset.id, proxyUrl]);

  useEffect(() => {
    const player = videoRef.current;
    if (initialTimeMs != null && player && player.readyState >= 1) {
      player.currentTime = initialTimeMs / 1000;
    }
  }, [initialTimeMs]);

  async function copyAssetId() {
    try {
      await navigator.clipboard?.writeText(asset.id);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  return (
    <Dialog
      defaultOpen
      container={document.getElementById('content-app')}
      closeOnOutsidePress={false}
      onOpenChange={(open) => { if (!open) onClose(); }}
    >
      <DialogContent
        initialFocus="#content-close-viewer"
        showCloseButton={false}
        className="max-h-[92dvh] w-full max-w-4xl overflow-y-auto p-5 sm:p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <DialogTitle className="break-words text-lg font-semibold">{asset.filename}</DialogTitle>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {meta.duration && <span>{meta.duration}</span>}
              {meta.resolution && <span>{meta.resolution}</span>}
              <Badge variant={proxyStatus === 'ready' ? 'secondary' : 'outline'}>
                {proxyStatus === 'ready' ? 'Ready for AI review' : `Drive proxy: ${proxyStatus}`}
              </Badge>
            </div>
          </div>
          <DialogClose id="content-close-viewer" variant="ghost" size="icon-sm" aria-label="Close video player">
            <X aria-hidden="true" className="size-4" />
          </DialogClose>
        </div>

        <div className="mt-4 overflow-hidden rounded-xl bg-black">
          {activeSrc && !videoError ? (
            <video
              key={activeSrc}
              ref={videoRef}
              src={activeSrc}
              controls
              playsInline
              preload="auto"
              aria-label={asset.filename}
              onError={() => setVideoError('Could not play this video in the browser.')}
              onLoadedMetadata={(event) => {
                if (initialTimeMs != null) {
                  event.currentTarget.currentTime = initialTimeMs / 1000;
                }
              }}
              className="aspect-video max-h-[56dvh] w-full"
            />
          ) : (
            <div className="grid aspect-video max-h-[56dvh] place-items-center p-6 text-center text-sm text-white/80">
              <div className="space-y-2">
                <Film aria-hidden="true" className="mx-auto size-6 opacity-75" />
                <p role={videoError ? 'alert' : 'status'}>
                  {videoError || (loadingOriginal ? 'Loading video…' : 'Preparing playback…')}
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={copyAssetId}>
            {copiedId ? <Check aria-hidden="true" className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />}
            {copiedId ? 'Copied ID' : 'Copy Drive ID'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            render={<a href={driveVideoUrl(asset.id)} target="_blank" rel="noreferrer" />}
          >
            Open in Drive <ExternalLink aria-hidden="true" className="size-3.5" />
          </Button>
          <span className="font-mono text-xs text-muted-foreground">{asset.id}</span>
        </div>

        {note?.auto_summary && (
          <section className="mt-5 rounded-xl border border-border bg-muted/40 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Drive AI Summary</h3>
            <p className="mt-1.5 text-sm leading-relaxed">{note.auto_summary}</p>
          </section>
        )}

        <div className="mt-5 grid gap-5 border-t border-border pt-5 sm:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold">Study notes</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Saved to Drive so we can query and reference your breakdown alongside the video.
            </p>
            {note ? (
              <NoteEditor
                key={asset.id}
                token={token}
                path={`${assetPath(asset.id)}/note`}
                note={note}
                label="Notes / source link / mechanics"
                onSave={(updated) => setNote(updated)}
              />
            ) : (
              <p role="status" className="mt-3 text-sm text-muted-foreground">Loading note…</p>
            )}
          </div>
          <div>
            <h3 className="text-sm font-semibold">Collections</h3>
            <p className="mt-1 mb-3 text-xs text-muted-foreground">
              Group references by content format so we can query each set cleanly.
            </p>
            <CollectionPicker token={token} assetId={asset.id} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
