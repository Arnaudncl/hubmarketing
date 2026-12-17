// Recherche hors ligne dans le catalogue de l'appareil (public/inventaire/catalog-search.js) : mêmes règles que /articles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, searchIndex, SEARCH_LIMIT } from '../../../public/inventaire/catalog-search.js';

const row = (ref, name, extra = {}) => ({ ref, name, barcode: '', family: 'Déco', priceTtc: 1000, stocks: { NORMANDIE: 0, MAGENTA: 0 }, gammes: [], ...extra });
const rows = [
  row('LAM01', 'Lampe à poser laiton', { barcode: '2000000000053', seq: 5, stocks: { NORMANDIE: 2, MAGENTA: 0 } }),
  row('LAM02', 'Suspension bambou', { seq: 9, codes: { '3760000000011': 0 } }),
  row('COU01', 'Coussin lin écru', { seq: 7, stocks: { NORMANDIE: 0, MAGENTA: 4 },
    gammes: [{ no: 5, label: 'Bleu', code: '00002215', stocks: {} }], codes: { '00002215': 5, COU01BL: 5 } }),
  row('BOU01', 'Bougie parfumée', { seq: 1, stocks: { NORMANDIE: 1, MAGENTA: 0 } }),
];
const index = buildIndex(rows);
const refs = (list) => list.map((r) => r.ref);

test('recherche locale : mots dans la référence ou la désignation, sans accents ni casse', () => {
  assert.deepEqual(refs(searchIndex(index, 'ecru')), ['COU01']);
  assert.deepEqual(refs(searchIndex(index, 'PARFUMEE bougie')), ['BOU01']);
  assert.deepEqual(refs(searchIndex(index, 'lam')), ['LAM01', 'LAM02']);
  assert.deepEqual(searchIndex(index, 'l'), [], 'moins de 2 caractères : rien');
  assert.deepEqual(searchIndex(index, 'introuvable'), []);
});

test('recherche locale : code exact en tête (article, fournisseur, GS1), coloris scanné signalé', () => {
  assert.deepEqual(refs(searchIndex(index, '2000000000053')), ['LAM01']);
  assert.deepEqual(refs(searchIndex(index, '3760000000011')), ['LAM02']);
  // GTIN-14 d'un carton : ramené à l'EAN-13 de l'article.
  assert.deepEqual(refs(searchIndex(index, '12000000000052')), ['LAM01']);
  const [cou] = searchIndex(index, 'cou01bl');
  assert.equal(cou.ref, 'COU01');
  assert.deepEqual(cou.scan, { code: 'COU01BL', gammeNo: 5, gammeLabel: 'Bleu' });
  // Copies : modifier un résultat ne touche pas le catalogue.
  cou.name = 'modifié';
  assert.equal(rows[2].name, 'Coussin lin écru');
});

test('recherche locale : sans recherche, derniers articles créés ayant du stock ; 40 résultats au plus', () => {
  assert.deepEqual(refs(searchIndex(index, '', { browse: true })), ['COU01', 'LAM01', 'BOU01']);
  const many = buildIndex(Array.from({ length: 60 }, (_, i) => row(`REF${i}`, `Chaise ${i}`)));
  assert.equal(searchIndex(many, 'chaise').length, SEARCH_LIMIT);
});
