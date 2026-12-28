// Ventes, onglet Analyse : CA par vendeur, activité par jour et heure, rotation et ruptures. Lecture seule.

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const text = (v) => String(v ?? '').trim();

// Ventes PrestaShop d'une période : commandes validées de la boutique, articles et modes de paiement.
export function summarizeWebOrders(orders, { from, to, shopId = '' }) {
  const payments = new Map();
  const articles = new Map();
  const totals = { orders: 0, amountHt: 0, qty: 0, discountsHt: 0, shippingHt: 0, invalidOrders: 0, invalidHt: 0 };
  const customers = new Map();
  const tally = (labels) => labels.map((label) => ({ label, orders: 0, amountHt: 0 }));
  const weekdays = tally(['0', '1', '2', '3', '4', '5', '6']); // 0 = lundi
  const slots = tally(['0 h – 8 h', '8 h – 12 h', '12 h – 14 h', '14 h – 18 h', '18 h – 24 h']);
  const baskets = tally(['Moins de 10 000', '10 000 à 25 000', '25 000 à 50 000', '50 000 à 100 000', '100 000 et plus']);
  const count = (cell, amount) => { if (cell) { cell.orders += 1; cell.amountHt += amount; } };
  (orders || []).forEach((order) => {
    const day = text(order?.date_add).slice(0, 10);
    if (day < from || day > to) return;
    if (shopId && text(order?.id_shop) !== String(shopId)) return;
    // Même montant que le CA mensuel PrestaShop.
    const amountHt = num(order.total_paid_tax_excl || order.total_products);
    if (text(order?.valid) !== '1') {
      totals.invalidOrders += 1;
      totals.invalidHt += amountHt;
      return;
    }
    totals.orders += 1;
    totals.amountHt += amountHt;
    totals.discountsHt += num(order.total_discounts_tax_excl);
    totals.shippingHt += num(order.total_shipping_tax_excl);
    const customer = text(order.id_customer);
    if (customer && customer !== '0') customers.set(customer, (customers.get(customer) || 0) + 1);
    count(weekdays[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7], amountHt);
    const time = text(order.date_add).slice(11, 13);
    const hour = Number(time);
    if (time) count(slots[hour < 8 ? 0 : hour < 12 ? 1 : hour < 14 ? 2 : hour < 18 ? 3 : 4], amountHt);
    count(baskets[[10000, 25000, 50000, 100000].filter((limit) => amountHt >= limit).length], amountHt);
    const label = text(order.payment) || 'Non précisé';
    const payment = payments.get(label) || { label, orders: 0, amountHt: 0 };
    payment.orders += 1;
    payment.amountHt += amountHt;
    payments.set(label, payment);
    const rows = order?.associations?.order_rows?.order_row || order?.associations?.order_rows || [];
    [].concat(rows).forEach((row) => {
      const qty = num(row?.product_quantity);
      const ref = text(row?.product_reference);
      const designation = text(row?.product_name) || ref;
      const key = ref.toUpperCase() || designation;
      if (!key || qty <= 0) return;
      const article = articles.get(key) || { ref, designation, qty: 0, amountHt: 0 };
      article.qty += qty;
      article.amountHt += qty * num(row.unit_price_tax_excl || row.product_price);
      totals.qty += qty;
      articles.set(key, article);
    });
  });
  return {
    ...totals,
    customers: customers.size,
    repeatCustomers: [...customers.values()].filter((n) => n > 1).length,
    weekdays,
    slots,
    baskets,
    payments: [...payments.values()].sort((a, b) => b.amountHt - a.amountHt),
    articles: [...articles.values()].sort((a, b) => b.amountHt - a.amountHt).slice(0, 10),
  };
}

// Cases jour (0 = lundi) x heure à partir de lignes { day: 'AAAA-MM-JJ', hour, tickets, amountHt }.
export function weekdayHourGrid(rows) {
  const cells = new Map();
  (rows || []).forEach((row) => {
    const date = new Date(`${text(row.day).slice(0, 10)}T00:00:00Z`);
    const hour = Number(row.hour);
    if (Number.isNaN(date.getTime()) || row.hour === null || !Number.isInteger(hour) || hour < 0 || hour > 23) return;
    const weekday = (date.getUTCDay() + 6) % 7;
    const key = `${weekday}-${hour}`;
    const cell = cells.get(key) || { weekday, hour, tickets: 0, amountHt: 0 };
    cell.tickets += num(row.tickets);
    cell.amountHt += num(row.amountHt);
    cells.set(key, cell);
  });
  return [...cells.values()];
}

