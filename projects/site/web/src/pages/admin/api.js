import { getUrl } from '@/api';

export function inferenceBaseUrl() {
  return `${getUrl().replace(/\/$/, '')}/inference/v1`;
}

export async function inferenceAdminRequest(token, path = '', { method = 'GET', body, signal } = {}) {
  const response = await fetch(`${getUrl().replace(/\/$/, '')}/inference/admin${path}`, {
    method,
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = typeof payload?.detail === 'string' ? payload.detail : '';
    throw Object.assign(new Error(detail || 'Inference admin request failed'), {
      status: response.status,
      detail,
    });
  }
  return response.status === 204 ? null : response.json();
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
