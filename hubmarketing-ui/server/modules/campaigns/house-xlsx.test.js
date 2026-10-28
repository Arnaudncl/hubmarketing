import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Buffer } from 'node:buffer';
import { parseRemise, columnRole, parsePeriod, parseSelectionWorkbook, sanitizeHouseExport, buildHouseXlsx, houseLineValues } from './house-xlsx.js';
import { planImport, remiseFromTarget } from '../../../public/campagnes/house-import.js';
import { slowStatus, slowRanking } from '../../../public/campagnes/campaign-math.js';

test('remises : fraction, pourcentage, texte, hors bornes', () => {
  assert.equal(parseRemise(0.35), 35);
  assert.equal(parseRemise(35), 35);
  assert.equal(parseRemise('40 %'), 40);
  assert.equal(parseRemise('0,3'), 30);
  assert.equal(parseRemise(0), 0);
  assert.equal(parseRemise(''), null);
  assert.ok(Number.isNaN(parseRemise(95)));
});

test('colonnes du fichier de déstockage reconnues, remises antérieures ignorées', () => {
  assert.equal(columnRole('Référence Article'), 'ref');
  assert.equal(columnRole('Remise destockage'), 'remise');
  assert.equal(columnRole('Remise solde'), 'remise');
  assert.equal(columnRole('Remise promotion antérieure'), '');
  assert.equal(columnRole('prix remisé HT'), '');
  assert.equal(columnRole('Nouveau tarif TTC'), 'target');
  assert.equal(columnRole('PV REMISE TTC'), 'targetAlt');
  assert.deepEqual(parsePeriod('23/09/2026 00:00:00..11/10/2026 00:00:00'), { startDate: '2026-09-23', endDate: '2026-10-11' });
});

async function sampleWorkbook() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('SOLDE 2026');
  ws.getCell('A1').value = 'Date opération du';
  ws.getCell('B1').value = '23/09/2026 00:00:00..11/10/2026 00:00:00';
  ws.getRow(3).values = ['Libellé Famille', 'Référence Article', 'Désignation Article', 'Remise promotion antérieure', 'Remise solde', 'Nouveau tarif TTC'];
  ws.getRow(4).values = ['CHAISE', 'ch03000001', 'CHAISE OLIVE', 0.3, 0.4, 6990];
  ws.getRow(5).values = ['CHAISE', 'CH03000002', 'CHAISE PIPA', null, null, 8000];
  ws.getRow(6).values = ['CHAISE', 'CH03000001', 'doublon', 0.1, 0.1, 1];
  ws.getRow(7).values = ['Total général', '', '', '', '', ''];
  wb.addWorksheet('Masquée', { state: 'hidden' }).getRow(1).values = ['Référence Article'];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('lecture d’un classeur : en-tête, période, doublons, feuilles masquées', async () => {
  const { sheets } = await parseSelectionWorkbook(ExcelJS, await sampleWorkbook());
  assert.equal(sheets.length, 1);
  const s = sheets[0];
  assert.equal(s.headerRow, 3);
  assert.deepEqual(s.period, { startDate: '2026-09-23', endDate: '2026-10-11' });
  assert.equal(s.columns.remise, 'Remise solde');
  assert.equal(s.duplicates, 1);
  assert.deepEqual(s.rows, [
    { ref: 'CH03000001', name: 'CHAISE OLIVE', family: 'CHAISE', remisePct: 40, targetTtc: 6990 },
    { ref: 'CH03000002', name: 'CHAISE PIPA', family: 'CHAISE', remisePct: null, targetTtc: 8000 },
  ]);
});

const products = new Map([
  ['CH03000001', { ref: 'CH03000001', name: 'CHAISE OLIVE', priceTtc: 9990, stock: 34 }],
  ['CH03000002', { ref: 'CH03000002', name: 'CHAISE PIPA', priceTtc: 10000, stock: 0 }],
  ['CH09', { ref: 'CH09', name: 'EN SOMMEIL', priceTtc: 1000, stock: 2, dormant: true }],
]);

