import { useEffect, useRef, useState } from 'react';
import { Eye, Film, MessageSquareText, Play, Search } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { presignedUrl } from './api';
import { captureDay, displayDate, formatTimestamp } from './format';

const sources = [['all', 'All'], ['transcript', 'Transcript'], ['visual', 'Visual']];
const sourceDetails = {
  transcript: { label: 'Transcript', Icon: MessageSquareText },
  visual: { label: 'Visual', Icon: Eye },
  annotation: { label: 'Annotation', Icon: MessageSquareText },
};
const grid = 'mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3';

function MomentFrame({ item, timeRange }) {
  const frameRef = useRef(null);
  const videoRef = useRef(null);
  const [near, setNear] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [decoded, setDecoded] = useState(false);
  const [failedFrame, setFailedFrame] = useState(false);
  const [failedVideo, setFailedVideo] = useState(false);
  const [failedThumbnail, setFailedThumbnail] = useState(false);

  const frameUrl = !failedFrame && presignedUrl(item.frame_url);
  const thumbnailUrl = !failedThumbnail && presignedUrl(item.thumbnail_url);
  const proxyUrl = !failedVideo && presignedUrl(item.proxy_url);
  const showVideo = proxyUrl && (hovering || (near && !frameUrl));
  const start = item.start_ms / 1000;
  const frameTime = Math.max(0.1, start);
  const { label, Icon } = sourceDetails[item.source_kind] ?? sourceDetails.annotation;

  useEffect(() => {
    if (!proxyUrl || frameUrl) return;
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }
    const target = frameRef.current;
    if (!target) return;
    const observer = new IntersectionObserver((entries) => {
      setNear(entries.some((entry) => entry.isIntersecting));
    }, { rootMargin: '200px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [proxyUrl, frameUrl]);

  useEffect(() => {
    if (!hovering || !showVideo) return;
    const player = videoRef.current;
    player.currentTime = start;
    player.play()?.catch(() => {});
  }, [hovering, showVideo, start]);

  function stopPreview() {
    if (!hovering) return;
    const player = videoRef.current;
    if (player && !failedVideo) {
      player.pause();
      player.currentTime = start;
    }
    setPlaying(false);
    setHovering(false);
  }

  function preview() {
    if (proxyUrl && window.matchMedia?.('(hover: hover)')?.matches
      && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      setHovering(true);
    }
  }

  function revealFrame(event) {
    const player = event.currentTarget;
    if (!player.seeking && player.readyState >= 2 && player.currentTime >= frameTime - 0.05) setDecoded(true);
  }

  return (
    <span ref={frameRef} className="relative block aspect-video w-full overflow-hidden bg-muted" aria-hidden="true"
      onMouseEnter={preview} onMouseLeave={stopPreview} onClick={stopPreview}>
      {frameUrl || thumbnailUrl ? (
        <img src={frameUrl || thumbnailUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
          onError={() => frameUrl ? setFailedFrame(true) : setFailedThumbnail(true)}
          className="size-full object-cover" />
      ) : (
        <span className="grid size-full place-items-center text-muted-foreground"><Film className="size-6" /></span>
      )}
      {showVideo && (
        <video ref={videoRef} muted playsInline preload="metadata" tabIndex={-1}
          src={proxyUrl + '#t=' + frameTime} poster={!decoded ? thumbnailUrl || undefined : undefined}
          onLoadedMetadata={(event) => {
            const player = event.currentTarget;
            const time = hovering ? start : frameTime;
            if (player.currentTime !== time) player.currentTime = time;
          }}
          onLoadedData={revealFrame} onSeeked={revealFrame}
          onPlaying={() => setPlaying(true)}
          onError={() => { setFailedVideo(true); setPlaying(false); }}
          className={'absolute inset-0 size-full object-cover ' + (playing || (!frameUrl && (decoded || thumbnailUrl)) ? '' : 'invisible')} />
      )}
      <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/70 px-2 py-1 text-xs text-white">
        <Icon className="size-3.5" /> {label}
      </span>
      <span className="absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded-md bg-black/75 px-2 py-1 font-mono text-xs text-white tabular-nums">
        <Play className="size-3 fill-current" /> {timeRange}
      </span>
    </span>
  );
}

function MomentCard({ item, highlight, open }) {
  const timeRange = [formatTimestamp(item.start_ms), formatTimestamp(item.end_ms)].join('–');
  const capture = captureDay(item.captured_at);
  const source = sourceDetails[item.source_kind]?.label;
  const heard = item.source_kind === 'visual' ? item.metadata?.heard_context : null;
  const heardTime = formatTimestamp(heard?.start_ms);
  const heardLine = heard?.text && heardTime ? `Heard at ${heardTime} · “${heard.text}”` : null;
  const people = [['Visible', item.visible_people], ['Heard', item.heard_people]]
    .filter(([, names]) => names?.length)
    .map(([kind, names]) => `${kind}: ${names.map(({ name }) => name).join(', ')}`);
  const label = ['Play moment', item.description, item.filename, timeRange, source, heardLine, ...people].filter(Boolean).join(', ');

  return (
    <button type="button" aria-haspopup="dialog" onClick={open} aria-label={label}
      className="flex h-full w-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-card text-left shadow-(--shadow-xs) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [@media(hover:hover)]:hover:border-ring">
      <MomentFrame item={item} timeRange={timeRange} />
      <span className="flex w-full min-w-0 flex-1 flex-col p-3">
        <span className="line-clamp-2 min-h-[2lh] text-sm leading-relaxed wrap-anywhere">
          {highlight ? item.description.split(highlight).map((part, index) => index % 2 ? (
            <mark key={index} className="rounded-xs bg-(--accent-surface) px-0.5 text-foreground [--accent-surface:color-mix(in_srgb,var(--state-warning)_25%,var(--card))]">{part}</mark>
          ) : part) : item.description}
        </span>
        {people.map((line) => <span key={line} className="mt-1 text-xs text-muted-foreground wrap-anywhere">{line}</span>)}
        {heardLine && <span className="mt-1 line-clamp-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground">{heardLine}</span>}
        <span className="mt-auto flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-2 font-mono text-xs text-muted-foreground tabular-nums">
          <span className="min-w-0 flex-1 truncate" title={item.filename}>{item.filename}</span>
          {capture && <span>{displayDate(capture)}</span>}
        </span>
      </span>
    </button>
  );
}

export default function SearchResults({ search, onSearch, openMoment, momentBusy, openingError }) {
  const { query, results, source, loading, error } = search;
  const words = query.match(/[\p{L}\p{N}\p{M}]+/gu);
  const highlight = words && new RegExp('(' + words.sort((a, b) => b.length - a.length).join('|') + ')', 'giu');

  return (
    <section className="mt-6 min-w-0" aria-labelledby="media-search-results">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="media-search-results" className="min-w-0 font-(family-name:--font-display) text-2xl font-semibold tracking-tight uppercase wrap-anywhere">
            Results for “{query}”
          </h2>
          {results && (
            <div role="status" className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground tabular-nums">
              <span>{results.length} moment{results.length === 1 ? '' : 's'}</span>
            </div>
          )}
        </div>
        <div role="group" aria-label="Search result source" className="flex flex-wrap gap-1">
          {sources.map(([value, label]) => (
            <Button key={value} size="sm" variant={source === value ? 'secondary' : 'ghost'}
              className="rounded-full px-4" aria-pressed={source === value}
              onClick={() => { if (source !== value) onSearch(query, value); }}>
              {label}
            </Button>
          ))}
        </div>
      </div>
      {loading && (
        <>
          <p role="status" className="sr-only">Searching your library…</p>
          <div className={grid} aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="overflow-hidden rounded-xl border border-border bg-card motion-safe:animate-pulse">
                <div className="aspect-video bg-muted" />
                <div className="space-y-2 p-3">
                  <div className="h-3.5 w-3/4 rounded-sm bg-muted" />
                  <div className="h-3.5 w-1/2 rounded-sm bg-muted" />
                  <div className="mt-3 h-3 w-1/3 rounded-sm bg-muted" />
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {error && <Card className="mt-4 items-start gap-3 p-5">
        <p role="alert">Could not search your library.</p>
        <Button variant="outline" onClick={() => onSearch(query)}>Try again</Button>
      </Card>}
      {results?.length === 0 && (
        <Card className="mt-4 grid justify-items-center gap-2 border-dashed border-input p-8 text-center shadow-none">
          <Search aria-hidden="true" className="size-6 text-muted-foreground" />
          <h3 className="text-lg font-semibold">No moments found</h3>
          {source === 'all' ? (
            <p className="text-sm text-muted-foreground">Try a different search.</p>
          ) : (
            <Button variant="outline" onClick={() => onSearch(query, 'all')}>Show all sources</Button>
          )}
        </Card>
      )}
      {results?.length > 0 && (
        <ul className={grid}>
          {results.map((item, index) => (
            <li key={item.id} className="min-w-0">
              <MomentCard item={item} highlight={highlight} open={() => openMoment(index)} />
            </li>
          ))}
        </ul>
      )}
      {momentBusy && <p role="status" className="sr-only">Opening moment…</p>}
      {openingError && <p role="alert" className="mt-3 text-sm text-destructive">Could not open that moment.</p>}
    </section>
  );
}
