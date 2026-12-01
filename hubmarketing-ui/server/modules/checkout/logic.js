// Caisse : reconstruit chaque demande champ par champ. La base et le dépôt viennent du serveur, jamais de la page ;
// les prix de la page ne sont jamais transmis, Sage les calcule.
const MODES = new Set(['especes', 'carte', 'cheque', 'virement']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value, max) => String(value ?? '').trim().slice(0, max);
function required(value, max, message) {
  const clean = String(value ?? '').trim();
  if (!clean || clean.length > max) throw new Error(message);
  return clean;
}
function amount(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > 1_000_000_000) throw new Error('Montant de règlement invalide.');
  return n;
}
function day(value) {
  const clean = String(value ?? '');
  if (!DAY.test(clean) || Number.isNaN(Date.parse(clean))) throw new Error('Date invalide.');
  return clean;
}

function sanitizePayments(raw) {
  if (!Array.isArray(raw) || raw.length > 8) throw new Error('Règlements invalides.');
  return raw.map((p) => {
    if (!MODES.has(p?.mode)) throw new Error('Mode de règlement invalide.');
    const clean = { mode: p.mode, amount: amount(p.amount), reference: text(p.reference, 17) || null, schedule: null };
    if (p.schedule != null) {
      if (p.mode !== 'carte' || !Array.isArray(p.schedule) || p.schedule.length < 2 || p.schedule.length > 4) throw new Error('Échéancier invalide.');
      clean.schedule = p.schedule.map((s) => ({ date: day(s?.date), amount: amount(s?.amount) }));
      if (clean.schedule.reduce((sum, s) => sum + s.amount, 0) !== clean.amount) throw new Error('La somme des échéances doit égaler le règlement.');
    }
    return clean;
  });
}

function sanitizeLines(raw, depot) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new Error('Le document doit contenir entre 1 et 200 lignes.');
  return raw.map((l) => {
    const quantity = Number(l?.quantity);
    const discountPercent = l?.discountPercent == null || l.discountPercent === '' ? null : Number(l.discountPercent);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000
      || (discountPercent !== null && (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100))) {
      throw new Error('Vérifiez les quantités et remises.');
    }
    return { articleRef: required(l?.articleRef, 19, 'Référence article invalide.').toUpperCase(), quantity, discountPercent, depotCode: depot };
  });
}

// Retourne { kind, body } : kind choisit la route du connecteur, body est envoyé tel quel.
export function buildConnectorRequest(raw, { database, depot }) {
  const requestId = String(raw?.requestId ?? '');
  if (!UUID.test(requestId)) throw new Error('Identifiant de demande invalide.');
  const note = text(raw.note, 17);
  const soldAt = day(raw.soldAt);
  if (raw.orderPiece != null) {
    return { kind: 'balance', body: { requestId, database, orderPiece: required(raw.orderPiece, 13, 'Numéro de commande invalide.'), note, soldAt, payments: sanitizePayments(raw.payments ?? []) } };
  }
  const base = {
    requestId, database, note,
    clientCode: required(raw.clientCode, 17, 'Client Sage invalide.'),
    sellerCode: required(raw.sellerCode, 80, 'Vendeur Sage invalide.'),
    lines: sanitizeLines(raw.lines, depot),
  };
  if (raw.type === 'DEVIS') return { kind: 'quote', body: { ...base, type: 'DEVIS' } };
  if (raw.type !== 'FA' && raw.type !== 'BC') throw new Error('Type de document invalide.');
  const payments = sanitizePayments(raw.payments ?? []);
  if (raw.type === 'FA' && !payments.length) throw new Error('Une facture doit comporter un règlement.');
  return { kind: raw.type === 'BC' ? 'order' : 'invoice', body: { ...base, type: raw.type, soldAt, payments } };
}

// Réponse du connecteur ramenée à une seule forme pour la page.
export function normalizeResult(result, requestId) {
  const settlements = Array.isArray(result?.settlements) ? result.settlements : [];
  return {
    requestId, database: result?.database, piece: result?.piece,
    totalHt: result?.totalHt, totalTtc: result?.totalTtc,
    needsReview: result?.needsReview === true,
    settlement: settlements.map((s) => s.piece).filter(Boolean).join(', ') || null,
    settlements,
  };
}
