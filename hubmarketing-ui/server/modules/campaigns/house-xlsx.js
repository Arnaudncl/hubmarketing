// Échange Excel « format House » de la table de décision des campagnes.
//  - parseSelectionWorkbook : lit un classeur de sélection (fichier de déstockage type « INVENDU DEPUIS … »
//    préparé dans Excel, ou un export House Insight ré-importé) et renvoie, par feuille visible, les
//    références avec leur remise et/ou leur nouveau tarif TTC. Aucune écriture : le client fusionne les
//    lignes dans sa copie de travail, puis enregistre par la route habituelle (droits vérifiés au PUT).
//  - buildHouseXlsx : classeur de la sélection (une ligne par produit, formules actives pour que la
//    direction puisse retoucher les remises dans Excel) + feuille de synthèse.
import { Buffer } from 'node:buffer';

const MAX_ROWS = 5000;
const HEADER_SCAN_ROWS = 15;
export const DEFAULT_FLOOR_MARGIN_PCT = 20;

const fold = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const round2 = (n) => Math.round(n * 100) / 100;

// Valeur affichée d'une cellule ExcelJS (résultat des formules, texte enrichi, lien).
export function cellValue(cell) {
  const v = cell?.value;
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v !== 'object') return v;
  if ('result' in v || 'formula' in v || 'sharedFormula' in v) {
    const r = v.result;
    return r === undefined || (r && typeof r === 'object' && 'error' in r) ? null : r;
  }
  if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
  if ('text' in v) return v.text;
  return null;
}

const toNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const t = String(v ?? '').replace(/\s/g, '').replace(/F$|XPF$|%$/i, '').replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

// 0,35 -> 35 ; 35 -> 35 ; « 35 % » -> 35. null si vide, NaN si hors bornes (> 90 %).
export function parseRemise(v) {
  const isPctText = typeof v === 'string' && v.includes('%');
  const n = toNumber(v);
  if (n === null) return null;
  if (n <= 0) return 0;
  const pct = !isPctText && n < 1 ? n * 100 : n;
  return pct > 90 ? NaN : round2(pct);
}

// Rôle d'une colonne d'après son intitulé.
export function columnRole(header) {
  const h = fold(header);
  if (!h) return '';
  if (['reference', 'reference article', 'ref', 'ref.', 'ref article', 'ar_ref', 'code article'].includes(h)) return 'ref';
  if (h.startsWith('designation')) return 'name';
  if (h.startsWith('libelle famille') || h === 'famille') return 'family';
  if (h.startsWith('nouveau tarif')) return 'target';
  if (h.includes('remis') && h.includes('ttc')) return 'targetAlt'; // « PV REMISE TTC », « Prix TTC remisé (arrondi sup.) »
  if (/\bremise\b/.test(h) && !/prix|anterieure|precedente|\bht\b|\bttc\b/.test(h)) return 'remise';
  return '';
}

// Période d'opération écrite au-dessus du tableau : « 23/09/2026 00:00:00..11/10/2026 00:00:00 ».
export function parsePeriod(value) {
  const m = String(value || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})[^.]*\.\.\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const ymd = (d, mo, y) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { startDate: ymd(m[1], m[2], m[3]), endDate: ymd(m[4], m[5], m[6]) };
}

export function parseSheet(ws) {
  let headerRow = 0;
  let cols = {};
  let period = null;
  for (let r = 1; r <= Math.min(HEADER_SCAN_ROWS, ws.rowCount); r++) {
    const found = {};
    ws.getRow(r).eachCell((cell, c) => {
      const value = cellValue(cell);
      if (!period && typeof value === 'string') period = parsePeriod(value);
      const role = columnRole(value);
      if (role && !found[role]) found[role] = { col: c, header: String(value).trim() };
    });
    if (found.ref) { headerRow = r; cols = found; break; }
  }
  if (!headerRow) return null;
  const target = cols.target || cols.targetAlt || null;
  const rows = [];
  const seen = new Set();
  let duplicates = 0;
  let invalidRemise = 0;
  for (let r = headerRow + 1; r <= ws.rowCount && rows.length < MAX_ROWS; r++) {
    const row = ws.getRow(r);
    const ref = String(cellValue(row.getCell(cols.ref.col)) ?? '').trim().toUpperCase();
    if (!ref || fold(ref).startsWith('total')) continue;
    if (seen.has(ref)) { duplicates++; continue; }
    seen.add(ref);
    let remisePct = cols.remise ? parseRemise(cellValue(row.getCell(cols.remise.col))) : null;
    if (Number.isNaN(remisePct)) { invalidRemise++; remisePct = null; }
    const t = target ? toNumber(cellValue(row.getCell(target.col))) : null;
    rows.push({
      ref,
      name: cols.name ? String(cellValue(row.getCell(cols.name.col)) ?? '').trim().slice(0, 255) : '',
      family: cols.family ? String(cellValue(row.getCell(cols.family.col)) ?? '').trim().slice(0, 120) : '',
      remisePct,
      targetTtc: t !== null && t > 0 ? Math.round(t) : null,
    });
  }
  return {
    name: ws.name,
    headerRow,
    columns: {
      ref: cols.ref.header,
      name: cols.name?.header || '',
      remise: cols.remise?.header || '',
      target: target?.header || '',
    },
    period,
    rows,
    duplicates,
    invalidRemise,
    truncated: rows.length >= MAX_ROWS,
  };
}

