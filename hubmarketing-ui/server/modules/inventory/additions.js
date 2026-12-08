// Ajouts de quantité saisis par les vendeurs (page Magasin) : règles sans accès base ni fichiers (testées dans additions.test.js).
//  - Le vendeur saisit référence (ou code-barres), coloris pour un article à gamme, et quantité ; il envoie un rapport à la direction.
//  - Rien n'est écrit dans Sage avant la validation de la direction.
//  - Contrôle achats/ventes : stock tous dépôts après ajout comparé aux quantités achetées moins vendues (HOUSE_REPORTING).
//  - Article sans PU HT (prix d'achat Sage) : signalé au vendeur à la saisie, bloqué jusqu'à ce que la direction le renseigne dans Sage.
//  - Validation : un mouvement d'entrée de stock Sage (pont Objets Métiers), sur le coloris choisi pour un article à gamme,
//    dans la base de l'ajout (HOUSE ou HOUSE_TEST). « Saisi dans Sage » reste possible si l'entrée a été faite à la main.
import { cleanText, normRef } from './logic.js';

export const ADD_STATUS = {
  submitted: 'À valider',
  partial: 'Traité en partie',
  validated: 'Traité par la direction',
  rejected: 'Rejeté',
  cancelled: 'Annulé',
};
// Au-delà, la direction doit trancher la ligne (appliquer ou ignorer) avant l'envoi à Sage.
export const ADD_THRESHOLDS = { qty: 10, value: 50000, recentPurchaseDays: 7 };
export const MAX_ADD_LINES = 200;
export const MAX_ADD_QTY = 99999;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (v) => Math.round(num(v) * 100) / 100;
const daysBetween = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86400000;
const sign = (n) => (n > 0 ? `+${n}` : `${n}`);

export const lineKey = (ref, gammeNo) => (gammeNo ? `${normRef(ref)}|${Math.trunc(num(gammeNo))}` : normRef(ref));

// Lignes envoyées par la page : { code, gammeNo, qty, note }. Quantité entière ; doublons fusionnés (même article et coloris).
export function sanitizeAdditionLines(raw) {
  if (!Array.isArray(raw) || !raw.length) return { error: 'Ajoutez au moins un article.' };
  if (raw.length > MAX_ADD_LINES) return { error: `${MAX_ADD_LINES} lignes au plus par envoi.` };
  const out = new Map();
  for (const r of raw) {
    const code = String(r?.code ?? r?.ref ?? '').trim().toUpperCase().slice(0, 64);
    if (!code) return { error: 'Référence manquante sur une ligne.' };
    const qty = Number(r?.qty);
    if (!Number.isInteger(qty) || qty < 1) return { error: `${code} : la quantité ajoutée doit être un nombre entier (1 ou plus).` };
    if (qty > MAX_ADD_QTY) return { error: `${code} : quantité trop grande.` };
    const gammeNo = Math.trunc(num(r?.gammeNo)) > 0 ? Math.trunc(num(r.gammeNo)) : null;
    const k = `${code}|${gammeNo || ''}`;
    const prev = out.get(k);
    const note = cleanText(r?.note, 200);
    if (prev) { prev.qty += qty; if (note) prev.note = cleanText(`${prev.note ? `${prev.note} · ` : ''}${note}`, 200); } else out.set(k, { code, gammeNo, qty, note });
  }
  for (const l of out.values()) if (l.qty > MAX_ADD_QTY) return { error: `${l.code} : quantité trop grande.` };
  return { lines: [...out.values()] };
}

// Ligne enregistrée à partir de l'article Sage relu par le serveur (le navigateur ne fournit que code, coloris et quantité).
//  article : { ref, name, family } ; gamme : { no, label, stock } | null ; price : { puHt, source }
export function additionLineFromArticle(article, { qty, note = '', gamme = null, price = {}, stockAtEntry = 0, by, at = new Date().toISOString() }) {
  return {
    key: lineKey(article.ref, gamme?.no),
    ref: normRef(article.ref),
    name: cleanText(article.name, 120),
    family: cleanText(article.family, 80),
    gammeNo: gamme ? Math.trunc(num(gamme.no)) : null,
    gammeLabel: gamme ? cleanText(gamme.label, 60) : '',
    qty: Math.trunc(num(qty)),
    note: cleanText(note, 200),
    puHt: round2(price.puHt),
    puSource: price.puHt > 0 ? cleanText(price.source, 40) : '',
    stockAtEntry: round2(stockAtEntry),
    gammeStockAtEntry: gamme && gamme.stock !== undefined && gamme.stock !== null ? round2(gamme.stock) : null,
    addedBy: by,
    addedAt: at,
    done: null, // { at, by, how: 'sage' | 'manual' | 'skip', ok, piece, requestId, uncertain, error }
  };
}

