// DOCK : transferts d'articles entre dépôts (Normandie ↔ Magenta…), en deux temps.
//  1. Le préparateur (dépôt d'origine) scanne ce qu'il charge, puis expédie le bon.
//  2. Le récepteur (dépôt de destination) scanne ce qu'il décharge.
// Quand les quantités reçues correspondent aux quantités envoyées, le bon peut être validé : le serveur
// demande alors à Sage (SageStockApi, processus natif IPMDocTransferer) la pièce « Mouvement de transfert » (MT).
// Rien n'est écrit dans Sage avant cette validation.
export const DOCK_STATUS = {
  preparing: 'En préparation',
  in_transit: 'En transit',
  receiving: 'En réception',
  sending: 'Envoi à Sage…',
  done: 'Transféré',
  uncertain: 'À vérifier dans Sage',
  cancelled: 'Annulé',
};
export const MAX_LINES = 200;
export const MAX_QTY = 100000;

export const normRef = (v) => String(v ?? '').trim().toUpperCase().slice(0, 19);
export const cleanText = (v, max = 200) => String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max);
const qty = (v) => { const n = Math.round(Number(v) * 1000) / 1000; return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_QTY) : null; };

// Ajoute (delta > 0) ou retire (delta < 0) une quantité sur une ligne, côté 'sent' ou 'received'.
// set = true remplace la quantité au lieu de l'ajouter. Une ligne vide des deux côtés disparaît.
export function applyScan(lines, { ref, name = '', delta = 1, set = false }, side) {
  const key = normRef(ref);
  if (!key) return { error: 'Référence manquante.' };
  if (!['sent', 'received'].includes(side)) return { error: 'Côté inconnu.' };
  const amount = qty(set ? delta : Math.abs(delta));
  if (amount === null) return { error: 'Quantité invalide.' };
  const list = lines.map((l) => ({ ...l }));
  let line = list.find((l) => l.ref === key);
  if (!line) {
    if (list.length >= MAX_LINES) return { error: `${MAX_LINES} articles au plus par transfert.` };
    if (!set && delta < 0) return { error: 'Article absent du bon.' };
    line = { ref: key, name: cleanText(name, 120), sent: 0, received: 0 };
    list.push(line);
  } else if (name && !line.name) line.name = cleanText(name, 120);
  const next = set ? amount : Math.round((line[side] + (delta < 0 ? -amount : amount)) * 1000) / 1000;
  if (next < 0) return { error: 'La quantité ne peut pas être négative.' };
  if (next > MAX_QTY) return { error: 'Quantité trop élevée.' };
  line[side] = next;
  return { lines: list.filter((l) => l.sent > 0 || l.received > 0), line };
}

// Comparaison envoyé / reçu, ligne par ligne. closed = bon terminé : un article jamais reçu n'est plus
// « à recevoir » mais un manquant (il reste au dépôt d'origine).
export function compareLines(lines = [], { closed = false } = {}) {
  const rows = lines.map((l) => {
    const diff = Math.round((l.received - l.sent) * 1000) / 1000;
    const state = l.sent === 0 ? 'unexpected' : diff === 0 ? 'ok' : (l.received === 0 && !closed) ? 'pending' : diff < 0 ? 'missing' : 'extra';
    return { ...l, diff, state };
  });
  const count = (s) => rows.filter((r) => r.state === s).length;
  const sentLines = rows.filter((r) => r.sent > 0);
  return {
    rows,
    ok: count('ok'), pending: count('pending'), missing: count('missing'), extra: count('extra'), unexpected: count('unexpected'),
    totalSent: sentLines.reduce((s, r) => s + r.sent, 0),
    totalReceived: rows.reduce((s, r) => s + r.received, 0),
    matches: sentLines.length > 0 && rows.every((r) => r.state === 'ok'),
  };
}

