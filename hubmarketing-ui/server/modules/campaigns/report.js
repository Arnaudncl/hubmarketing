// Reporting par promotion (gérants) : ventes réalisées sur la période de la campagne, CMUP et marge.
//  - Ventes lues dans HOUSE_REPORTING (F_DOCLIGNE) : factures et tickets (comme /data/sales-window)
//    + commandes clients pas encore facturées (voir ORDER_TYPES).
//  - CMUP = coût enregistré par Sage sur chaque ligne vendue (DL_CMUP), pondéré par les quantités :
//    c'est le coût réel au moment de la vente, pas le CMUP du jour.
//  - Comparaison : période précédente de même durée, ou mêmes dates l'année précédente (N-1).
//  - Données de coût : jamais pour l'équipe de vente (contrôlé par le routeur).

export const REPORT_MAX_DAYS = 366;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const REF_CHUNK = 500; // limite SQL Server : 2100 paramètres par requête

const localYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const validYmd = (s) => YMD.test(String(s || '')) && localYmd(parse(s)) === s;
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return localYmd(d); };
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000) + 1;
const shiftYear = (s, n) => { const d = parse(s); d.setFullYear(d.getFullYear() + n); return localYmd(d); };

// Période analysée : dates demandées, sinon celles de la campagne (fin plafonnée à aujourd'hui).
export function reportPeriods({ campaign, from, to, compare = 'prev', today = localYmd(new Date()) }) {
  const start = from || campaign?.startDate;
  let end = to || campaign?.endDate;
  if (!validYmd(start) || !validYmd(end)) return { error: 'Dates invalides (format AAAA-MM-JJ attendu).' };
  if (!to && end > today && start <= today) end = today;
  if (end < start) return { error: 'La date de fin précède la date de début.' };
  const days = daysBetween(start, end);
  if (days > REPORT_MAX_DAYS) return { error: `Période trop longue (${REPORT_MAX_DAYS} jours au plus).` };
  const mode = compare === 'n1' ? 'n1' : 'prev';
  const prevFrom = mode === 'n1' ? shiftYear(start, -1) : addDays(start, -days);
  const prevTo = mode === 'n1' ? shiftYear(end, -1) : addDays(start, -1);
  return { from: start, to: end, days, compare: mode, prevFrom, prevTo, upcoming: start > today };
}

// Commandes clients pas encore facturées (bon de commande, préparation de livraison, bon de livraison) :
// le mobilier est vendu sur commande et facturé à la livraison, ces ventes doivent compter.
// Une ligne déjà reprise dans une pièce suivante (DL_PieceBC/PL/BL) est ignorée : HOUSE_REPORTING garde
// parfois la ligne de commande d'origine après sa transformation dans Sage (vérifié le 15/10/2026).
const ORDER_TYPES = '1, 2, 3';