// Rotation = coût des ventes sur 12 mois / valeur actuelle du stock au coût.
// Ruptures = articles suivis, sans stock, vendus sur 90 jours : CA moyen de 30 jours exposé (estimation).
export function stockSignals(rows) {
  const families = new Map();
  const ruptures = [];
  (rows || []).forEach((row) => {
    const code = text(row.familyCode) || 'AUTRE';
    const family = families.get(code) || { code, label: text(row.familyLabel) || code, stockValue: 0, cogs: 0 };
    family.stockValue += Math.max(0, num(row.stockValue));
    family.cogs += Math.max(0, num(row.cogs));
    families.set(code, family);
    if (num(row.tracked) && !num(row.asleep) && num(row.stockQty) <= 0 && num(row.amount90) > 0) {
      ruptures.push({ ref: text(row.ref), designation: text(row.designation), qty90: num(row.qty90), monthlyAmountHt: num(row.amount90) / 3 });
    }
  });
  return {
    families: [...families.values()]
      .filter((f) => f.stockValue > 0 && f.cogs > 0)
      .map((f) => ({ ...f, rotation: f.cogs / f.stockValue }))
      .sort((a, b) => b.cogs - a.cogs),
    ruptureCount: ruptures.length,
    monthlyAmountAtRisk: ruptures.reduce((sum, r) => sum + r.monthlyAmountHt, 0),
    ruptures: ruptures.sort((a, b) => b.monthlyAmountHt - a.monthlyAmountHt).slice(0, 6),
  };
}

