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
  '/portail/pwa.js', '/portail/vpn.js', '/portail/hors-ligne.js', '/portail/appbar.js', '/portail/tour.js', '/chat/widget.js', '/manifest.webmanifest',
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
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (handleInsight(event, url)) return;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    event.respondWith(isShellPage(url) ? networkFirst(request, url, NAV_TIMEOUT_MS).catch(offlinePage)
      : isAppStart(url) ? openStart(request) : fetch(request).catch(offlinePage));
    return;
  }
  if (isShellFile(url)) event.respondWith(networkFirst(request, url, fromInsight(request) ? 4000 : 0));
});

// ── House Insight hors ligne (consultation seule) ───────────────────────────────────────────────
// Le serveur répond toujours en premier. S'il est injoignable, Insight s'ouvre depuis l'appareil et montre la
// dernière réponse reçue pour chaque écran déjà consulté. Aucune modification n'est gardée ni rejouée.
// Les copies suivent la connexion : effacées à la déconnexion, au changement de compte ou de base Sage,
// et refusées dès que la session est terminée.
const INSIGHT_SHELL = 'house-insight-shell-v1';
const INSIGHT_DATA = 'house-insight-data-v1';
const INSIGHT_META = '/__insight/session';
const INSIGHT_MAX = 400; // réponses gardées au plus
const INSIGHT_PHOTOS = 'house-insight-photos-v1'; // miniatures publiques de la boutique : gardées après la déconnexion
const PHOTO_PATH = /^\/api\/prestashop\/image\/\d+\/(\d+)$/;
const SLOW_MS = 2500; // au-delà, on vérifie que le serveur répond (une longue requête Sage n'est pas une panne)
const PING_MS = 3000;
const DOWN_MS = 15_000; // après un échec, les copies sont servies sans attendre
const COPY_HEADER = 'X-HI-Copie';

const READS = ['/api/sage/', '/api/prestashop/', '/api/arrivals-selection', '/api/cash-digest', '/api/system/auth/session', '/api/system/access-config', '/api/system/sales-segments/config', '/api/system/rupture-exclusions', '/api/system/sage-db/session'];
const NEVER = /^\/api\/(sage|prestashop)\/(health|webservice-capabilities)$/; // état du serveur : jamais de copie
// Lectures envoyées en POST parce que la liste de références est longue.
const POST_READS = new Set(['/api/sage/sales-by-refs', '/api/sage/sales-by-refs-segments', '/api/sage/supplier-pieces', '/api/sage/sales-doc-lines', '/api/sage/first-arrivals', '/api/prestashop/products-by-ids']);
const SESSION_PATH = '/api/system/auth/session';
const LOGIN_PATH = /^\/api\/.*auth\/(login|passkey\/login\/verify)$/;
const LOGOUT_PATH = /^\/api\/.*auth\/logout$/;
const SAGE_DB_PATH = '/api/system/sage-db/session';

let downUntil = 0;
let lastAnswer = 0; // dernière réponse reçue du serveur, quelle qu'elle soit
let generation = 0; // change à chaque effacement : une réponse demandée avant n'est plus gardée
let pinging = null;
const served = new Map(); // fenêtre -> date de la plus ancienne copie montrée

const isDown = () => Date.now() < downUntil;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const fromInsight = (request) => { try { return /^\/app(\/|$)/.test(new URL(request.referrer).pathname); } catch { return false; } };

class Unreachable extends Error {}

// 'ok' : le serveur a répondu ; 'refus' : connexion impossible ; 'silence' : pas de réponse à temps.
function ping() {
  pinging ||= (async () => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), PING_MS);
    try { await fetch(`/sw.js?ping=${Date.now()}`, { method: 'HEAD', cache: 'no-store', signal: ctrl.signal }); lastAnswer = Date.now(); return 'ok'; }
    catch { return ctrl.signal.aborted ? 'silence' : 'refus'; }
    finally { clearTimeout(t); pinging = null; }
  })();
  return pinging;
}
// Panne : connexion refusée, ou deux silences de suite sans qu'aucune autre requête n'ait eu de réponse
// (un seul silence peut venir du serveur, occupé quelques secondes par un gros calcul).
async function serverDown() {
  const startedAt = Date.now();
  let result = await ping();
  if (result === 'silence' && lastAnswer < startedAt) result = await ping();
  return result !== 'ok' && lastAnswer < startedAt;
}

// Le navigateur n'ouvre que 6 connexions par serveur : on en laisse 2 libres, sinon la vérification attendrait
// derrière les longues requêtes Sage et conclurait à une panne.
let slots = 4;
const waiting = [];
const takeSlot = async () => { if (slots > 0) slots -= 1; else await new Promise((resolve) => waiting.push(resolve)); };
const freeSlot = () => { const next = waiting.shift(); if (next) next(); else slots += 1; };

