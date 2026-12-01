// Reporting par promotion : lignes calculées et catalogue des colonnes (module ES pur, sans DOM,
// utilisé par la page /campagnes et par les tests Node).
// Les chiffres de vente viennent de /api/campaigns/:id/report ; la fiche produit (stock, prix, famille)
// des données Sage déjà chargées par la page.
import { DEPOTS } from './campaign-math.js';
import { compileFormula, evalFormula, formulaOrder, formulaName } from './formula.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const ratio = (a, b) => (isNum(a) && isNum(b) && b !== 0 ? a / b : null);
const evol = (cur, prev) => (isNum(cur) && isNum(prev) && prev > 0 ? ((cur - prev) / prev) * 100 : null);

// depotByNo : { DE_No Sage: clé DEPOTS } (les autres dépôts sont regroupés dans « Autres »).
export function buildReportRows(report, productsByRef = new Map(), depotByNo = {}) {
  return (report?.items || []).map((it) => {
    const p = productsByRef.get(it.ref) || null;
    const cur = it.cur || {};
    const prev = it.prev || {};
    // CMUP des ventes (Sage, ligne par ligne) ; à défaut le CMUP actuel de la fiche, signalé comme tel.
    const cmupSource = isNum(cur.cmup) ? 'ventes' : (p?.costHt > 0 && cur.qty > 0 ? 'fiche' : '');
    const cmup = isNum(cur.cmup) ? cur.cmup : (cmupSource === 'fiche' ? p.costHt : null);
    const cost = isNum(cmup) ? cmup * cur.qty : null;
    const margin = isNum(cost) ? cur.amountHt - cost : null;
    const salesByDepot = Object.fromEntries(DEPOTS.map((d) => [d.key, 0]));
    let salesOther = 0;
    for (const [no, q] of Object.entries(cur.byDepot || {})) {
      const key = depotByNo[no];
      if (key && key in salesByDepot) salesByDepot[key] += q; else salesOther += q;
    }
    const priceTtc = p?.priceTtc ?? it.snapshot?.priceTtc ?? null;
    const stock = p ? p.stock : null;
    return {
      ref: it.ref,
      name: p?.name || it.name || it.ref,
      family: p?.family || '',
      supplier: p?.supplier || '',
      promotion: it.promotion?.intitule || '',
      // Article transféré vers la démarque suivante : ventes comptées jusqu'à la veille de celle-ci.
      transfer: it.transferred ? `${it.transferred.toName || 'démarque suivante'} (ventes jusqu’au ${it.transferred.until.split('-').reverse().join('/')})` : '',
      remisePct: it.remisePct || 0,
      priceTtc,
      discountedTtc: isNum(priceTtc) ? Math.round(priceTtc * (1 - (it.remisePct || 0) / 100)) : null,
      qty: cur.qty || 0,
      amountHt: cur.amountHt || 0,
      amountTtc: cur.amountTtc || 0,
      docs: cur.docs || 0,
      qtyOrdered: cur.qtyOrdered || 0,
      amountOrderedHt: cur.amountOrderedHt || 0,
      avgPriceHt: ratio(cur.amountHt, cur.qty),
      salesByDepot,
      salesOther,
      cmup,
      cmupSource,
      cmupNow: p?.costHt > 0 ? p.costHt : null,
      cost,
      margin,
      marginPct: isNum(margin) ? (ratio(margin, cur.amountHt) ?? 0) * 100 : null,
      prevQty: prev.qty || 0,
      prevAmountHt: prev.amountHt || 0,
      evolQty: evol(cur.qty, prev.qty),
      evolAmount: evol(cur.amountHt, prev.amountHt),
      stock,
      stockValue: isNum(stock) && p?.costHt > 0 ? stock * p.costHt : null,
      sellThrough: isNum(stock) && cur.qty + stock > 0 ? (cur.qty / (cur.qty + stock)) * 100 : null,
    };
  });
}

