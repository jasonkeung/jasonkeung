import { useEffect, useRef, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Field, FieldLabel } from '@jasonkeung/design-system/field';
import { Input } from '@jasonkeung/design-system/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@jasonkeung/design-system/select';
import { assetPath, mediaRequest } from './api';
import { formatTimestamp } from './format';

function SpeakerSelect({ label, speakerId, placeholder, speakers, busy, onAssign, onCreate }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [pendingChoice, setPendingChoice] = useState(null);
  const items = [
    { value: 'unassigned', label: 'Unassigned' },
    ...speakers.map((speaker) => ({ value: speaker.id, label: speaker.name })),
    { value: 'new', label: '+ New person' },
  ];

  async function createPerson(event) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    if (await onCreate(name.trim())) {
      setName('');
      setAdding(false);
    }
  }

  return (
    <div className="min-w-0">
      <Select
        items={items}
        value={adding ? 'new' : pendingChoice ?? (placeholder ? null : speakerId ?? 'unassigned')}
        placeholder={placeholder}
        disabled={busy}
        onValueChange={async (value) => {
          if (value === 'new') setAdding(true);
          else if (value) {
            setAdding(false);
            setPendingChoice(value);
            await onAssign(value === 'unassigned' ? null : value);
            setPendingChoice(null);
          }
        }}
      >
        <SelectTrigger aria-label={label} className="min-h-8 max-w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {adding && (
        <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={createPerson}>
          <Field name="new-person">
            <FieldLabel>New person name</FieldLabel>
            <Input required maxLength={100} value={name} onValueChange={setName} disabled={busy} />
          </Field>
          <Button size="sm" type="submit" disabled={busy || !name.trim()}>Add and assign</Button>
          <Button size="sm" variant="ghost" onClick={() => setAdding(false)} disabled={busy}>Cancel</Button>
        </form>
      )}
    </div>
  );
}

