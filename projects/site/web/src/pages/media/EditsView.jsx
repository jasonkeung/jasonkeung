import { useEffect, useRef, useState } from 'react';
import { Download, Film, Play, RefreshCw, Scissors, X } from 'lucide-react';
import { Card } from '@jasonkeung/design-system/card';
import { editPath, mediaRequest, presignedUrl } from './api';
import { captureDay, displayDate, formatTimestamp } from './format';
import { useCaptions, useSyncVideoTrack } from './captions';
import CaptionsBar from './CaptionsBar';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';
import { Button } from '@jasonkeung/design-system/button';

const statusStyles = {
  queued: 'bg-muted text-muted-foreground',
  rendering: 'bg-(--state-info) text-white',
  ready: 'bg-(--state-success) text-white',
  failed: 'bg-(--state-danger) text-white',
};

function StatusPill({ status }) {
  return (
    <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs ${statusStyles[status] || statusStyles.queued}`}>
      {status}
    </span>
  );
}

function editStats(edit) {
  const clips = edit.instructions?.clips || [];
  const durationMs = clips.reduce((sum, clip) => sum + Math.max(0, clip.end_ms - clip.start_ms), 0);
  return { clipCount: clips.length, durationMs };
}

function EditPlayer({ token, edit, close }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [download, setDownload] = useState('idle');
  const videoRef = useRef(null);
  const trackRef = useRef(null);
  const captions = useCaptions(token, `${editPath(edit.id)}/captions`, captionsOn);
  const outputUrl = presignedUrl(detail?.output_url);
  const syncTrack = useSyncVideoTrack(videoRef, trackRef, captionsOn, captions.trackUrl, outputUrl);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, editPath(edit.id), { signal: controller.signal })
      .then((item) => { if (!controller.signal.aborted) setDetail(item); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token, edit.id]);

  async function downloadMp4() {
    setDownload('requested');
    try {
      const { url } = await mediaRequest(token, `${editPath(edit.id)}/url?download=1`);
      const href = presignedUrl(url);
      if (!href) throw new Error('Invalid download URL');
      const link = document.createElement('a');
      link.href = href;
      link.download = 'render.mp4';
      link.referrerPolicy = 'no-referrer';
      link.click();
      setDownload('idle');
    } catch {
      setDownload('failed');
    }
  }

  return (
    <Dialog defaultOpen container={document.getElementById('media-app')} closeOnOutsidePress={false} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent initialFocus="#media-close-edit" showCloseButton={false} className="max-w-4xl">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-mono text-xs tracking-wide text-muted-foreground uppercase">Edit</p>
            <DialogTitle className="mt-1 break-all text-xl font-semibold">{edit.title || 'Untitled cut'}</DialogTitle>
          </div>
          <DialogClose id="media-close-edit" variant="ghost" size="icon" aria-label="Close player"><X aria-hidden="true" /></DialogClose>
        </div>
        <div className="mt-4 overflow-hidden rounded-xl bg-(--surface-inverse)">
          {outputUrl ? (
            <video key={outputUrl} ref={videoRef} src={outputUrl} controls playsInline preload="auto" aria-label={edit.title || 'Untitled cut'}
              className="aspect-video max-h-[55dvh] w-full">
              {captions.trackUrl && (
                <track key={captions.trackUrl} ref={trackRef} kind="subtitles" src={captions.trackUrl}
                  srcLang={captions.trackLang} label={captions.trackLabel} default onLoad={syncTrack} />
              )}
            </video>
          ) : (
            <div className="grid aspect-video max-h-[45dvh] place-content-center justify-items-center gap-3 px-4 text-center text-(--text-inverse)">
              <Film aria-hidden="true" className="size-6" />
              <p role="status">{error ? 'Could not open this edit.' : 'Opening edit…'}</p>
            </div>
          )}
        </div>
        <CaptionsBar enabled={captionsOn} onToggle={() => setCaptionsOn((value) => !value)}
          language={captions.language} onLanguageChange={captions.setLanguage}
          status={captions.status} error={captions.error} />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button onClick={downloadMp4} disabled={download === 'requested' || !outputUrl}>
            <Download aria-hidden="true" /> {download === 'requested' ? 'Preparing download…' : 'Download MP4'}
          </Button>
          {download === 'failed' && <p role="alert" className="text-sm text-destructive">Could not start download.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function EditsView({ token }) {
  const [edits, setEdits] = useState(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, '/edits', { signal: controller.signal })
      .then(({ edits: rows }) => {
        if (!controller.signal.aborted) { setEdits(rows); setError(false); }
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token, retry]);

  return (
    <div className="pt-8 sm:pt-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-(family-name:--font-display) text-5xl leading-none font-semibold tracking-tight uppercase sm:text-6xl">Edits</h1>
          <p className="mt-2 text-muted-foreground">Cuts your agents have made.</p>
        </div>
        <Button variant="ghost" size="icon" aria-label="Refresh edits" onClick={() => setRetry((value) => value + 1)}
          disabled={!edits && !error} title="Refresh edits"><RefreshCw aria-hidden="true" /></Button>
      </div>
      {error ? (
        <Card className="mt-8 items-start gap-3 p-5">
          <p role="alert">Could not load your edits.</p>
          <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
        </Card>
      ) : !edits ? (
        <p role="status" className="mt-8 text-sm text-muted-foreground">Loading edits…</p>
      ) : edits.length === 0 ? (
        <Card className="mt-8 grid justify-items-center gap-2 border-dashed border-input p-10 text-center shadow-none">
          <Scissors aria-hidden="true" className="size-8 text-(--accent-primary-hover)" />
          <h2 className="text-lg font-semibold">No edits yet</h2>
          <p className="text-sm text-muted-foreground">Edits your agents create will appear here.</p>
        </Card>
      ) : (
        <ul className="mt-6 divide-y divide-border">
          {edits.map((edit) => {
            const { clipCount, durationMs } = editStats(edit);
            const ready = edit.status === 'ready';
            return (
              <li key={edit.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{edit.title || 'Untitled cut'}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <StatusPill status={edit.status} />
                    <span>{clipCount} clip{clipCount === 1 ? '' : 's'}</span>
                    <span>{formatTimestamp(durationMs)}</span>
                    <span>{displayDate(captureDay(edit.created_at), true)}</span>
                  </p>
                </div>
                {ready && <Button size="sm" onClick={() => setOpen(edit)}><Play aria-hidden="true" /> Play</Button>}
              </li>
            );
          })}
        </ul>
      )}
      {open && <EditPlayer token={token} edit={open} close={() => setOpen(null)} />}
    </div>
  );
}
