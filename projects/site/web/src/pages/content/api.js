import { getUrl } from '@/api';
import { assetPath, collectionPages, collectionPath, mediaRequest, presignedUrl } from '@/pages/media/api';

export const DRIVE_ORIGIN = 'https://drive.jasonkeung.com';
export const ACCEPTED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm'];
export const ACCEPTED_VIDEO_INPUT = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm';
export const DEFAULT_FORMAT_COLLECTION = 'Geometric Physics 2D';

export function isSupportedVideoFile(file) {
  if (!file || typeof file.name !== 'string') return false;
  const lower = file.name.toLowerCase();
  return ACCEPTED_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function driveVideoUrl(assetId) {
  return `${DRIVE_ORIGIN}/?video=${encodeURIComponent(assetId)}`;
}

export function listContentCollections(token, { signal } = {}) {
  return collectionPages(token, '/collections', 'collections', {
    query: { kind: 'collection', limit: '100' },
    signal,
  });
}

export function createContentCollection(token, { name, description = '' }) {
  return mediaRequest(token, '/collections', {
    method: 'POST',
    body: { name: name.trim(), kind: 'collection', description: description.trim() },
  });
}

export async function fetchContentVideos(token, { collectionId = null, signal } = {}) {
  if (collectionId) {
    const data = await mediaRequest(token, `${collectionPath(collectionId)}?limit=100`, { signal });
    return {
      collection: data,
      assets: (data.assets || []).filter((asset) => asset.media_type === 'video'),
    };
  }
  const data = await mediaRequest(token, '/assets?media_type=video&limit=100', { signal });
  return {
    collection: null,
    assets: data.assets || [],
  };
}

export function searchContentVideos(token, { query, collectionId = null, signal } = {}) {
  const params = new URLSearchParams({ q: query.trim(), limit: '20' });
  if (collectionId) params.set('collection_id', collectionId);
  return mediaRequest(token, `/search?${params}`, { signal });
}

export function fetchAssetNote(token, assetId, { signal } = {}) {
  return mediaRequest(token, `${assetPath(assetId)}/note`, { signal });
}

export async function fetchOriginalVideoUrl(token, assetId, { signal } = {}) {
  const { url } = await mediaRequest(token, `${assetPath(assetId)}/url?kind=original&download=0`, { signal });
  return presignedUrl(url);
}

export function uploadMediaVideo(token, { file, collectionId = null, note = '', onProgress } = {}) {
  const form = new FormData();
  form.append('file', file, file.name);
  if (collectionId) form.append('collection_id', collectionId);
  const trimmedNote = typeof note === 'string' ? note.trim() : '';
  if (trimmedNote) form.append('note', trimmedNote);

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
      reject(Object.assign(new Error('Network error while uploading video.'), { status: 0 }));
    };

    xhr.onabort = () => {
      reject(Object.assign(new Error('Upload cancelled.'), { status: 0, aborted: true }));
    };

    xhr.send(form);
  });
}

export { assetPath, presignedUrl };
