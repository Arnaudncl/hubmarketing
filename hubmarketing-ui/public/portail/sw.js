// Service worker House Store, servi à la racine (/sw.js, portée /) : rend l'appli installable et affiche
// les notifications push. Aucune mise en cache : les pages restent toujours lues sur le serveur.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Ouverture d'une page : toujours lue sur le serveur ; s'il est injoignable (hors Wi-Fi du magasin),
// page d'explication au lieu de l'erreur du navigateur. Ce gestionnaire est aussi exigé par
// Samsung Internet (et les anciens Chrome) pour proposer « Installer l'application ».
const OFFLINE_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hors ligne</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c121f;color:#e2e8f0;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}b{display:block;font-size:20px;margin-bottom:8px;color:#fff}button{margin-top:18px;font:inherit;font-weight:600;border:0;border-radius:12px;padding:10px 18px;background:#d8b37f;color:#111;cursor:pointer}</style></head>
<body><div><b>Serveur injoignable</b>Vérifiez que l’appareil est connecté au Wi-Fi du magasin.<br><button onclick="location.reload()">Réessayer</button></div></body></html>`;
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE_HTML, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })));
});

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