// Réponse du serveur, ou Unreachable dès qu'il est établi qu'il ne répond pas.
async function fromServer(request, { queued = true } = {}) {
  if (queued) await takeSlot();
  const ctrl = new AbortController(); // libère la connexion d'une requête restée sans réponse
  let over = false;
  try {
    if (request.signal?.aborted) ctrl.abort();
    request.signal?.addEventListener('abort', () => ctrl.abort());
    const pending = fetch(request, { signal: ctrl.signal });
    const watch = (async () => {
      for (;;) {
        await sleep(SLOW_MS);
        if (over) return pending;
        if (await serverDown()) throw new Unreachable('Serveur injoignable');
      }
    })();
    watch.catch(() => {});
    const response = await Promise.race([pending, watch]);
    lastAnswer = Date.now();
    downUntil = 0;
    return response;
  } catch (error) {
    if (request.signal?.aborted || error?.name === 'AbortError') throw error; // annulée par l'appli
    // Une requête ratée peut être un incident isolé : panne seulement si la vérification échoue aussi.
    if (!(error instanceof Unreachable) && !isDown() && !(await serverDown())) throw error;
    downUntil = Date.now() + DOWN_MS;
    ctrl.abort();
    throw error instanceof Unreachable ? error : new Unreachable(String(error?.message || error));
  } finally {
    over = true;
    if (queued) freeSlot();
  }
}
// ── Session : à qui sont les copies, et jusqu'à quand ──
async function readMeta() {
  const kept = await (await caches.open(INSIGHT_DATA)).match(INSIGHT_META);
  return kept ? kept.json() : null;
}
async function clearData() {
  generation += 1;
  served.clear();
  await caches.delete(INSIGHT_DATA);
}
async function noteSession(body) {
  const session = body?.session || {};
  // Sur le serveur lui-même, Insight s'ouvre sans compte : les copies y valent la durée d'une session.
  const user = session.authenticated ? String(session.username || '') : (body?.authRequired === false ? '(serveur)' : '');
  if (!user) return clearData();
  const meta = await readMeta();
  if (meta && meta.user !== user) await clearData();
  const until = Date.parse(session.expiresAt || '') || Date.now() + (Number(body.sessionHours) || 12) * 3600_000;
  await (await caches.open(INSIGHT_DATA)).put(INSIGHT_META, jsonResponse(200, { user, until }));
}

// ── Données ──
// Clé : adresse sans les paramètres qui forcent une relecture ; pour un POST, empreinte du corps en plus.
async function copyKey(request, url) {
  const key = new URL(url);
  for (const p of ['nocache', 'refresh', 'force', '_']) key.searchParams.delete(p);
  key.searchParams.sort();
  if (request.method === 'POST') {
    const hash = await crypto.subtle.digest('SHA-256', await request.clone().arrayBuffer());
    key.searchParams.set('__corps', [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''));
  }
  return key.href;
}
async function keepCopy(key, response, startedAt) {
  const type = response.headers.get('Content-Type') || '';
  if (!/^application\/json/i.test(type)) return;
  const body = await response.blob();
  // Les réponses « ok: false » sont des erreurs : elles ne remplacent pas une bonne copie.
  if (/^\s*\{\s*"ok"\s*:\s*false/.test(await body.slice(0, 40).text())) return;
  if (startedAt !== generation) return;
  const cache = await caches.open(INSIGHT_DATA);
  await cache.delete(key); // remise en fin de liste : les plus anciennes partent d'abord
  await cache.put(key, new Response(body, { headers: { 'Content-Type': type, [COPY_HEADER]: String(Date.now()) } }));
  const keys = await cache.keys();
  const old = keys.filter((k) => new URL(k.url).pathname !== INSIGHT_META);
  for (const k of old.slice(0, Math.max(0, old.length - INSIGHT_MAX))) await cache.delete(k);
}
async function tell(clientId, message) {
  const client = clientId && await self.clients.get(clientId);
  client?.postMessage(message);
}
async function readCopy(key, clientId) {
  const kept = await (await caches.open(INSIGHT_DATA)).match(key);
  if (!kept) return null;
  const date = Number(kept.headers.get(COPY_HEADER)) || 0;
  if (!(served.get(clientId) <= date)) served.set(clientId, date);
  await tell(clientId, { type: 'hi-copie', date: served.get(clientId), panne: isDown() });
  return kept;
}

async function insightRead(event, url) {
  const { request, clientId } = event;
  const startedAt = generation;
  const key = await copyKey(request, url);
  const meta = await readMeta();
  const usable = !!meta && meta.until > Date.now();
  const hasCopy = usable && !!(await (await caches.open(INSIGHT_DATA)).match(key));
  if (hasCopy && isDown()) return (await readCopy(key, clientId)) || fetch(request);
  try {
    const response = await fromServer(request.clone());
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil((async () => {
        if (url.pathname === SESSION_PATH) await noteSession(await copy.clone().json());
        await keepCopy(key, copy, url.pathname === SESSION_PATH ? generation : startedAt);
      })().catch(() => {}));
    } else if (response.status === 401) event.waitUntil(clearData());
    else if (response.status === 403) event.waitUntil(caches.open(INSIGHT_DATA).then((c) => c.delete(key)));
    return response;
  } catch (error) {
    if (!(error instanceof Unreachable)) throw error;
    if (hasCopy) { const kept = await readCopy(key, clientId); if (kept) return kept; }
    if (meta && !usable) {
      await clearData();
      await tell(clientId, { type: 'hi-session-finie' });
      return jsonResponse(503, { ok: false, code: 'HORS_LIGNE', message: 'Hors ligne : la session est terminée. Reconnectez-vous dès que le serveur est joignable.' });
    }
    return jsonResponse(503, { ok: false, code: 'HORS_LIGNE', message: 'Hors ligne : cet écran n’a pas été consulté sur cet appareil depuis la connexion.' });
  }
}

