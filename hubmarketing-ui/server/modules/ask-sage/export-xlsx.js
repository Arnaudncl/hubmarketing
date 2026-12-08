// Export Excel des réponses « Poser une question à Sage », dans le style des tableaux House Store
// (titre, source, réponse de l'IA, en-têtes bleu marine, XPF, dates jj/mm/aaaa, lignes alternées,
// colonnes de stock surlignées avec négatifs en rouge, totaux).
import ExcelJS from 'exceljs';

const NAVY = 'FF1F3A5F';
const ZEBRA = 'FFF7F9FC';
const STOCK_FILL = 'FFEAF0F7';
const XPF = '#,##0" XPF";[Red]-#,##0" XPF"';
const QTY = '#,##0;[Red]-#,##0';
const DEC = '#,##0.##;[Red]-#,##0.##';
const DATE = 'dd/mm/yyyy';

const LABELS = {
  do_piece: 'N° pièce', ar_ref: 'Réf. article', dl_design: 'Désignation', ar_design: 'Désignation', dl_qte: 'Quantité',
  de_intitule: 'Dépôt', ct_intitule: 'Tiers', ct_intitule_index: 'Tiers', ct_num: 'N° tiers', do_tiers: 'N° tiers',
  do_date: 'Date', do_datelivr: 'Livraison prévue', do_ref: 'Référence', dl_montantht: 'Montant HT', dl_prixunitaire: 'PU HT',
  do_totalht: 'Total HT', do_totalttc: 'Total TTC', as_qtesto: 'Stock réel', as_qteres: 'Réservé', as_qtecom: 'Commandé fournisseur',
  fa_intitule: 'Famille', fa_codefamille: 'Code famille', ca_ht: 'CA HT',
};

// Les alias SQL sont sans accents : on remet les plus courants.
const ACCENTS = [
  [/\bquantite\b/gi, 'quantité'], [/\bcommandee(s?)\b/gi, 'commandée$1'], [/\breel(le)?\b/gi, 'réel$1'],
  [/\breserve\b/gi, 'réservé'], [/\bprevue\b/gi, 'prévue'], [/\bprevu\b/gi, 'prévu'], [/\ba terme\b/gi, 'à terme'],
  [/\bdepot\b/gi, 'dépôt'], [/\bdesignation\b/gi, 'désignation'], [/\bpiece\b/gi, 'pièce'], [/\bannee\b/gi, 'année'],
  [/\bderniere\b/gi, 'dernière'],
];

export function prettyLabel(name) {
  const key = String(name || '').toLowerCase();
  if (LABELS[key]) return LABELS[key];
  let text = String(name || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [re, by] of ACCENTS) text = text.replace(re, by);
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

// Nature de chaque colonne d'après son nom et ses valeurs : date | money | qty | number | text.
export function columnKind(name, values) {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (present.length && present.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))) return 'date';
  if (!present.length || !present.every((v) => typeof v === 'number')) return 'text';
  const n = String(name || '').toLowerCase();
  if (/montant|chiffre|^ca$|^ca_|_ca$|_ht$|^ht$|ttc|prix|^pu|valeur|marge|total|xpf/.test(n)) return 'money';
  if (/qte|quantit|stock|terme|reserv|command|nombre|nb_|^nb|compte|colis|vendu|unit/.test(n)) return 'qty';
  return present.every((v) => Number.isInteger(v)) ? 'qty' : 'number';
}

