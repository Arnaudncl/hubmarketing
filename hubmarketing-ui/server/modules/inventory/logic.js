// Inventaires magasin : règles sans accès base ni fichiers (testées dans logic.test.js).
//  - Périmètre d'une demande : famille(s), fournisseur(s) principal(aux) ou liste de références, sur un dépôt.
//  - Contrôles avant validation : écart, mouvement Sage depuis le comptage, achat récent, article non ajustable…
//  - Quantité envoyée à Sage = stock Sage au moment de la validation + écart constaté au comptage.
//    Les ventes et réceptions passées entre le comptage et la validation sont ainsi conservées
//    (envoyer la quantité comptée telle quelle les effacerait).

export const DEFAULT_DEPOTS = ['NORMANDIE', 'MAGENTA', 'EXPO MA'];
export const SCOPE_TYPES = {
  family: 'Catégorie (famille Sage)',
  supplier: 'Fournisseur principal',
  refs: 'Références',
  free: 'Comptage libre',
};
export const STATUS = {
  open: 'En cours de comptage',
  submitted: 'À valider',
  partial: 'Validé en partie',
  validated: 'Validé · stock Sage ajusté',
  rejected: 'Rejeté',
  cancelled: 'Annulé',
};
// Seuils d'alerte : au-delà, la direction doit trancher la ligne avant l'envoi à Sage.
export const THRESHOLDS = { gapQty: 3, gapValue: 50000, recentPurchaseDays: 7 };
export const MAX_SCOPE_REFS = 1500;

export const normRef = (v) => String(v ?? '').trim().toUpperCase().slice(0, 19);
export const cleanText = (v, max = 200) => String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (v) => Math.round(num(v) * 100) / 100;

// Valeurs de périmètre : codes famille, comptes fournisseurs ou références, dédoublonnés.
export function sanitizeScope(raw) {
  const type = Object.hasOwn(SCOPE_TYPES, raw?.type) ? raw.type : '';
  if (!type) return { error: 'Choisissez le type de périmètre : catégorie, fournisseur ou références.' };
  const list = Array.isArray(raw?.values) ? raw.values : String(raw?.values || '').split(/[\s,;]+/);
  const values = [...new Set(list.map((v) => (type === 'refs' ? normRef(v) : cleanText(v, 35).toUpperCase())).filter(Boolean))].slice(0, MAX_SCOPE_REFS);
  if (type !== 'free' && !values.length) return { error: 'Sélectionnez au moins une valeur pour le périmètre.' };
  const labels = Array.isArray(raw?.labels) ? raw.labels.map((l) => cleanText(l, 80)).slice(0, values.length) : [];
  return { scope: { type, values: type === 'free' ? [] : values, labels } };
}

// Clause SQL du périmètre (articles p, fournisseur principal af) ; params reçoit les valeurs.
export function scopeWhereSql(scope, params) {
  const list = (prefix) => scope.values.map((v, i) => { params[`${prefix}${i}`] = v; return `@${prefix}${i}`; }).join(',');
  if (scope.type === 'family') return `LTRIM(RTRIM(CAST(p.FA_CodeFamille AS NVARCHAR(35)))) IN (${list('fa')})`;
  if (scope.type === 'supplier') return `af.CT_Num IN (${list('ct')})`;
  if (scope.type === 'refs') return `UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) IN (${list('rf')})`;
  return '1 = 0';
}

// Information libre Sage « unités par colis » (nom de colonne réglable) : expression SQL et lecture.
export const DEFAULT_PACK_FIELD = 'UNITE PAR COLIS';
export const packFieldSql = (field = DEFAULT_PACK_FIELD, alias = 'p') => `${alias}.[${String(field).replace(/]/g, ']]')}]`;
// « 12 », « 12 u », « 12,0 » -> 12 ; vide, 0 ou illisible -> null.
export function parsePack(value) {
  const m = String(value ?? '').replace(',', '.').match(/\d+(?:\.\d+)?/);
  const n = m ? Math.round(Number(m[0])) : 0;
  return n >= 1 && n <= 100000 ? n : null;
}

