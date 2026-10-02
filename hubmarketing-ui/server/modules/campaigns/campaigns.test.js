import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildProducts, lineMetrics, campaignTotals, rotationStatus, suggestProducts, pickTaxRate,
} from '../../../public/campagnes/campaign-math.js';
import { createCampaignStore, sanitizeCampaignInput } from './store.js';
import { campaignToEvent, eventToCampaignFields, decideSync } from './outlook-sync.js';
import { buildPromotionIntitule, buildPromotionPlan, mergePromotionResults } from './promotions.js';

test('promotions : une promotion Sage par taux, intitulé ≤ 35 caractères', () => {
  const campaign = {
    name: 'Soldes d’hiver textile maison et décoration', startDate: '2027-01-07', endDate: '2027-02-03',
    items: [{ ref: 'A', remisePct: 20 }, { ref: 'B', remisePct: 30 }, { ref: 'C', remisePct: 20 }, { ref: 'D', remisePct: 0 }],
  };
  const { toCreate } = buildPromotionPlan(campaign);
  assert.deepEqual(toCreate.map((p) => [p.remisePct, p.refs]), [[20, ['A', 'C']], [30, ['B']]]);
  assert.ok(toCreate.every((p) => p.intitule.length <= 35 && p.dateDebut === '2027-01-07' && p.dateFin === '2027-02-03'));
  assert.equal(buildPromotionIntitule('Noël', 12.5), 'Noël -12,5%');
});

test('promotions : relance des seuls groupes en échec', () => {
  const campaign = { name: 'X', startDate: '2027-01-01', endDate: '2027-01-02', items: [{ ref: 'A', remisePct: 20 }, { ref: 'B', remisePct: 30 }] };
  const first = buildPromotionPlan(campaign).toCreate;
  const promotions = mergePromotionResults([], first, [
    { index: 0, created: true, promoId: 41, syncOk: true, refs: ['A'] },
    { index: 1, created: false, blockedRefs: ['B'], message: 'Conflit' },
  ], '2026-10-02T00:00:00Z');
  assert.equal(promotions[0].promoId, 41);
  assert.equal(promotions[1].created, false);
  const retry = buildPromotionPlan({ ...campaign, promotions });
  assert.deepEqual(retry.toCreate.map((p) => p.remisePct), [30]);
  assert.deepEqual(retry.alreadyCreated.map((p) => p.remisePct), [20]);
});

const taxMap = { C11: 11, C22: 22 };
const article = (over = {}) => ({ AR_Ref: 'a1', AR_Design: 'Plaid', AR_PrixVen: 11100, AR_PrixTTC: 1, AR_PrixAch: 5000, ACP_ComptaCPT_Taxe1: 'C11', ...over });

test('prix TTC Sage, TGC et stock global des trois dépôts', () => {
  const [p] = buildProducts({
    articles: [article()],
    stockRows: [
      { AR_Ref: 'A1', LIB_DEPOT: 'NORMANDIE', AS_QteSto: 4, AS_MontSto: 16000 },
      { AR_Ref: 'A1', LIB_DEPOT: 'MAGENTA', AS_QteSto: 2, AS_MontSto: 8000 },
      { AR_Ref: 'A1', LIB_DEPOT: 'Expo  MA', AS_QteSto: 1, AS_MontSto: 4000 },
      { AR_Ref: 'A1', LIB_DEPOT: 'EXPO QL', AS_QteSto: 5, AS_MontSto: 0 },
      { AR_Ref: 'A1', LIB_DEPOT: 'ANCIEN MODELE NORM', AS_QteSto: 3, AS_MontSto: 0 },
      { AR_Ref: 'A1', LIB_DEPOT: 'DEGRIFFES', AS_QteSto: 9, AS_MontSto: 0 },
    ],
    taxMap,
  });
  assert.equal(p.ref, 'A1');
  assert.equal(p.priceTtc, 11100);
  assert.equal(Math.round(p.priceHt), 10000);
  assert.equal(p.taxRate, 11);
  assert.deepEqual(p.stockByDepot, { normandie: 4, magenta: 2, expo: 1 });
  assert.equal(p.stock, 7); // le dépôt "Retours" n'est pas compté
  assert.equal(p.costHt, 4000); // CMUP = 28000 / 7, prioritaire sur AR_PrixAch
  assert.equal(p.costSource, 'cmup');
});

test('article saisi HT et coût de repli sur le prix d’achat', () => {
  const [p] = buildProducts({ articles: [article({ AR_PrixTTC: 0, AR_PrixVen: 10000, ACP_ComptaCPT_Taxe1: 'C22' })], taxMap });
  assert.equal(p.priceTtc, 12200);
  assert.equal(p.costHt, 5000);
  assert.equal(p.costSource, 'prix-achat');
  assert.equal(p.stock, 0);
});

test('taux de taxe inconnu signalé', () => {
  assert.equal(pickTaxRate({ ACP_ComptaCPT_Taxe1: 'ZZ' }, taxMap), 0);
  assert.equal(pickTaxRate({ ACP_ComptaCPT_Taxe1: 'TGC 22%' }, taxMap), 22);
});

test('rotation : ventes 3 mois ÷ stock', () => {
  assert.equal(rotationStatus(2, 10), 'surstock');
  assert.equal(rotationStatus(10, 10), 'ok');
  assert.equal(rotationStatus(13, 10), 'rupture');
  assert.equal(rotationStatus(3, 0), 'rupture');
  assert.equal(rotationStatus(0, 0), 'none');
});

