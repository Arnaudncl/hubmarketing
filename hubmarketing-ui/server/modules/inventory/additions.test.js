import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeAdditionLines, additionLineFromArticle, computeAdditionReview, planAdditions, statusAfterAdditions, additionSellerView, additionSummary, lineKey,
} from './additions.js';

const at = '2026-10-20T09:00:00.000Z';
const line = (ref, qty, extra = {}, opts = {}) => ({
  ...additionLineFromArticle({ ref, name: ref }, { qty, price: { puHt: 1000, source: 'Prix d’achat article' }, stockAtEntry: 2, by: 'v', at, ...opts }),
  ...extra,
});
const ctx = (ref, act, more = {}) => ({
  stockNow: new Map([[ref, { qty: 2 }]]), stockAll: new Map([[ref, 5]]), prices: new Map([[ref, { puHt: 1000, source: 'x' }]]),
  activity: act ? new Map([[ref, act]]) : new Map(), ...more,
});

test('saisie : quantité entière positive, doublons fusionnés par article et coloris', () => {
  assert.ok(sanitizeAdditionLines([]).error);
  assert.ok(sanitizeAdditionLines([{ code: 'A', qty: 0 }]).error);
  assert.ok(sanitizeAdditionLines([{ code: 'A', qty: 1.5 }]).error);
  assert.ok(sanitizeAdditionLines([{ code: '', qty: 1 }]).error);
  const { lines } = sanitizeAdditionLines([{ code: 'a1', qty: 2 }, { code: 'A1', qty: 3 }, { code: 'A1', qty: 1, gammeNo: 110 }]);
  assert.deepEqual(lines.map((l) => [l.code, l.gammeNo, l.qty]), [['A1', null, 5], ['A1', 110, 1]]);
});

test('ligne : clé par coloris, PU HT absent conservé à 0', () => {
  const l = additionLineFromArticle({ ref: 'm1', name: 'Fauteuil' }, { qty: 2, gamme: { no: 110, label: 'BLANC', stock: 1 }, price: {}, by: 'v', at });
  assert.equal(l.key, 'M1|110');
  assert.equal(l.key, lineKey('M1', 110));
  assert.equal(l.gammeLabel, 'BLANC');
  assert.equal(l.puHt, 0);
  assert.equal(l.puSource, '');
});

test('contrôle achats/ventes : stock tous dépôts après ajout au-delà des achats − ventes', () => {
  const add = { lines: [line('A', 4)] };
  // 5 en stock + 4 = 9 > 20 achetés − 14 vendus = 6
  const r = computeAdditionReview(add, ctx('A', { purchasesAll: 20, salesAll: 14, lastPurchase: '2026-08-01' })).rows[0];
  assert.equal(r.afterAll, 9);
  assert.equal(r.expected, 6);
  assert.ok(r.alerts.some((a) => a.code === 'over_purchases'));
  assert.equal(r.mode, 'sage');
  assert.equal(r.needsDecision, true);
  assert.equal(r.target, 6);
  // Cohérent : 5 + 4 = 9 <= 30 − 14
  const ok = computeAdditionReview(add, ctx('A', { purchasesAll: 30, salesAll: 14, lastPurchase: '2026-08-01' })).rows[0];
  assert.equal(ok.needsDecision, false);
  assert.ok(!ok.alerts.some((a) => a.level === 'warn'));
});

test('contrôles : aucun achat, réception récente, quantité importante', () => {
  const none = computeAdditionReview({ lines: [line('A', 1)] }, ctx('A', { purchasesAll: 0, salesAll: 3 })).rows[0];
  assert.ok(none.alerts.some((a) => a.code === 'no_purchase'));
  const recent = computeAdditionReview({ lines: [line('A', 1)] }, ctx('A', { purchasesAll: 50, salesAll: 0, lastPurchase: '2026-10-18' })).rows[0];
  assert.ok(recent.alerts.some((a) => a.code === 'recent_purchase'));
  const big = computeAdditionReview({ lines: [line('A', 12)] }, ctx('A', { purchasesAll: 500, salesAll: 0, lastPurchase: '2026-01-01' })).rows[0];
  assert.ok(big.alerts.some((a) => a.code === 'big_qty'));
  const noReporting = computeAdditionReview({ lines: [line('A', 1)] }, { ...ctx('A', null), reportingEnabled: false }).rows[0];
  assert.ok(noReporting.alerts.some((a) => a.code === 'no_reporting'));
  assert.equal(noReporting.needsDecision, false);
});

test('sans PU HT : ligne bloquée, seulement « ignorer » ; PU HT renseigné depuis : ligne envoyable', () => {
  const add = { lines: [line('A', 1, { puHt: 0, puSource: '' })] };
  const act = { purchasesAll: 50, salesAll: 0, lastPurchase: '2026-01-01' };
  const blocked = computeAdditionReview(add, ctx('A', act, { prices: new Map([['A', { puHt: 0, source: '' }]]) }));
  assert.equal(blocked.rows[0].mode, 'blocked');
  assert.equal(blocked.totals.noPu, 1);
  assert.ok(planAdditions(blocked, { A: 'apply' }).error);
  assert.equal(planAdditions(blocked, { A: 'skip' }).skip.length, 1);
  assert.equal(planAdditions(blocked, { A: 'manual' }).manual.length, 1); // ajouté à la main malgré l'alerte
  const fixed = computeAdditionReview(add, ctx('A', act));
  assert.equal(fixed.rows[0].mode, 'sage');
  assert.equal(planAdditions(fixed).apply.length, 1);
});