// Totaux des lignes affichées : sommes, puis ratios recalculés sur les sommes (jamais une moyenne de %).
export function reportTotals(rows) {
  const t = { count: rows.length, sold: 0, qtyOrdered: 0, amountOrderedHt: 0, qty: 0, amountHt: 0, amountTtc: 0, docs: 0, cost: 0, costHt: 0, missingCost: 0, prevQty: 0, prevAmountHt: 0, stock: 0, stockValue: 0, salesOther: 0, salesByDepot: Object.fromEntries(DEPOTS.map((d) => [d.key, 0])) };
  for (const r of rows) {
    if (r.qty > 0) t.sold++;
    t.qtyOrdered += r.qtyOrdered; t.amountOrderedHt += r.amountOrderedHt;
    t.qty += r.qty; t.amountHt += r.amountHt; t.amountTtc += r.amountTtc; t.docs += r.docs;
    t.prevQty += r.prevQty; t.prevAmountHt += r.prevAmountHt;
    if (isNum(r.cost)) { t.cost += r.cost; t.costHt += r.amountHt; } else if (r.qty > 0) t.missingCost++;
    if (isNum(r.stock)) t.stock += r.stock;
    if (isNum(r.stockValue)) t.stockValue += r.stockValue;
    t.salesOther += r.salesOther;
    for (const d of DEPOTS) t.salesByDepot[d.key] += r.salesByDepot[d.key];
  }
  t.margin = t.costHt - t.cost;
  t.marginPct = t.costHt > 0 ? (t.margin / t.costHt) * 100 : null;
  t.cmup = t.qty > 0 && !t.missingCost ? t.cost / t.qty : null;
  t.avgPriceHt = ratio(t.amountHt, t.qty);
  t.evolQty = evol(t.qty, t.prevQty);
  t.evolAmount = evol(t.amountHt, t.prevAmountHt);
  t.sellThrough = t.qty + t.stock > 0 ? (t.qty / (t.qty + t.stock)) * 100 : null;
  return t;
}

