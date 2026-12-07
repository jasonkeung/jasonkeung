import { useCallback, useEffect, useRef, useState } from 'react';
import { mediaRequest } from './api';

export const captionLanguages = [
  { code: 'en', label: 'English' },
  { code: 'zh-Hant', label: 'Chinese (Traditional)' },
  { code: 'vi', label: 'Vietnamese' },
];

// Fetches a VTT caption track for a media asset or edit and manages the Blob
// URL lifecycle. `captionsPath` is the path prefix (e.g. `/assets/1/captions`).
export function useCaptions(token, captionsPath, enabled) {
  const [language, setLanguage] = useState('en');
  const [trackUrl, setTrackUrl] = useState(null);
  const [trackLang, setTrackLang] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const urlRef = useRef(null);

  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  useEffect(() => {
    if (!enabled) {
      if (urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; }
      setTrackUrl(null);
      setTrackLang(null);
      setError(null);
      setStatus(null);
      return;
    }
    const controller = new AbortController();
    setStatus('loading');
    setError(null);
    const query = new URLSearchParams({ format: 'vtt', language });
    mediaRequest(token, `${captionsPath}?${query}`, { signal: controller.signal })
      .then(({ content, language: resolved }) => {
        if (controller.signal.aborted) return;
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        const hasCues = typeof content === 'string' && content.includes('-->');
        const url = hasCues
          ? URL.createObjectURL(new Blob([content], { type: 'text/vtt;charset=utf-8' }))
          : null;
        urlRef.current = url;
        setTrackUrl(url);
        setTrackLang(resolved || language);
        setStatus(hasCues ? null : 'empty');
        setError(null);
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; }
        setTrackUrl(null);
        setTrackLang(null);
        setError(failure.status === 503 ? 'Translation is not configured yet.' : 'No captions available yet.');
        setStatus(null);
      });
    return () => controller.abort();
  }, [token, captionsPath, enabled, language]);

  const trackLabel = captionLanguages.find(({ code }) => code === trackLang)?.label;
  const activeTrackUrl = enabled && trackLang === language ? trackUrl : null;
  return { language, setLanguage, trackUrl: activeTrackUrl, trackLang, trackLabel, status, error };
}

export function useSyncVideoTrack(videoRef, trackRef, enabled, trackUrl, mediaSrc) {
  const syncTrack = useCallback(() => {
    const tracks = Array.from(videoRef.current?.textTracks ?? []);
    const element = trackRef.current;
    const active = enabled && trackUrl && element && (
      element.track
      ?? tracks.find((track) => track.label === element.label && track.language === element.srclang)
      ?? tracks.find((track) => track.label === element.label || track.language === element.srclang)
      ?? tracks.at(-1)
    );
    for (const track of tracks) {
      track.mode = track === active ? 'showing' : 'disabled';
    }
    if (active && !tracks.includes(active)) active.mode = 'showing';
  }, [enabled, trackUrl, trackRef, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    const tracks = video?.textTracks;
    const element = trackRef.current;
    const activeTrack = element?.track;
    syncTrack();
    video?.addEventListener('loadedmetadata', syncTrack);
    tracks?.addEventListener?.('addtrack', syncTrack);
    // React does not attach a listener for the non-bubbling load event on <track>.
    element?.addEventListener('load', syncTrack);
    return () => {
      video?.removeEventListener('loadedmetadata', syncTrack);
      tracks?.removeEventListener?.('addtrack', syncTrack);
      element?.removeEventListener('load', syncTrack);
      if (activeTrack) activeTrack.mode = 'disabled';
    };
  }, [mediaSrc, syncTrack, trackRef, videoRef]);

  return syncTrack;
}