// Articles du périmètre avec leur stock au dépôt (@depotNo). Articles en sommeil et non suivis en stock exclus.
export function buildScopeArticlesSql({ whereSql, includeZero = false, limit = MAX_SCOPE_REFS, tables, packField = DEFAULT_PACK_FIELD }) {
  const t = { articles: 'F_ARTICLE', families: 'F_FAMILLE', artSuppliers: 'F_ARTFOURNISS', suppliers: 'F_COMPTET', stock: 'F_ARTSTOCK', ...tables };
  return `
    SELECT TOP (${Math.max(1, Math.min(MAX_SCOPE_REFS, Number(limit) || MAX_SCOPE_REFS))})
      UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) AS ref,
      LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
      NULLIF(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64)))), '') AS barcode,
      LTRIM(RTRIM(CAST(p.FA_CodeFamille AS NVARCHAR(35)))) AS familyCode,
      LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family,
      af.CT_Num AS supplierCode,
      LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))) AS supplierName,
      TRY_CONVERT(int, p.AR_Gamme1) AS gamme1,
      TRY_CONVERT(int, p.AR_SuiviStock) AS suiviStock,
      TRY_CONVERT(float, s.AS_QteSto) AS stock,
      CAST(${packFieldSql(packField)} AS NVARCHAR(40)) AS unitsPerPack
    FROM ${t.articles} p
    LEFT JOIN ${t.families} fam ON fam.FA_CodeFamille = p.FA_CodeFamille
    LEFT JOIN (
      SELECT AR_Ref, CT_Num FROM (
        SELECT AR_Ref, CT_Num, ROW_NUMBER() OVER (PARTITION BY AR_Ref ORDER BY AF_Principal DESC, CT_Num ASC) AS rn
        FROM ${t.artSuppliers}
      ) x WHERE rn = 1
    ) af ON af.AR_Ref = p.AR_Ref
    LEFT JOIN ${t.suppliers} ct ON ct.CT_Num = af.CT_Num
    LEFT JOIN ${t.stock} s ON s.AR_Ref = p.AR_Ref AND s.DE_No = @depotNo
    WHERE (${whereSql})
      AND ISNULL(p.AR_Sommeil, 0) = 0
      AND ISNULL(p.AR_SuiviStock, 0) <> 0
      ${includeZero ? '' : 'AND ISNULL(s.AS_QteSto, 0) <> 0'}
    ORDER BY fam.FA_Intitule, p.AR_Design, p.AR_Ref`;
}

// Ligne d'inventaire créée à partir d'un article Sage (stock théorique relevé au moment du comptage).
export function lineFromArticle(a, { extra = false } = {}) {
  return {
    ref: normRef(a.ref),
    name: cleanText(a.name, 120),
    barcode: cleanText(a.barcode, 40),
    family: cleanText(a.family, 80),
    supplier: cleanText(a.supplierName, 80),
    gamme: num(a.gamme1) > 0,
    unitsPerPack: parsePack(a.unitsPerPack),
    // Stock Sage à la création de la demande : affiché aux vendeurs (hors comptage à l'aveugle) avant le comptage.
    stockAtRequest: a.stock === undefined || a.stock === null ? null : round2(a.stock),
    counted: null,
    theoAtCount: null,
    countedAt: null,
    countedBy: '',
    extra,
    recount: false,
    push: null,
  };
}

// Comptage d'une ligne : ajout (+1 au scan, -1…) ou saisie directe de la quantité totale.
export function applyCount(line, { delta, set }, { stockNow, by, at = new Date().toISOString() }) {
  let next;
  if (set !== undefined && set !== null && set !== '') next = Number(set);
  else next = num(line.counted) + num(delta);
  if (!Number.isFinite(next) || next < 0) return { error: 'La quantité comptée ne peut pas être négative.' };
  if (next > 99999) return { error: 'Quantité trop grande.' };
  // Le stock théorique est relevé au premier comptage de la ligne (ou du recomptage) puis figé.
  const theoAtCount = line.counted === null || line.theoAtCount === null ? round2(stockNow) : line.theoAtCount;
  return { line: { ...line, counted: round2(next), theoAtCount, countedAt: at, countedBy: by, recount: false } };
}

