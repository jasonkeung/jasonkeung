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

export const SUPPORTED_MEDIA_EXTENSIONS = [
  '.mp4', '.mov', '.m4v', '.webm',
  '.jpg', '.jpeg', '.png', '.heic', '.dng',
  '.m4a', '.wav', '.mp3',
];

export const SUPPORTED_MEDIA_INPUT = [
  'video/mp4', 'video/quicktime', 'video/webm',
  'image/jpeg', 'image/png', 'image/heic',
  'audio/mp4', 'audio/wav', 'audio/mpeg',
  ...SUPPORTED_MEDIA_EXTENSIONS,
].join(',');

export function isSupportedMediaFile(file) {
  if (!file || typeof file.name !== 'string') return false;
  const lower = file.name.toLowerCase();
  return SUPPORTED_MEDIA_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function uploadMediaFile(token, { file, collectionId = null, note = '', capturedAt, onProgress } = {}) {
  const form = new FormData();
  form.append('file', file, file.name);
  if (collectionId) form.append('collection_id', collectionId);
  const trimmedNote = typeof note === 'string' ? note.trim() : '';
  if (trimmedNote) form.append('note', trimmedNote);
  const timestamp = capturedAt ?? new Date().toISOString();
  if (timestamp) form.append('captured_at', timestamp);

  const endpoint = `${getUrl().replace(/\/$/, '')}/api/media/upload`;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    if (xhr.upload && typeof onProgress === 'function') {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }

    xhr.onload = () => {
      let payload = null;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        payload = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(payload);
        return;
      }
      const message = typeof payload?.detail === 'string'
        ? payload.detail
        : `Upload failed (${xhr.status})`;
      reject(Object.assign(new Error(message), { status: xhr.status, detail: payload?.detail }));
    };

    xhr.onerror = () => {
      reject(Object.assign(new Error('Network error while uploading.'), { status: 0 }));
    };

    xhr.onabort = () => {
      reject(Object.assign(new Error('Upload cancelled.'), { status: 0, aborted: true }));
    };

    xhr.send(form);
  });
}
