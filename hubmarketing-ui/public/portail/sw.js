// Service worker House Store, servi à la racine (/sw.js, portée /) : rend l'appli installable et affiche
// les notifications push. Les pages sont toujours lues sur le serveur d'abord ; seule la page House Store
// (/inventaire/) et ses fichiers sont aussi gardés sur l'appareil, pour la rouvrir sans réseau et chercher
// dans le catalogue d'articles local (/inventaire/catalog.js). Les données (/api/…) ne passent jamais par ce cache.
const SHELL_CACHE = 'house-store-shell-v2';
const SHELL_PREFIXES = ['/inventaire/', '/portail/', '/chat/widget.js', '/campagnes/labels.js', '/campagnes/prompts.js', '/campagnes/vendor/', '/manifest.webmanifest'];
// Copiés dès l'installation : la page qui enregistre le service worker a déjà chargé ses fichiers sans lui.
const SHELL_FILES = [
  '/inventaire/', '/inventaire/vendeur.js', '/inventaire/common.js', '/inventaire/catalog.js', '/inventaire/catalog-search.js', '/inventaire/count-queue.js', '/inventaire/campaign-labels.js',
  '/inventaire/sales.js', '/inventaire/direction-mobile.js', '/inventaire/additions-ui.js', '/inventaire/dock.js',
  '/inventaire/reference-ui.js', '/inventaire/tour-store.js', '/inventaire/vendor/icons.js', '/inventaire/vendor/reference.css',
  '/inventaire/styles.css', '/inventaire/reference-skin.css', '/inventaire/desktop.css',
  '/campagnes/labels.js', '/campagnes/prompts.js', '/campagnes/vendor/jsbarcode/JsBarcode.all.min.js',
  '/portail/pwa.js', '/portail/vpn.js', '/portail/appbar.js', '/portail/tour.js', '/chat/widget.js', '/manifest.webmanifest',
];
const NAV_TIMEOUT_MS = 8000; // Wi-Fi faible : au-delà, la page gardée sur l'appareil s'ouvre

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // Au mieux : un fichier absent ne doit pas empêcher l'installation (notifications comprises).
  event.waitUntil(caches.open(SHELL_CACHE)
    .then((cache) => Promise.allSettled(SHELL_FILES.map((f) => cache.add(new Request(f, { cache: 'reload', credentials: 'same-origin' })))))
    .catch(() => {}));
});
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('house-store-shell-') && key !== SHELL_CACHE) await caches.delete(key);
  await self.clients.claim();
})()));

const isShellPage = (url) => url.pathname === '/inventaire' || url.pathname === '/inventaire/';
const isShellFile = (url) => SHELL_PREFIXES.some((p) => url.pathname.startsWith(p));
// Clé sans paramètres : /inventaire/?tab=dock et /inventaire rouvrent la même page.
const shellKey = (url) => (isShellPage(url) ? '/inventaire/' : url.pathname);

// Réseau d'abord (page toujours à jour) ; copie de l'appareil si le serveur est injoignable.
async function networkFirst(request, url, timeoutMs = 0) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const pending = fetch(request);
    const response = await (timeoutMs ? Promise.race([pending, new Promise((_, reject) => setTimeout(() => reject(new Error('Réseau trop lent')), timeoutMs))]) : pending);
    if (response.ok && response.type === 'basic' && !response.redirected) cache.put(shellKey(url), response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const kept = await cache.match(shellKey(url));
    if (kept) return kept;
    throw error;
  }
}

// Ouverture d'une page : toujours lue sur le serveur ; s'il est injoignable (hors Wi-Fi du magasin),
// page d'explication au lieu de l'erreur du navigateur. Ce gestionnaire est aussi exigé par
// Samsung Internet (et les anciens Chrome) pour proposer « Installer l'application ».
const OFFLINE_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hors ligne</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c121f;color:#e2e8f0;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}b{display:block;font-size:20px;margin-bottom:8px;color:#fff}button{margin-top:18px;font:inherit;font-weight:600;border:0;border-radius:12px;padding:10px 18px;background:#d8b37f;color:#111;cursor:pointer}</style></head>
<body><div><b>Connectez le VPN UniFi</b>Le serveur House est injoignable.<br>Hors du magasin, ouvrez l’application UniFi et activez le VPN.<br>Au magasin, vérifiez le Wi-Fi.<br><button onclick="location.reload()">Réessayer</button></div>
<script>setInterval(function(){if(!document.hidden)fetch('/sw.js?ping='+Date.now(),{method:'HEAD',cache:'no-store'}).then(function(){location.reload()},function(){})},5000)</script></body></html>`;
// House Insight : sans VPN la requête reste sans réponse ; on n'attend pas l'abandon du navigateur (plus d'une minute).
const isInsight = (url) => url.pathname === '/app' || url.pathname === '/app/';
const openInsight = (request) => Promise.race([fetch(request), new Promise((_, reject) => setTimeout(() => reject(new Error('Réseau trop lent')), NAV_TIMEOUT_MS))]).catch(offlinePage);
// L'appli installée s'ouvre sur le portail (start_url /portail/?source=app). Sans réseau, le portail ne peut
// rien afficher : on ouvre House Store depuis l'appareil (stock, étiquettes et comptages hors ligne).
const isAppStart = (url) => url.pathname === '/' || url.pathname === '/portail' || url.pathname === '/portail/';
async function openStart(request) {
  try {
    const pending = fetch(request);
    return await Promise.race([pending, new Promise((_, reject) => setTimeout(() => reject(new Error('Réseau trop lent')), NAV_TIMEOUT_MS))]);
  } catch {
    if (await (await caches.open(SHELL_CACHE)).match('/inventaire/')) return Response.redirect('/inventaire/', 302);
    return offlinePage();
  }
}
const offlinePage = () => new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(isShellPage(url) ? networkFirst(request, url, NAV_TIMEOUT_MS).catch(offlinePage)
      : isAppStart(url) ? openStart(request) : isInsight(url) ? openInsight(request) : fetch(request).catch(offlinePage));
    return;
  }
  if (isShellFile(url)) event.respondWith(networkFirst(request, url));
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
    // Fenêtres seulement : un outil affiché en iframe ne doit pas être redirigé à la place de l'appli.
    const wins = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((w) => w.frameType !== 'nested');
    const same = wins.find((w) => w.url.split('#')[0] === target);
    if (same) return same.focus();
    if (wins[0]) { await wins[0].focus(); return wins[0].navigate(target).catch(() => self.clients.openWindow(target)); }
    return self.clients.openWindow(target);
  })());
});
