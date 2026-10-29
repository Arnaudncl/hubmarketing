// Service worker House Store, servi à la racine (/sw.js, portée /) : rend l'appli installable et affiche
// les notifications push. Aucune mise en cache : les pages restent toujours lues sur le serveur.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'House Store', {
    body: data.body || '',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    icon: '/portail/icons/icon-192.png',
    badge: '/portail/icons/badge-96.png',
    data: { url: data.url || '/portail/' },
  }));
});

// Clic : réutilise une fenêtre de l'appli déjà ouverte, sinon en ouvre une sur la page visée.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/portail/', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = wins.find((w) => w.url.split('#')[0] === target);
    if (same) return same.focus();
    if (wins[0]) { await wins[0].focus(); return wins[0].navigate(target).catch(() => self.clients.openWindow(target)); }
    return self.clients.openWindow(target);
  })());
});