// Une ligne par référence × dépôt × période ('cur' = période analysée, 'prev' = comparaison)
// × nature ('fac' = facturé / ticket, 'cmd' = commande en cours).
// Date de vente = date de la commande d'origine si la pièce en vient (DL_DateBC), sinon date de la pièce :
// la remise a été accordée à la commande, même si la facture tombe après la promotion.
// discountedOnly : seules les lignes vendues avec une remise (reporting « Ventes remisées »).
export function buildReportSql({ table, dateColumn, filterSql, refCount, discountedOnly = false }) {
  const refExpr = 'UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))';
  const qty = 'ISNULL(TRY_CONVERT(float, s.DL_Qte), 0)';
  const cmup = 'TRY_CONVERT(float, s.DL_CMUP)';
  const period = "CASE WHEN s.saleDate >= @from THEN 'cur' ELSE 'prev' END";
  const refs = Array.from({ length: refCount }, (_, i) => `@r${i}`).join(',');
  return `
    WITH s AS (
      SELECT
        ${refExpr} AS ref, l.DE_No, l.DO_Piece, l.DL_Qte, l.DL_CMUP, l.DL_MontantHT, l.DL_MontantTTC,
        CASE WHEN l.DO_Domaine = 0 AND l.DO_Type IN (${ORDER_TYPES}) THEN 'cmd' ELSE 'fac' END AS kind,
        CASE WHEN ISNULL(LTRIM(RTRIM(l.DL_PieceBC)), '') <> '' AND l.DL_DateBC IS NOT NULL THEN l.DL_DateBC ELSE l.${dateColumn} END AS saleDate
      FROM ${table} l
      WHERE ${refExpr} IN (${refs})
        AND l.${dateColumn} >= DATEADD(day, -365, @prevFrom) -- borne : facture au plus un an après la commande
        ${discountedOnly ? 'AND TRY_CONVERT(float, l.DL_Remise01REM_Valeur) > 0' : ''}
        AND (
          (${filterSql})
          OR (
            l.DO_Domaine = 0 AND l.DO_Type IN (${ORDER_TYPES})
            AND NOT EXISTS (
              SELECT 1 FROM ${table} x
              WHERE x.AR_Ref = l.AR_Ref AND x.DO_Domaine = 0 AND x.DO_Type > l.DO_Type AND x.DO_Piece <> l.DO_Piece
                AND (x.DL_PieceBC = l.DO_Piece OR x.DL_PiecePL = l.DO_Piece OR x.DL_PieceBL = l.DO_Piece)
            )
          )
        )
    )
    SELECT
      s.ref,
      TRY_CONVERT(int, s.DE_No) AS depot,
      ${period} AS period,
      s.kind,
      SUM(${qty}) AS qty,
      SUM(ISNULL(TRY_CONVERT(float, s.DL_MontantHT), 0)) AS amountHt,
      SUM(ISNULL(TRY_CONVERT(float, s.DL_MontantTTC), 0)) AS amountTtc,
      SUM(CASE WHEN ${cmup} > 0 THEN ${cmup} * ${qty} ELSE 0 END) AS cost,
      SUM(CASE WHEN ${cmup} > 0 THEN ${qty} ELSE 0 END) AS qtyCost,
      COUNT(DISTINCT s.DO_Piece) AS docs
    FROM s
    WHERE (s.saleDate >= @from AND s.saleDate < DATEADD(day, 1, @to))
       OR (s.saleDate >= @prevFrom AND s.saleDate < DATEADD(day, 1, @prevTo))
    GROUP BY s.ref, TRY_CONVERT(int, s.DE_No), ${period}, s.kind`;
}

export function chunkRefs(refs, size = REF_CHUNK) {
  const out = [];
  for (let i = 0; i < refs.length; i += size) out.push(refs.slice(i, i + size));
  return out;
}

const emptyFigures = () => ({ qty: 0, amountHt: 0, amountTtc: 0, cost: 0, qtyCost: 0, docs: 0, qtyOrdered: 0, amountOrderedHt: 0, byDepot: {} });
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (v) => Math.round(v * 100) / 100;

function finish(f) {
  return {
    qty: round2(f.qty),
    amountHt: Math.round(f.amountHt),
    amountTtc: Math.round(f.amountTtc),
    cost: Math.round(f.cost),
    // CMUP moyen des ventes ; null si aucune ligne vendue n'a de coût renseigné dans Sage.
    cmup: f.qtyCost > 0 ? round2(f.cost / f.qtyCost) : null,
    costCoverage: f.qty > 0 ? Math.min(1, f.qtyCost / f.qty) : null,
    docs: f.docs,
    // Dont commandes clients pas encore facturées (comprises dans qty / amountHt).
    qtyOrdered: round2(f.qtyOrdered),
    amountOrderedHt: Math.round(f.amountOrderedHt),
    byDepot: Object.fromEntries(Object.entries(f.byDepot).map(([k, v]) => [k, round2(v)])),
  };
}

