import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCampaignOverlaps, withoutRefs } from './overlap.js';

const camp = (id, startDate, endDate, refs, promotions = []) => ({ id, name: id, startDate, endDate, items: refs.map((ref) => ({ ref, remisePct: 20 })), promotions });

test('déstockage sans date de fin : exclu de la nouvelle campagne', () => {
  const c = camp('c20', '2027-03-01', '2027-03-15', ['A', 'B']);
  const r = resolveCampaignOverlaps(c, { sageRows: [{ ref: 'A', promoId: 5, intitule: 'DESTOCK', debut: null, fin: null }] });
  assert.deepEqual(r.excluded.map((x) => [x.ref, x.reason]), [['A', 'destockage']]);
  assert.equal(r.transfers.sage.length, 0);
});

test('2e démarque : articles retirés de la 1re (liste + promotion Sage créée)', () => {
  const d1 = camp('d1', '2027-01-10', '2027-02-07', ['A', 'B', 'C'], [{ created: true, promoId: 100, intitule: 'Soldes -30%', refs: ['A', 'B', 'C'] }]);
  const d2 = camp('d2', '2027-01-24', '2027-02-07', ['B', 'C', 'D']);
  const sageRows = ['A', 'B', 'C'].map((ref) => ({ ref, promoId: 100, intitule: 'Soldes -30%', debut: '2027-01-10', fin: '2027-02-07' }));
  const r = resolveCampaignOverlaps(d2, { campaigns: [d1, d2], sageRows });
  assert.equal(r.excluded.length, 0);
  assert.deepEqual(r.transfers.campaigns.map((t) => [t.id, t.refs]), [['d1', ['B', 'C']]]);
  assert.deepEqual(r.transfers.sage.map((p) => [p.promoId, p.refs, p.campaignId]), [[100, ['B', 'C'], 'd1']]);
  const patch = withoutRefs(d1, ['B', 'C']);
  assert.deepEqual(patch.items.map((i) => i.ref), ['A']);
  assert.deepEqual(patch.promotions[0].refs, ['A']);
});

test('1re démarque appliquée après la 2e : articles de la 2e exclus', () => {
  const d1 = camp('d1', '2027-01-10', '2027-02-07', ['A', 'B']);
  const d2 = camp('d2', '2027-01-24', '2027-02-07', ['B']);
  const r = resolveCampaignOverlaps(d1, { campaigns: [d1, d2] });
  assert.deepEqual(r.excluded.map((x) => [x.ref, x.reason]), [['B', 'later']]);
  assert.equal(r.transfers.campaigns.length, 0);
});

test('déstockage prioritaire même si l’article est dans la démarque précédente', () => {
  const d1 = camp('d1', '2027-01-10', '2027-02-07', ['A']);
  const d2 = camp('d2', '2027-01-24', '2027-02-07', ['A']);
  const r = resolveCampaignOverlaps(d2, { campaigns: [d1, d2], sageRows: [{ ref: 'A', promoId: 7, debut: '2026-06-01', fin: null }] });
  assert.deepEqual(r.excluded.map((x) => x.reason), ['destockage']);
  assert.equal(r.transfers.campaigns.length, 0);
});

test('campagnes sans chevauchement de période : rien à faire', () => {
  const d1 = camp('d1', '2027-01-01', '2027-01-09', ['A']);
  const d2 = camp('d2', '2027-01-10', '2027-01-20', ['A']);
  const r = resolveCampaignOverlaps(d2, { campaigns: [d1, d2] });
  assert.deepEqual(r, { excluded: [], transfers: { campaigns: [], sage: [] } });
});

test('promotion Sage hors campagne : antérieure -> retrait, postérieure -> exclusion', () => {
  const c = camp('c', '2027-03-10', '2027-03-20', ['A', 'B']);
  const r = resolveCampaignOverlaps(c, { sageRows: [
    { ref: 'A', promoId: 1, intitule: 'Ancienne', debut: '2027-03-01', fin: '2027-03-31' },
    { ref: 'B', promoId: 2, intitule: 'Future', debut: '2027-03-15', fin: '2027-03-31' },
  ] });
  assert.deepEqual(r.transfers.sage.map((p) => [p.promoId, p.refs]), [[1, ['A']]]);
  assert.deepEqual(r.excluded.map((x) => [x.ref, x.reason]), [['B', 'later']]);
});
