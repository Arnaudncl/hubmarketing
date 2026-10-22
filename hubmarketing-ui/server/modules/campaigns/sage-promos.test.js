import test from 'node:test';
import assert from 'node:assert/strict';
import { groupSagePromos, sagePromoCampaign, discountedCampaign, buildDiscountedRefsSql } from './sage-promos.js';
import { buildReportSql } from './report.js';

const rows = [
  { tfNo: 1, intitule: 'DESTOCK 10%', debut: null, fin: null, remise: 10, ref: 'a1' },
  { tfNo: 1, intitule: 'DESTOCK 10%', debut: null, fin: null, remise: 10, ref: 'A1' },
  { tfNo: 1, intitule: 'DESTOCK 10%', debut: null, fin: null, remise: 10, ref: 'A2' },
  { tfNo: 18, intitule: 'PROMO TECK', debut: '2025-08-30', fin: '2025-09-21', remise: 20, ref: 'T1' },
  { tfNo: 30, intitule: 'NOEL', debut: '2026-12-01', fin: '2026-12-24', remise: 15, ref: 'N1' },
  { tfNo: 31, intitule: 'OUTDOOR', debut: '2026-10-10', fin: '2026-10-25', remise: 20, ref: 'A2' },
];

test('one promotion per TF_No, refs deduplicated, permanent promos are running', () => {
  const promos = groupSagePromos(rows, '2026-10-15');
  assert.deepEqual(promos.map((p) => [p.tfNo, p.status]), [[1, 'en_cours'], [31, 'en_cours'], [30, 'a_venir'], [18, 'terminee']]);
  assert.deepEqual(promos.find((p) => p.tfNo === 1).refs, ['A1', 'A2']);
});

test('"all running" merges refs of running promotions over the last 90 days', () => {
  const c = sagePromoCampaign(groupSagePromos(rows, '2026-10-15'), 'sage-all', '2026-10-15');
  assert.deepEqual(c.items.map((i) => i.ref), ['A1', 'A2']);
  assert.equal(c.startDate, '2026-07-18');
  assert.equal(c.endDate, '2026-10-15');
  assert.equal(c.promotions.length, 2);
});

test('single promotion keeps its own dates; ended or upcoming ones too', () => {
  const promos = groupSagePromos(rows, '2026-10-15');
  assert.deepEqual(['sage-31', 'sage-18', 'sage-30'].map((k) => {
    const c = sagePromoCampaign(promos, k, '2026-10-15');
    return [c.startDate, c.endDate];
  }), [['2026-10-10', '2026-10-15'], ['2025-08-30', '2025-09-21'], ['2026-12-01', '2026-12-24']]);
  assert.equal(sagePromoCampaign(promos, 'sage-999', '2026-10-15'), null);
});

test('discounted sales: every discounted ref, average discount rounded, Sage promotion when there is one', () => {
  const promos = groupSagePromos(rows, '2026-10-15');
  const c = discountedCampaign({ refs: [{ ref: 'A1', remisePct: 12.345 }, { ref: 'CH01000003', remisePct: 33.75 }], promos, from: '2026-07-18', to: '2026-10-15' });
  assert.deepEqual(c.items.map((i) => [i.ref, i.remisePct]), [['A1', 12.3], ['CH01000003', 33.8]]);
  assert.deepEqual(c.promotions.map((p) => [p.promoId, p.refs]), [[1, ['A1']]]);
  assert.match(buildDiscountedRefsSql({ table: 'F_DOCLIGNE', dateColumn: 'DO_Date', filterSql: '1=1' }), /DL_Remise01REM_Valeur\) > 0/);
});

test('report SQL keeps every sale line unless discountedOnly is asked', () => {
  const base = { table: 'F_DOCLIGNE', dateColumn: 'DO_Date', filterSql: '1=1', refCount: 1 };
  assert.doesNotMatch(buildReportSql(base), /DL_Remise01REM_Valeur/);
  assert.match(buildReportSql({ ...base, discountedOnly: true }), /DL_Remise01REM_Valeur\) > 0/);
});
