// Calculs du tableau de décision des campagnes (module ES pur, utilisé par la page
// /campagnes et par les tests Node). Aucune dépendance au DOM.
//
// Conventions Sage chez House Store (vérifié sur HOUSE_REPORTING le 02/10/2026) :
// - AR_PrixVen est TTC quand AR_PrixTTC = 1 (quasi tous les articles), HT sinon.
// - Taux TGC résolu via les comptes de taxe article/famille -> F_TAXE (comme l'application).
// - Coût unitaire HT = CMUP (valeur du stock / quantité), à défaut AR_PrixAch.
// - Montants en XPF : pas de décimales, les prix sont arrondis au franc.

// Correspondance exacte sur l'intitulé Sage du dépôt : d'autres dépôts existent (DEGRIFFES, EXPO QL,
// ANCIEN MODELE MA/NORM, QUARTIER LATIN...) et ne doivent pas être comptés dans le stock de campagne.
export const DEPOTS = [
  { key: 'normandie', label: 'Normandie', match: 'normandie' },
  { key: 'magenta', label: 'Magenta', match: 'magenta' },
  { key: 'expo', label: 'Expo MA', match: 'expo ma' },
];
export const MARGIN_ALERT_PCT = 30;
export const ROTATION_LOW = 0.5;
export const ROTATION_HIGH = 1.2;
export const SALES_WINDOW_DAYS = 90;
// « Peu vendu » : moins de 10 % du stock écoulé sur les 3 derniers mois (« non vendu » : aucune vente).
export const SLOW_RATIO = 0.1;

