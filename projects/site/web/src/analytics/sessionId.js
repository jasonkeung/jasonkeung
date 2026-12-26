const STORAGE_KEY = 'jk_session_id';

let fallbackId = null;

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function getSessionId() {
  try {
    let existing = window.sessionStorage.getItem(STORAGE_KEY);
    if (!existing) {
      existing = generateId();
      window.sessionStorage.setItem(STORAGE_KEY, existing);
    }
    return existing;
  } catch {
    if (!fallbackId) fallbackId = generateId();
    return fallbackId;
  }
}
