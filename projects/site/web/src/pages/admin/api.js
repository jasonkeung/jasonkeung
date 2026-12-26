import { getUrl } from '@/api';

function apiOrigin() {
  return getUrl().replace(/\/$/, '');
}

export function inferenceBaseUrl() {
  return `${apiOrigin()}/inference/v1`;
}

async function authorizedJsonRequest(token, url, { method = 'GET', body, signal } = {}) {
  const response = await fetch(url, {
    method,
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = typeof payload?.detail === 'string' ? payload.detail : '';
    throw Object.assign(new Error(detail || `Request failed (${response.status})`), {
      status: response.status,
      detail,
    });
  }
  return response.status === 204 ? null : response.json();
}

export async function inferenceAdminRequest(token, path = '', options = {}) {
  return authorizedJsonRequest(token, `${apiOrigin()}/inference/admin${path}`, options);
}

export async function adminRequest(token, path, options = {}) {
  return authorizedJsonRequest(token, `${apiOrigin()}${path}`, options);
}

export async function fetchHealthStatus(path, { signal } = {}) {
  try {
    const response = await fetch(`${apiOrigin()}${path}`, {
      signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });
    const data = await response.json().catch(() => null);
    return {
      state: response.ok && data?.status === 'ok' ? 'ok' : 'unhealthy',
      data,
      checkedAt: new Date(),
    };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return {
      state: 'error',
      data: null,
      checkedAt: new Date(),
    };
  }
}

export function fetchAdminSummary(token, { days = '30', app = '', label = '', signal } = {}) {
  const params = new URLSearchParams({ days: String(days) });
  if (app) params.set('app', app);
  if (label) params.set('label', label);
  return adminRequest(token, `/api/media/admin/summary?${params}`, { signal });
}

export function fetchAdminBreakdown(token, { days = '30', app = '', signal } = {}) {
  const params = new URLSearchParams({ days: String(days) });
  if (app) params.set('app', app);
  return adminRequest(token, `/api/media/admin/breakdown?${params}`, { signal });
}

export function fetchAdminEvents(
  token,
  { days = '30', app = '', label = '', limit = 50, offset = 0, excludeSelf = false, signal } = {},
) {
  const params = new URLSearchParams({
    days: String(days),
    limit: String(limit),
    offset: String(offset),
  });
  if (app) params.set('app', app);
  if (label) params.set('label', label);
  if (excludeSelf) params.set('exclude_self', 'true');
  return adminRequest(token, `/api/media/admin/events?${params}`, { signal });
}

export function fetchAdminUsers(token, { signal } = {}) {
  return adminRequest(token, '/api/media/admin/users', { signal });
}

export function fetchAdminJobs(token, { signal } = {}) {
  return adminRequest(token, '/api/media/admin/jobs', { signal });
}

export function runAdminJob(token, jobName) {
  return adminRequest(token, `/api/media/admin/jobs/${encodeURIComponent(jobName)}/run`, {
    method: 'POST',
    body: {},
  });
}

export function fetchAdminJobLogs(token, logsPath, { signal } = {}) {
  return adminRequest(token, logsPath, { signal });
}

export function normalizeKeyEntry(entry, index = 0) {
  if (!entry || typeof entry !== 'object') return null;
  const id = entry.id ?? entry.key_id ?? entry.prefix ?? `key-${index}`;
  const name = entry.name ?? entry.label ?? entry.title ?? 'Untitled key';
  const prefix = entry.prefix ?? entry.key_prefix ?? entry.masked_key ?? entry.hint ?? '';
  const revoked = Boolean(entry.revoked || entry.revoked_at || entry.status === 'revoked');
  return {
    id: String(id),
    name: String(name),
    prefix: prefix ? String(prefix) : '',
    revoked,
    createdAt: entry.created_at ?? entry.createdAt ?? null,
    lastUsedAt: entry.last_used_at ?? entry.lastUsedAt ?? null,
  };
}

export function normalizeAdminPayload(data) {
  const rawKeys = Array.isArray(data)
    ? data
    : (data?.keys ?? data?.api_keys ?? data?.items ?? []);
  const keys = rawKeys
    .map((entry, index) => normalizeKeyEntry(entry, index))
    .filter(Boolean);

  const rawModels = Array.isArray(data?.models) ? data.models : [];
  const models = rawModels
    .map((model) => (typeof model === 'string' ? model : (model?.id ?? model?.name ?? '')))
    .filter(Boolean);

  const baseUrl = typeof data?.base_url === 'string' && data.base_url
    ? data.base_url
    : inferenceBaseUrl();

  return { keys, models, baseUrl };
}

export function extractSecret(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const candidate = payload.key
    ?? payload.api_key
    ?? payload.token
    ?? payload.secret
    ?? payload.raw_key
    ?? payload.plaintext
    ?? '';
  return typeof candidate === 'string' ? candidate : '';
}

export async function createInferenceKey(token, name) {
  const trimmed = name.trim();
  try {
    return await inferenceAdminRequest(token, '/keys', {
      method: 'POST',
      body: { name: trimmed },
    });
  } catch (error) {
    if (error?.status !== 422) throw error;
    return inferenceAdminRequest(token, '/keys', {
      method: 'POST',
      body: { label: trimmed },
    });
  }
}

export async function revokeInferenceKey(token, keyId) {
  return inferenceAdminRequest(token, `/keys/${encodeURIComponent(keyId)}`, {
    method: 'DELETE',
  });
}
