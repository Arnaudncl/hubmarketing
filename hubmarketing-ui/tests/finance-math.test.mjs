import test from 'node:test';
import assert from 'node:assert/strict';
import { accountTotals, breakEven, change, lateFamilies, natureMoves, sumMonths, ticks } from '../src/components/financeMath.js';

const cell = (over) => ({ sales: 0, cost: 0, margin: 0, income: 0, exceptional: 0, charges: 0, staffEstimate: 0, result: 0, families: {}, ...over });

test('cumul des mois choisis, ou un seul mois', () => {
  const months = [['2026-07', 100], ['2026-08', 50], ['2026-09', 999]].map(([month, sales]) => ({ month, current: cell({ sales, families: { rent: sales / 10 } }), previous: cell({}) }));
  const total = sumMonths(months.slice(0, 2), 'current');
  assert.equal(sumMonths(months.slice(1, 2), 'current').sales, 50);
  assert.equal(total.sales, 150);
  assert.equal(total.families.rent, 15);
});

test('ventes à faire par mois : charges nettes des autres produits, au taux de marge', () => {
  assert.equal(breakEven({ sales: 1000, margin: 500, charges: 320, income: 20 }, 2), 300);
  assert.equal(breakEven({ sales: 0, margin: 0, charges: 10, income: 0 }, 1), null);
});

test('un loyer qui change de compte ne crée pas d’écart', () => {
  const rent = (code, current, previous) => ({ code, kind: 'charge', label: code, current: [current], previous: [previous] });
  assert.deepEqual(natureMoves([rent('61320002', 0, 100), rent('61320003', 100, 0)], [0, 1]), []);
  assert.equal(natureMoves([rent('61320002', 0, 100), rent('61320003', 130, 0)], [0, 1])[0].delta, 30);
});

test('compte sur un seul mois : le mois demandé, pas le début de l’exercice', () => {
  const t = accountTotals({ current: [1, 20, 300], previous: [4, 50, 600] }, [1, 2]);
  assert.deepEqual([t.now, t.before, t.delta], [20, 50, -30]);
});

test('famille presque vide : saisie à vérifier, seulement si elle pesait en N-1', () => {
  const families = [{ id: 'taxes' }, { id: 'fees' }, { id: 'rent' }];
  const late = lateFamilies(families, { families: { taxes: 0, fees: 0, rent: 900000 } }, { families: { taxes: 1200000, fees: 1000, rent: 1000000 } });
  assert.deepEqual(late.map((f) => f.id), ['taxes']);
});

test('graduations : zéro présent, bornes couvertes ; évolution sans base = null', () => {
  for (const [a, b] of [[-37e6, -18e6], [0, 37e6], [-2e6, 5e6], [0, 1]]) {
    const t = ticks(a, b);
    assert.ok(t.includes(0) && t[0] <= a && t[t.length - 1] >= b && t.length <= 8, String(t));
  }
  assert.equal(change(5, 0), null);
});
