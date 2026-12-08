import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnswerWorkbook, columnKind, prettyLabel } from './export-xlsx.js';

test('devine la nature des colonnes et les rend lisibles', () => {
  assert.equal(columnKind('ca_ht', [1000, 2000]), 'money');
  assert.equal(columnKind('DL_MontantHT', [10]), 'money');
  assert.equal(columnKind('stock_a_terme', [-2, 8]), 'qty');
  assert.equal(columnKind('DO_DateLivr', ['2026-10-01', null]), 'date');
  assert.equal(columnKind('DO_Piece', ['NMBC000001']), 'text');
  assert.equal(prettyLabel('DO_Piece'), 'N° pièce');
  assert.equal(prettyLabel('stock_a_terme'), 'Stock à terme');
  assert.equal(prettyLabel('quantite_commandee'), 'Quantité commandée');
  assert.equal(prettyLabel('stock_reel'), 'Stock réel');
});

test('classeur au format House : titre, réponse, XPF, dates, stocks négatifs en rouge, totaux', async () => {
  const wb = await buildAnswerWorkbook({
    question: 'BC en cours',
    answer: '**2** articles, dont un en manque.',
    sql: 'SELECT 1',
    columns: ['DO_Piece', 'DO_DateLivr', 'DL_Design', 'DL_Qte', 'DL_MontantHT', 'stock_a_terme'],
    rows: [
      ['NMBC000001', '2026-10-01', 'OREILLER', 20, 34940, -2],
      ['NMBC000001', '1753-01-01', 'MATELAS', 160, 1910400, 8],
    ],
    now: new Date(2026, 11, 4, 10, 0),
  });
  const ws = wb.getWorksheet('Résultat');
  assert.equal(ws.getCell('A1').value, 'BC en cours');
  assert.equal(ws.getCell('A3').value, '2 articles, dont un en manque.');
  assert.equal(ws.getCell('A5').value, 'N° pièce');
  assert.equal(ws.getCell('A5').fill.fgColor.argb, 'FF1F3A5F');
  assert.ok(ws.getCell('B6').value instanceof Date);
  assert.equal(ws.getCell('B6').numFmt, 'dd/mm/yyyy');
  assert.equal(ws.getCell('B7').value, null); // 1753 = pas de date
  assert.match(ws.getCell('E6').numFmt, /XPF/);
  assert.equal(ws.getCell('D9').value.formula, 'SUBTOTAL(9,D6:D7)');
  assert.equal(ws.getCell('E9').value.formula, 'SUBTOTAL(9,E6:E7)');
  assert.equal(ws.getCell('F9').value, null); // pas de total sur le stock
  assert.equal(ws.conditionalFormattings[0].ref, 'F6:F7');
  assert.equal(wb.getWorksheet('Requête').getCell('A2').value, 'SELECT 1');
});
