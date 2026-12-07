import { useEffect, useRef, useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Field, FieldLabel } from '@jasonkeung/design-system/field';
import { Input } from '@jasonkeung/design-system/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@jasonkeung/design-system/select';
import { presignedUrl } from './api';

function VoiceGroup({ group, people, busy, onResolve, onPlay, playing }) {
  const [person, setPerson] = useState(null);
  const [name, setName] = useState('');
  const items = [...people.map(({ id, name }) => ({ value: id, label: name })), { value: 'new', label: '+ New person' }];
  const suggestion = group.suggested_speaker;
  return (
    <li>
      <Card className="gap-4 p-5">
        <h3 className="text-lg font-semibold">
          {group.asset_count === 1 ? 'Voice in 1 video' : `Same voice in ${group.asset_count} videos`}
        </h3>
        <ul className="divide-y divide-border">
          {group.previews.map((preview) => (
            <li key={preview.sample_id} className="flex items-start gap-3 py-2">
              <Button size="sm" variant="outline" disabled={!preview.proxy_url}
                aria-label={`${playing === preview.sample_id ? 'Stop' : 'Play'} preview from ${preview.filename}`}
                onClick={() => onPlay(preview)}>
                {playing === preview.sample_id ? 'Stop' : 'Play'}
              </Button>
              <div className="min-w-0">
                <p className="break-all font-mono text-xs text-muted-foreground">{preview.filename}</p>
                {preview.text && <p className="mt-1 text-sm wrap-anywhere">“{preview.text}”</p>}
              </div>
            </li>
          ))}
        </ul>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (!busy && person && (person !== 'new' || name.trim())) {
            onResolve(group, 'assign', person === 'new' ? { new_speaker_name: name.trim() } : { speaker_id: person });
          }
        }}>
          <Select name="person" items={items} value={person} onValueChange={setPerson}
            placeholder="Choose a person" disabled={busy}>
            <SelectTrigger aria-label="Choose a person" className="max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
          {person === 'new' && (
            <Field name="new-person">
              <FieldLabel>New person name</FieldLabel>
              <Input required maxLength={100} value={name} onValueChange={setName} disabled={busy} />
            </Field>
          )}
          <Button type="submit" disabled={busy || !person || (person === 'new' && !name.trim())}>Assign</Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {suggestion && (
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => onResolve(group, 'assign', { speaker_id: suggestion.id })}>
              Assign to {suggestion.name}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onResolve(group, 'ignore')}>Ignore</Button>
          {group.sample_ids.length > 1 && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onResolve(group, 'split')}>Different people</Button>
          )}
        </div>
      </Card>
    </li>
  );
}

export default function PeopleInbox({ groups, people, busy, notice, error, onResolve, onUndo }) {
  const audio = useRef(null);
  const [playing, setPlaying] = useState(null);
  const [playbackError, setPlaybackError] = useState('');

  useEffect(() => () => {
    audio.current?.pause();
    audio.current = null;
  }, []);

  function play(preview) {
    audio.current?.pause();
    audio.current = null;
    setPlaybackError('');
    const url = presignedUrl(preview.proxy_url);
    if (playing === preview.sample_id || !url) {
      setPlaying(null);
      return;
    }
    const start = preview.start_ms / 1000;
    const end = Math.min(start + 4, preview.end_ms / 1000);
    const clip = new Audio(`${url}#t=${start},${end}`);
    audio.current = clip;
    clip.ontimeupdate = () => {
      if (clip.currentTime >= end) clip.pause();
    };
    clip.onpause = clip.onended = () => {
      if (audio.current === clip) setPlaying(null);
    };
    setPlaying(preview.sample_id);
    clip.play().catch(() => {
      if (audio.current !== clip) return;
      setPlaying(null);
      setPlaybackError('Could not play this preview. Reload the People Inbox and try again.');
    });
  }

  function resolve(group, action, assignment) {
    if (group.sample_ids.includes(playing)) {
      audio.current?.pause();
      setPlaying(null);
    }
    onResolve(group, action, assignment);
  }

  return (
    <section className="mb-6 space-y-3" aria-label="Recurring voices" aria-busy={busy}>
      {notice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted p-3">
          <p role="status">{notice.text}</p>
          {notice.operationId && <Button variant="outline" size="sm" disabled={busy} onClick={onUndo}>Undo</Button>}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {playbackError && <p role="alert" className="text-sm text-destructive">{playbackError}</p>}
      {groups.length > 0 && (
        <>
          <h2 className="text-2xl font-semibold">Recurring voices</h2>
          <ul className="space-y-3">
            {groups.map((group) => (
              <VoiceGroup key={group.group_id} group={group} people={people} busy={busy}
                onResolve={resolve} onPlay={play} playing={playing} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
