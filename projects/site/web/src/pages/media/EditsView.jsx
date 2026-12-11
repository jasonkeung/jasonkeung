import { useEffect, useRef, useState } from 'react';
import { Download, Film, Play, Plus, RefreshCw, Scissors, X } from 'lucide-react';
import { Card } from '@jasonkeung/design-system/card';
import { editPath, mediaRequest, presignedUrl } from './api';
import { captureDay, displayDate, formatTimestamp } from './format';
import { useCaptions, useSyncVideoTrack } from './captions';
import CaptionsBar from './CaptionsBar';
import CopyLink from './CopyLink';
import ShareEdit from './ShareEdit';
import { editLink, useMediaRoute } from './routes';
import EditBuilder from './EditBuilder';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@jasonkeung/design-system/dialog';
import { Button } from '@jasonkeung/design-system/button';

const sharingLabels = { private: 'Private', link: 'Anyone with the link', public: 'Public' };

const statusStyles = {
  draft: 'bg-muted text-muted-foreground',
  queued: 'bg-muted text-muted-foreground',
  rendering: 'bg-(--state-info) text-white',
  ready: 'bg-(--state-success) text-white',
  failed: 'bg-(--state-danger) text-white',
};

function isPending({ status }) {
  return ['draft', 'queued', 'rendering'].includes(status);
}

