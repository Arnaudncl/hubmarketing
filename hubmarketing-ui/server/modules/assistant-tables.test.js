import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTablePlan, createAssistantTable, selectSalesTableRows } from './assistant-tables.js';

test('revenue sort and reference filtering happen before the row limit', () => {
  const input = Array.from({ length: 1100 }, (_, index) => ({ ref: String(index), qty: 1200 - index, amountHt: index }));
  const sorted = selectSalesTableRows(input, { sort: 'amountHt', limit: 10 });
  assert.equal(sorted.rows[0].ref, '1099'); assert.equal(sorted.totalCount, 1100);
  assert.equal(selectSalesTableRows(input, { ref: '1099', limit: 1 }).rows[0].ref, '1099');
  assert.equal(input[0].ref, '0');
});

test('missing period supports a follow-up, unsupported columns do not trap subsequent messages', async () => {
  assert.equal(parseTablePlan('tableau ventes').needsFollowUp, true);
  assert.equal(parseTablePlan('tableau ventes avec marge').needsFollowUp, false);
  const plan = parseTablePlan('tableau ventes\ndu 01/09/2026 au 15/09/2026');
  assert.equal(plan.from, '2026-09-01');
});

test('French date range, requested columns and descending revenue', () => {
  const plan = parseTablePlan('Tableau des ventes du 1 au 15 septembre 2026. Colonnes : référence, désignation, quantité vendue et CA HT. Classe par chiffre d’affaires décroissant');
  assert.equal(plan.from, '2026-09-01'); assert.equal(plan.to, '2026-09-15');
  assert.deepEqual(plan.columns, ['ref', 'name', 'qty', 'amountHt']);
  assert.equal(plan.sort, 'amountHt'); assert.equal(plan.direction, 'desc');
});
test('invalid and missing dates require clarification', () => {
  for (const text of ['Tableau ventes', 'Tableau ventes du 31/02/2026 au 15/03/2026', 'Tableau ventes du 20/09/2026 au 01/09/2026']) assert.ok(parseTablePlan(text).clarification);
});
test('full French dates across months and relative period', () => {
  const plan = parseTablePlan('tableau ventes du 20 août 2026 au 15 septembre 2026');
  assert.equal(plan.from, '2026-08-20'); assert.equal(plan.to, '2026-09-15');
  const week = parseTablePlan('tableau ventes cette semaine', {}, new Date(2026, 8, 15, 12));
  assert.equal(week.from, '2026-09-14'); assert.equal(week.to, '2026-09-15');
});
test('unsupported columns, groups and historical stock do not return misleading reports', () => {
  for (const text of ['Tableau ventes ce mois avec marge', 'Tableau ventes ce mois par client', 'Tableau stock hier', 'Tableau catalogue. Colonnes : référence, couleur']) assert.ok(parseTablePlan(text).clarification);
});
test('sales request passes dates, sorting, ref and limit to source', async () => {
  const plan = parseTablePlan('Tableau ventes du 01/09/2026 au 15/09/2026 ref 952266 top 10');
  const result = await createAssistantTable(plan, async path => {
    const url = new URL(path, 'http://local');
    assert.equal(url.searchParams.get('ref'), '952266');
    assert.equal(url.searchParams.get('sort'), 'amountHt');
    assert.equal(url.searchParams.get('limit'), '10');
    return { ok: true, from: plan.from, to: plan.to, totalCount: 1, rows: [{ ref: '952266', designation: 'Article', qty: 3, amountHt: 42.5 }] };
  });
  assert.deepEqual(result.report.rows, [['952266', 'Article', 3, 42.5]]);
});
test('stock sums depots, preserves unknown values and labels cached data', async () => {
  const mock = async path => path.includes('/products') ? { rows: [{ AR_Ref: 'A', AR_Design: 'A' }, { AR_Ref: 'B' }, { AR_Ref: 'C' }] } : { fromOffline: true, offlineUpdatedAt: '2026-09-14', rows: [{ AR_Ref: 'A', AS_QteSto: 3 }, { AR_Ref: 'A', AS_QteSto: -3 }, { AR_Ref: 'C', AS_QteSto: null }] };
  const result = await createAssistantTable(parseTablePlan('tableau des produits en rupture'), mock);
  assert.equal(result.report.rows.length, 1); assert.equal(result.report.rows[0][2], 0);
  assert.match(result.report.note, /cache hors ligne/);
  const full = await createAssistantTable(parseTablePlan('tableau stock'), mock);
  assert.equal(full.report.rows.find(r => r[0] === 'B')[2], '—');
  assert.equal(full.report.rows.find(r => r[0] === 'C')[2], '—');
});
test('source failures and mismatched periods never produce a report', async () => {
  const plan = parseTablePlan('tableau ventes aujourd’hui');
  await assert.rejects(createAssistantTable(plan, async () => ({ ok: false, message: 'offline' })), /offline/);
  await assert.rejects(createAssistantTable(plan, async () => ({ rows: [], from: '2000-01-01', to: plan.to })), /période/);
});
test('empty source produces an empty table without fabricated rows', async () => {
  const result = await createAssistantTable(parseTablePlan('tableau catalogue'), async () => ({ rows: [] }));
  assert.deepEqual(result.report.rows, []);
  assert.match(result.report.summary.join(' '), /Aucun résultat/);
});
