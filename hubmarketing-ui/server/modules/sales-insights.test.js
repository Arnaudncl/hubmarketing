import test from 'node:test';
import assert from 'node:assert/strict';
import { weekdayHourGrid, stockSignals, comparablePeriods, summarizeSeller, summarizeWebOrders } from './sales-insights.js';

test('jour 0 = lundi, cumul par case, lignes sans heure ignorées', () => {
  const grid = weekdayHourGrid([
    { day: '2026-12-28', hour: 10, tickets: 2, amountHt: 100 },
    { day: '2026-12-21', hour: 10, tickets: 1, amountHt: 50 },
    { day: '2026-12-28', hour: null, tickets: 1, amountHt: 999 },
  ]);
  assert.deepEqual(grid, [{ weekday: 0, hour: 10, tickets: 3, amountHt: 150 }]);
});

test('rotation par famille et ruptures réellement vendues', () => {
  const base = { familyCode: 'SAL', tracked: 1, asleep: 0 };
  const result = stockSignals([
    { ...base, ref: 'A', cogs: 300, stockValue: 100, stockQty: 4, amount90: 900 },
    { ...base, ref: 'B', cogs: 100, stockValue: 0, stockQty: 0, amount90: 600 },
    { ...base, ref: 'C', stockQty: 0, amount90: 600, asleep: 1 },
    { ...base, ref: 'D', stockQty: 0, amount90: 600, tracked: 0 },
  ]);
  assert.equal(result.families[0].rotation, 4);
  assert.equal(result.ruptureCount, 1);
  assert.equal(result.monthlyAmountAtRisk, 200);
});

test('N-1 à dates égales : arrêté à aujourd’hui, 29 février ramené au 28', () => {
  assert.deepEqual(comparablePeriods('2026-07-01', '2027-06-30', '2026-12-28'),
    { from: '2026-07-01', to: '2026-12-28', previousFrom: '2025-07-01', previousTo: '2025-12-28' });
  assert.equal(comparablePeriods('2028-02-01', '2028-02-29', '2028-12-01').previousTo, '2027-02-28');
});

test('fiche vendeur : N-1 rangé sous le mois N, marge sur les seules lignes avec coût', () => {
  const result = summarizeSeller([
    { isPrevious: 0, month: '2026-12', ref: 'A', familyCode: 'SAL', qty: 2, amountHt: 200, costHt: 100 },
    { isPrevious: 0, month: '2026-12', ref: null, qty: 1, amountHt: 50, costHt: 0 },
    { isPrevious: 1, month: '2025-12', ref: 'A', familyCode: 'SAL', qty: 1, amountHt: 80, costHt: 40 },
  ], [{ isPrevious: 0, docs: 3 }, { isPrevious: 1, docs: 1 }], new Map([['SAL', 'Salon']]));
  assert.deepEqual(result.months, [{ month: '2026-12', amountHt: 250, previousHt: 80 }]);
  assert.equal(result.totals.marginPct, 50);
  assert.equal(result.totals.costCoveragePct, 80);
  assert.equal(result.totals.docs, 3);
  assert.equal(result.families[0].label, 'Salon');
  assert.equal(result.articles.length, 1);
});

test('ventes web : commandes validées de la boutique et de la période seulement', () => {
  const order = (over) => ({
    valid: '1', id_shop: '1', date_add: '2026-12-10 09:00:00', total_paid_tax_excl: '300', payment: 'Carte',
    associations: { order_rows: [{ product_reference: 'a1', product_name: 'Lampe', product_quantity: '2', unit_price_tax_excl: '100' }] },
    ...over,
  });
  const result = summarizeWebOrders(
    [order(), order({ valid: '0' }), order({ id_shop: '2' }), order({ date_add: '2026-11-30 23:59:59' })],
    { from: '2026-12-01', to: '2026-12-28', shopId: '1' },
  );
  assert.deepEqual({ orders: result.orders, amountHt: result.amountHt, qty: result.qty }, { orders: 1, amountHt: 300, qty: 2 });
  assert.deepEqual(result.articles, [{ ref: 'a1', designation: 'Lampe', qty: 2, amountHt: 200 }]);
  assert.deepEqual(result.payments, [{ label: 'Carte', orders: 1, amountHt: 300 }]);
  assert.deepEqual({ invalid: result.invalidOrders, invalidHt: result.invalidHt }, { invalid: 1, invalidHt: 300 });
  // Le 10/12/2026 est un jeudi ; 9 h tombe le matin.
  assert.equal(result.weekdays[3].orders, 1);
  assert.equal(result.slots[1].orders, 1);
  assert.equal(result.baskets[0].amountHt, 300);
});