// Même période un an plus tôt, arrêtée à aujourd'hui si la période est en cours (comparaison à dates égales).
export function comparablePeriods(from, to, today) {
  const yearBefore = (day) => {
    const [y, m, d] = day.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
    return `${y - 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
  };
  const end = to > today && today >= from ? today : to;
  return { from, to: end, previousFrom: yearBefore(from), previousTo: yearBefore(end) };
}

const between = (column, a, b) => `${column} >= CONVERT(date, @${a}, 23) AND ${column} < DATEADD(day, 1, CONVERT(date, @${b}, 23))`;

// Regroupe les lignes d'un vendeur : totaux, familles, articles et mois, en N et N-1.
export function summarizeSeller(rows, docRows, labels = new Map()) {
  const blank = () => ({ amountHt: 0, previousHt: 0 });
  const add = (target, row) => { target[num(row.isPrevious) ? 'previousHt' : 'amountHt'] += num(row.amountHt); };
  const totals = { ...blank(), docs: 0, previousDocs: 0, costedHt: 0, costHt: 0 };
  const families = new Map();
  const articles = new Map();
  const months = new Map();
  (rows || []).forEach((row) => {
    add(totals, row);
    // Mois N-1 rangé sous le mois N correspondant.
    const [y, m] = text(row.month).split('-').map(Number);
    const month = `${num(row.isPrevious) ? y + 1 : y}-${String(m).padStart(2, '0')}`;
    if (!months.has(month)) months.set(month, { month, ...blank() });
    add(months.get(month), row);
    const code = text(row.familyCode).toUpperCase();
    const label = labels.get(code) || code || 'Autre';
    if (!families.has(label)) families.set(label, { label, ...blank(), qty: 0 });
    add(families.get(label), row);
    if (num(row.isPrevious)) return;
    families.get(label).qty += num(row.qty);
    if (num(row.costHt) > 0) { totals.costedHt += num(row.amountHt); totals.costHt += num(row.costHt); }
    const ref = text(row.ref);
    if (!ref) return;
    const article = articles.get(ref) || { ref, designation: text(row.designation) || ref, qty: 0, amountHt: 0 };
    article.qty += num(row.qty);
    article.amountHt += num(row.amountHt);
    articles.set(ref, article);
  });
  (docRows || []).forEach((row) => { totals[num(row.isPrevious) ? 'previousDocs' : 'docs'] += num(row.docs); });
  return {
    totals: {
      amountHt: totals.amountHt, previousHt: totals.previousHt, docs: totals.docs, previousDocs: totals.previousDocs,
      marginPct: totals.costedHt > 0 ? ((totals.costedHt - totals.costHt) / totals.costedHt) * 100 : null,
      costCoveragePct: totals.amountHt > 0 ? (totals.costedHt / totals.amountHt) * 100 : 0,
    },
    families: [...families.values()].sort((a, b) => b.amountHt - a.amountHt || b.previousHt - a.previousHt),
    articles: [...articles.values()].sort((a, b) => b.amountHt - a.amountHt).slice(0, 10),
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
  };
}

// Remises accordées hors promotion : part du taux de la ligne au-delà de ce que prévoient la promotion
// Sage de l'article à la date de vente et le tarif du client (le vendeur ne décide ni l'un ni l'autre).
export function summarizeDiscounts(lines, { promos = [], tariffs = [], clients = [] }) {
  const key = (v) => text(v).toUpperCase();
  const promosByRef = new Map();
  promos.forEach((p) => {
    const ref = key(p.ref);
    if (!promosByRef.has(ref)) promosByRef.set(ref, []);
    promosByRef.get(ref).push(p);
  });
  const clientByCode = new Map(clients.map((c) => [key(c.code), c]));
  // Tarif propre à un client (CT_Num renseigné) ou à sa catégorie tarifaire.
  const tariffKey = (ref, client, category) => `${key(ref)}|${client ? `C:${key(client)}` : `K:${num(category)}`}`;
  const tariffRates = new Map(tariffs.map((t) => [tariffKey(t.ref, text(t.client), t.category), num(t.rate)]));
  const promoRate = (ref, day) => Math.max(0, ...(promosByRef.get(key(ref)) || [])
    .filter((p) => (!p.debut || p.debut <= day) && (!p.fin || p.fin >= day))
    // Promotion sans pourcentage (prix ou montant fixe) : toute la remise de la ligne lui est attribuée.
    .map((p) => (num(p.rateType) === 1 && num(p.rate) > 0 ? num(p.rate) : 100)));

  const totals = { amountHt: 0, previousHt: 0 };
  const docs = new Set();
  const previousDocs = new Set();
  const rates = new Map();
  const sales = [];
  (lines || []).forEach((line) => {
    const net = num(line.amountHt);
    const gross = num(line.grossHt);
    // Remise en pourcentage telle que saisie ; en montant ou à l'unité, taux effectif de la ligne.
    const rate = num(line.rateType) === 1 ? num(line.rate) : gross ? Math.round((1 - net / gross) * 1000) / 10 : 0;
    if (!(rate > 0)) return;
    const client = clientByCode.get(key(line.client));
    const allowedRate = Math.max(
      promoRate(line.ref, text(line.day)),
      tariffRates.get(tariffKey(line.ref, line.client)) || 0,
      tariffRates.get(tariffKey(line.ref, '', client?.category)) || 0,
    );
    const excess = rate - allowedRate;
    if (excess <= 0.01) return;
    // Ligne offerte (100 %) : le montant net est nul, on repart du montant avant remise.
    const amountHt = rate < 100 ? (net * excess) / (100 - rate) : (gross * excess) / 100;
    if (num(line.isPrevious)) {
      totals.previousHt += amountHt;
      previousDocs.add(line.piece);
      return;
    }
    totals.amountHt += amountHt;
    docs.add(line.piece);
    const bucket = rates.get(rate) || { rate, amountHt: 0, lines: 0 };
    bucket.amountHt += amountHt;
    bucket.lines += 1;
    rates.set(rate, bucket);
    sales.push({
      piece: text(line.piece), day: text(line.day), client: text(client?.name) || text(line.client),
      ref: text(line.ref), designation: text(line.designation) || text(line.ref), rate, allowedRate, amountHt,
    });
  });
  // Sage ne garde pas les promotions anciennes : avant la première fin de promotion connue, on ne peut
  // pas distinguer une remise de promotion d'une remise accordée par le vendeur.
  const ends = promos.map((p) => p.fin).filter(Boolean).sort();
  return {
    historyFrom: ends[0] || null,
    ...totals,
    docs: docs.size,
    previousDocs: previousDocs.size,
    rates: [...rates.values()].sort((a, b) => b.amountHt - a.amountHt),
    sales: sales.sort((a, b) => b.amountHt - a.amountHt).slice(0, 8),
  };
}

const isoDay = (col) => `CASE WHEN ${col} < '19000101' THEN NULL ELSE CONVERT(char(10), ${col}, 23) END`;
const PROMO_RATES_SQL = `SELECT s.TS_Ref AS ref, ${isoDay('t.TF_Debut')} AS debut, ${isoDay('t.TF_Fin')} AS fin,
  t.TF_Remise01REM_Valeur AS rate, t.TF_Remise01REM_Type AS rateType
  FROM F_TARIF t JOIN F_TARIFSELECT s ON s.TF_No = t.TF_No`;
const TARIFF_RATES_SQL = 'SELECT AR_Ref AS ref, AC_Categorie AS category, CT_Num AS client, AC_Remise AS rate FROM F_ARTCLIENT WHERE AC_Remise <> 0';
const CLIENTS_SQL = 'SELECT CT_Num AS code, CT_Intitule AS name, N_CatTarif AS category FROM F_COMPTET WHERE CT_Type = 0';

export async function loadSellerDetail({ runQuery, runReportingQuery, tables, salesFilter, dateColumn, sellerId, from, to, today }) {
  const periods = comparablePeriods(from, to, today);
  const params = { ...periods, seller: sellerId };
  const lineFilter = salesFilter.replace(/\b(DO_Domaine|DO_Type)\b/g, 'l.$1');
  const date = `l.${dateColumn}`;
  const isPrevious = `CASE WHEN ${date} < CONVERT(date, @from, 23) THEN 1 ELSE 0 END`;
  const source = `FROM ${tables.lines} l
    JOIN ${tables.headers} h ON h.DO_Domaine = l.DO_Domaine AND h.DO_Type = l.DO_Type AND h.DO_Piece = l.DO_Piece
    LEFT JOIN ${tables.products} a ON a.AR_Ref = l.AR_Ref
    WHERE ${lineFilter} AND ISNULL(h.CO_No, 0) = @seller
      AND ((${between(date, 'from', 'to')}) OR (${between(date, 'previousFrom', 'previousTo')}))`;
  const [rows, docRows, familyRows, discountRows, promos, tariffs, clients] = await Promise.all([
    runReportingQuery(`
      SELECT ${isPrevious} AS isPrevious, CONVERT(varchar(7), ${date}, 23) AS month, l.AR_Ref AS ref,
             MAX(a.AR_Design) AS designation, MAX(a.FA_CodeFamille) AS familyCode,
             SUM(l.DL_Qte) AS qty, SUM(l.DL_MontantHT) AS amountHt,
             SUM(l.DL_Qte * COALESCE(NULLIF(l.DL_PrixRU, 0), NULLIF(l.DL_CMUP, 0), a.AR_PrixAch, 0)) AS costHt
      ${source}
      GROUP BY ${isPrevious}, CONVERT(varchar(7), ${date}, 23), l.AR_Ref`, params),
    runReportingQuery(`SELECT ${isPrevious} AS isPrevious, COUNT(DISTINCT l.DO_Piece) AS docs ${source} GROUP BY ${isPrevious}`, params),
    runReportingQuery(`SELECT FA_CodeFamille AS code, FA_Intitule AS label FROM ${tables.families}`),
    // Lignes remisées, tarifs, promotions et clients : lus dans la base Sage (requête limitée à un vendeur).
    runQuery(`
      SELECT ${isPrevious} AS isPrevious, l.DO_Piece AS piece, CONVERT(char(10), ${date}, 23) AS day, l.AR_Ref AS ref,
             l.DL_Design AS designation, l.CT_Num AS client, l.DL_Remise01REM_Valeur AS rate, l.DL_Remise01REM_Type AS rateType,
             l.DL_MontantHT AS amountHt,
             l.DL_Qte * l.DL_PrixUnitaire / CASE WHEN l.DL_TTC = 1 THEN 1 + l.DL_Taxe1 / 100.0 ELSE 1 END AS grossHt
      ${source} AND l.DL_Remise01REM_Valeur > 0 AND ISNULL(l.AR_Ref, '') <> ''`, params),
    runQuery(PROMO_RATES_SQL),
    runQuery(TARIFF_RATES_SQL),
    runQuery(CLIENTS_SQL),
  ]);
  const labels = new Map((familyRows || []).map((f) => [text(f.code).toUpperCase(), text(f.label)]));
  return { periods, ...summarizeSeller(rows, docRows, labels), discounts: summarizeDiscounts(discountRows, { promos, tariffs, clients }) };
}

export async function loadSalesInsights({ runQuery, runReportingQuery, tables, salesFilter, dateColumn, payments, from, to, today }) {
  const periods = comparablePeriods(from, to, today);
  const lineFilter = salesFilter.replace(/\b(DO_Domaine|DO_Type)\b/g, 'l.$1');
  const inPeriod = `l.${dateColumn} >= CONVERT(date, @from, 23) AND l.${dateColumn} < DATEADD(day, 1, CONVERT(date, @to, 23))`;
  const [sellerRows, staffRows, hourRows, stockRows, saleRows, familyRows] = await Promise.all([
    runReportingQuery(`
      SELECT h.CO_No AS sellerId,
             SUM(CASE WHEN ${between(`l.${dateColumn}`, 'from', 'to')} THEN l.DL_MontantHT ELSE 0 END) AS amountHt,
             SUM(CASE WHEN ${between(`l.${dateColumn}`, 'previousFrom', 'previousTo')} THEN l.DL_MontantHT ELSE 0 END) AS previousHt,
             COUNT(DISTINCT CASE WHEN ${between(`l.${dateColumn}`, 'from', 'to')} THEN l.DO_Piece END) AS docs
      FROM ${tables.lines} l
      JOIN ${tables.headers} h ON h.DO_Domaine = l.DO_Domaine AND h.DO_Type = l.DO_Type AND h.DO_Piece = l.DO_Piece
      WHERE ${lineFilter} AND ((${between(`l.${dateColumn}`, 'from', 'to')}) OR (${between(`l.${dateColumn}`, 'previousFrom', 'previousTo')}))
      GROUP BY h.CO_No`, periods),
    // F_COLLABORATEUR n'est pas copiée dans la base de reporting.
    runQuery('SELECT CO_No AS sellerId, CO_Prenom AS firstName, CO_Nom AS lastName FROM F_COLLABORATEUR'),
    // Heure du passage en caisse : les tickets ne couvrent pas les ventes livrées puis facturées.
    runReportingQuery(`
      SELECT CONVERT(varchar(10), c.${payments.date}, 23) AS day, TRY_CONVERT(bigint, c.${payments.time}) / 10000 AS hour,
             COUNT(*) AS tickets, SUM(c.${payments.amount}) AS amountHt
      FROM ${tables.payments} c
      WHERE ${payments.scope} AND TRY_CONVERT(bigint, c.${payments.time}) > 0
        AND c.${payments.date} >= CONVERT(date, @from, 23) AND c.${payments.date} < DATEADD(day, 1, CONVERT(date, @to, 23))
      GROUP BY CONVERT(varchar(10), c.${payments.date}, 23), TRY_CONVERT(bigint, c.${payments.time}) / 10000`, { from, to }),
    runQuery(`
      SELECT AR_Ref AS ref, SUM(AS_QteSto) AS stockQty, SUM(AS_MontSto) AS stockValue
      FROM ${tables.stock} GROUP BY AR_Ref`),
    runReportingQuery(`
      SELECT a.AR_Ref AS ref, MAX(a.AR_Design) AS designation, MAX(a.FA_CodeFamille) AS familyCode,
             MAX(a.AR_SuiviStock) AS tracked, MAX(a.AR_Sommeil) AS asleep,
             SUM(l.DL_Qte * COALESCE(NULLIF(l.DL_PrixRU, 0), NULLIF(l.DL_CMUP, 0), a.AR_PrixAch, 0)) AS cogs,
             SUM(CASE WHEN l.${dateColumn} >= DATEADD(day, -90, GETDATE()) THEN l.DL_Qte ELSE 0 END) AS qty90,
             SUM(CASE WHEN l.${dateColumn} >= DATEADD(day, -90, GETDATE()) THEN l.DL_MontantHT ELSE 0 END) AS amount90
      FROM ${tables.products} a
      LEFT JOIN ${tables.lines} l ON l.AR_Ref = a.AR_Ref AND ${lineFilter} AND l.${dateColumn} >= DATEADD(day, -365, GETDATE())
      GROUP BY a.AR_Ref`),
    runReportingQuery(`SELECT FA_CodeFamille AS code, FA_Intitule AS label FROM ${tables.families}`),
  ]);

  const staff = new Map((staffRows || []).map((s) => [num(s.sellerId), [text(s.firstName), text(s.lastName)].filter(Boolean).join(' ')]));
  const sellers = (sellerRows || [])
    .map((r) => ({ id: num(r.sellerId), name: staff.get(num(r.sellerId)) || 'Sans vendeur', amountHt: num(r.amountHt), previousHt: num(r.previousHt), docs: num(r.docs) }))
    .filter((r) => r.amountHt > 0 || r.previousHt > 0)
    .sort((a, b) => b.amountHt - a.amountHt);
  const hours = weekdayHourGrid(hourRows);

  const key = (v) => text(v).toUpperCase();
  const stock = new Map((stockRows || []).map((s) => [key(s.ref), s]));
  const labels = new Map((familyRows || []).map((f) => [key(f.code), text(f.label)]));
  const signals = stockSignals((saleRows || []).map((row) => ({
    ...row,
    familyLabel: labels.get(key(row.familyCode)),
    stockQty: stock.get(key(row.ref))?.stockQty,
    stockValue: stock.get(key(row.ref))?.stockValue,
  })));

  return { periods, sellers, hours, stock: signals };
}
