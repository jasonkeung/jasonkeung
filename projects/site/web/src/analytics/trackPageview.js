import { getUrl } from '@/api';
import { getSessionId } from './sessionId';

export async function trackPageview({ app, label, path, token } = {}) {
  if (!app || !label || typeof fetch !== 'function') return;
  try {
    const base = getUrl().replace(/\/$/, '');
    const headers = {
      'Content-Type': 'application/json',
      'X-Session-Id': getSessionId(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    await fetch(`${base}/api/media/track/pageview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ app, label, path: path || window.location.pathname }),
      keepalive: true,
      credentials: 'omit',
    });
  } catch {
    // Analytics beacons are best-effort and must never interrupt navigation.
  }
}
