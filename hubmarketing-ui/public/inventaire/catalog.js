// Catalogue des articles gardé sur l'appareil du vendeur (IndexedDB), pour chercher un article sans réseau.
//  - Téléchargé depuis /api/inventaire/articles/catalog (~75 Ko compressés, ~0,6 Mo sur l'appareil pour ~4 000 articles).
//  - Mise à jour automatique : à l'ouverture, toutes les 5 minutes tant que la page est affichée, au retour du réseau
//    et quand l'appli revient au premier plan. L'ETag évite de retélécharger un catalogue inchangé (réponse 304).
//  - findArticles() interroge Sage en direct ; si le serveur ne répond pas (Wi-Fi coupé, serveur ou Sage arrêté),
//    la recherche se fait dans le catalogue local, avec l'heure de sa dernière mise à jour.
import { ApiError } from './common.js';
import { buildIndex, searchIndex } from './catalog-search.js';

const CATALOG_URL = '/api/inventaire/articles/catalog';
const DB_NAME = 'house-store-catalogue';
const STORE = 'catalog';
const KEY = 'current';
const REFRESH_MS = 5 * 60_000;
const SEARCH_TIMEOUT_MS = 6000; // Wi-Fi faible : au-delà, la recherche passe sur le catalogue local

let current = null; // { etag, database, depots, rows, fetchedAt }
let index = null;
let refreshing = null;
let lastError = '';
let started = null;
const listeners = new Set();
const emit = () => { for (const fn of listeners) { try { fn(catalogInfo()); } catch { /* écouteur fautif ignoré */ } } };

// ── IndexedDB (indisponible en navigation privée : le catalogue reste alors en mémoire) ──
let dbPromise;
function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) { reject(new Error('IndexedDB indisponible')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Catalogue local bloqué par un autre onglet.'));
  });
  return dbPromise;
}
async function readStored() {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE).objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}
async function writeStored(value) {
  const d = await db();
  await new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, KEY);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Écriture du catalogue annulée.'));
  });
}
const persist = () => writeStored(current).catch((e) => console.warn('[catalogue] non enregistré sur l’appareil :', e?.message || e));

// ── Mise à jour ──────────────────────────────────────────────────────────────
export function refreshCatalog() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const headers = { Accept: 'application/json' };
      if (current?.etag && current.rows?.length) headers['If-None-Match'] = current.etag;
      const res = await fetch(CATALOG_URL, { credentials: 'same-origin', cache: 'no-store', headers });
      if (res.status === 304 && current) {
        current = { ...current, fetchedAt: Date.now() };
      } else if (res.ok) {
        const data = await res.json();
        current = { etag: res.headers.get('ETag') || '', database: data.database || '', depots: data.depots || [], rows: data.rows || [], fetchedAt: Date.now() };
        index = buildIndex(current.rows);
      } else {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Erreur ${res.status}`);
      }
      lastError = '';
      await persist();
    } catch (e) {
      lastError = e instanceof TypeError ? 'Serveur injoignable' : e.message;
    } finally {
      refreshing = null;
      emit();
    }
  })();
  emit();
  return refreshing;
}

const stale = () => !current || Date.now() - current.fetchedAt > REFRESH_MS;
const refreshIfStale = () => { if (!document.hidden && navigator.onLine !== false && stale()) refreshCatalog(); };

// Lit le catalogue déjà présent sur l'appareil, puis lance les mises à jour automatiques. Sans effet au 2e appel.
export function startCatalog() {
  started ||= (async () => {
    try {
      const stored = await readStored();
      if (stored?.rows?.length && !current) { current = stored; index = buildIndex(stored.rows); emit(); }
    } catch (e) { console.warn('[catalogue] lecture locale impossible :', e?.message || e); }
    refreshCatalog();
    setInterval(refreshIfStale, 60_000);
    addEventListener('online', () => refreshCatalog());
    document.addEventListener('visibilitychange', refreshIfStale);
  })();
  return started;
}

export function catalogInfo() {
  return { count: current?.rows?.length || 0, fetchedAt: current?.fetchedAt || 0, refreshing: !!refreshing, error: lastError };
}
export function onCatalogChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// ── Recherche : Sage en direct, catalogue local si le serveur ne répond pas ───
async function localSearch(q, browse) {
  await started;
  if (!index) return null;
  return { rows: searchIndex(index, q, { browse }), offline: true, at: current.fetchedAt };
}
// Recherche directement dans le catalogue de l'appareil (null s'il n'est pas encore téléchargé).
export async function searchCatalog(q) { return (await localSearch(q, false))?.rows ?? null; }
// Article dont la référence ou un code (code-barres, fournisseur, coloris) est exactement ce code, sinon null.
export async function catalogArticle(code) {
  const rows = await searchCatalog(code);
  const c = String(code || '').trim().toUpperCase();
  return rows?.find((r) => r.ref === c || String(r.barcode || '').toUpperCase() === c || r.scan || Object.hasOwn(r.codes || {}, c))
    || (rows?.length === 1 && /^\d{8,14}$/.test(c) ? rows[0] : null);
}
const noCatalog = () => new Error('Serveur injoignable et catalogue pas encore téléchargé sur cet appareil.');

// Même réponse que api('/articles?…') : { rows }, plus offline/at quand elle vient du catalogue local.
export async function findArticles(q, { browse = false } = {}) {
  if (navigator.onLine === false) { const local = await localSearch(q, browse); if (local) return local; throw noCatalog(); }
  const path = browse ? '/api/inventaire/articles?browse=1' : `/api/inventaire/articles?q=${encodeURIComponent(q)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: ctrl.signal });
    const json = await res.json().catch(() => ({}));
    if (res.ok) return { rows: json.rows || [], offline: false };
    // Serveur joignable mais Sage indisponible (5xx) : le catalogue local vaut mieux qu'une erreur.
    if (res.status >= 500) { const local = await localSearch(q, browse); if (local) return local; }
    throw new ApiError(json.error || `Erreur ${res.status}`, res.status, json);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const local = await localSearch(q, browse);
    if (local) return local;
    throw noCatalog();
  } finally { clearTimeout(timer); }
}