// Lignes à envoyer à Sage : quantités envoyées si tout correspond ; quantités reçues sur forçage.
export function planTransfer(transfer, { force = false } = {}) {
  const cmp = compareLines(transfer.lines);
  if (!cmp.matches && !force) return { error: 'Les quantités reçues ne correspondent pas encore aux quantités envoyées.' };
  const lines = transfer.lines
    .map((l) => ({ articleRef: l.ref, quantity: cmp.matches ? l.sent : l.received }))
    .filter((l) => l.quantity > 0);
  if (!lines.length) return { error: 'Aucun article reçu : rien à transférer.' };
  return { lines, forced: !cmp.matches };
}

// Ce que chacun peut faire selon le statut (les droits de dépôt sont vérifiés par le routeur).
// can(droit) : droits du compte (dock.create, dock.scan…) ; tout permis par défaut.
export function allowedActions(transfer, can = () => true) {
  const s = transfer.status;
  const cmp = compareLines(transfer.lines);
  const atReception = s === 'in_transit' || s === 'receiving';
  return {
    prepare: s === 'preparing' && can('dock.scan'),
    ship: can('dock.ship') && s === 'preparing' && transfer.lines.some((l) => l.sent > 0),
    receive: atReception && can('dock.scan'),
    validate: can('dock.validate') && atReception && cmp.matches,
    force: can('dock.force') && atReception && !cmp.matches && transfer.lines.some((l) => l.received > 0),
    reopen: can('dock.reopen') && atReception,
    retry: can('dock.force') && (s === 'uncertain' || s === 'sending'),
    cancel: (s === 'preparing' && can('dock.cancel')) || (atReception && can('dock.recall')),
  };
}

export const isClosed = (t) => t.status === 'done';

export function summary(t) {
  const cmp = compareLines(t.lines, { closed: isClosed(t) });
  return {
    id: t.id, number: t.number, status: t.status, statusLabel: DOCK_STATUS[t.status] || t.status,
    from: t.from, to: t.to, reference: t.reference || '', createdAt: t.createdAt, createdBy: t.createdBy,
    shippedAt: t.shippedAt || null, shippedBy: t.shippedBy || '', piece: t.piece || '',
    articles: t.lines.length, totalSent: cmp.totalSent, totalReceived: cmp.totalReceived,
    matches: cmp.matches, gaps: cmp.missing + cmp.extra + cmp.unexpected,
  };
}

// Journal exporté (CSV Excel) : une ligne par article et par bon, du plus récent au plus ancien.
const frStamp = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const lastEvent = (t, re) => (t.history || []).find((h) => re.test(h.action || '')) || null;

export function exportRows(transfers = []) {
  const head = ['N° bon', 'Statut', 'Départ', 'Arrivée', 'Référence', 'Pièce Sage', 'Créé le', 'Créé par', 'Expédié le', 'Expédié par',
    'Réceptionné par', 'Validé le', 'Validé par', 'Validation forcée', 'Réf. article', 'Désignation', 'Qté envoyée', 'Qté reçue', 'Écart'];
  const rows = [head];
  for (const t of transfers) {
    const validated = lastEvent(t, /^Mouvement de transfert créé/) || lastEvent(t, /^Validation/);
    const base = [t.number, DOCK_STATUS[t.status] || t.status, t.from, t.to, t.reference || '', t.piece || '',
      frStamp(t.createdAt), t.createdBy || '', frStamp(t.shippedAt), t.shippedBy || '', t.receivedBy || '',
      t.status === 'done' ? frStamp(validated?.at) : '', t.status === 'done' ? (validated?.by || '') : '', t.forced ? 'oui' : 'non'];
    const lines = t.lines?.length ? t.lines : [null];
    for (const l of lines) {
      rows.push(l ? [...base, l.ref, l.name || '', l.sent, l.received, Math.round((l.received - l.sent) * 1000) / 1000] : [...base, '', '', '', '', '']);
    }
  }
  return rows;
}

// Séparateur « ; » et virgule décimale pour Excel en français ; BOM pour les accents.
const csvCell = (v) => {
  const s = typeof v === 'number' ? String(v).replace('.', ',') : String(v ?? '');
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
