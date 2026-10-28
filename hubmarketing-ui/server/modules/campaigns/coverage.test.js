import test from 'node:test';
import assert from 'node:assert/strict';
import { stockAgeEntry, sanitizeCoverage } from './coverage.js';
import { stockStatus, slowStatus, coverageMonths, suggestCoverage, surstockLevel, lineMetrics } from '../../../public/campagnes/campaign-math.js';

const today = new Date('2026-10-28T12:00:00');

test('historique : bons de réception prioritaires, rythme moyen entre réceptions', () => {
  const e = stockAgeEntry({ sales12: 24.4, lastSale: '2026-10-01', nBl: 3, firstBl: '2025-04-01', lastBl: '2026-04-01', nInv: 5, firstInv: '2024-11-01', lastInv: '2026-05-01' });
  assert.equal(e.sales12, 24);
  assert.equal(e.lastReceipt, '2026-04-01');
  assert.equal(e.receipts, 3);
  assert.equal(e.cycleMonths, 6); // 365 jours / 2 intervalles ≈ 6 mois
  const inv = stockAgeEntry({ sales12: 0, nBl: 0, nInv: 1, firstInv: '2026-01-10', lastInv: '2026-01-10' });
  assert.equal(inv.lastReceipt, '2026-01-10');
  assert.equal(inv.cycleMonths, null);
});

test('réglages : bornes 1–36 mois, défaut 12', () => {
  assert.deepEqual(sanitizeCoverage({ defaultMonths: 99, byCategory: { MOBILIER: 18, DECO: 0, ' LINGE ': '6' } }), { defaultMonths: 12, byCategory: { MOBILIER: 18, LINGE: 6 } });
});

test('surstock : couverture au-delà de la durée visée, arrivages récents épargnés', () => {
  const base = { stock: 30, sales12: 12, lastReceipt: '2026-01-15', targetMonths: 12 }; // 30 mois de stock
  assert.equal(coverageMonths(base), 30);
  assert.equal(stockStatus(base, 2, today), 'surstock');
  assert.equal(stockStatus({ ...base, targetMonths: 36 }, 2, today), 'ok');
  assert.equal(stockStatus({ ...base, lastReceipt: '2026-09-01' }, 2, today), 'recent');
  assert.equal(stockStatus({ ...base, stock: 4 }, 6, today), 'rupture'); // ventes 3 mois > 1,2 × stock
  assert.equal(stockStatus({ ...base, sales12: 0 }, 0, today), 'surstock'); // aucune vente sur 12 mois
  assert.equal(stockStatus({ stock: 20 }, 2, today), 'surstock'); // sans historique : ancienne règle (2 / 20 < 0,5)
});

test('périodes de surstock : couverture au-delà de la durée visée', () => {
  const p = (stock, sales12, targetMonths = 12) => ({ stock, sales12, targetMonths, lastReceipt: '2025-06-01' });
  assert.equal(surstockLevel(p(10, 12)), null); // 10 mois : sous la durée visée
  assert.equal(surstockLevel(p(9, 12, 6)), 1); // catégorie à 6 mois, 9 mois de stock : moins d'1 an
  assert.equal(surstockLevel(p(18, 12)), 2); // 1 à 2 ans
  assert.equal(surstockLevel(p(30, 12)), 3); // 2 à 3 ans
  assert.equal(surstockLevel(p(48, 12)), 4); // 3 à 5 ans
  assert.equal(surstockLevel(p(72, 12)), 5); // plus de 5 ans
  assert.equal(surstockLevel(p(5, 0)), 5); // aucune vente sur 12 mois
  assert.equal(surstockLevel(p(30, 12, 36)), null); // catégorie à 36 mois : pas en surstock
  assert.equal(surstockLevel({ stock: 30 }), null); // sans historique
  const m = lineMetrics(p(30, 12), 1);
  assert.equal(m.status, 'surstock');
  assert.equal(m.surstockLevel, 3);
  assert.equal(m.targetMonths, 12);
});

test('non / peu vendus : ventes 3 mois, stock présent depuis 3 mois au moins', () => {
  assert.equal(slowStatus({ stock: 10, sales12: 40, lastReceipt: '2026-01-01' }, 0, today), 'unsold');
  assert.equal(slowStatus({ stock: 1696, sales12: 300, lastReceipt: '2025-12-01' }, 79, today), 'slow'); // 4,7 % vendus en 3 mois
  assert.equal(slowStatus({ stock: 50, sales12: 3, lastReceipt: '2025-12-01' }, 8, today), ''); // 16 % vendus
  assert.equal(slowStatus({ stock: 10, sales12: 0, lastReceipt: '2026-09-01' }, 0, today), ''); // nouveauté
  assert.equal(slowStatus({ stock: 10, sales12: 0, lastReceipt: '' }, 0, today), 'unsold'); // réception plus ancienne que 24 mois
});

test('suggestion par catégorie : rythme médian des réceptions, borné 3–24 mois', () => {
  const p = (category, cycleMonths, stock = 5, sales12 = 6) => ({ category, cycleMonths, stock, sales12 });
  const rows = suggestCoverage([
    p('TECK', 14), p('TECK', 18), p('TECK', 20), p('TECK', null),
    p('DECO', 2), p('DECO', 2.5), p('DECO', 3.4),
    p('LINGE', 6), p('LINGE', 7),
  ], (x) => x.category);
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(by.TECK.suggested, 18);
  assert.equal(by.TECK.refs, 4);
  assert.equal(by.DECO.suggested, 3); // 2,5 arrondi puis borné à 3 mois
  assert.equal(by.LINGE.suggested, null); // moins de 3 articles avec un rythme connu
  assert.equal(by.TECK.medianCoverage, 10);
});