const daysBetween = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86400000;

// Analyse d'un inventaire soumis, ligne par ligne, avec le stock Sage actuel et l'activité de l'article.
//  stockNow : Map ref -> { qty, value } (value = valeur du stock au dépôt, pour le coût unitaire)
//  activity : Map ref -> { sales90, salesAll90, salesSince, lastSale, purchases90, purchasesSince, lastPurchase }
//  costOf   : ref -> coût unitaire de repli (prix d'achat) quand le dépôt n'a pas de valeur de stock
export function computeReview(inv, { stockNow = new Map(), activity = new Map(), costOf = () => 0, thresholds = THRESHOLDS } = {}) {
  const rows = (inv.lines || []).map((line) => {
    const now = stockNow.get(line.ref) || { qty: 0, value: 0 };
    const act = activity.get(line.ref) || {};
    const counted = line.counted;
    const theo = line.theoAtCount;
    const isCounted = counted !== null && counted !== undefined && theo !== null && theo !== undefined;
    const gap = isCounted ? round2(counted - theo) : 0;
    const movedSinceCount = isCounted ? round2(num(now.qty) - theo) : 0;
    const rawTarget = round2(num(now.qty) + gap);
    const target = Math.max(0, rawTarget);
    const unitCost = num(now.qty) > 0 && num(now.value) > 0 ? num(now.value) / num(now.qty) : num(costOf(line.ref));
    const gapValue = Math.round(gap * unitCost);
    const alerts = [];
    const add = (code, level, text) => alerts.push({ code, level, text });
    if (!isCounted) add('not_counted', 'info', 'Non compté : la ligne ne sera pas envoyée à Sage.');
    if (line.push?.ok) add('pushed', 'info', `Déjà envoyé à Sage le ${String(line.push.at).slice(0, 10)}.`);
    else if (line.push?.error) add('push_failed', 'warn', `Envoi Sage refusé : ${line.push.error}`);
    if (line.skipped) add('skipped', 'info', `Ignoré à la validation par ${line.skipped.by}.`);
    if (isCounted && line.gamme) add('gamme', 'block', 'Article à gamme : ajustement à saisir dans Sage (par énuméré).');
    if (isCounted && gap !== 0 && (Math.abs(gap) >= thresholds.gapQty || Math.abs(gapValue) >= thresholds.gapValue)) {
      add('big_gap', 'warn', `Écart important : ${gap > 0 ? '+' : ''}${gap} (${gapValue.toLocaleString('fr-FR')} F au coût).`);
    }
    if (isCounted && movedSinceCount !== 0) {
      add('moved', 'warn', `Stock Sage modifié depuis le comptage (${movedSinceCount > 0 ? '+' : ''}${movedSinceCount}) : vente, réception ou transfert. L'écart est appliqué au stock actuel.`);
    }
    const lastPurchase = act.lastPurchase || null;
    if (isCounted && gap !== 0 && lastPurchase && line.countedAt && daysBetween(lastPurchase, line.countedAt) <= thresholds.recentPurchaseDays) {
      add('recent_purchase', 'warn', `Réception fournisseur le ${String(lastPurchase).slice(0, 10)} : marchandise peut-être pas encore en rayon.`);
    }
    if (isCounted && rawTarget < 0) add('negative', 'warn', `Le stock calculé serait négatif (${rawTarget}) : ramené à 0.`);
    if (line.extra) add('extra', 'warn', 'Article ajouté pendant le comptage (hors périmètre demandé).');
    const pushable = isCounted && gap !== 0 && !line.gamme && !line.push?.ok && !line.skipped;
    const needsDecision = pushable && alerts.some((a) => a.level === 'warn');
    return {
      ref: line.ref, name: line.name, family: line.family, supplier: line.supplier, barcode: line.barcode,
      counted, theoAtCount: theo, stockNow: num(now.qty), movedSinceCount, gap, target, unitCost: Math.round(unitCost), gapValue,
      countedBy: line.countedBy, countedAt: line.countedAt, extra: !!line.extra, gamme: !!line.gamme,
      sales90: num(act.sales90), salesAll90: num(act.salesAll90), salesSince: num(act.salesSince), lastSale: act.lastSale || null,
      purchases90: num(act.purchases90), purchasesSince: num(act.purchasesSince), lastPurchase,
      alerts, pushable, needsDecision, push: line.push || null,
    };
  });
  const counted = rows.filter((r) => r.counted !== null && r.counted !== undefined);
  return {
    rows,
    totals: {
      lines: rows.length,
      counted: counted.length,
      withGap: rows.filter((r) => r.gap !== 0).length,
      plusQty: round2(rows.reduce((s, r) => s + (r.gap > 0 ? r.gap : 0), 0)),
      minusQty: round2(rows.reduce((s, r) => s + (r.gap < 0 ? r.gap : 0), 0)),
      gapValue: rows.reduce((s, r) => s + r.gapValue, 0),
      needsDecision: rows.filter((r) => r.needsDecision).length,
      pushable: rows.filter((r) => r.pushable).length,
    },
  };
}

