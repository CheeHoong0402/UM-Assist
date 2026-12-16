// Shows alerts, and opens the right screen when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  const { title, body, tab } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, { body, data: tab, icon: '/icon-180.png' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const tab = event.notification.data;
    const [open] = await self.clients.matchAll({ type: 'window' });
    if (!open) return self.clients.openWindow(`/#${tab}`);
    open.postMessage(tab);
    return open.focus();
  })());
});
