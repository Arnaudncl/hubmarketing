import test from 'node:test';
import assert from 'node:assert/strict';
import { weekdayHourGrid, stockSignals, comparablePeriods, summarizeSeller, summarizeWebOrders, summarizeDiscounts } from './sales-insights.js';

test('remises hors promotion : promo et tarif client exclus, seul le dépassement compte', () => {
  const line = (over) => ({ isPrevious: 0, piece: 'FA1', day: '2026-12-10', ref: 'A', designation: 'Lit', client: 'C1', rate: 20, rateType: 1, amountHt: 800, grossHt: 1000, ...over });
  const result = summarizeDiscounts([
    line(),
    line({ piece: 'FA2', ref: 'PROMO' }),
    line({ piece: 'FA3', ref: 'PROMO', rate: 30, amountHt: 700 }),
    line({ piece: 'FA4', client: 'PRO', rate: 10, amountHt: 900 }),
    line({ piece: 'FA5', ref: 'PROMO', day: '2027-02-01', rate: 50, amountHt: 500 }),
    line({ piece: 'FA6', rate: 100, amountHt: 0 }),
    line({ piece: 'FA7', isPrevious: 1, day: '2025-12-10' }),
    line({ piece: 'FA8', rate: 0, amountHt: 1000 }),
  ], {
    promos: [{ ref: 'promo', debut: '2025-01-01', fin: '2026-12-31', rate: 20, rateType: 1 }],
    tariffs: [{ ref: 'A', category: 2, client: '', rate: 10 }],
    clients: [{ code: 'C1', name: 'Client Un', category: 1 }, { code: 'PRO', name: 'Pro', category: 2 }],
  });
  // FA1 200 ; FA3 100 (10 points de dépassement) ; FA5 500 (promo finie) ; FA6 1000 (offert).
  assert.equal(result.historyFrom, '2026-12-31');
  assert.equal(result.amountHt, 1800);
  assert.equal(result.previousHt, 200);
  assert.deepEqual({ docs: result.docs, previousDocs: result.previousDocs }, { docs: 4, previousDocs: 1 });
  assert.deepEqual(result.rates.map((r) => [r.rate, r.amountHt]), [[100, 1000], [50, 500], [20, 200], [30, 100]]);
  assert.deepEqual(result.sales[0], { piece: 'FA6', day: '2026-12-10', client: 'Client Un', ref: 'A', designation: 'Lit', rate: 100, allowedRate: 0, amountHt: 1000 });
  assert.equal(result.sales.find((s) => s.piece === 'FA3').allowedRate, 20);
});

test('remises hors promotion : promotion sans dates ou à prix fixe, remise en montant', () => {
  const base = { isPrevious: 0, day: '2026-12-10', designation: '', client: 'C1' };
  const result = summarizeDiscounts([
    { ...base, piece: 'FA1', ref: 'FIXE', rate: 40, rateType: 1, amountHt: 600, grossHt: 1000 },
    { ...base, piece: 'FA2', ref: 'PERMANENT', rate: 30, rateType: 1, amountHt: 700, grossHt: 1000 },
    { ...base, piece: 'FA3', ref: 'B', rate: 150, rateType: 0, amountHt: 850, grossHt: 1000 },
  ], { promos: [{ ref: 'FIXE', debut: null, fin: null, rate: 0, rateType: 0 }, { ref: 'PERMANENT', debut: null, fin: null, rate: 30, rateType: 1 }], tariffs: [], clients: [] });
  assert.equal(result.amountHt, 150);
  assert.equal(result.sales[0].rate, 15);
  assert.equal(result.sales[0].client, 'C1');
});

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