const isDone = (l) => !!l.done && (l.done.how !== 'sage' || l.done.ok);

// Rapport de la direction, ligne par ligne.
//  stockNow   : Map ref -> { qty } au dépôt          gammeStock : Map key -> qty au dépôt (articles à gamme)
//  stockAll   : Map ref -> qty tous dépôts            prices     : Map ref -> { puHt, source } relus dans Sage
//  activity   : Map ref -> { purchasesAll, salesAll, purchases90, sales90, lastPurchase, lastSale } (tous dépôts)
export function computeAdditionReview(add, {
  stockNow = new Map(), gammeStock = new Map(), stockAll = new Map(), prices = new Map(), activity = new Map(),
  reportingEnabled = true, thresholds = ADD_THRESHOLDS,
} = {}) {
  const lines = add.lines || [];
  const qtyByRef = new Map();
  for (const l of lines) if (!l.done || l.done.how !== 'skip') qtyByRef.set(l.ref, (qtyByRef.get(l.ref) || 0) + num(l.qty));
  const rows = lines.map((line) => {
    const now = num(stockNow.get(line.ref)?.qty);
    const price = prices.get(line.ref) || { puHt: line.puHt, source: line.puSource };
    const puHt = round2(price.puHt);
    const act = activity.get(line.ref) || null;
    const all = num(stockAll.get(line.ref));
    const qtyRef = qtyByRef.get(line.ref) || 0;
    const done = isDone(line);
    const alerts = [];
    const alert = (code, level, text) => alerts.push({ code, level, text });
    if (done) {
      const d = line.done;
      alert('done', 'info', d.how === 'skip' ? `Ignoré par ${d.by} le ${String(d.at).slice(0, 10)}.`
        : d.how === 'manual' ? `Saisi dans Sage par ${d.by} le ${String(d.at).slice(0, 10)}.`
          : `Entrée de stock Sage ${d.piece || ''} le ${String(d.at).slice(0, 10)}.`);
    } else if (line.done?.uncertain) alert('uncertain', 'warn', `Résultat Sage incertain (${line.done.error || 'délai dépassé'}) : vérifiez dans Sage le mouvement ${line.done.reference || ''}, puis choisissez « Saisi dans Sage » ou « Ignorer ».`);
    else if (line.done?.error) alert('push_failed', 'warn', `Entrée Sage refusée : ${line.done.error}`);
    if (!done && !(puHt > 0)) alert('no_pu', 'block', 'Pas de PU HT (prix d’achat) dans Sage : renseignez-le dans la fiche article puis actualisez.');
    if (!done && line.gammeNo) alert('gamme', 'info', `Entrée sur le coloris ${line.gammeLabel || line.gammeNo}.`);
    if (!done && reportingEnabled && act) {
      const expected = round2(num(act.purchasesAll) - num(act.salesAll));
      const after = round2(all + qtyRef);
      if (!(num(act.purchasesAll) > 0)) alert('no_purchase', 'warn', 'Aucun achat enregistré pour cet article : quantité sans réception fournisseur.');
      else if (after > expected) alert('over_purchases', 'warn', `Stock tous dépôts après ajout (${after}) supérieur aux achats − ventes (${round2(act.purchasesAll)} − ${round2(act.salesAll)} = ${expected}).`);
      if (act.lastPurchase && line.addedAt && daysBetween(act.lastPurchase, line.addedAt) <= thresholds.recentPurchaseDays) {
        alert('recent_purchase', 'warn', `Réception fournisseur le ${String(act.lastPurchase).slice(0, 10)} : vérifiez que l'ajout ne double pas le bon de réception.`);
      }
    } else if (!done && reportingEnabled) alert('no_purchase', 'warn', 'Aucun achat ni vente enregistré pour cet article.');
    if (!done && !reportingEnabled) alert('no_reporting', 'info', 'Contrôle achats/ventes indisponible (base de reporting).');
    const value = Math.round(num(line.qty) * puHt);
    if (!done && (num(line.qty) >= thresholds.qty || value >= thresholds.value)) alert('big_qty', 'warn', `Quantité importante : +${line.qty} (${value.toLocaleString('fr-FR')} F au PU HT).`);
    const moved = round2(now - num(line.stockAtEntry));
    if (!done && !line.gammeNo && moved !== 0) alert('moved', 'info', `Stock Sage modifié depuis la saisie (${sign(moved)}) : l'ajout s'applique au stock actuel.`);
    // Résultat incertain : jamais renvoyé automatiquement (risque de double entrée), seulement « Saisi dans Sage » ou « Ignorer ».
    const mode = done ? 'done' : !(puHt > 0) || line.done?.uncertain ? 'blocked' : 'sage';
    return {
      key: line.key, ref: line.ref, name: line.name, family: line.family, gammeNo: line.gammeNo, gammeLabel: line.gammeLabel,
      qty: num(line.qty), note: line.note, addedBy: line.addedBy, addedAt: line.addedAt,
      puHt, puSource: price.source || '', value,
      stockAtEntry: num(line.stockAtEntry), stockNow: now, target: round2(now + num(line.qty)),
      gammeStockAtEntry: line.gammeStockAtEntry ?? null, gammeStockNow: line.gammeNo ? (gammeStock.has(line.key) ? num(gammeStock.get(line.key)) : null) : null,
      stockAll: all, afterAll: round2(all + qtyRef),
      purchasesAll: num(act?.purchasesAll), salesAll: num(act?.salesAll), expected: round2(num(act?.purchasesAll) - num(act?.salesAll)),
      purchases90: num(act?.purchases90), sales90: num(act?.sales90), lastPurchase: act?.lastPurchase || null, lastSale: act?.lastSale || null,
      alerts, mode, needsDecision: mode === 'sage' && alerts.some((a) => a.level === 'warn'), done: line.done || null,
    };
  });
  const open = rows.filter((r) => r.mode !== 'done');
  return {
    rows,
    totals: {
      lines: rows.length,
      qty: rows.reduce((s, r) => s + r.qty, 0),
      value: rows.reduce((s, r) => s + r.value, 0),
      open: open.length,
      noPu: open.filter((r) => r.mode === 'blocked').length,
      sage: open.filter((r) => r.mode === 'sage').length,
      needsDecision: open.filter((r) => r.needsDecision).length,
      alerts: open.filter((r) => r.alerts.some((a) => a.level !== 'info')).length,
    },
  };
}

