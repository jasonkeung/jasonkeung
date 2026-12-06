self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let payload = {};
  if (event.data) {
    try { payload = event.data.json() ?? {}; }
    catch { payload = { body: event.data.text() }; }
  }
  event.waitUntil(self.registration.showNotification(payload.title || 'Personal Agent', {
    body: payload.body || '',
    icon: '/icon.svg',
    data: { url: payload.url || payload.path || '/' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  let destination = new URL('/', self.location.origin);
  try {
    const candidate = new URL(event.notification.data?.url || event.notification.data?.path || '/', destination);
    if (candidate.origin === destination.origin) destination = candidate;
  } catch {}
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const exact = windows.find(client => client.url === destination.href);
    if (exact) {
      await exact.focus();
      return;
    }
    const existing = windows.find(client => new URL(client.url).origin === destination.origin);
    const navigated = await existing?.navigate(destination.href).catch(() => null);
    if (navigated) await navigated.focus();
    else await self.clients.openWindow(destination.href);
  })());
});