test('fusion : références inconnues et en sommeil écartées, remise déduite seulement sur demande', () => {
  const rows = [
    { ref: 'CH03000001', remisePct: 40, targetTtc: 6990 },
    { ref: 'CH03000002', remisePct: null, targetTtc: 8000 },
    { ref: 'TAHITI-ONLY', remisePct: 30 },
    { ref: 'CH09', remisePct: 20 },
  ];
  const current = [{ ref: 'CH03000001', name: 'CHAISE OLIVE', remisePct: 10 }, { ref: 'X1', name: 'Autre', remisePct: 0 }];
  const merged = planImport(rows, { currentItems: current, productsByRef: products });
  assert.deepEqual(merged.items.map((i) => [i.ref, i.remisePct]), [['CH03000001', 40], ['X1', 0], ['CH03000002', 0]]);
  assert.deepEqual(merged.stats.unknown, ['TAHITI-ONLY']);
  assert.deepEqual(merged.stats.dormant, ['CH09']);
  assert.equal(merged.stats.updated, 1);
  assert.equal(merged.stats.added, 1);
  assert.equal(merged.stats.noStock, 1);

  const derived = planImport(rows, { currentItems: current, productsByRef: products, mode: 'replace', deriveFromTarget: true, noRemise: 'skip' });
  assert.deepEqual(derived.items.map((i) => [i.ref, i.remisePct]), [['CH03000001', 40], ['CH03000002', 20]]);
  assert.equal(derived.stats.removed, 1);
  assert.equal(derived.stats.promoRates, 2);
  assert.equal(remiseFromTarget(10000, 12000), null);
});

test('export House : formules, plancher et ré-import de la remise', async () => {
  const payload = sanitizeHouseExport({
    lines: [{ ref: 'ch03000001', name: 'CHAISE OLIVE', family: 'CHAISE', stock: 34, costHt: 5299, sales: 0, priceTtc: 9990, taxRate: 11, remisePct: 40 }],
    salesLabel: 'Ventes 3 mois',
  });
  const v = houseLineValues(payload.lines[0], payload.floorMarginPct);
  assert.equal(v.discounted, 5994);
  assert.equal(v.floor, Math.round(5299 * 1.2 * 1.11));
  assert.equal(v.below, true);
  const buffer = await buildHouseXlsx(ExcelJS, { campaign: { name: 'Soldes', startDate: '2026-11-07', endDate: '2026-12-06' }, ...payload });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.getWorksheet('Sélection');
  assert.equal(ws.getCell('K6').value.formula, 'IF(G6="","",ROUND(G6*(1-J6),0))');
  assert.equal(ws.getCell('N6').value.result, 'OUI');
  const { sheets } = await parseSelectionWorkbook(ExcelJS, buffer);
  assert.deepEqual(sheets[0].period, { startDate: '2026-11-07', endDate: '2026-12-06' });
  assert.equal(sheets[0].rows[0].ref, 'CH03000001');
  assert.equal(sheets[0].rows[0].remisePct, 40);
});

test('non / peu vendus et classement par catégorie', () => {
  assert.equal(slowStatus({ stock: 5 }, 0), 'unsold');
  assert.equal(slowStatus({ stock: 20 }, 1), 'slow');
  assert.equal(slowStatus({ stock: 20 }, 5), '');
  assert.equal(slowStatus({ stock: 0 }, 0), '');
  const list = [
    { ref: 'A', category: 'SALON', stock: 10, costHt: 1000 },
    { ref: 'B', category: 'SALON', stock: 10, costHt: 1000 },
    { ref: 'C', category: 'DECO', stock: 100, costHt: 500 },
    { ref: 'D', category: 'DECO', stock: 1, costHt: 500, dormant: true },
  ];
  const sales = { A: 0, B: 8, C: 2 };
  const ranking = slowRanking(list, (r) => sales[r] || 0, (p) => p.category);
  assert.deepEqual(ranking.map((g) => [g.key, g.slow, g.refs, g.slowValue]), [['DECO', 1, 1, 50000], ['SALON', 1, 2, 10000]]);
});
