import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeScope, scopeWhereSql, buildScopeArticlesSql, lineFromArticle, applyCount, computeReview, planPush, statusAfterPush, sellerView,
  parsePack, packFieldSql,
} from './logic.js';

const at = '2026-10-20T09:00:00.000Z';
const counted = (ref, theo, qty, extra = {}) => ({ ...lineFromArticle({ ref, name: ref }), counted: qty, theoAtCount: theo, countedAt: at, countedBy: 'v', ...extra });

test('périmètre : type obligatoire, valeurs dédoublonnées, références en majuscules', () => {
  assert.ok(sanitizeScope({ type: 'x', values: ['A'] }).error);
  assert.ok(sanitizeScope({ type: 'family', values: [] }).error);
  assert.deepEqual(sanitizeScope({ type: 'refs', values: 'ab1, AB1;cd2 ' }).scope.values, ['AB1', 'CD2']);
  assert.deepEqual(sanitizeScope({ type: 'free' }).scope.values, []);
});

test('SQL du périmètre : valeurs passées en paramètres, stock nul exclu par défaut', () => {
  const params = { depotNo: 2 };
  const where = scopeWhereSql({ type: 'supplier', values: ["40X'; DROP", 'B'] }, params);
  assert.equal(where, 'af.CT_Num IN (@ct0,@ct1)');
  assert.equal(params.ct0, "40X'; DROP");
  const sql = buildScopeArticlesSql({ whereSql: where });
  assert.match(sql, /ISNULL\(s\.AS_QteSto, 0\) <> 0/);
  assert.doesNotMatch(buildScopeArticlesSql({ whereSql: where, includeZero: true }), /AS_QteSto, 0\) <> 0/);
  assert.doesNotMatch(sql, /DROP/);
});

test('comptage : le stock théorique est figé au premier comptage, scan cumulatif, saisie directe', () => {
  let line = lineFromArticle({ ref: 'a1', name: 'Canapé' });
  line = applyCount(line, { delta: 1 }, { stockNow: 5, by: 'v' }).line;
  assert.deepEqual([line.counted, line.theoAtCount], [1, 5]);
  line = applyCount(line, { delta: 1 }, { stockNow: 3, by: 'v' }).line; // une vente entre-temps : théorique inchangé
  assert.deepEqual([line.counted, line.theoAtCount], [2, 5]);
  line = applyCount(line, { set: 7 }, { stockNow: 3, by: 'v' }).line;
  assert.equal(line.counted, 7);
  assert.ok(applyCount(line, { set: -1 }, { stockNow: 3, by: 'v' }).error);
  assert.ok(applyCount(line, { delta: -9 }, { stockNow: 3, by: 'v' }).error);
});

test('contrôle : écart appliqué au stock actuel (les ventes depuis le comptage sont conservées)', () => {
  // Compté 4 pour 5 en théorie (écart -1) ; 2 ventes depuis : stock Sage actuel 3 -> envoyer 2, pas 4.
  const inv = { lines: [counted('A1', 5, 4)] };
  const { rows } = computeReview(inv, { stockNow: new Map([['A1', { qty: 3, value: 30000 }]]) });
  assert.deepEqual([rows[0].gap, rows[0].movedSinceCount, rows[0].target], [-1, -2, 2]);
  assert.ok(rows[0].alerts.some((a) => a.code === 'moved'));
  assert.ok(rows[0].needsDecision);
});

