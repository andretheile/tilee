// The board's service worker: notifications on this device only (crates/channels/src/devices.rs). The page
// registers it when the person allows notifications here, never before. It has no fetch handler, so
// it changes no page and keeps nothing. Every message is the declarative form (web_push: 8030), which
// some browsers show by themselves; for the others it shows the same notification here, always one
// for each message (a push without one costs the permission), and sets the number on the icon where
// the browser has a badge. A press on it opens or focuses the address it names, on this origin only.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** What a message says, or a plain notification when it cannot be read. */
function readMessage(data) {
  let message = null;
  try {
    message = data ? data.json() : null;
  } catch {
    message = null;
  }
  const notification = message && typeof message.notification === 'object' && message.notification !== null ? message.notification : {};
  const title = typeof notification.title === 'string' && notification.title.trim() ? notification.title : self.location.hostname;
  const body = typeof notification.body === 'string' ? notification.body : '';
  let navigate = '/';
  try {
    const url = new URL(typeof notification.navigate === 'string' ? notification.navigate : '/', self.location.origin);
    if (url.origin === self.location.origin) navigate = url.href;
  } catch {
    navigate = '/';
  }
  const badge = message && message.app_badge !== undefined ? Number(message.app_badge) : NaN;
  return { title, body, navigate, lang: typeof notification.lang === 'string' ? notification.lang : undefined, badge };
}

self.addEventListener('push', (event) => {
  const message = readMessage(event.data);
  const shown = self.registration.showNotification(message.title, {
    body: message.body,
    lang: message.lang,
    icon: '/icon-192.png',
    data: { navigate: message.navigate },
  });
  let badged = Promise.resolve();
  if (Number.isFinite(message.badge) && 'setAppBadge' in self.navigator) {
    badged = (message.badge > 0 ? self.navigator.setAppBadge(message.badge) : self.navigator.clearAppBadge()).catch(() => {});
  }
  event.waitUntil(Promise.all([shown, badged]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.navigate) || '/';
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of open) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ('navigate' in client) await client.navigate(target).catch(() => {});
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