// buffer -> { sheets: [...] } (feuilles visibles contenant une colonne « Référence »).
export async function parseSelectionWorkbook(ExcelJS, buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheets = [];
  wb.eachSheet((ws) => {
    if (ws.state && ws.state !== 'visible') return;
    const parsed = parseSheet(ws);
    if (parsed && parsed.rows.length) sheets.push(parsed);
  });
  return { sheets };
}

// ── Export ─────────────────────────────────────────────────────────────────
const clampNum = (v, min, max) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};
// eslint-disable-next-line no-control-regex
const text = (v, max = 255) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

export function sanitizeHouseExport(body) {
  const lines = (Array.isArray(body?.lines) ? body.lines : []).slice(0, MAX_ROWS).map((l) => ({
    ref: text(l?.ref, 64).toUpperCase(),
    name: text(l?.name),
    family: text(l?.family, 120),
    stock: clampNum(l?.stock, -1e7, 1e7) ?? 0,
    costHt: clampNum(l?.costHt, 0, 1e10) || null,
    sales: clampNum(l?.sales, -1e7, 1e7) ?? 0,
    priceTtc: clampNum(l?.priceTtc, 0, 1e10) || null,
    taxRate: clampNum(l?.taxRate, 0, 100) ?? 0,
    remisePct: clampNum(l?.remisePct, 0, 90) ?? 0,
  })).filter((l) => l.ref);
  return {
    lines,
    salesLabel: text(body?.salesLabel, 80) || 'Ventes 3 mois',
    floorMarginPct: clampNum(body?.floorMarginPct, 0, 500) ?? DEFAULT_FLOOR_MARGIN_PCT,
  };
}

const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
const INPUT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
const ALERT_FONT = { color: { argb: 'FFB91C1C' }, bold: true };
const F = '#,##0 "F"';

// Valeurs affichées avant tout recalcul Excel : mêmes calculs que les formules du classeur.
export function houseLineValues(l, floorMarginPct) {
  const factor = 1 + l.taxRate / 100;
  const priceHt = l.priceTtc ? l.priceTtc / factor : null;
  const discounted = l.priceTtc ? Math.round(l.priceTtc * (1 - l.remisePct / 100)) : null;
  const discountedHt = discounted ? discounted / factor : null;
  const margin = discountedHt && l.costHt ? (discountedHt - l.costHt) / discountedHt : null;
  const floor = l.costHt ? Math.round(l.costHt * (1 + floorMarginPct / 100) * factor) : null;
  return {
    priceHt,
    discounted,
    margin,
    floor,
    below: floor !== null && discounted !== null && discounted < floor,
    stockValue: l.costHt ? Math.max(0, l.stock) * l.costHt : null,
  };
}

const frYmd = (s) => String(s || '').split('-').reverse().join('/');