test('contrôle : alertes écart important, achat récent, stock négatif, article à gamme, hors périmètre', () => {
  const inv = {
    lines: [
      counted('BIG', 10, 2),
      counted('BUY', 1, 3),
      counted('NEG', 2, 0),
      counted('GAM', 1, 2, { gamme: true }),
      counted('EXT', 0, 1, { extra: true }),
      counted('OK', 4, 4),
      lineFromArticle({ ref: 'NC' }),
    ],
  };
  const stockNow = new Map([['BIG', { qty: 10, value: 100000 }], ['BUY', { qty: 1, value: 0 }], ['NEG', { qty: 1, value: 0 }], ['GAM', { qty: 1 }], ['OK', { qty: 4 }]]);
  const activity = new Map([['BUY', { lastPurchase: '2026-10-18' }]]);
  const { rows, totals } = computeReview(inv, { stockNow, activity, costOf: () => 1000 });
  const by = Object.fromEntries(rows.map((r) => [r.ref, r]));
  const codes = (ref) => by[ref].alerts.map((a) => a.code);
  assert.ok(codes('BIG').includes('big_gap'));
  assert.equal(by.BIG.gapValue, -80000); // coût = valeur du stock / quantité
  assert.ok(codes('BUY').includes('recent_purchase'));
  assert.ok(codes('NEG').includes('negative'));
  assert.equal(by.NEG.target, 0);
  assert.ok(codes('GAM').includes('gamme'));
  assert.equal(by.GAM.pushable, false);
  assert.ok(codes('EXT').includes('extra'));
  assert.equal(by.OK.pushable, false); // pas d'écart, rien à envoyer
  assert.ok(codes('NC').includes('not_counted'));
  assert.equal(totals.counted, 6);
});

test('validation : lignes avec alerte à trancher, lignes sans alerte appliquées par défaut', () => {
  const inv = { lines: [counted('BIG', 10, 2), counted('SMALL', 3, 2)] };
  const review = computeReview(inv, { stockNow: new Map([['BIG', { qty: 10 }], ['SMALL', { qty: 3 }]]) });
  const refused = planPush(review, {});
  assert.deepEqual(refused.undecided, ['BIG']);
  const plan = planPush(review, { BIG: 'skip' });
  assert.deepEqual(plan.apply.map((r) => r.ref), ['SMALL']);
  assert.deepEqual(plan.skip.map((r) => r.ref), ['BIG']);
});

test('validation : une ligne déjà envoyée ou ignorée ne repart jamais vers Sage', () => {
  const inv = { lines: [counted('A', 3, 2, { push: { ok: true, at } }), counted('B', 3, 2, { skipped: { by: 'dir', at } }), counted('C', 3, 2, { push: { ok: false, error: 'COM', at } })] };
  const review = computeReview(inv, { stockNow: new Map([['A', { qty: 2 }], ['B', { qty: 3 }], ['C', { qty: 3 }]]) });
  assert.deepEqual(review.rows.map((r) => r.pushable), [false, false, true]);
  assert.ok(review.rows[2].needsDecision); // échec précédent : à re-trancher
  const lines = [{ ref: 'A', push: { ok: true } }, { ref: 'C', push: { ok: false } }];
  assert.equal(statusAfterPush(lines, new Set(['A'])), 'validated');
  assert.equal(statusAfterPush(lines, new Set(['A', 'C'])), 'partial');
});

test('unités par colis : lecture de l’information libre et nom de colonne protégé', () => {
  assert.equal(parsePack('12'), 12);
  assert.equal(parsePack('12 u'), 12);
  assert.equal(parsePack('12,0'), 12);
  assert.equal(parsePack(''), null);
  assert.equal(parsePack('0'), null);
  assert.equal(parsePack(null), null);
  assert.equal(packFieldSql('UNITE PAR COLIS'), 'p.[UNITE PAR COLIS]');
  assert.equal(packFieldSql('a]b; DROP'), 'p.[a]]b; DROP]');
  assert.match(buildScopeArticlesSql({ whereSql: '1=1' }), /CAST\(p\.\[UNITE PAR COLIS\] AS NVARCHAR\(40\)\) AS unitsPerPack/);
  assert.equal(lineFromArticle({ ref: 'a', unitsPerPack: '6' }).unitsPerPack, 6);
});

test('vue vendeur : pas de stock théorique en comptage à l’aveugle', () => {
  const inv = { blind: true, lines: [counted('A', 5, 4)], history: [{ by: 'x' }] };
  assert.equal(sellerView(inv).lines[0].theoAtCount, undefined);
  assert.equal(sellerView(inv).history, undefined);
  assert.equal(sellerView({ ...inv, blind: false }).lines[0].theoAtCount, 5);
});