const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const text = (v) => String(v ?? '').trim();
const fold = (v) => text(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function normalizeTaxRate(v) {
  const n = num(v);
  if (n <= 0) return 0;
  return n < 1 ? n * 100 : n; // 0.11 -> 11
}

function rateFromString(v) {
  const m = text(v).match(/(\d+(?:[.,]\d+)?)\s*%/);
  return m ? normalizeTaxRate(m[1]) : 0;
}

const TAX_CODE_FIELDS = [
  'AR_Taxe1', 'AR_Taxe2', 'AR_Taxe3', 'AR_Taxe',
  'ACP_ComptaCPT_Taxe1', 'ACP_ComptaCPT_Taxe2', 'ACP_ComptaCPT_Taxe3',
  'FCP_ComptaCPT_Taxe1', 'FCP_ComptaCPT_Taxe2', 'FCP_ComptaCPT_Taxe3',
];

// Taux TGC d'un article Sage (map = { code: taux } renvoyée par /api/sage/taxes).
export function pickTaxRate(row, taxMap = {}) {
  for (const field of TAX_CODE_FIELDS) {
    const code = text(row?.[field]).toUpperCase();
    if (!code) continue;
    if (taxMap[code] !== undefined) return normalizeTaxRate(taxMap[code]);
    const noLead = code.replace(/^0+/, '');
    if (noLead && taxMap[noLead] !== undefined) return normalizeTaxRate(taxMap[noLead]);
    const fromStr = rateFromString(code);
    if (fromStr > 0) return fromStr;
  }
  return 0;
}

export const refOf = (row) => text(row?.AR_Ref ?? row?.ref).toUpperCase();

export function depotKeyOf(label) {
  const f = fold(label).replace(/\s+/g, ' ');
  const depot = DEPOTS.find((d) => f === d.match);
  return depot ? depot.key : '';
}

const depotLabelOf = (row) =>
  text(row?.LIB_DEPOT || row?.DepotLabel || row?.AS_DesignationDepot || row?.DE_Intitule || row?.DE_No);

// Assemble les produits à partir des lignes Sage brutes.
//  articles : /api/sage/products rows ; stockRows : /api/sage/stock rows ; taxMap : /api/sage/taxes map
export function buildProducts({ articles = [], stockRows = [], taxMap = {} }) {
  const stockByRef = new Map();
  for (const row of stockRows) {
    const ref = refOf(row);
    if (!ref) continue;
    const entry = stockByRef.get(ref) || { depots: {}, qtyAll: 0, valueAll: 0 };
    const qty = num(row?.AS_QteSto);
    const value = num(row?.AS_MontSto);
    const key = depotKeyOf(depotLabelOf(row));
    if (key) entry.depots[key] = (entry.depots[key] || 0) + qty;
    if (qty > 0 && value > 0) { entry.qtyAll += qty; entry.valueAll += value; }
    stockByRef.set(ref, entry);
  }
  const products = [];
  for (const row of articles) {
    const ref = refOf(row);
    if (!ref) continue;
    const stockEntry = stockByRef.get(ref) || { depots: {}, qtyAll: 0, valueAll: 0 };
    const taxRate = pickTaxRate(row, taxMap);
    const isTtc = num(row?.AR_PrixTTC) === 1;
    const prixVen = num(row?.AR_PrixVen);
    const factor = 1 + taxRate / 100;
    const priceTtc = Math.round(isTtc ? prixVen : prixVen * factor);
    const priceHt = isTtc ? prixVen / factor : prixVen;
    const cmup = stockEntry.qtyAll > 0 ? stockEntry.valueAll / stockEntry.qtyAll : 0;
    const costHt = cmup > 0 ? cmup : Math.max(0, num(row?.AR_PrixAch));
    const stockByDepot = Object.fromEntries(DEPOTS.map((d) => [d.key, Math.max(0, Math.round(stockEntry.depots[d.key] || 0))]));
    products.push({
      ref,
      name: text(row?.AR_Design) || ref,
      family: text(row?.sageFamilyLabel || row?.FA_Intitule),
      supplier: text(row?.supplierName),
      dormant: num(row?.AR_Sommeil) === 1,
      taxRate,
      taxKnown: taxRate > 0,
      priceTtc,
      priceHt,
      costHt,
      costSource: cmup > 0 ? 'cmup' : (costHt > 0 ? 'prix-achat' : 'inconnu'),
      stockByDepot,
      stock: Object.values(stockByDepot).reduce((a, b) => a + b, 0),
      catNo1: num(row?.CL_No1), // catalogue Sage : catégorie / sous-catégorie (intitulés via F_CATALOGUE)
      catNo2: num(row?.CL_No2),
    });
  }
  return products;
}

export function rotationStatus(sales3m, stock) {
  if (stock <= 0) return sales3m > 0 ? 'rupture' : 'none';
  const r = sales3m / stock;
  if (r < ROTATION_LOW) return 'surstock';
  if (r > ROTATION_HIGH) return 'rupture';
  return 'ok';
}

const marginPct = (ht, cost) => (ht > 0 && cost > 0 ? ((ht - cost) / ht) * 100 : null);

// Indicateurs d'une ligne du tableau de décision.
export function lineMetrics(product, sales3m = 0, remisePct = 0) {
  const stock = Math.max(0, num(product?.stock));
  const sales = Math.max(0, num(sales3m));
  const remise = Math.min(90, Math.max(0, num(remisePct)));
  const factor = 1 + num(product?.taxRate) / 100;
  const priceTtc = num(product?.priceTtc);
  const costHt = num(product?.costHt);
  const discountedTtc = Math.round(priceTtc * (1 - remise / 100));
  const discountedHt = discountedTtc / factor;
  const perDay = sales / SALES_WINDOW_DAYS;
  const discountedMarginPct = marginPct(discountedHt, costHt);
  return {
    stock,
    sales3m: sales,
    rotation: stock > 0 ? sales / stock : null,
    coverageDays: perDay > 0 ? Math.round(stock / perDay) : null,
    status: rotationStatus(sales, stock),
    marginPct: marginPct(priceTtc / factor, costHt),
    remisePct: remise,
    discountedTtc,
    discountedHt,
    discountedMarginPct,
    unitMarginHt: costHt > 0 ? discountedHt - costHt : null,
    marginAlert: discountedMarginPct !== null && discountedMarginPct < MARGIN_ALERT_PCT,
    potentialTtc: discountedTtc * stock,
    potentialMarginHt: costHt > 0 ? (discountedHt - costHt) * stock : null,
  };
}

// Totaux de la campagne (marge moyenne pondérée par le CA HT potentiel).
export function campaignTotals(lines) {
  let potentialTtc = 0, potentialHt = 0, potentialMargin = 0, alerts = 0, missingCost = 0;
  for (const l of lines) {
    potentialTtc += l.potentialTtc;
    if (l.marginAlert) alerts++;
    if (l.potentialMarginHt === null) { missingCost++; continue; }
    potentialHt += l.discountedHt * l.stock;
    potentialMargin += l.potentialMarginHt;
  }
  return {
    count: lines.length,
    potentialTtc: Math.round(potentialTtc),
    potentialMarginHt: Math.round(potentialMargin),
    avgDiscountedMarginPct: potentialHt > 0 ? (potentialMargin / potentialHt) * 100 : null,
    alerts,
    missingCost,
  };
}

// Propositions : produits en surstock avec du stock, triés par valeur de stock immobilisée.
export function suggestProducts(products, salesByRef, { exclude = new Set(), limit = 30 } = {}) {
  return products
    .filter((p) => p.stock > 0 && !p.dormant && !exclude.has(p.ref))
    .map((p) => {
      const sales = num(salesByRef?.[p.ref]?.qty);
      return { product: p, sales, status: rotationStatus(sales, p.stock), stockValue: p.stock * (p.costHt || 0) };
    })
    .filter((s) => s.status === 'surstock')
    .sort((a, b) => b.stockValue - a.stockValue)
    .slice(0, limit);
}

// Écoulement sur 3 mois d'un produit en stock : 'unsold' (aucune vente), 'slow' (< SLOW_RATIO du stock), '' sinon.
export function slowStatus(sales3m, stock) {
  if (!(stock > 0)) return '';
  const sales = Math.max(0, num(sales3m));
  if (sales <= 0) return 'unsold';
  return sales / stock < SLOW_RATIO ? 'slow' : '';
}

// Classement des catégories (ou sous-catégories) par valeur de stock immobilisée dans les produits
// non ou peu vendus sur 3 mois. keyOf(p) -> intitulé du groupe ('' = ignoré).
export function slowRanking(products, salesOf, keyOf) {
  const groups = new Map();
  for (const p of products) {
    if (p.dormant || !(p.stock > 0)) continue;
    const key = keyOf(p);
    if (!key) continue;
    const g = groups.get(key) || { key, refs: 0, slow: 0, unsold: 0, slowValue: 0, sales: 0 };
    const sales = Math.max(0, num(salesOf(p.ref)));
    const status = slowStatus(sales, p.stock);
    g.refs++;
    g.sales += sales;
    if (status) {
      g.slow++;
      if (status === 'unsold') g.unsold++;
      g.slowValue += p.stock * (p.costHt || 0);
    }
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.slow > 0).sort((a, b) => b.slowValue - a.slowValue || b.slow - a.slow);
}