test('article à gamme : entrée Sage sur le coloris, comme un article simple', () => {
  const g = additionLineFromArticle({ ref: 'M1', name: 'Chaise' }, { qty: 1, gamme: { no: 110, label: 'BLANC' }, price: { puHt: 500 }, by: 'v', at });
  const review = computeAdditionReview({ lines: [g] }, ctx('M1', { purchasesAll: 50, salesAll: 0 }, { gammeStock: new Map([['M1|110', 3]]) }));
  const r = review.rows[0];
  assert.equal(r.mode, 'sage');
  assert.equal(r.gammeStockNow, 3);
  assert.ok(r.alerts.some((a) => a.code === 'gamme' && a.level === 'info'));
  assert.deepEqual(planAdditions(review).apply.map((x) => x.key), ['M1|110']);
  assert.equal(planAdditions(review, { 'M1|110': 'manual' }).manual.length, 1);
});

test('résultat Sage incertain : plus jamais renvoyé automatiquement', () => {
  const l = line('A', 1, { done: { how: 'sage', ok: false, uncertain: true, error: 'délai', requestId: 'r1' } });
  const review = computeAdditionReview({ lines: [l] }, ctx('A', { purchasesAll: 50, salesAll: 0 }));
  assert.equal(review.rows[0].mode, 'blocked');
  assert.ok(review.rows[0].alerts.some((a) => a.code === 'uncertain'));
  assert.ok(planAdditions(review, { A: 'apply' }).error);
  assert.equal(planAdditions(review, { A: 'manual' }).manual.length, 1);
});

test('plan : alerte non tranchée refusée ; statut après traitement', () => {
  const add = { lines: [line('A', 4), line('B', 1)] };
  const review = computeAdditionReview(add, {
    stockNow: new Map(), stockAll: new Map(), prices: new Map([['A', { puHt: 1 }], ['B', { puHt: 1 }]]),
    activity: new Map([['A', { purchasesAll: 1, salesAll: 0 }], ['B', { purchasesAll: 100, salesAll: 0 }]]),
  });
  const refused = planAdditions(review);
  assert.deepEqual(refused.undecided, ['A']);
  assert.equal(planAdditions(review, { A: 'skip' }).apply.length, 1);
  const manualA = planAdditions(review, { A: 'manual' });
  assert.deepEqual([manualA.manual.map((r) => r.key), manualA.apply.map((r) => r.key)], [['A'], ['B']]);
  const lines = add.lines.map((l) => ({ ...l }));
  assert.equal(statusAfterAdditions(lines), 'submitted');
  lines[0].done = { how: 'sage', ok: false, error: 'x' };
  assert.equal(statusAfterAdditions(lines), 'submitted'); // refus Sage : à relancer
  lines[1].done = { how: 'sage', ok: true };
  assert.equal(statusAfterAdditions(lines), 'partial');
  lines[0].done = { how: 'skip', ok: true };
  assert.equal(statusAfterAdditions(lines), 'validated');
});

test('une ligne déjà passée n\'est plus proposée ; le PU HT n\'est pas montré au vendeur', () => {
  const add = { id: 'x', number: 'AJ-2026-0001', depot: 'MAGENTA', status: 'partial', createdAt: at, createdBy: 'v', lines: [line('A', 1, { done: { how: 'sage', ok: true, at, stockBefore: 2, sentQty: 3 } }), line('B', 2, { puHt: 0 })] };
  const review = computeAdditionReview(add, {});
  assert.equal(review.rows[0].mode, 'done');
  assert.equal(review.totals.open, 1);
  const seller = additionSellerView(add);
  assert.equal(seller.lines[0].puHt, undefined);
  assert.equal(seller.lines[1].noPu, true);
  const s = additionSummary(add);
  assert.equal(s.qty, 3);
  assert.equal(s.noPu, 1);
  assert.equal(s.done, 1);
  assert.deepEqual(s.sagePieces, []);
});

test('le n° de pièce d\'entrée Sage remonte dans le résumé et la vue vendeur', () => {
  const add = { id: 'y', number: 'AJ-2026-0002', depot: 'MAGENTA', status: 'validated', createdAt: at, createdBy: 'v', lines: [
    line('A', 1, { done: { how: 'sage', ok: true, at, piece: 'ME00012' } }),
    line('B', 2, { done: { how: 'sage', ok: true, at, piece: 'ME00012' } }),
    line('C', 1, { done: { how: 'sage', ok: false, at, piece: 'ME00013', error: 'x' } }),
    line('D', 1, { done: { how: 'manual', ok: true, at } }),
  ] };
  assert.deepEqual(additionSummary(add).sagePieces, ['ME00012']);
  const seller = additionSellerView(add);
  assert.equal(seller.lines[0].done.piece, 'ME00012');
  assert.equal(seller.lines[2].done.piece, '');
});
