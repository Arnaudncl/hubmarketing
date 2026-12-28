// Ventes, onglet Analyse : CA par vendeur, activité par jour et heure, rotation et ruptures. Lecture seule.

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const text = (v) => String(v ?? '').trim();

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

export async function loadSalesInsights({ runQuery, runReportingQuery, tables, salesFilter, dateColumn, payments, from, to }) {
  const lineFilter = salesFilter.replace(/\b(DO_Domaine|DO_Type)\b/g, 'l.$1');
  const inPeriod = `l.${dateColumn} >= CONVERT(date, @from, 23) AND l.${dateColumn} < DATEADD(day, 1, CONVERT(date, @to, 23))`;
  const [sellerRows, staffRows, hourRows, stockRows, saleRows, familyRows] = await Promise.all([
    runReportingQuery(`
      SELECT h.CO_No AS sellerId, SUM(l.DL_MontantHT) AS amountHt, COUNT(DISTINCT l.DO_Piece) AS docs
      FROM ${tables.lines} l
      JOIN ${tables.headers} h ON h.DO_Domaine = l.DO_Domaine AND h.DO_Type = l.DO_Type AND h.DO_Piece = l.DO_Piece
      WHERE ${lineFilter} AND ${inPeriod}
      GROUP BY h.CO_No`, { from, to }),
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
    .map((r) => ({ id: num(r.sellerId), name: staff.get(num(r.sellerId)) || 'Sans vendeur', amountHt: num(r.amountHt), docs: num(r.docs) }))
    .filter((r) => r.amountHt > 0)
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

  return { sellers, hours, stock: signals };
}