export async function buildHouseXlsx(ExcelJS, { campaign, lines, salesLabel, floorMarginPct }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'House Insight';
  const ws = wb.addWorksheet('Sélection', { views: [{ state: 'frozen', ySplit: 5, xSplit: 3 }] });
  const columns = [
    ['Libellé Famille', 18], ['Référence Article', 15], ['Désignation Article', 44], ['Stock réel', 10], ['CMUP HT', 12],
    [salesLabel, 12], ['PV TTC', 12], ['TGC', 7], ['PV HT', 12], ['Remise', 9], ['Prix remisé TTC', 14],
    ['Marge remisée', 11], ['Prix plancher TTC', 14], ['Sous plancher', 10], ['Valeur stock', 14],
  ];
  ws.columns = columns.map(([, width]) => ({ width }));
  ws.getCell('A1').value = `Sélection promotion — ${campaign.name}`;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF312E81' } };
  ws.getCell('A2').value = 'Date opération du';
  ws.getCell('B2').value = `${frYmd(campaign.startDate)}..${frYmd(campaign.endDate)}`;
  ws.getCell('A3').value = 'Marge mini (plancher)';
  ws.getCell('B3').value = floorMarginPct / 100;
  ws.getCell('B3').numFmt = '0%';
  ws.getCell('B3').fill = INPUT_FILL;
  ws.getCell('C3').value = 'Cellules jaunes modifiables (remises, marge mini). Ré-importez le fichier dans House Insight pour reprendre les remises.';
  ws.getCell('C3').font = { italic: true, color: { argb: 'FF64748B' } };

  const header = ws.getRow(5);
  columns.forEach(([label], i) => { header.getCell(i + 1).value = label; });
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = HEAD_FILL;
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 30;

  lines.forEach((l, i) => {
    const r = 6 + i;
    const v = houseLineValues(l, floorMarginPct);
    const row = ws.getRow(r);
    row.values = [
      l.family, l.ref, l.name, l.stock, l.costHt ?? null, l.sales, l.priceTtc ?? null, l.taxRate / 100,
      { formula: `IF(G${r}="","",G${r}/(1+H${r}))`, result: v.priceHt ?? '' },
      l.remisePct / 100,
      { formula: `IF(G${r}="","",ROUND(G${r}*(1-J${r}),0))`, result: v.discounted ?? '' },
      { formula: `IF(OR(E${r}="",K${r}="",K${r}=0),"",(K${r}/(1+H${r})-E${r})/(K${r}/(1+H${r})))`, result: v.margin ?? '' },
      { formula: `IF(E${r}="","",ROUND(E${r}*(1+$B$3)*(1+H${r}),0))`, result: v.floor ?? '' },
      { formula: `IF(OR(M${r}="",K${r}=""),"",IF(K${r}<M${r},"OUI",""))`, result: v.below ? 'OUI' : '' },
      { formula: `IF(E${r}="","",MAX(0,D${r})*E${r})`, result: v.stockValue ?? '' },
    ];
    for (const c of [5, 7, 9, 11, 13, 15]) row.getCell(c).numFmt = F;
    row.getCell(8).numFmt = '0%';
    row.getCell(10).numFmt = '0%';
    row.getCell(10).fill = INPUT_FILL;
    row.getCell(12).numFmt = '0.0%';
    row.getCell(14).font = ALERT_FONT;
  });
  ws.autoFilter = { from: 'A5', to: { row: Math.max(5, 5 + lines.length), column: columns.length } };

  // Synthèse : indicateurs calculés à l'export (équivalent de la feuille « Analyse Ventes » du fichier Excel).
  const ss = wb.addWorksheet('Synthèse');
  ss.columns = [{ width: 46 }, { width: 14 }, { width: 12 }, { width: 16 }, { width: 13 }, { width: 13 }];
  const values = lines.map((l) => ({ l, v: houseLineValues(l, floorMarginPct) }));
  const sum = (fn) => values.reduce((a, x) => a + (fn(x) || 0), 0);
  const stockValue = sum((x) => x.v.stockValue);
  const weighted = sum((x) => (x.v.stockValue || 0) * x.l.remisePct / 100);
  ss.getCell('A1').value = `Synthèse — ${campaign.name}`;
  ss.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF312E81' } };
  const kpis = [
    ['Références', lines.length, '0'],
    ['Références remisées', lines.filter((l) => l.remisePct > 0).length, '0'],
    ['Unités en stock', sum((x) => Math.max(0, x.l.stock)), '#,##0'],
    ['Valeur du stock (CMUP)', stockValue, F],
    ['CA potentiel remisé TTC (stock × prix remisé)', sum((x) => Math.max(0, x.l.stock) * (x.v.discounted || 0)), F],
    ['Remise moyenne (pondérée par la valeur de stock)', stockValue ? weighted / stockValue : 0, '0.0%'],
    [`Références sous le prix plancher (marge mini ${floorMarginPct} %)`, values.filter((x) => x.v.below).length, '0'],
    ['Références sans coût connu', lines.filter((l) => !l.costHt).length, '0'],
  ];
  kpis.forEach(([label, value, fmt], i) => {
    ss.getCell(`A${3 + i}`).value = label;
    ss.getCell(`B${3 + i}`).value = value;
    ss.getCell(`B${3 + i}`).numFmt = fmt;
    ss.getCell(`B${3 + i}`).font = { bold: true };
  });
  const famStart = 3 + kpis.length + 2;
  const famHead = ss.getRow(famStart);
  famHead.values = ['Famille', 'Références', 'Stock', 'Valeur stock', 'Remise moy.', 'Sous plancher'];
  famHead.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  famHead.fill = HEAD_FILL;
  const byFamily = new Map();
  for (const x of values) {
    const k = x.l.family || '(sans famille)';
    const f = byFamily.get(k) || { n: 0, stock: 0, value: 0, weighted: 0, remiseSum: 0, below: 0 };
    f.n++;
    f.stock += Math.max(0, x.l.stock);
    f.value += x.v.stockValue || 0;
    f.weighted += (x.v.stockValue || 0) * x.l.remisePct / 100;
    f.remiseSum += x.l.remisePct / 100;
    f.below += x.v.below ? 1 : 0;
    byFamily.set(k, f);
  }
  [...byFamily.entries()].sort((a, b) => b[1].value - a[1].value).forEach(([name, f], i) => {
    const row = ss.getRow(famStart + 1 + i);
    row.values = [name, f.n, f.stock, f.value, f.value ? f.weighted / f.value : f.remiseSum / f.n, f.below || ''];
    row.getCell(4).numFmt = F;
    row.getCell(5).numFmt = '0.0%';
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