// Catalogue des colonnes ajoutables. type : text, int, money, pct, pct0, evol (variation en %).
// get(r) lit la ligne ; total(t) lit les totaux (absent = pas de total pour cette colonne).
// « {cmp} » dans un libellé = période de comparaison (N-1 ou période précédente).
export const REPORT_GROUPS = ['Produit', 'Ventes de la période', 'Coût & marge', 'Comparaison', 'Stock'];
export const REPORT_COLUMNS = [
  { key: 'family', group: 'Produit', label: 'Famille', type: 'text', get: (r) => r.family },
  { key: 'supplier', group: 'Produit', label: 'Fournisseur', type: 'text', get: (r) => r.supplier },
  { key: 'promotion', group: 'Produit', label: 'Promotion Sage', type: 'text', get: (r) => r.promotion },
  { key: 'transfer', group: 'Produit', label: 'Transféré vers', type: 'text', get: (r) => r.transfer },
  { key: 'remisePct', group: 'Produit', label: 'Remise', type: 'pct0', get: (r) => r.remisePct, def: true },
  { key: 'priceTtc', group: 'Produit', label: 'Prix TTC (fiche)', type: 'money', get: (r) => r.priceTtc },
  { key: 'discountedTtc', group: 'Produit', label: 'Prix remisé TTC', type: 'money', get: (r) => r.discountedTtc },

  { key: 'qty', group: 'Ventes de la période', label: 'Qté vendue', type: 'int', get: (r) => r.qty, total: (t) => t.qty, def: true },
  { key: 'amountHt', group: 'Ventes de la période', label: 'CA HT', type: 'money', get: (r) => r.amountHt, total: (t) => t.amountHt, def: true },
  { key: 'qtyOrdered', group: 'Ventes de la période', label: 'Dont qté en commande', type: 'int', get: (r) => r.qtyOrdered, total: (t) => t.qtyOrdered },
  { key: 'amountOrderedHt', group: 'Ventes de la période', label: 'Dont CA HT en commande', type: 'money', get: (r) => r.amountOrderedHt, total: (t) => t.amountOrderedHt },
  { key: 'amountTtc', group: 'Ventes de la période', label: 'CA TTC', type: 'money', get: (r) => r.amountTtc, total: (t) => t.amountTtc },
  { key: 'avgPriceHt', group: 'Ventes de la période', label: 'Prix moyen vendu HT', type: 'money', get: (r) => r.avgPriceHt, total: (t) => t.avgPriceHt },
  { key: 'docs', group: 'Ventes de la période', label: 'Tickets / factures', type: 'int', get: (r) => r.docs, total: (t) => t.docs },
  ...DEPOTS.map((d) => ({ key: `sales_${d.key}`, group: 'Ventes de la période', label: `Ventes ${d.label}`, type: 'int', get: (r) => r.salesByDepot[d.key], total: (t) => t.salesByDepot[d.key] })),
  { key: 'salesOther', group: 'Ventes de la période', label: 'Ventes autres dépôts', type: 'int', get: (r) => r.salesOther, total: (t) => t.salesOther },

  { key: 'cmup', group: 'Coût & marge', label: 'CMUP', type: 'money', get: (r) => r.cmup, total: (t) => t.cmup, def: true },
  { key: 'cmupNow', group: 'Coût & marge', label: 'CMUP actuel (fiche)', type: 'money', get: (r) => r.cmupNow },
  { key: 'cost', group: 'Coût & marge', label: 'Coût des ventes', type: 'money', get: (r) => r.cost, total: (t) => t.cost },
  { key: 'margin', group: 'Coût & marge', label: 'Marge HT', type: 'money', get: (r) => r.margin, total: (t) => t.margin, def: true },
  { key: 'marginPct', group: 'Coût & marge', label: 'Taux de marge', type: 'pct', get: (r) => r.marginPct, total: (t) => t.marginPct, def: true },

  { key: 'prevQty', group: 'Comparaison', label: 'Qté {cmp}', type: 'int', get: (r) => r.prevQty, total: (t) => t.prevQty },
  { key: 'prevAmountHt', group: 'Comparaison', label: 'CA HT {cmp}', type: 'money', get: (r) => r.prevAmountHt, total: (t) => t.prevAmountHt },
  { key: 'evolQty', group: 'Comparaison', label: 'Évol. qté', type: 'evol', get: (r) => r.evolQty, total: (t) => t.evolQty },
  { key: 'evolAmount', group: 'Comparaison', label: 'Évol. CA', type: 'evol', get: (r) => r.evolAmount, total: (t) => t.evolAmount },

  { key: 'stock', group: 'Stock', label: 'Stock actuel', type: 'int', get: (r) => r.stock, total: (t) => t.stock },
  { key: 'stockValue', group: 'Stock', label: 'Valeur stock (CMUP)', type: 'money', get: (r) => r.stockValue, total: (t) => t.stockValue },
  { key: 'sellThrough', group: 'Stock', label: 'Taux d’écoulement', type: 'pct', get: (r) => r.sellThrough, total: (t) => t.sellThrough },
];
const BY_KEY = new Map(REPORT_COLUMNS.map((c) => [c.key, c]));
export const DEFAULT_REPORT_COLUMNS = REPORT_COLUMNS.filter((c) => c.def).map((c) => c.key);
export const reportColumn = (key) => BY_KEY.get(key) || null;

// Liste enregistrée (localStorage) -> colonnes connues, sans doublon ; liste vide ou illisible = défaut.
// extraKeys : clés des colonnes personnalisées existantes (« c:<id> »).
export function sanitizeColumnKeys(keys, extraKeys = []) {
  const extra = new Set(extraKeys);
  const list = Array.isArray(keys) ? [...new Set(keys.filter((k) => BY_KEY.has(k) || extra.has(k)))] : [];
  return list.length ? list : [...DEFAULT_REPORT_COLUMNS];
}

