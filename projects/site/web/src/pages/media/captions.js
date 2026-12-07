import { useEffect, useRef, useState } from 'react';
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
        const url = URL.createObjectURL(new Blob([content], { type: 'text/vtt' }));
        urlRef.current = url;
        setTrackUrl(url);
        setTrackLang(resolved || language);
        setStatus(null);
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