const isStockColumn = (name) => /stock|terme|reserv|dispo|manque|command.*fourn|as_qte/i.test(String(name || ''));
const isKeyStock = (name) => /terme|manque|dispo/i.test(String(name || ''));
const colLetter = (i) => { let s = ''; let n = i; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

export async function buildAnswerWorkbook({ question = '', answer = '', sql = '', columns = [], rows = [], truncated = false, maxRows = 2000, now = new Date() }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'House Insight';
  wb.calcProperties = { fullCalcOnLoad: true };
  const ws = wb.addWorksheet('Résultat');
  const span = Math.max(columns.length, 4);
  const kinds = columns.map((c, i) => columnKind(c, rows.map((r) => r[i])));

  // En-tête : titre, source, réponse de l'IA.
  ws.mergeCells(1, 1, 1, span);
  const title = ws.getCell(1, 1);
  title.value = question || 'Question Sage';
  title.font = { bold: true, size: 14, color: { argb: NAVY } };
  ws.mergeCells(2, 1, 2, span);
  const source = ws.getCell(2, 1);
  source.value = `Source : Sage (base House, lecture seule) via House Insight — IA locale — extraction du ${now.toLocaleDateString('fr-FR')} à ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}${truncated ? ` — limité aux ${maxRows} premières lignes` : ''}. Requête dans l'onglet « Requête ».`;
  source.font = { italic: true, size: 9, color: { argb: 'FF666666' } };
  let headerRow = 4;
  const cleanAnswer = String(answer || '').replace(/\*\*/g, '').trim();
  if (cleanAnswer) {
    ws.mergeCells(3, 1, 3, span);
    const a = ws.getCell(3, 1);
    a.value = cleanAnswer;
    a.alignment = { wrapText: true, vertical: 'top' };
    a.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF4FB' } };
    a.border = { left: { style: 'thick', color: { argb: NAVY } } };
    ws.getRow(3).height = Math.min(220, 16 * Math.max(2, Math.ceil(cleanAnswer.length / 140) + (cleanAnswer.match(/\n/g) || []).length));
    headerRow = 5;
  }

  // En-têtes de colonnes.
  const header = ws.getRow(headerRow);
  header.values = columns.map(prettyLabel);
  header.height = 34;
  header.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  // Lignes.
  const first = headerRow + 1;
  rows.forEach((row, ri) => {
    const r = ws.getRow(first + ri);
    r.values = row.map((v, ci) => (kinds[ci] === 'date' && v ? (String(v).startsWith('1753') ? null : new Date(`${v}T00:00:00Z`)) : v));
    columns.forEach((name, ci) => {
      const c = r.getCell(ci + 1);
      if (kinds[ci] === 'date') c.numFmt = DATE;
      else if (kinds[ci] === 'money') c.numFmt = XPF;
      else if (kinds[ci] === 'qty') c.numFmt = QTY;
      else if (kinds[ci] === 'number') c.numFmt = DEC;
      const stock = isStockColumn(name) && kinds[ci] !== 'text';
      const fill = stock ? STOCK_FILL : (ri % 2 ? ZEBRA : null);
      if (fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
      if (isKeyStock(name)) c.font = { bold: true };
      c.border = { bottom: { style: 'hair', color: { argb: 'FFCCCCCC' } } };
    });
  });
  const last = first + rows.length - 1;

  // Négatifs en rouge sur les colonnes de stock.
  if (rows.length) {
    columns.forEach((name, ci) => {
      if (!isStockColumn(name) || kinds[ci] === 'text') return;
      const L = colLetter(ci + 1);
      ws.addConditionalFormatting({ ref: `${L}${first}:${L}${last}`, rules: [{
        type: 'cellIs', operator: 'lessThan', formulae: ['0'], priority: 1,
        style: { font: { bold: true, color: { argb: 'FFB00020' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFDE2E4' } } },
      }] });
    });
  }

  // Totaux (montants et quantités vendues/commandées, pas les stocks ni les prix unitaires).
  const totalCols = columns.map((name, ci) => (
    rows.length > 1
    && (kinds[ci] === 'money' || (kinds[ci] === 'qty' && /qte|quantit|vendu|nombre|nb/i.test(name)))
    && !/prix|^pu|unitaire|stock|terme|reserv/i.test(name)
  ));
  if (totalCols.some(Boolean)) {
    const t = ws.getRow(last + 2);
    const labelCol = Math.max(0, kinds.findIndex((k, i) => k === 'text' && !totalCols[i]));
    t.getCell(labelCol + 1).value = 'TOTAL';
    totalCols.forEach((on, ci) => {
      if (!on) return;
      const L = colLetter(ci + 1);
      const c = t.getCell(ci + 1);
      c.value = { formula: `SUBTOTAL(9,${L}${first}:${L}${last})` };
      c.numFmt = kinds[ci] === 'money' ? XPF : QTY;
    });
    t.font = { bold: true };
    t.eachCell((c) => { c.border = { top: { style: 'thin', color: { argb: NAVY } } }; });
  }

  // Largeurs, volets figés, filtres, impression.
  columns.forEach((name, ci) => {
    const sample = rows.slice(0, 300).map((r) => {
      const v = r[ci];
      if (kinds[ci] === 'money' && typeof v === 'number') return `${Math.round(v).toLocaleString('fr-FR')} XPF`;
      if (kinds[ci] === 'date') return '00/00/0000';
      return String(v ?? '');
    });
    const longest = Math.max(prettyLabel(name).length * 0.8, ...sample.map((s) => s.length));
    ws.getColumn(ci + 1).width = Math.min(48, Math.max(10, Math.ceil(longest) + 2));
  });
  ws.views = [{ state: 'frozen', xSplit: 0, ySplit: headerRow }];
  if (columns.length) ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: Math.max(headerRow, last), column: columns.length } };
  ws.pageSetup = { orientation: columns.length > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  const sqlSheet = wb.addWorksheet('Requête');
  sqlSheet.getColumn(1).width = 120;
  sqlSheet.getCell(1, 1).value = 'Requête SQL exécutée (lecture seule) :';
  sqlSheet.getCell(1, 1).font = { bold: true };
  sqlSheet.getCell(2, 1).value = sql;
  sqlSheet.getCell(2, 1).alignment = { wrapText: true, vertical: 'top' };
  sqlSheet.getCell(2, 1).font = { name: 'Consolas', size: 10 };
  return wb;
}
