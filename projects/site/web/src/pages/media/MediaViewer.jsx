import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Film, Images, X } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { assetPath, mediaRequest, presignedUrl } from './api';
import { captureDay, displayDate, readableMetadata } from './format';
import { useCaptions, useSyncVideoTrack } from './captions';
import CaptionsBar from './CaptionsBar';
import CopyLink from './CopyLink';
import { assetLink } from './routes';
import ClipPeople from './ClipPeople';
import CollectionPicker from './CollectionPicker';
import NoteEditor from './NoteEditor';
import TranscriptPanel from './TranscriptPanel';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';

function AssetPreview({ token, asset, video, initialTimeMs, seekKey, loaded }) {
  const [preview, setPreview] = useState(loaded ? asset : null);
  const [original, setOriginal] = useState(null);
  const [failed, setFailed] = useState(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const videoRef = useRef(null);
  const trackRef = useRef(null);
  const captions = useCaptions(token, `${assetPath(asset.id)}/captions`, video && captionsOn);
  const kind = video ? 'proxy' : 'thumbnail';
  const hasPreview = preview !== null;
  const derivative = preview?.derivatives?.[kind];
  const signedPreview = presignedUrl(derivative?.url);
  const src = original || signedPreview;
  const syncTrack = useSyncVideoTrack(videoRef, trackRef, video && captionsOn, captions.trackUrl, src);
  const loadFailed = Boolean(src && failed === src);
  const processing = ['pending', 'processing'].includes(derivative?.status ?? 'pending');
  const PreviewIcon = video ? Film : Images;

  useEffect(() => {
    if (hasPreview) return;
    const controller = new AbortController();
    mediaRequest(token, assetPath(asset.id), { signal: controller.signal })
      .then((item) => {
        if (!controller.signal.aborted) {
          setLookupError(false);
          setPreview(item);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setLookupError(true); });
    return () => controller.abort();
  }, [token, asset.id, hasPreview]);

  useEffect(() => {
    const player = videoRef.current;
    if (initialTimeMs != null && player?.readyState >= 1) player.currentTime = initialTimeMs / 1000;
  }, [initialTimeMs, seekKey]);

  async function openOriginal() {
    setLookingUp(true);
    setLookupError(false);
    try {
      const { url } = await mediaRequest(token, `${assetPath(asset.id)}/url?kind=original&download=0`);
      const signed = presignedUrl(url);
      if (!signed) throw new Error('Invalid original URL');
      setFailed(null);
      setOriginal(signed);
    } catch {
      setLookupError(true);
    } finally {
      setLookingUp(false);
    }
  }

  const status = loadFailed ? (original ? 'This browser could not open the original.' : 'Could not open the preview.')
    : lookupError ? 'Could not open the media. Try again.'
      : lookingUp ? 'Opening original…'
        : !preview ? 'Opening preview…'
          : processing ? 'Processing preview…' : 'Preview unavailable';

  return (
    <>
      <div className="mt-4 overflow-hidden rounded-xl bg-(--surface-inverse)">
        {src && !loadFailed ? video ? (
          <video key={src} ref={videoRef} src={src} controls playsInline preload="auto" aria-label={asset.filename}
            onError={() => setFailed(src)}
            onLoadedMetadata={(event) => { if (initialTimeMs != null) event.currentTarget.currentTime = initialTimeMs / 1000; }}
            className="aspect-video max-h-[55dvh] w-full">
            {captions.trackUrl && (
              <track key={captions.trackUrl} ref={trackRef} kind="subtitles" src={captions.trackUrl}
                srcLang={captions.trackLang} label={captions.trackLabel} default onLoad={syncTrack} />
            )}
          </video>
        ) : (
          <img src={src} alt={asset.filename} referrerPolicy="no-referrer" onError={() => setFailed(src)} className="aspect-video max-h-[55dvh] w-full object-contain" />
        ) : (
          <div className="grid aspect-video max-h-[45dvh] place-content-center justify-items-center gap-3 px-4 text-center text-(--text-inverse)">
            <PreviewIcon aria-hidden="true" className="size-6" />
            <p role="status">{status}</p>
          </div>
        )}
      </div>
      {video && (
        <CaptionsBar enabled={captionsOn} onToggle={() => setCaptionsOn((value) => !value)}
          language={captions.language} onLanguageChange={captions.setLanguage}
          status={captions.status} error={captions.error} />
      )}
      {video && <TranscriptPanel token={token} asset={asset} videoRef={videoRef} />}
      {(!src || loadFailed || (!original && !video)) && (preview || lookupError) && (
        <Button variant="outline" className="mt-3" onClick={openOriginal} disabled={lookingUp}>Open original</Button>
      )}
    </>
  );
}

function AssetDetails({ token, asset, devices }) {
  const [download, setDownload] = useState('idle');
  const { duration, camera, resolution, location } = readableMetadata(asset);
  const rows = [
    ['Date', displayDate(captureDay(asset.captured_at), true)],
    ['Duration', duration],
    ['Camera', camera || devices.find((device) => device.id === asset.device_id)?.name],
    ['Resolution', resolution],
    ['Location', location],
  ].filter(([, value]) => value);

  useEffect(() => {
    const controller = new AbortController();
    if (download !== 'requested') return;
    mediaRequest(token, `${assetPath(asset.id)}/url?kind=original&download=1`, { signal: controller.signal })
      .then(({ url }) => {
        if (controller.signal.aborted) return;
        const href = presignedUrl(url);
        if (!href) throw new Error('Invalid download URL');
        const link = document.createElement('a');
        link.href = href;
        link.download = asset.filename;
        link.referrerPolicy = 'no-referrer';
        link.click();
        setDownload('idle');
      })
      .catch(() => { if (!controller.signal.aborted) setDownload('failed'); });
    return () => controller.abort();
  }, [download, token, asset.id, asset.filename]);

  return (
    <div className="mt-5 flex flex-wrap items-start justify-between gap-4">
      <dl className="flex flex-wrap gap-x-5 gap-y-3">
        {rows.map(([label, value]) => <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm font-medium">{value}</dd>
        </div>)}
      </dl>
      <div className="flex flex-wrap gap-2">
        <CopyLink path={assetLink(asset)} />
        <Button onClick={() => setDownload('requested')} disabled={download === 'requested'}>
          <Download aria-hidden="true" /> {download === 'requested' ? 'Preparing download…' : 'Download original'}
        </Button>
        {download === 'failed' && <p role="alert" className="mt-1 text-sm">Could not start download.</p>}
      </div>
    </div>
  );
}

function ClipNotes({ token, assetId }) {
  const [note, setNote] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const path = `${assetPath(assetId)}/note`;
  const accessToken = useRef(token);

  useEffect(() => { accessToken.current = token; }, [token]);
  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(accessToken.current, path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setNote(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [path, attempt]);

  return (
    <section className="mt-5 border-t border-border pt-3">
      <h2 className="text-base font-semibold">Notes</h2>
      {error && <div className="mt-2 flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-destructive">Could not load notes.</p>
        <Button size="sm" variant="ghost" onClick={() => { setError(false); setAttempt(attempt + 1); }}>Try again</Button>
      </div>}
      {!note && !error && <p role="status" className="mt-2 text-sm text-muted-foreground">Loading notes…</p>}
      {note && <>
        {note.title && <p className="mt-2 font-medium wrap-anywhere">{note.title}</p>}
        {note.auto_summary && <p className="mt-1 max-w-prose text-sm leading-relaxed wrap-anywhere">{note.auto_summary}</p>}
        <NoteEditor token={token} path={path} note={note} label="Your note" onSave={setNote} />
      </>}
    </section>
  );
}

export default function MediaViewer({ token, asset, devices, close, previous, next, initialTimeMs, seekKey, navigationBusy, navigationError, loaded }) {
  const video = asset.media_type === 'video';

  function navigate(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLMediaElement
      || event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    const action = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : null;
    if (action) {
      event.preventDefault();
      action();
    }
  }

  return (
    <Dialog defaultOpen container={document.getElementById('media-app')} closeOnOutsidePress={false} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent onKeyDown={navigate} initialFocus="#media-close-viewer" showCloseButton={false} className="max-w-4xl">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-mono text-xs tracking-wide text-muted-foreground uppercase">{video ? 'Video' : 'Photo'}</p>
            <DialogTitle className="mt-1 break-all text-xl font-semibold">{asset.filename}</DialogTitle>
          </div>
          <div className="flex gap-0.5">
            <Button variant="ghost" size="icon" aria-label="Previous item" aria-keyshortcuts="ArrowLeft" onClick={previous} disabled={!previous}><ChevronLeft aria-hidden="true" /></Button>
            <Button variant="ghost" size="icon" aria-label="Next item" aria-keyshortcuts="ArrowRight" onClick={next} disabled={!next}><ChevronRight aria-hidden="true" /></Button>
            <DialogClose id="media-close-viewer" variant="ghost" size="icon" aria-label="Close viewer"><X aria-hidden="true" /></DialogClose>
          </div>
        </div>
        {navigationBusy && <p role="status" className="text-sm text-muted-foreground">Opening moment…</p>}
        {navigationError && <p role="alert" className="text-sm text-destructive">Could not open that moment.</p>}
        <AssetPreview key={`preview-${asset.id}`} token={token} asset={asset} video={video} loaded={loaded} initialTimeMs={initialTimeMs} seekKey={seekKey} />
        <AssetDetails key={`details-${asset.id}`} token={token} asset={asset} devices={devices} />
        <CollectionPicker key={`collection-${asset.id}`} token={token} assetId={asset.id} />
        <ClipPeople key={`people-${asset.id}`} token={token} assetId={asset.id} />
        <ClipNotes key={asset.id} token={token} assetId={asset.id} />
      </DialogContent>
    </Dialog>
  );
}
