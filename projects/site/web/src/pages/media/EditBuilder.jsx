import { useEffect, useRef, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Checkbox } from '@jasonkeung/design-system/checkbox';
import { Input } from '@jasonkeung/design-system/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@jasonkeung/design-system/select';
import { mediaRequest } from './api';

const languages = { original: 'Original', en: 'English (en)', 'zh-Hant': 'Traditional Chinese (zh-Hant)', vi: 'Vietnamese (vi)' };
const qualities = { proxy: '720p proxy', original: 'Original' };
const maxClips = 100;

function clipTime(ms) {
  const minutes = Math.floor(ms / 60000);
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const fraction = String(ms % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${minutes}:${seconds}.${fraction}` : `${minutes}:${seconds}`;
}

function parseClipTime(value) {
  const parts = /^(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!parts) return NaN;
  const ms = Number(parts[1]) * 60000 + Number(parts[2]) * 1000 + Number((parts[3] || '').padEnd(3, '0'));
  return Number.isSafeInteger(ms) ? ms : NaN;
}

function assetDuration(asset) {
  const seconds = asset.metadata?.duration_sec;
  return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds * 1000) : null;
}

function proxyReady(asset) {
  return asset.derivatives?.proxy?.status === 'ready';
}

function BuilderSelect({ label, value, options, onChange, disabled }) {
  return (
    <div className="grid gap-1">
      <span>{label}</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label}><SelectValue>{options[value]}</SelectValue></SelectTrigger>
        <SelectContent>
          {Object.entries(options).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export default function EditBuilder({ token, onCancel, onCreated }) {
  const [title, setTitle] = useState('');
  const [quality, setQuality] = useState('proxy');
  const [enabled, setEnabled] = useState(true);
  const [burnIn, setBurnIn] = useState(false);
  const [language, setLanguage] = useState('original');
  const [excludeBackground, setExcludeBackground] = useState(true);
  const [clips, setClips] = useState([]);
  const [videos, setVideos] = useState([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [nextPage, setNextPage] = useState(null);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pickerError, setPickerError] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const nextClipId = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, `/assets?media_type=video&limit=20&offset=${nextOffset}`, { signal: controller.signal })
      .then(({ assets, next_offset }) => {
        if (controller.signal.aborted) return;
        setVideos((items) => [...items, ...assets.filter((asset) => !items.some((item) => item.id === asset.id))]);
        setNextPage(next_offset);
        setPickerError(false);
      })
      .catch(() => { if (!controller.signal.aborted) setPickerError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, nextOffset, page]);

  const windows = clips.map(({ asset, start, end }) => {
    const start_ms = parseClipTime(start);
    const end_ms = parseClipTime(end);
    const duration = assetDuration(asset);
    const valid = start_ms >= 0 && end_ms > start_ms && (duration === null || end_ms <= duration);
    return { asset_id: asset.id, start_ms, end_ms, valid };
  });
  const total = windows.reduce((sum, clip) => sum + (clip.valid ? clip.end_ms - clip.start_ms : 0), 0);

  function addClip(asset) {
    const id = nextClipId.current++;
    const clip = { id, asset, start: '0:00', end: clipTime(assetDuration(asset) ?? 10000) };
    setClips((items) => [...items, clip]);
  }

  function updateTime(id, field, value) {
    setClips((items) => items.map((item) => item.id === id ? { ...item, [field]: value } : item));
  }

  function moveClip(index, delta) {
    setClips((items) => {
      const updated = [...items];
      [updated[index], updated[index + delta]] = [updated[index + delta], updated[index]];
      return updated;
    });
  }

  function loadVideos(offset) {
    setLoading(true);
    setPickerError(false);
    setNextOffset(offset);
    setPage((value) => value + 1);
  }

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    if (!title.trim()) {
      setSubmitError('Enter an edit title.');
      event.currentTarget.elements.title.focus();
      return;
    }
    if (!windows.length || windows.some((clip) => !clip.valid)) {
      setSubmitError('Add at least one clip and check the start and end times.');
      event.currentTarget.querySelector('[aria-invalid=true]')?.focus();
      return;
    }
    if (quality === 'proxy' && clips.some(({ asset }) => !proxyReady(asset))) {
      setSubmitError('Choose Original quality or remove clips whose proxies are pending.');
      return;
    }

    setSubmitting(true);
    setSubmitError('');
    try {
      const edit = await mediaRequest(token, '/edits', {
        method: 'POST',
        body: {
          title: title.trim(),
          quality,
          clips: windows.map(({ asset_id, start_ms, end_ms }) => ({ asset_id, start_ms, end_ms })),
          captions: { enabled, burn_in: enabled && burnIn, language: language === 'original' ? null : language, exclude_background: excludeBackground },
        },
      });
      onCreated(edit);
    } catch {
      setSubmitError('Could not queue the edit. Try again.');
      setSubmitting(false);
    }
  }

  return (
    <Card className="mt-6 p-4 sm:p-6">
      <form aria-label="New edit" onSubmit={submit}>
        <fieldset disabled={submitting} className="grid min-w-0 gap-5">
          <legend className="mb-4 text-xl font-semibold">New edit</legend>
          <label className="grid gap-1">
            Title
            <Input required maxLength={200} name="title" value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <BuilderSelect label="Quality" value={quality} options={qualities} onChange={setQuality} disabled={submitting} />
          <section aria-label="Video picker" className="grid gap-2">
            <h2 className="font-semibold">Videos</h2>
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border">
              {videos.map((asset) => {
                const unavailable = quality === 'proxy' && !proxyReady(asset);
                const length = assetDuration(asset);
                return (
                  <li key={asset.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                    <div className="min-w-0">
                      <p className="break-all">{asset.filename}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {length === null ? 'Duration unknown' : clipTime(length)}
                        {unavailable && ' · Proxy unavailable'}
                      </p>
                    </div>
                    <Button type="button" size="sm" variant="outline" aria-label={`Add clip from ${asset.filename}`}
                      disabled={unavailable || clips.length >= maxClips} onClick={() => addClip(asset)}>Add clip</Button>
                  </li>
                );
              })}
            </ul>
            {loading && <p role="status">Loading videos…</p>}
            {pickerError && <p role="alert">Could not load videos.</p>}
            {!loading && !pickerError && !videos.length && <p className="text-muted-foreground">No videos found.</p>}
            {pickerError ? (
              <Button type="button" variant="outline" className="justify-self-start" onClick={() => loadVideos(nextOffset)}>Retry loading videos</Button>
            ) : nextPage !== null && (
              <Button type="button" variant="outline" className="justify-self-start" disabled={loading} onClick={() => loadVideos(nextPage)}>Load more videos</Button>
            )}
          </section>
          <section aria-label="Clip order" className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-semibold">Clips</h2>
              <p className="font-mono text-sm tabular-nums">Total runtime {clipTime(total)}</p>
            </div>
            {clips.length === maxClips && <p className="text-sm text-muted-foreground">100 clip limit reached.</p>}
            {!clips.length && <p className="text-sm text-muted-foreground">Add videos to set the playback order.</p>}
            <ol className="grid gap-2">
              {clips.map(({ id, asset, start, end }, index) => {
                const invalid = !windows[index].valid;
                const hintId = `edit-clip-${id}-error`;
                const maxTime = assetDuration(asset);
                return (
                  <li key={id} className="grid gap-2 rounded-md border border-border p-3">
                    <p className="break-all font-medium">{index + 1}. {asset.filename}</p>
                    <div className="flex flex-wrap items-end gap-2">
                      {[['start', start], ['end', end]].map(([field, value]) => (
                        <label key={field} className="grid w-28 gap-1 text-sm">
                          {field === 'start' ? 'Start' : 'End'}
                          <Input className="font-mono tabular-nums" name={`clip-${id}-${field}`} required
                            value={value} placeholder="MM:SS" aria-invalid={invalid || undefined}
                            aria-describedby={invalid ? hintId : undefined}
                            onChange={(event) => updateTime(id, field, event.target.value)} />
                        </label>
                      ))}
                      <div className="flex flex-wrap gap-1">
                        <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => moveClip(index, -1)}>Move up</Button>
                        <Button type="button" size="sm" variant="ghost" disabled={index === clips.length - 1} onClick={() => moveClip(index, 1)}>Move down</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setClips((items) => items.filter((item) => item.id !== id))}>Remove</Button>
                      </div>
                    </div>
                    {invalid && <p id={hintId} className="text-sm text-destructive">Use MM:SS and set End after Start{maxTime === null ? '.' : ` and at or before ${clipTime(maxTime)}.`}</p>}
                    {quality === 'proxy' && !proxyReady(asset) && <p className="text-sm text-destructive">Proxy unavailable for this clip.</p>}
                  </li>
                );
              })}
            </ol>
          </section>
          <fieldset className="grid gap-2">
            <legend className="mb-2 font-semibold">Caption options</legend>
            <label className="flex items-center gap-2"><Checkbox checked={enabled} onCheckedChange={setEnabled} disabled={submitting} /> Include captions</label>
            <label className="flex items-center gap-2"><Checkbox checked={burnIn} onCheckedChange={setBurnIn} disabled={!enabled || submitting} /> Burn in captions</label>
            <label className="flex items-center gap-2"><Checkbox checked={excludeBackground} onCheckedChange={setExcludeBackground} disabled={!enabled || submitting} /> Exclude background speech</label>
            <BuilderSelect label="Caption language" value={language} options={languages} onChange={setLanguage} disabled={!enabled || submitting} />
          </fieldset>
          {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={submitting}>{submitting ? 'Queueing edit…' : 'Queue edit'}</Button>
            <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>Cancel</Button>
          </div>
        </fieldset>
      </form>
    </Card>
  );
}