// Articles transférés vers une démarque suivante (chevauchement, voir overlap.js) : retirés de la
// campagne, ils y ont pourtant été vendus jusqu'à la veille de la démarque suivante et restent donc
// dans son reporting, ventes comptées jusqu'à cette date (until) seulement.
//  - until : enregistré au transfert ; sinon veille du début de la campagne suivante (startOf) ;
//    sinon date du transfert.
//  - remise / nom : conservés au transfert (items) ; anciens transferts : remise la plus fréquente
//    des articles restants, promotion Sage de la campagne si elle n'en a qu'une.
const up = (v) => String(v || '').trim().toUpperCase();
export function transferredItems(campaign, startOf = () => null) {
  const current = new Set((campaign?.items || []).map((i) => up(i.ref)));
  const counts = new Map();
  for (const i of campaign?.items || []) { const r = Number(i.remisePct) || 0; if (r > 0) counts.set(r, (counts.get(r) || 0) + 1); }
  const defaultRemise = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
  const created = (campaign?.promotions || []).filter((p) => p?.created && p?.promoId);
  const defaultPromotion = created.length === 1 ? { intitule: created[0].intitule || '', promoId: created[0].promoId, created: true } : null;
  const out = new Map();
  for (const t of campaign?.overlapTransferred || []) {
    const nextStart = startOf(t?.toCampaignId);
    const atDay = String(t?.at || '').slice(0, 10);
    const until = validYmd(t?.until) ? t.until : validYmd(nextStart) ? addDays(nextStart, -1) : validYmd(atDay) ? atDay : null;
    if (!until) continue;
    const kept = new Map((t.items || []).map((i) => [up(i?.ref), i]));
    for (const raw of t.refs || []) {
      const ref = up(raw);
      if (!ref || current.has(ref)) continue; // revenu dans la campagne : compté normalement
      if (out.has(ref) && out.get(ref).transferred.until >= until) continue;
      const i = kept.get(ref) || {};
      out.set(ref, {
        ref,
        name: i.name || '',
        remisePct: Number(i.remisePct) || defaultRemise,
        snapshot: i.snapshot || null,
        promotion: defaultPromotion,
        transferred: { toCampaignId: t.toCampaignId || null, toName: t.toName || '', at: t.at || null, until },
      });
    }
  }
  return [...out.values()];
}

// Groupes de références à interroger : articles de la campagne sur la période, articles transférés
// jusqu'à leur date de transfert (fin plafonnée à la période demandée).
export function reportQueryGroups(campaign, periods, extraItems = []) {
  const groups = new Map();
  const add = (ref, to) => { if (!groups.has(to)) groups.set(to, new Set()); groups.get(to).add(ref); };
  for (const i of campaign?.items || []) { const ref = up(i.ref); if (ref) add(ref, periods.to); }
  for (const i of extraItems) add(i.ref, i.transferred.until < periods.to ? i.transferred.until : periods.to);
  return [...groups.entries()].map(([to, refs]) => ({ to, refs: [...refs] }));
}

