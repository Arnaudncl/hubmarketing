import test from 'node:test';
import assert from 'node:assert/strict';
import { weekdayHourGrid, stockSignals } from './sales-insights.js';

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
