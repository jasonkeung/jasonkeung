const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function captureDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?=T|$)/.test(value)) return null;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? time.toISOString().slice(0, 10) : null;
}

export function displayDate(day, compact = false) {
  return day ? (compact ? shortDate : dayFormat).format(new Date(day)) : 'Date unknown';
}

export function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const remainder = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}

export function formatTimestamp(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  return duration(ms / 1000);
}

export function mediaGroups(assets) {
  const groups = new Map();
  for (const asset of assets) {
    const day = captureDay(asset.captured_at ?? asset.created_at);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(asset);
  }
  return [...groups].sort(([a], [b]) => (b || '').localeCompare(a || ''));
}

export function readableMetadata(asset) {
  const metadata = asset.metadata || {};
  return {
    duration: duration(metadata.duration_sec),
    camera: metadata.camera_model,
    resolution: metadata.width > 0 && metadata.height > 0 ? `${metadata.width} × ${metadata.height}` : null,
    location: metadata.location_label,
  };
}