function VoiceRow({ cluster, hasUnassignedLines, onPreview, ...selectorProps }) {
  const [selected, setSelected] = useState(0);
  const index = selected % (cluster.previews.length || 1);
  const preview = cluster.previews[index];
  const count = cluster.utterance_count;
  const placeholder = cluster.mixed ? 'Mixed assignments'
    : cluster.speaker_id && hasUnassignedLines ? 'Some lines unassigned' : undefined;
  return (
    <li className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,16rem)] sm:items-start">
      <div className="min-w-0">
        <p className="font-medium">{cluster.display_label} · {count} {count === 1 ? 'line' : 'lines'}</p>
        {preview && (
          <>
            <p className="mt-1 line-clamp-2 text-muted-foreground">“{preview.text}”</p>
            <div className="mt-1 flex flex-wrap gap-1">
              <Button size="sm" variant="outline" aria-label={`Play ${cluster.display_label} preview`} onClick={() => onPreview(preview)}>Play</Button>
              {cluster.previews.length > 1 && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Next clip for ${cluster.display_label}`}
                  onClick={() => {
                    const next = (index + 1) % cluster.previews.length;
                    setSelected(next);
                    onPreview(cluster.previews[next]);
                  }}
                >
                  Next clip
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      <div className="grid justify-items-start gap-2">
        {!cluster.speaker_id && cluster.suggested_speaker && (
          <Button size="sm" variant="outline" disabled={selectorProps.busy}
            onClick={() => selectorProps.onAssign(cluster.suggested_speaker.id)}>
            Confirm {cluster.suggested_speaker.name}
          </Button>
        )}
        <SpeakerSelect
          label={`Person for ${cluster.display_label}`}
          speakerId={cluster.speaker_id}
          placeholder={placeholder}
          {...selectorProps}
        />
      </div>
    </li>
  );
}

async function loadTranscript(token, path, signal) {
  const [transcript, { speakers }, { clusters }] = await Promise.all([
    mediaRequest(token, `${path}/transcript?include_background=true`, { signal }),
    mediaRequest(token, '/speakers', { signal }),
    mediaRequest(token, `${path}/speaker-clusters`, { signal }),
  ]);
  return { utterances: transcript.utterances, speakers, clusters };
}

function stopPreview(previewRef) {
  const preview = previewRef.current;
  if (!preview) return;
  clearTimeout(preview.timer);
  preview.video.pause();
  previewRef.current = null;
}

function TranscriptContents({ token, assetId, videoRef }) {
  const path = assetPath(assetId);
  const [transcript, setTranscript] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('');
  const previewRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    loadTranscript(token, path, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setTranscript(data); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load the transcript.'); });
    return () => {
      controller.abort();
      stopPreview(previewRef);
    };
  }, [token, path]);

  function seek(ms) {
    stopPreview(previewRef);
    if (videoRef.current) videoRef.current.currentTime = ms / 1000;
  }

  function playPreview(preview) {
    seek(preview.start_ms);
    const video = videoRef.current;
    if (!video) return;
    const timer = setTimeout(() => stopPreview(previewRef), Math.min(4000, preview.end_ms - preview.start_ms + 300));
    previewRef.current = { timer, video };
    video.play()?.catch(() => {
      if (previewRef.current?.timer === timer) {
        stopPreview(previewRef);
        setError('Could not play the voice preview.');
      }
    });
  }

  async function update(pathname, body, name) {
    setBusy(true);
    setError(null);
    setStatus('');
    let created;
    let updated = false;
    try {
      if (name) {
        created = await mediaRequest(token, '/speakers', { method: 'POST', body: { name } });
        body = { ...body, speaker_id: created.id };
        setTranscript((current) => ({ ...current, speakers: [...current.speakers, created] }));
      }
      const result = await mediaRequest(token, pathname, { method: 'PATCH', body });
      updated = true;
      if (result.protected_count) {
        const count = result.protected_count;
        setStatus(`${count} manually edited ${count === 1 ? 'line was' : 'lines were'} kept.`);
      }
      setTranscript(await loadTranscript(token, path));
      return true;
    } catch {
      if (updated) setError('Change saved. Could not reload the transcript.');
      else if (created) setError('Person added. Could not assign them to the transcript.');
      else setError('Could not update the transcript.');
      return updated || Boolean(created);
    } finally {
      setBusy(false);
    }
  }

  const people = new Map(transcript?.speakers.map((speaker) => [speaker.id, speaker.name]));
  const voices = new Map(transcript?.clusters.map((cluster) => [cluster.diarization_label, cluster.display_label]));
  const unassignedVoices = new Set(transcript?.utterances
    .filter((line) => !line.is_background && !line.speaker_id)
    .map((line) => line.diarization_label || 'SPEAKER_00'));

  return (
    <div className="mt-2">
      {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
      {status && <p role="status" className="mb-2 text-sm text-muted-foreground">{status}</p>}
      {!error && transcript === null && <p role="status" className="text-sm text-muted-foreground">Loading transcript…</p>}
      {transcript?.clusters.length > 0 && (
        <Card className="mb-4 gap-1 px-4 py-3 shadow-none">
          <h3 className="font-semibold">Voices in this video</h3>
          <ul className="divide-y divide-border">
            {transcript.clusters.map((cluster) => (
              <VoiceRow
                key={cluster.diarization_label}
                cluster={cluster}
                hasUnassignedLines={unassignedVoices.has(cluster.diarization_label)}
                speakers={transcript.speakers}
                busy={busy}
                onPreview={playPreview}
                onAssign={(speaker_id) => update(`${path}/speaker-clusters`, { diarization_label: cluster.diarization_label, speaker_id })}
                onCreate={(name) => update(`${path}/speaker-clusters`, { diarization_label: cluster.diarization_label }, name)}
              />
            ))}
          </ul>
        </Card>
      )}
      {transcript && (
        <ul className="space-y-3">
          {transcript.utterances.map((utterance) => {
            const linePath = `/utterances/${utterance.id}`;
            const timestamp = formatTimestamp(utterance.start_ms);
            const isEditing = editing === utterance.id;
            const label = people.get(utterance.speaker_id) ??
              (utterance.speaker_id ? utterance.speaker : voices.get(utterance.diarization_label || 'SPEAKER_00'));
            return (
              <li key={utterance.id} className={utterance.is_background ? 'text-muted-foreground' : ''}>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => seek(utterance.start_ms)} className="min-h-8 px-1 font-mono text-xs text-muted-foreground underline">
                    {timestamp}
                  </Button>
                  {label && <span className="text-xs text-muted-foreground">{label}</span>}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-8 text-xs text-muted-foreground"
                    aria-label={`Edit speaker at ${timestamp}`}
                    aria-expanded={isEditing}
                    onClick={() => setEditing(isEditing ? null : utterance.id)}
                  >
                    {isEditing ? 'Done' : 'Edit'}
                  </Button>
                  <Button size="sm" variant="ghost" className="min-h-8 text-xs" disabled={busy} onClick={() => update(linePath, { is_background: !utterance.is_background })}>
                    {utterance.is_background ? 'Background' : 'Main voice'}
                  </Button>
                </div>
                {isEditing && (
                  <SpeakerSelect
                    label={`Person speaking at ${timestamp}`}
                    speakerId={utterance.speaker_id}
                    speakers={transcript.speakers}
                    busy={busy}
                    onAssign={(speaker_id) => update(linePath, { speaker_id })}
                    onCreate={(name) => update(linePath, {}, name)}
                  />
                )}
                <p className="mt-1">{utterance.text}</p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function TranscriptPanel({ token, asset, videoRef }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="mt-5 border-t border-border pt-3 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer">Transcript</summary>
      {open && <TranscriptContents key={asset.id} token={token} assetId={asset.id} videoRef={videoRef} />}
    </details>
  );
}
