export function sanitizeSale(raw) {
  if (!['DEVIS', 'BC'].includes(raw?.type)) throw new Error('Choisissez Devis ou Bon de commande.');
  const text = (v, n) => String(v ?? '').trim().slice(0, n);
  const code = (v, max) => { const value = String(v ?? '').trim(); if (!value || value.length > max) throw new Error('Identifiant Sage vide ou trop long.'); return value; };
  const clientCode = code(raw.clientCode, 17);
  const sellerCode = code(raw.sellerCode, 80);
  if (!clientCode || !sellerCode) throw new Error('Choisissez un client et un vendeur Sage.');
  if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 200) throw new Error('Le document doit contenir entre 1 et 200 lignes.');
  const lines = raw.lines.map((l) => {
    const articleRef = code(l.articleRef, 19).toUpperCase();
    const depotCode = code(l.depotCode, 80);
    const quantity = Number(l.quantity);
    const discountPercent = l.discountPercent == null || l.discountPercent === '' ? null : Number(l.discountPercent);
    if (!articleRef || !depotCode || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100000 ||
        (discountPercent !== null && (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100))) {
      throw new Error('Vérifiez les références, dépôts, quantités et remises (0 à 100 %).');
    }
    return { articleRef, depotCode, quantity, discountPercent };
  });
  return { type: raw.type, clientCode, sellerCode, note: text(raw.note, 17), lines };
}