// Assemble le rapport : produits de la campagne (même sans vente), remise, promotion Sage et chiffres.
// extraItems : articles transférés (transferredItems), ajoutés après ceux de la campagne.
export function assembleReport({ campaign, rows = [], periods, extraItems = [] }) {
  const promoByRef = new Map();
  for (const p of campaign?.promotions || []) {
    for (const ref of p?.refs || []) promoByRef.set(String(ref).toUpperCase(), { intitule: p.intitule || '', promoId: p.promoId || null, created: !!p.created });
  }
  const figures = new Map();
  for (const r of rows) {
    const ref = String(r?.ref || '').trim().toUpperCase();
    if (!ref) continue;
    const entry = figures.get(ref) || { cur: emptyFigures(), prev: emptyFigures() };
    const f = r.period === 'prev' ? entry.prev : entry.cur;
    f.qty += n(r.qty); f.amountHt += n(r.amountHt); f.amountTtc += n(r.amountTtc);
    f.cost += n(r.cost); f.qtyCost += n(r.qtyCost); f.docs += n(r.docs);
    if (r.kind === 'cmd') { f.qtyOrdered += n(r.qty); f.amountOrderedHt += n(r.amountHt); }
    const depot = r.depot === null || r.depot === undefined ? '?' : String(r.depot);
    f.byDepot[depot] = (f.byDepot[depot] || 0) + n(r.qty);
    figures.set(ref, entry);
  }
  const items = [...(campaign?.items || []), ...extraItems].map((i) => {
    const ref = String(i.ref || '').toUpperCase();
    const f = figures.get(ref) || { cur: emptyFigures(), prev: emptyFigures() };
    return {
      ref,
      name: i.name || '',
      remisePct: Number(i.remisePct) || 0,
      promotion: promoByRef.get(ref) || i.promotion || null,
      snapshot: i.snapshot || null,
      ...(i.transferred ? { transferred: i.transferred } : {}),
      cur: finish(f.cur),
      prev: finish(f.prev),
    };
  });
  return {
    campaign: { id: campaign?.id, name: campaign?.name, startDate: campaign?.startDate, endDate: campaign?.endDate, status: campaign?.status },
    periods,
    items,
    generatedAt: new Date().toISOString(),
  };
}

// ── Colonnes personnalisées (partagées entre gérants) ────────────────────────
//  - Définitions communes à toutes les campagnes : colonne calculée (formule sur les autres colonnes,
//    évaluée par la page) ou colonne de saisie (texte / nombre tapé par produit).
//  - Valeurs saisies : par campagne et par référence, fichier report-custom.json du dossier de données.
export const CUSTOM_KINDS = ['formula', 'text', 'number'];
export const CUSTOM_FORMATS = ['number', 'int', 'money', 'pct'];
export const CUSTOM_TOTALS = ['sum', 'formula', 'none'];
export const CUSTOM_MAX_COLUMNS = 40;
const cut = (v, max) => String(v ?? '').trim().slice(0, max);
const newId = () => Math.random().toString(36).slice(2, 12);

export function sanitizeCustomColumns(list) {
  const out = [];
  const ids = new Set();
  for (const c of Array.isArray(list) ? list : []) {
    const label = cut(c?.label, 60).replace(/[[\]]/g, '');
    if (!label) continue;
    let id = /^[a-z0-9]{4,24}$/.test(String(c?.id || '')) ? c.id : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    const kind = CUSTOM_KINDS.includes(c?.kind) ? c.kind : 'text';
    const col = { id, label, kind };
    if (kind === 'formula') col.formula = cut(c?.formula, 400);
    if (kind !== 'text') {
      col.format = CUSTOM_FORMATS.includes(c?.format) ? c.format : 'number';
      col.total = CUSTOM_TOTALS.includes(c?.total) && !(kind === 'number' && c.total === 'formula') ? c.total : (kind === 'formula' ? 'formula' : 'sum');
    }
    out.push(col);
    if (out.length >= CUSTOM_MAX_COLUMNS) break;
  }
  return out;
}