// ── Photos : une miniature par article ──
// Le lot préparé sur le serveur (/portail/miniatures/, voir miniatures.ps1) est copié en arrière-plan ; une photo
// plus récente que le lot est réduite ici quand elle est affichée. En ligne, l'appli montre toujours l'originale.
const photoKey = (id) => `/__insight/photo/${id}`;
async function keepPhoto(id, response) {
  const image = await createImageBitmap(await response.blob());
  const width = Math.min(240, image.width);
  const canvas = new OffscreenCanvas(width, Math.max(1, Math.round((image.height * width) / image.width)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const small = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.76 });
  await (await caches.open(INSIGHT_PHOTOS)).put(photoKey(id), new Response(small, { headers: { 'Content-Type': 'image/jpeg' } }));
}
async function insightPhoto(event, id) {
  const kept = await (await caches.open(INSIGHT_PHOTOS)).match(photoKey(id));
  if (kept && isDown()) return kept;
  try {
    const response = await fromServer(event.request);
    if (response.ok && !kept) event.waitUntil(keepPhoto(id, response.clone()).catch(() => {}));
    return response;
  } catch (error) {
    if (kept) return kept;
    throw error;
  }
}
let photosRun = null;
// Par tranches d'une minute au plus (le navigateur arrête un service worker trop long) ; la page relance la suite.
function fetchPhotos() {
  photosRun ||= (async () => {
    const until = Date.now() + 60_000;
    const res = await fetch('/portail/miniatures/liste.json', { cache: 'no-cache' });
    if (!res.ok) return { left: 0 };
    const cache = await caches.open(INSIGHT_PHOTOS);
    const have = new Set((await cache.keys()).map((k) => k.url.split('/').pop()));
    const queue = (await res.json()).map(String).filter((id) => !have.has(id)).reverse(); // articles récents d'abord
    let failed = 0;
    const worker = async () => {
      while (queue.length && Date.now() < until && !isDown() && failed < 20) {
        const id = queue.shift();
        try {
          const r = await fromServer(new Request(`/portail/miniatures/${id}.jpg`));
          if (r.ok) await cache.put(photoKey(id), r); else failed += 1;
        } catch { failed += 1; }
      }
    };
    await Promise.all([worker(), worker()]); // 2 à la fois au plus, dans la même file que l'appli
    return { left: queue.length };
  })().catch(() => ({ left: -1 })).finally(() => { photosRun = null; });
  return photosRun;
}

// Envois : toujours au serveur, jamais rejoués.
async function insightWrite(event, url) {
  const { request } = event;
  const logout = LOGOUT_PATH.test(url.pathname);
  if (logout) await clearData(); // même si le serveur ne répond pas
  try {
    const response = await fetch(request);
    if (response.ok && (LOGIN_PATH.test(url.pathname) || url.pathname === SAGE_DB_PATH)) await clearData();
    if (response.ok && LOGIN_PATH.test(url.pathname)) {
      const body = await response.clone().json().catch(() => null);
      if (body?.session?.authenticated) await noteSession(body);
    }
    return response;
  } catch (error) {
    if (request.signal?.aborted || !fromInsight(request)) throw error;
    return jsonResponse(503, { ok: false, code: 'HORS_LIGNE', message: 'Serveur injoignable : rien n’est mis en attente. Au retour du réseau, vérifiez si l’action est passée avant de la refaire.' });
  }
}

