// Fusion d'une feuille Excel importée (voir server/modules/campaigns/house-xlsx.js) dans la sélection
// d'une campagne. Module ES pur (page /campagnes et tests Node), aucune dépendance au DOM.
//
// Règles :
// - Seules les références connues du catalogue Sage de la base active (HOUSE) sont reprises ; une
//   référence absente ne pourrait pas recevoir de promotion Sage.
// - Les articles en sommeil sont écartés.
// - La remise vient de la colonne « Remise … » (0,35 ou 35 %). Le « nouveau tarif TTC » du fichier n'est
//   utilisé que sur demande, pour déduire une remise quand la colonne remise est vide : ses prix peuvent
//   venir d'une autre base (ex. House Tahiti) et ne pas correspondre aux prix HOUSE.

const round2 = (n) => Math.round(n * 100) / 100;

export function remiseFromTarget(priceTtc, targetTtc) {
  if (!(priceTtc > 0) || !(targetTtc > 0) || targetTtc >= priceTtc) return null;
  const pct = round2((1 - targetTtc / priceTtc) * 100);
  return pct > 0 && pct <= 90 ? pct : null;
}

// rows : lignes d'une feuille ({ ref, name, remisePct, targetTtc }) ; currentItems : sélection actuelle.
// options : mode 'merge' (compléter) | 'replace' (remplacer la sélection) ; noRemise 'add' | 'skip' ;
//           deriveFromTarget : déduire la remise du nouveau tarif quand elle manque.
export function planImport(rows, { currentItems = [], productsByRef = new Map(), mode = 'merge', noRemise = 'add', deriveFromTarget = false } = {}) {
  const stats = { total: rows.length, added: 0, updated: 0, unchanged: 0, removed: 0, derived: 0, skippedNoRemise: 0, noStock: 0, unknown: [], dormant: [] };
  const base = mode === 'replace' ? [] : currentItems.map((i) => ({ ...i }));
  const byRef = new Map(base.map((i) => [i.ref, i]));
  const imported = new Set();
  for (const row of rows) {
    const ref = String(row?.ref || '').trim().toUpperCase();
    if (!ref || imported.has(ref)) continue;
    const product = productsByRef.get(ref);
    if (!product) { stats.unknown.push(ref); continue; }
    if (product.dormant) { stats.dormant.push(ref); continue; }
    let remise = Number.isFinite(row.remisePct) ? row.remisePct : null;
    if (!(remise > 0) && deriveFromTarget) {
      const derived = remiseFromTarget(product.priceTtc, row.targetTtc);
      if (derived !== null) { remise = derived; stats.derived++; }
    }
    if (!(remise > 0) && noRemise === 'skip') { stats.skippedNoRemise++; continue; }
    imported.add(ref);
    if (!(product.stock > 0)) stats.noStock++;
    const next = Math.min(90, Math.max(0, remise || 0));
    const existing = byRef.get(ref);
    if (existing) {
      if (existing.remisePct === next) stats.unchanged++;
      else { existing.remisePct = next; stats.updated++; }
    } else {
      const item = { ref, productId: '', name: product.name || row.name || ref, remisePct: next };
      base.push(item);
      byRef.set(ref, item);
      stats.added++;
    }
  }
  if (mode === 'replace') stats.removed = currentItems.filter((i) => !imported.has(i.ref)).length;
  stats.promoRates = new Set(base.filter((i) => i.remisePct > 0).map((i) => round2(i.remisePct))).size; // une promotion Sage par taux
  stats.items = base.length;
  return { items: base, stats };
}