test('remise : prix TTC exact au franc, marge remisée et alerte sous 30 %', () => {
  const product = { stock: 10, priceTtc: 11100, taxRate: 11, costHt: 5000 };
  const base = lineMetrics(product, 3, 0);
  assert.equal(Math.round(base.marginPct), 50);
  const l = lineMetrics(product, 3, 30);
  assert.equal(l.discountedTtc, 7770);
  assert.equal(Math.round(l.discountedHt), 7000);
  assert.equal(Math.round(l.discountedMarginPct), 29);
  assert.equal(l.marginAlert, true);
  assert.equal(l.coverageDays, 300);
  assert.equal(lineMetrics(product, 3, 10).marginAlert, false);
  assert.equal(lineMetrics(product, 3, 33).discountedTtc, 7437); // arrondi au franc, sans prix psychologique
});

test('totaux pondérés et coûts manquants', () => {
  const lines = [
    lineMetrics({ stock: 10, priceTtc: 11100, taxRate: 11, costHt: 5000 }, 0, 0),
    lineMetrics({ stock: 5, priceTtc: 2220, taxRate: 11, costHt: 0 }, 0, 0),
  ];
  const t = campaignTotals(lines);
  assert.equal(t.potentialTtc, 122100);
  assert.equal(t.missingCost, 1);
  assert.equal(Math.round(t.avgDiscountedMarginPct), 50);
});

test('propositions : surstock trié par valeur immobilisée', () => {
  const products = [
    { ref: 'A', stock: 10, costHt: 100, dormant: false },
    { ref: 'B', stock: 10, costHt: 900, dormant: false },
    { ref: 'C', stock: 10, costHt: 900, dormant: false },
    { ref: 'D', stock: 10, costHt: 900, dormant: true },
  ];
  const out = suggestProducts(products, { C: { qty: 20 } }, { exclude: new Set(['A']) });
  assert.deepEqual(out.map((s) => s.product.ref), ['B']);
});

test('validation des campagnes', () => {
  assert.ok(sanitizeCampaignInput({ name: '', startDate: '2027-01-07', endDate: '2027-02-03' }).error);
  assert.ok(sanitizeCampaignInput({ name: 'X', startDate: '2027-02-31', endDate: '2027-03-01' }).error);
  assert.ok(sanitizeCampaignInput({ name: 'X', startDate: '2027-02-10', endDate: '2027-02-01' }).error);
  const { campaign } = sanitizeCampaignInput({
    name: 'Soldes', startDate: '2027-01-07', endDate: '2027-02-03',
    items: [{ ref: 'a1', remisePct: 150 }, { ref: 'A1', remisePct: 10 }, { ref: '' }],
  });
  assert.equal(campaign.status, 'draft');
  assert.deepEqual(campaign.items.map((i) => [i.ref, i.remisePct]), [['A1', 90]]);
});

test('stockage partagé avec détection des modifications concurrentes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaigns-'));
  try {
    const store = createCampaignStore({ dataDir: dir });
    const c = store.create({ name: 'Noël', startDate: '2026-12-01', endDate: '2026-12-24', status: 'draft', notes: '', items: [] }, 'Arnaud');
    const first = store.update(c.id, { notes: 'v2' }, 'Gérant 1', c.updatedAt);
    assert.equal(first.campaign.updatedBy, 'Gérant 1');
    const stale = store.update(c.id, { notes: 'v3' }, 'Gérant 2', c.updatedAt);
    assert.equal(stale.conflict, true);
    assert.equal(store.list().length, 1);
    assert.equal(store.remove(c.id), true);
    assert.equal(store.list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Outlook : événement journée entière, fin incluse', () => {
  const ev = campaignToEvent({ id: 'x', name: 'Soldes', startDate: '2027-01-07', endDate: '2027-02-03', status: 'draft', items: [{}] }, 'Central Pacific Standard Time');
  assert.equal(ev.isAllDay, true);
  assert.equal(ev.end.dateTime, '2027-02-04T00:00:00');
  assert.deepEqual(eventToCampaignFields({ subject: 'Soldes', isAllDay: true, start: ev.start, end: ev.end }),
    { name: 'Soldes', startDate: '2027-01-07', endDate: '2027-02-03' });
  assert.deepEqual(eventToCampaignFields({ subject: 'Réunion', isAllDay: false, start: { dateTime: '2027-03-02T09:00:00' }, end: { dateTime: '2027-03-02T10:00:00' } }),
    { name: 'Réunion', startDate: '2027-03-02', endDate: '2027-03-02' });
});

test('Outlook : décision de synchronisation', () => {
  const synced = { eventId: 'e', changeKey: 'k1', lastSyncedAt: '2026-10-02T10:00:00.000Z' };
  const c = (updatedAt, outlook = synced) => ({ updatedAt, outlook });
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z', null), null), 'push-create');
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z'), null), 'mark-missing');
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z'), { changeKey: 'k1' }), 'none');
  assert.equal(decideSync(c('2026-10-02T11:00:00.000Z'), { changeKey: 'k1' }), 'push-update');
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z'), { changeKey: 'k2' }), 'pull');
  assert.equal(decideSync(c('2026-10-02T11:00:00.000Z'), { changeKey: 'k2', lastModifiedDateTime: '2026-10-02T12:00:00Z' }), 'pull');
  assert.equal(decideSync(c('2026-10-02T13:00:00.000Z'), { changeKey: 'k2', lastModifiedDateTime: '2026-10-02T12:00:00Z' }), 'push-update');
});
