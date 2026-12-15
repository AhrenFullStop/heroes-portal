// Heroes Portal push service worker: display incoming pushes, deep-link on click.
self.addEventListener('push', (event) => {
  let title = 'HEROES';
  let body = 'You have a new update.';
  let url = '/';
  try {
    const data = event.data ? event.data.json() : {};
    if (typeof data.title === 'string') title = data.title;
    if (typeof data.body === 'string') body = data.body;
    if (typeof data.url === 'string') url = data.url;
  } catch (err) {
    // Malformed payload: fall back to the generic notification.
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/brand/app-logo.png',
      badge: '/brand/app-logo.png',
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.navigate(url).catch(() => {});
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
