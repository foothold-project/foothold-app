const HISTORY = '#/history';

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    // The app can still show a generic alert for an older sender.
  }
  event.waitUntil(self.registration.showNotification('FOOTHOLD', {
    body: typeof message?.body === 'string' ? message.body : '새 알림을 확인하세요.',
    tag: typeof message?.tag === 'string' ? message.tag : undefined,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const home = new URL(self.registration.scope);
    const target = new URL(HISTORY, home);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = windows.find(({ url }) => {
      const current = new URL(url);
      return current.origin === home.origin &&
        (current.pathname === home.pathname || current.pathname === new URL('index.html', home).pathname);
    });
    if (app) {
      const navigated = await app.navigate(target.href).catch(() => null);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(target.href);
  })());
});