// Valeur saisie : texte (500 car.) ou nombre ; vide = effacée (null) ; undefined = refusée.
export function sanitizeCustomValue(kind, raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  if (kind === 'number') {
    const n = Number(String(raw).replace(/[\s  ]/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }
  return cut(raw, 500);
}

export function createReportCustomStore({ dataDir, fs, path }) {
  const dir = path.join(dataDir, 'campaigns');
  const file = path.join(dir, 'report-custom.json');
  const read = () => {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { columns: sanitizeCustomColumns(j?.columns), values: j?.values && typeof j.values === 'object' ? j.values : {} };
    } catch (e) {
      if (e?.code === 'ENOENT') return { columns: [], values: {} };
      throw e;
    }
  };
  const write = (data, by) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...data, updatedAt: new Date().toISOString(), updatedBy: by }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };
  return {
    columns: () => read().columns,
    values: (campaignId) => read().values[campaignId] || {},
    saveColumns(columns, by) {
      const data = read();
      data.columns = sanitizeCustomColumns(columns);
      // Valeurs des colonnes de saisie supprimées : retirées de toutes les campagnes.
      const keep = new Set(data.columns.filter((c) => c.kind !== 'formula').map((c) => c.id));
      for (const byRef of Object.values(data.values)) {
        for (const [ref, cells] of Object.entries(byRef)) {
          for (const id of Object.keys(cells)) if (!keep.has(id)) delete cells[id];
          if (!Object.keys(cells).length) delete byRef[ref];
        }
      }
      write(data, by);
      return data.columns;
    },
    // Écriture cellule par cellule : deux gérants qui saisissent en même temps ne s'écrasent pas.
    setValue(campaignId, ref, columnId, raw, by) {
      const data = read();
      const col = data.columns.find((c) => c.id === columnId);
      if (!col || col.kind === 'formula') return { error: 'Colonne de saisie introuvable.' };
      const value = sanitizeCustomValue(col.kind, raw);
      if (value === undefined) return { error: 'Nombre invalide.' };
      const key = cut(ref, 64).toUpperCase();
      if (!key) return { error: 'Référence manquante.' };
      const byRef = (data.values[campaignId] ||= {});
      const cells = (byRef[key] ||= {});
      if (value === null) delete cells[columnId]; else cells[columnId] = value;
      if (!Object.keys(cells).length) delete byRef[key];
      write(data, by);
      return { value };
    },
  };
}

// ── Export Excel du tableau affiché (colonnes, filtres et tri choisis dans la page) ──
// Les pourcentages arrivent en points (45,2) et sont écrits en fraction (0,452) au format %.
const XLSX_FORMATS = { money: '#,##0 "F"', int: '#,##0', number: '#,##0.00', pct: '0.0%', pct0: '0%', evol: '+0.0%;-0.0%;0.0%' };
const PCT_TYPES = new Set(['pct', 'pct0', 'evol']);

export function sanitizeXlsxPayload(body) {
  const columns = (Array.isArray(body?.columns) ? body.columns : []).slice(0, 80)
    .map((c) => ({ label: cut(c?.label, 80) || '—', type: Object.hasOwn(XLSX_FORMATS, c?.type) ? c.type : 'text' }));
  const cell = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? v : null) : (v === null || v === undefined ? null : cut(v, 1000)));
  const row = (r) => columns.map((_, i) => cell(Array.isArray(r) ? r[i] : null));
  return {
    columns,
    rows: (Array.isArray(body?.rows) ? body.rows : []).slice(0, 10000).map(row),
    totals: Array.isArray(body?.totals) ? row(body.totals) : null,
    title: cut(body?.title, 200),
    subtitle: cut(body?.subtitle, 400),
  };
}

export async function buildReportXlsx(ExcelJS, { columns, rows, totals, title, subtitle, sheetName = 'Reporting' }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'House Insight';
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }] });
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF312E81' } };
  ws.getCell('A2').value = subtitle;
  ws.getCell('A2').font = { italic: true, color: { argb: 'FF64748B' } };
  const value = (col, v) => (typeof v === 'number' && PCT_TYPES.has(col.type) ? v / 100 : v);
  const header = ws.getRow(4);
  columns.forEach((col, i) => { header.getCell(i + 1).value = col.label; });
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 30;
  rows.forEach((r) => ws.addRow(r.map((v, i) => value(columns[i], v))));
  if (totals) {
    const t = ws.addRow(totals.map((v, i) => value(columns[i], v)));
    t.font = { bold: true };
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
  }
  columns.forEach((col, i) => {
    const c = ws.getColumn(i + 1);
    if (XLSX_FORMATS[col.type]) c.numFmt = XLSX_FORMATS[col.type];
    const longest = Math.max(col.label.length * 0.8, ...rows.slice(0, 500).map((r) => String(r[i] ?? '').length + (col.type === 'money' ? 4 : 0)));
    c.width = Math.min(50, Math.max(10, Math.ceil(longest) + 2));
  });
  if (columns.length) ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
