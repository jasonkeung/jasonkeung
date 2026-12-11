import { getUrl } from '@/api';

export async function mediaRequest(token, path, { method = 'GET', body, signal } = {}) {
  const multipart = body instanceof FormData;
  const response = await fetch(`${getUrl().replace(/\/$/, '')}/api/media${path}`, {
    method,
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && !multipart && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: multipart ? body : JSON.stringify(body) }),
  });
  if (!response.ok) throw Object.assign(new Error('Media request failed'), { status: response.status });
  return response.status === 204 ? null : response.json();
}

export function assetPath(id) {
  return `/assets/${encodeURIComponent(id)}`;
}

export function editPath(id) {
  return `/edits/${encodeURIComponent(id)}`;
}

export function presignedUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function collectionPath(id) {
  return `/collections/${encodeURIComponent(id)}`;
}

export async function collectionPages(token, path, field, { signal, query } = {}) {
  const params = new URLSearchParams(query);
  const items = [];
  let page;
  let first;
  do {
    params.set('offset', page?.next_offset ?? 0);
    page = await mediaRequest(token, `${path}?${params}`, { signal });
    first ??= page;
    items.push(...page[field]);
  } while (page.next_offset != null);
  return { ...first, [field]: items };
}

export function visiblePersonPath(assetId, frameMs, speakerId) {
  return `${assetPath(assetId)}/visible-people/${frameMs}/${encodeURIComponent(speakerId)}`;
}