// ── Page et fichiers de l'appli ──
async function keepShell(response) {
  const cache = await caches.open(INSIGHT_SHELL);
  const html = await response.clone().text();
  const names = [...html.matchAll(/\.\/((?:assets|pwa)\/[\w.-]+)/g)].map((m) => `/app/${m[1]}`);
  if (!names.some((n) => n.endsWith('.js'))) return;
  // La page n'est remplacée qu'une fois tous ses fichiers présents : jamais de page sans son programme.
  await Promise.all([...new Set(names)].map(async (n) => { if (!(await cache.match(n))) await cache.add(n); }));
  await cache.put('/app/', response);
  // Fichiers des versions précédentes : retirés s'ils ne sont plus cités nulle part.
  const texts = [html, ...await Promise.all(names.filter((n) => /\.(js|css)$/.test(n)).map(async (n) => (await cache.match(n))?.text() || ''))].join('\n');
  for (const k of await cache.keys()) {
    const path = new URL(k.url).pathname;
    if (path.startsWith('/app/assets/') && !texts.includes(path.split('/').pop())) await cache.delete(k);
  }
}
async function openInsight(event) {
  const cache = await caches.open(INSIGHT_SHELL);
  const kept = await cache.match('/app/');
  if (kept && isDown()) return kept;
  try {
    const response = await (kept ? fromServer(event.request, { queued: false })
      : Promise.race([fetch(event.request), sleep(NAV_TIMEOUT_MS).then(() => { throw new Error('Réseau trop lent'); })]));
    if (response.ok && !response.redirected && response.type === 'basic') event.waitUntil(keepShell(response.clone()).catch(() => {}));
    return response;
  } catch { return kept || offlinePage(); }
}
async function insightFile(event, url) {
  const cache = await caches.open(INSIGHT_SHELL);
  const kept = await cache.match(url.pathname);
  if (kept && isDown()) return kept;
  try {
    const response = await fromServer(event.request);
    if (response.ok && response.type === 'basic') event.waitUntil(cache.put(url.pathname, response.clone()).catch(() => {}));
    return response;
  } catch (error) {
    if (kept) return kept;
    throw error;
  }
}

self.addEventListener('message', (event) => {
  // Première visite : la page s'est chargée avant le service worker, on copie ses fichiers maintenant.
  if (event.data?.type === 'hi-preparer') event.waitUntil(fetch('/app/', { credentials: 'same-origin' }).then((r) => (r.ok ? keepShell(r) : null)).catch(() => {}));
  if (event.data?.type === 'hi-joignable') { downUntil = 0; lastAnswer = Date.now(); }
  if (event.data?.type === 'hi-photos') event.waitUntil(fetchPhotos().then(({ left }) => event.source?.postMessage({ type: 'hi-photos', left })));
  if (event.data?.type === 'hi-etat' && served.has(event.source?.id)) event.source.postMessage({ type: 'hi-copie', date: served.get(event.source.id) });
});

// Renvoie true si la requête est prise en charge ici.
function handleInsight(event, url) {
  const { request } = event;
  const { method } = request;
  if (request.mode === 'navigate') {
    if (method !== 'GET' || !isInsight(url) || url.searchParams.has('standalone')) return false;
    event.respondWith(openInsight(event));
    return true;
  }
  if (method === 'GET' && /^\/app\/(assets|pwa)\//.test(url.pathname)) { event.respondWith(insightFile(event, url)); return true; }
  if (!url.pathname.startsWith('/api/')) return false;
  if (method === 'POST' && (LOGIN_PATH.test(url.pathname) || LOGOUT_PATH.test(url.pathname) || url.pathname === SAGE_DB_PATH)) { event.respondWith(insightWrite(event, url)); return true; }
  if (!fromInsight(request)) return false; // House Store, Campagnes… gardent leur fonctionnement
  const photo = method === 'GET' && url.pathname.match(PHOTO_PATH);
  if (photo) { event.respondWith(insightPhoto(event, photo[1])); return true; }
  const read = method === 'GET' ? READS.some((p) => url.pathname.startsWith(p)) && !NEVER.test(url.pathname) : method === 'POST' && POST_READS.has(url.pathname);
  if (read) { event.respondWith(insightRead(event, url)); return true; }
  if (method !== 'GET' && method !== 'HEAD') { event.respondWith(insightWrite(event, url)); return true; }
  return false;
}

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
