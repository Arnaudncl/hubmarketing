// Rapport des écarts entre les dates Sage et les ETA Swire (fichier Excel).

import ExcelJS from 'exceljs';

export const RESULTS = {
  ECART: { label: 'Écart à vérifier', color: 'FFF8CBAD', rank: 0 },
  ARRIVEE_NON_DATEE: { label: 'Arrivée Nouméa non datée', color: 'FFFFE699', rank: 1 },
  INTROUVABLE: { label: 'Introuvable sur Swire', color: 'FFFFE699', rank: 2 },
  ERREUR: { label: 'Pas de réponse de Swire', color: 'FFFFE699', rank: 3 },
  SAGE_SANS_DATE: { label: 'Pas de date dans Sage', color: 'FFFFE699', rank: 4 },
  A_1_JOUR: { label: 'À un jour près', color: 'FFE2EFDA', rank: 5 },
  SANS_REFERENCE: { label: 'Sans référence dans Sage', color: 'FFEDEDED', rank: 6 },
  IDENTIQUE: { label: 'Identique', color: 'FFC6E0B4', rank: 7 },
};

export function sortRows(rows) {
  return [...rows].sort((a, b) => RESULTS[a.result].rank - RESULTS[b.result].rank
    || String(a.sageDate || '9999').localeCompare(String(b.sageDate || '9999'))
    || a.piece.localeCompare(b.piece));
}

const asExcelDate = (iso) => (iso ? new Date(`${iso}T00:00:00Z`) : null);

export async function writeReport(rows, filePath, { generatedAt = new Date() } = {}) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('ETA Swire');
  sheet.getCell('A1').value = `Contrôle des ETA Swire : ${generatedAt.toLocaleString('fr-FR')} (lecture seule, Sage n'est pas modifié)`;
  sheet.getCell('A1').font = { bold: true, size: 12 };

  const columns = [
    ['Résultat', 26], ['Pièce', 13], ['Fournisseur', 20], ['Date Sage', 12], ['Arrivée Nouméa Swire', 14],
    ['Écart (jours)', 9], ['Statut Swire', 12], ['Navire', 24], ['Conteneur', 15], ['Référence', 16],
    ['Trouvée en', 10], ['Date en-tête Swire', 12], ['Dernier événement', 22], ['Remarque', 50], ['Suivi', 12],
  ];
  const header = sheet.getRow(3);
  columns.forEach(([title, width], i) => {
    header.getCell(i + 1).value = title;
    sheet.getColumn(i + 1).width = width;
  });
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.alignment = { wrapText: true, vertical: 'middle' };
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
  });

  sortRows(rows).forEach((row) => {
    const added = sheet.addRow([
      RESULTS[row.result].label, row.piece, row.supplier, asExcelDate(row.sageDate), asExcelDate(row.swireDate),
      row.diffDays, row.status, row.vessel, row.containers, row.ref, row.foundBy,
      asExcelDate(row.headerEta), row.latestEvent, row.remark,
      row.url ? { text: 'Ouvrir', hyperlink: row.url } : null,
    ]);
    added.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: RESULTS[row.result].color } };
    for (const col of [4, 5, 12]) added.getCell(col).numFmt = 'dd/mm/yyyy';
    if (row.url) added.getCell(15).font = { color: { argb: 'FF0563C1' }, underline: true };
  });

  sheet.views = [{ state: 'frozen', ySplit: 3, xSplit: 2 }];
  sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: columns.length } };
  await workbook.xlsx.writeFile(filePath);
}
