// Comptage d'inventaire sans réseau : les comptages sont appliqués sur l'appareil, mis en file d'attente,
// puis envoyés au serveur dans l'ordre au retour du réseau (vendeur.js : countCode, flushCounts).
//  - Chaque comptage porte un identifiant (opId) : renvoyé après une réponse perdue, le serveur ne le recompte pas.
//  - File : localStorage (petite, écrite à chaque scan, survit à la fermeture de l'appli et au redémarrage du téléphone).
//  - Inventaires ouverts et liste : IndexedDB (un inventaire peut compter des milliers de lignes).
//  - Une file par vendeur : les comptages d'un compte ne partent qu'avec la session de ce compte.
// Logique pure (applyLocal, rebase, flushOps) testée par server/modules/inventory/count-queue.test.js.

const QUEUE_KEY = 'inventaire:count-queue:v1';

export const newOpId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const sameCode = (l, code) => l.ref === code || (l.barcode && String(l.barcode).toUpperCase() === code);

// Comptage appliqué sur l'appareil (mêmes règles que applyCount côté serveur). article : ligne à créer si l'article
// n'est pas encore dans l'inventaire ({ ref, name, barcode, family }). Modifie inv ; renvoie { line } ou { error }.
export function applyLocal(inv, rawCode, { delta, set }, { article = null, by = '', at = new Date().toISOString() } = {}) {
  const code = String(rawCode || '').trim().toUpperCase();
  let idx = inv.lines.findIndex((l) => sameCode(l, code));
  if (idx < 0) {
    if (!article) return { error: `Article « ${code} » inconnu sur cet appareil : comptez-le quand le réseau sera revenu.` };
    idx = inv.lines.findIndex((l) => l.ref === article.ref);
    if (idx < 0) {
      inv.lines.push({ ref: article.ref, name: article.name || article.ref, barcode: article.barcode || '', family: article.family || '',
        counted: null, extra: inv.scope?.type !== 'free', recount: false, unitsPerPack: null, theoAtCount: null, stockAtRequest: null, localOnly: true });
      idx = inv.lines.length - 1;
    }
  }
  const line = inv.lines[idx];
  const next = set !== undefined && set !== null && set !== '' ? Number(set) : Number(line.counted || 0) + Number(delta || 0);
  if (!Number.isFinite(next) || next < 0) return { error: 'La quantité comptée ne peut pas être négative.' };
  if (next > 99999) return { error: 'Quantité trop grande.' };
  inv.lines[idx] = { ...line, counted: round2(next), countedAt: at, countedBy: by, recount: false, pending: true };
  return { line: inv.lines[idx] };
}

// Inventaire lu sur le serveur + comptages encore en attente : ce que le vendeur a réellement compté.
export function rebase(serverInv, ops) {
  const inv = { ...serverInv, lines: (serverInv.lines || []).map((l) => ({ ...l })) };
  for (const op of ops) applyLocal(inv, op.code, op, { article: op.article || null, by: op.by || '', at: op.countedAt });
  return inv;
}

// ── File d'attente (stockage injecté : localStorage dans la page, faux stockage dans les tests) ──
export function createQueue(storage = globalThis.localStorage) {
  const read = () => { try { return JSON.parse(storage.getItem(QUEUE_KEY)) || []; } catch { return []; } };
  const write = (ops) => { storage.setItem(QUEUE_KEY, JSON.stringify(ops)); };
  return {
    all: read,
    pending: ({ invId, user } = {}) => read().filter((o) => (!invId || o.invId === invId) && (!user || o.user === user)),
    push(op) { write([...read(), op]); },
    remove(opId) { write(read().filter((o) => o.opId !== opId)); },
    drop(pred) { write(read().filter((o) => !pred(o))); },
  };
}

// Envoie les comptages d'un vendeur dans l'ordre. send(op) -> réponse du serveur ; une erreur sans status
// (réseau, délai) ou 5xx arrête l'envoi (nouvel essai plus tard), une erreur 4xx écarte ce comptage (refusé).
export async function flushOps(queue, { user, send, onApplied = () => {}, onRejected = () => {} }) {
  let sent = 0;
  const rejected = [];
  for (const op of queue.pending({ user })) {
    try {
      const out = await send(op);
      queue.remove(op.opId);
      sent++;
      onApplied(op, out);
    } catch (e) {
      if (!e?.status || e.status >= 500) return { sent, rejected, stopped: true, error: e };
      queue.remove(op.opId);
      rejected.push({ op, error: e });
      onRejected(op, e);
    }
  }
  return { sent, rejected, stopped: false };
}

// ── Inventaires et liste gardés sur l'appareil (IndexedDB) ──────────────────
let dbPromise;
function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) { reject(new Error('IndexedDB indisponible')); return; }
    const req = indexedDB.open('house-store-comptage', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
async function kv(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Écriture locale annulée.'));
  });
}
const quiet = (p, fallback = null) => p.catch((e) => { console.warn('[comptage] stockage local :', e?.message || e); return fallback; });
export const saveInventory = (inv) => quiet(kv('readwrite', (s) => s.put({ ...inv, savedAt: Date.now() }, `inv:${inv.id}`)));
export const loadInventory = (id) => quiet(kv('readonly', (s) => s.get(`inv:${id}`)));
export const dropInventory = (id) => quiet(kv('readwrite', (s) => s.delete(`inv:${id}`)));
export const saveList = (rows) => quiet(kv('readwrite', (s) => s.put({ rows, savedAt: Date.now() }, 'list')));
export const loadList = () => quiet(kv('readonly', (s) => s.get('list')));
