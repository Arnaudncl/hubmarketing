// Références de transport saisies dans Sage et comparaison de la date Sage à l'ETA Swire.

const CONTAINER = /^[A-Z]{4}\d{7}$/;
// BL ou booking : commence par des lettres et finit par des chiffres (écarte « 40HCTNB1 », type de conteneur).
const SHIPMENT = /^[A-Z]{2}[A-Z0-9]{2,}\d{4,}$/;

export function extractRefs(values) {
  const seen = new Set();
  const refs = [];
  for (const value of values) {
    const ref = String(value ?? '').trim().toUpperCase();
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    if (CONTAINER.test(ref)) refs.push({ value: ref, kind: 'container' });
    else if (SHIPMENT.test(ref)) refs.push({ value: ref, kind: 'shipment' });
  }
  return refs.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'shipment' ? -1 : 1));
}

const DAY_MS = 86_400_000;
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export function compareOrder(sageDate, tracking) {
  const noDiff = (result) => ({ result, diffDays: null });
  if (!tracking) return noDiff('SANS_REFERENCE');
  if (tracking.outcome === 'not_found') return noDiff('INTROUVABLE');
  if (tracking.outcome !== 'found') return noDiff('ERREUR');
  const eta = tracking.arrival?.date;
  if (!eta) return noDiff('ARRIVEE_NON_DATEE');
  if (!sageDate) return noDiff('SAGE_SANS_DATE');
  const diffDays = daysBetween(sageDate, eta);
  if (diffDays === 0) return { result: 'IDENTIQUE', diffDays };
  // Swire n'indique pas son fuseau horaire : un jour d'écart n'est pas forcément réel.
  return { result: Math.abs(diffDays) === 1 ? 'A_1_JOUR' : 'ECART', diffDays };
}

export function sharedRefRemarks(orders) {
  const piecesByRef = new Map();
  for (const order of orders) {
    for (const ref of order.refs) {
      if (!piecesByRef.has(ref.value)) piecesByRef.set(ref.value, new Set());
      piecesByRef.get(ref.value).add(order.piece);
    }
  }
  const shared = new Map();
  for (const pieces of piecesByRef.values()) {
    if (pieces.size < 2) continue;
    for (const piece of pieces) {
      const others = shared.get(piece) || new Set();
      for (const other of pieces) if (other !== piece) others.add(other);
      shared.set(piece, others);
    }
  }
  return new Map([...shared].map(([piece, others]) => [piece, [...others]]));
}