// Plan d'envoi à Sage selon les décisions de la direction (ref -> 'apply' | 'skip').
// Une ligne avec alerte n'a pas de décision par défaut : la validation est refusée tant qu'elle n'est pas tranchée.
export function planPush(review, decisions = {}) {
  const undecided = [];
  const apply = [];
  const skip = [];
  for (const r of review.rows) {
    if (!r.pushable) continue;
    const d = decisions[r.ref] || (r.needsDecision ? '' : 'apply');
    if (d === 'apply') apply.push(r);
    else if (d === 'skip') skip.push(r);
    else undecided.push(r.ref);
  }
  if (undecided.length) {
    return { error: `${undecided.length} ligne(s) avec alerte à trancher (appliquer ou ignorer) : ${undecided.slice(0, 8).join(', ')}${undecided.length > 8 ? '…' : ''}.`, undecided };
  }
  return { apply, skip };
}

// Statut après un envoi : validé si toutes les lignes à appliquer sont passées, sinon validé en partie.
export function statusAfterPush(lines, appliedRefs) {
  const wanted = lines.filter((l) => appliedRefs.has(l.ref));
  return wanted.every((l) => l.push?.ok) ? 'validated' : 'partial';
}

// Vue vendeur : ni coût, ni stock théorique quand le comptage est « à l'aveugle ».
export function sellerView(inv) {
  return {
    ...inv,
    history: undefined,
    lines: (inv.lines || []).map((l) => ({
      ref: l.ref, name: l.name, barcode: l.barcode, family: l.family, counted: l.counted, countedBy: l.countedBy,
      countedAt: l.countedAt, extra: l.extra, recount: l.recount, unitsPerPack: l.unitsPerPack ?? null,
      ...(inv.blind ? {} : { theoAtCount: l.theoAtCount, stockAtRequest: l.stockAtRequest ?? null }),
    })),
  };
}

export function summary(inv) {
  const lines = inv.lines || [];
  return {
    id: inv.id, number: inv.number, depot: inv.depot, scope: inv.scope, status: inv.status, statusLabel: STATUS[inv.status] || inv.status,
    note: inv.note, dueDate: inv.dueDate, blind: inv.blind, createdAt: inv.createdAt, createdBy: inv.createdBy, updatedAt: inv.updatedAt || null,
    submittedAt: inv.submittedAt || null, submittedBy: inv.submittedBy || '', validatedAt: inv.validatedAt || null, validatedBy: inv.validatedBy || '',
    lines: lines.length, counted: lines.filter((l) => l.counted !== null).length, recount: lines.filter((l) => l.recount).length,
  };
}
