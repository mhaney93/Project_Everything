// Chrome wants a fetch handler before it offers "Install app". Every request goes straight to
// the network: nothing is cached, so API data and app code are never stale after a deploy.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