export function moveColumn(keys, key, dir) {
  const list = [...keys];
  const i = list.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}

// ── Colonnes personnalisées : calculées (formule) ou de saisie (texte / nombre) ──────────────
// Définitions partagées (serveur) ; valeurs saisies par campagne : { REF: { idColonne: valeur } }.
export const CUSTOM_GROUP = 'Mes colonnes';
export const customKey = (id) => `c:${id}`;
// Nom utilisable entre crochets dans une formule (« {cmp} » devient « comparaison »).
export const formulaRefName = (col) => (col.custom ? col.label : col.label.replace('{cmp}', 'comparaison'));
export const NUMERIC_COLUMNS = REPORT_COLUMNS.filter((c) => c.type !== 'text');

// Descripteurs de colonnes (même forme que REPORT_COLUMNS) + formules compilées et ordre de calcul.
export function buildCustomColumns(defs = []) {
  const names = new Map();
  for (const c of NUMERIC_COLUMNS) names.set(formulaName(formulaRefName(c)), c.key);
  for (const d of defs) if (d.kind !== 'text') names.set(formulaName(d.label), customKey(d.id));
  const resolve = (n) => names.get(formulaName(n)) || null;
  const columns = defs.map((d) => {
    const key = customKey(d.id);
    const compiled = d.kind === 'formula' ? compileFormula(d.formula, resolve) : null;
    return {
      key, custom: d, group: CUSTOM_GROUP, label: d.label,
      type: d.kind === 'text' ? 'text' : (d.format || 'number'),
      input: d.kind !== 'formula' ? d.kind : '',
      ast: compiled?.ast || null,
      refs: compiled?.refs || [],
      error: compiled?.error || '',
      get: (r) => r.custom?.[d.id] ?? null,
      total: d.kind === 'text' || d.total === 'none' ? null : (t) => t.custom?.[d.id] ?? null,
    };
  });
  const formulas = columns.filter((c) => c.ast);
  const { order, cyclic } = formulaOrder(Object.fromEntries(formulas.map((c) => [c.key, c.refs])));
  formulas.filter((c) => cyclic.has(c.key)).forEach((c) => { c.error = 'Les formules se citent en boucle.'; c.ast = null; });
  const byKey = new Map(columns.map((c) => [c.key, c]));
  return { columns, byKey, order: order.map((k) => byKey.get(k)), resolve };
}

const valueOf = (built, r, key) => (key.startsWith('c:') ? r.custom?.[key.slice(2)] ?? null : reportColumn(key)?.get(r) ?? null);

// Ajoute à chaque ligne ses valeurs saisies puis calcule les formules (dans l'ordre des dépendances).
export function applyCustomColumns(rows, built, values = {}) {
  for (const r of rows) {
    r.custom = { ...(values[r.ref] || {}) };
    for (const c of built.order) r.custom[c.custom.id] = evalFormula(c.ast, (k) => valueOf(built, r, k));
  }
  return rows;
}

// Totaux des colonnes personnalisées : somme des lignes, ou formule appliquée aux totaux
// (ex. [CA HT] / [Qté vendue] donne le vrai prix moyen, pas la somme des prix moyens).
export function customTotals(rows, t, built) {
  const out = {};
  const sum = (id) => rows.reduce((a, r) => (isNum(r.custom?.[id]) ? a + r.custom[id] : a), 0);
  for (const c of built.columns) {
    if (c.input === 'number' || (c.ast && c.custom.total === 'sum')) out[c.custom.id] = sum(c.custom.id);
  }
  const totalOf = (k) => (k.startsWith('c:') ? out[k.slice(2)] ?? null : reportColumn(k)?.total?.(t) ?? null);
  for (const c of built.order) {
    if (c.custom.total === 'formula') out[c.custom.id] = evalFormula(c.ast, totalOf);
  }
  return out;
}