function StatusPill({ status }) {
  return (
    <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs ${statusStyles[status] || statusStyles.queued}`}>
      {status === 'draft' ? 'Awaiting upload' : status}
    </span>
  );
}

function editStats(edit) {
  const clips = edit.instructions?.clips || [];
  const durationMs = Number.isFinite(edit.duration_ms) && edit.duration_ms > 0
    ? edit.duration_ms
    : clips.reduce((sum, clip) => sum + Math.max(0, clip.end_ms - clip.start_ms), 0);
  return { clipCount: clips.length, durationMs };
}

function EditVideo({ edit, outputUrl, error, videoRef, children }) {
  return (
    <div className="mt-4 overflow-hidden rounded-xl bg-(--surface-inverse)">
      {outputUrl ? (
        <video key={outputUrl} ref={videoRef} src={outputUrl} controls playsInline preload="auto" aria-label={edit.title || 'Untitled cut'}
          className="aspect-video max-h-[55dvh] w-full">
          {children}
        </video>
      ) : (
        <div className="grid aspect-video max-h-[45dvh] place-content-center justify-items-center gap-3 px-4 text-center text-(--text-inverse)">
          <Film aria-hidden="true" className="size-6" />
          <p role="status">{error ? 'Could not open this edit.' : edit.status && edit.status !== 'ready' ? <StatusPill status={edit.status} /> : 'Opening edit…'}</p>
        </div>
      )}
    </div>
  );
}

function CaptionedEditVideo({ token, edit, outputUrl, error }) {
  const [captionsOn, setCaptionsOn] = useState(false);
  const videoRef = useRef(null);
  const trackRef = useRef(null);
  const captions = useCaptions(token, `${editPath(edit.id)}/captions`, captionsOn);
  const syncTrack = useSyncVideoTrack(videoRef, trackRef, captionsOn, captions.trackUrl, outputUrl);

  return (
    <>
      <EditVideo edit={edit} outputUrl={outputUrl} error={error} videoRef={videoRef}>
        {captions.trackUrl && (
          <track key={captions.trackUrl} ref={trackRef} kind="subtitles" src={captions.trackUrl}
            srcLang={captions.trackLang} label={captions.trackLabel} default onLoad={syncTrack} />
        )}
      </EditVideo>
      <CaptionsBar enabled={captionsOn} onToggle={() => setCaptionsOn((value) => !value)}
        language={captions.language} onLanguageChange={captions.setLanguage}
        status={captions.status} error={captions.error} />
    </>
  );
}

function EditPlayer({ token, editId, summary, close, onSharingChange }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(false);
  const [download, setDownload] = useState('idle');
  const edit = detail ?? summary ?? { id: editId };
  const outputUrl = presignedUrl(detail?.output_url);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      try {
        const item = await mediaRequest(token, editPath(editId), { signal: controller.signal });
        if (controller.signal.aborted) return;
        setDetail(item);
        setError(false);
        if (isPending(item)) timer = setTimeout(load, 4000);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [token, editId]);

  async function downloadMp4() {
    setDownload('requested');
    try {
      const { url } = await mediaRequest(token, `${editPath(edit.id)}/url?download=1`);
      const href = presignedUrl(url);
      if (!href) throw new Error('Invalid download URL');
      const link = document.createElement('a');
      link.href = href;
      link.download = edit.instructions?.source === 'external' ? 'render_external.mp4' : 'render.mp4';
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
            <DialogTitle className="mt-1 break-all text-xl font-semibold">{edit.title || (error ? 'Edit unavailable' : !detail && !summary ? 'Opening edit…' : 'Untitled cut')}</DialogTitle>
          </div>
          <DialogClose id="media-close-edit" variant="ghost" size="icon" aria-label="Close player"><X aria-hidden="true" /></DialogClose>
        </div>
        {edit.instructions?.clips?.length > 0 ? (
          <CaptionedEditVideo token={token} edit={edit} outputUrl={outputUrl} error={error} />
        ) : (
          <EditVideo edit={edit} outputUrl={outputUrl} error={error} />
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {edit.status === 'ready' && <ShareEdit token={token} edit={edit} onSaved={onSharingChange} />}
          <div className="flex items-center gap-2">
            <CopyLink path={editLink(editId)} />
            <span className="text-xs text-muted-foreground">Owner only</span>
          </div>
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
  const { itemId, openItem, closeItem } = useMediaRoute();
  const [building, setBuilding] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const listRevision = useRef(0);
  const newEditButton = useRef(null);
  const rendering = edits?.some(isPending) ?? false;

  useEffect(() => {
    const controller = new AbortController();
    const revision = ++listRevision.current;
    mediaRequest(token, '/edits', { signal: controller.signal })
      .then(({ edits: rows }) => {
        if (!controller.signal.aborted && revision === listRevision.current) {
          setEdits(rows);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && revision === listRevision.current) setError(true);
      });
    return () => controller.abort();
  }, [token, retry]);

  useEffect(() => {
    if (!rendering) return;
    const controller = new AbortController();
    let pending = false;
    const interval = setInterval(async () => {
      if (pending) return;
      pending = true;
      const revision = ++listRevision.current;
      try {
        const { edits: rows } = await mediaRequest(token, '/edits', { signal: controller.signal });
        if (!controller.signal.aborted && revision === listRevision.current) {
          setEdits(rows);
          setError(false);
        }
      } catch {
        // Keep the last known statuses and retry on the next interval.
      } finally {
        pending = false;
      }
    }, 4000);
    return () => {
      clearInterval(interval);
      controller.abort();
    };
  }, [token, rendering]);

  function onSharingChange(id, mode) {
    setEdits((rows) => rows?.map((row) => row.id === id ? { ...row, sharing_mode: mode } : row) ?? null);
  }

  function closeBuilder() {
    setBuilding(false);
    newEditButton.current?.focus();
  }

  function editCreated(edit) {
    listRevision.current += 1;
    setEdits((rows) => [edit, ...(rows || []).filter((row) => row.id !== edit.id)]);
    setError(false);
    closeBuilder();
    setAnnouncement('Edit queued for rendering.');
  }

  return (
    <div className="pt-8 sm:pt-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-(family-name:--font-display) text-5xl leading-none font-semibold tracking-tight uppercase sm:text-6xl">Edits</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" aria-label="Refresh edits" onClick={() => setRetry((value) => value + 1)}
            disabled={!edits && !error} title="Refresh edits"><RefreshCw aria-hidden="true" /></Button>
          <Button ref={newEditButton} aria-expanded={building} onClick={() => { setAnnouncement(''); setBuilding(true); }}>
            <Plus aria-hidden="true" /> New edit
          </Button>
        </div>
      </div>
      <p role="status" className="sr-only">{announcement}</p>
      {building && <EditBuilder token={token} onCancel={closeBuilder} onCreated={editCreated} />}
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
                    {ready && edit.sharing_mode && (
                      <span>{sharingLabels[edit.sharing_mode]}</span>
                    )}
                    {clipCount > 0 && <span>{clipCount} clip{clipCount === 1 ? '' : 's'}</span>}
                    {clipCount === 0 && edit.instructions?.source === 'external' && <span>External render</span>}
                    {durationMs > 0 && <span>{formatTimestamp(durationMs)}</span>}
                    <span>{displayDate(captureDay(edit.created_at), true)}</span>
                  </p>
                </div>
                {ready ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <ShareEdit token={token} edit={edit} onSaved={onSharingChange} />
                    <Button size="sm" onClick={() => openItem(editLink(edit.id))}><Play aria-hidden="true" /> Play</Button>
                  </div>
                ) : <CopyLink path={editLink(edit.id)} />}
              </li>
            );
          })}
        </ul>
      )}
      {itemId && <EditPlayer key={itemId} token={token} editId={itemId}
        summary={edits?.find((row) => row.id === itemId)} close={closeItem} onSharingChange={onSharingChange} />}
    </div>
  );
}