// Décisions de la direction (key -> 'apply' | 'skip' | 'manual').
//  - 'manual' (entrée faite à la main dans Sage) est possible sur toute ligne, malgré les alertes.
//  - Ligne Sage : 'apply' par défaut sans alerte ; avec alerte, décision obligatoire (validation refusée sinon).
//  - Ligne à gamme ou sans PU HT : 'manual' ou 'skip' ; sans décision, elle reste en attente.
export function planAdditions(review, decisions = {}) {
  const apply = [];
  const manual = [];
  const skip = [];
  const undecided = [];
  for (const r of review.rows) {
    if (r.mode === 'done') continue;
    const d = decisions[r.key] || (r.mode === 'sage' && !r.needsDecision ? 'apply' : '');
    if (d === 'skip') skip.push(r);
    else if (r.mode === 'sage' && d === 'apply') apply.push(r);
    else if (d === 'manual') manual.push(r);
    else if (r.mode === 'sage') undecided.push(r.key);
  }
  if (undecided.length) {
    return { error: `${undecided.length} ligne(s) avec alerte à trancher (appliquer ou ignorer) : ${undecided.slice(0, 8).join(', ')}${undecided.length > 8 ? '…' : ''}.`, undecided };
  }
  if (!apply.length && !manual.length && !skip.length) return { error: 'Aucune ligne à traiter : tranchez au moins une ligne.' };
  return { apply, manual, skip };
}

export function statusAfterAdditions(lines) {
  if (lines.every(isDone)) return 'validated';
  return lines.some(isDone) ? 'partial' : 'submitted';
}

// Vue vendeur : ni PU HT, ni contrôles de la direction (seulement « PU HT manquant »).
export function additionSellerView(add) {
  return {
    ...add,
    history: undefined,
    lines: (add.lines || []).map((l) => ({
      key: l.key, ref: l.ref, name: l.name, gammeLabel: l.gammeLabel, qty: l.qty, note: l.note, noPu: !(l.puHt > 0),
      done: l.done ? { how: l.done.how, ok: l.done.ok, at: l.done.at, piece: l.done.ok ? (l.done.piece || '') : '' } : null,
    })),
  };
}

export function additionSummary(add) {
  const lines = add.lines || [];
  return {
    id: add.id, kind: 'addition', number: add.number, database: add.database || '', depot: add.depot, status: add.status, statusLabel: ADD_STATUS[add.status] || add.status,
    comment: add.comment || '', createdAt: add.createdAt, createdBy: add.createdBy, submittedAt: add.createdAt, submittedBy: add.createdBy,
    validatedAt: add.validatedAt || null, validatedBy: add.validatedBy || '',
    lines: lines.length, qty: lines.reduce((s, l) => s + num(l.qty), 0), noPu: lines.filter((l) => !(l.puHt > 0) && !isDone(l)).length,
    gamme: lines.filter((l) => l.gammeNo).length, done: lines.filter(isDone).length,
    // N° des mouvements d'entrée créés dans Sage (un par passage de la direction), sans doublon.
    sagePieces: [...new Set(lines.filter((l) => l.done?.how === 'sage' && l.done.ok && l.done.piece).map((l) => String(l.done.piece)))],
  };
}
