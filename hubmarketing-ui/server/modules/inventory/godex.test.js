import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGodexLabel, buildGodexJob, code128Modules, sanitizeLabelLines, titleLayout, formatPriceF } from './godex.js';

test('étiquette EZPL : format, texte, code-barres, prix', () => {
  const ez = buildGodexLabel({ ref: '110002', name: 'Canapé Monaco', price: 299900, copies: 2 });
  const lines = ez.split('\r\n');
  assert.equal(lines[0], '^Q20,3');
  assert.ok(lines.includes('^P2'));
  assert.ok(lines.includes('^L'));
  assert.equal(lines.at(-1), 'E');
  assert.ok(lines.some((l) => /^AT,12,\d+,\d+,\d+,0,0,E,0,CANAPÉ MONACO$/.test(l)));
  assert.ok(lines.some((l) => /^BQ,12,58,2,2,54,0,0,110002$/.test(l)), 'Code 128, barres de 2 points');
  assert.ok(lines.some((l) => l.endsWith(',299 900')));
  assert.ok(lines.some((l) => /^R\d+,56,328,108,3,3$/.test(l)));
});

test('réglages rouleau bornés (décalages, noircissement)', () => {
  const ez = buildGodexLabel({ ref: 'A1', name: 'X', price: 1 }, { labelHeightMm: 18, gapMm: 2, offsetXMm: 1, offsetYMm: -1, darkness: 50 });
  assert.ok(ez.startsWith('^Q18,2'));
  assert.ok(ez.includes('^R8\r\n') && ez.includes('~Q-8') && ez.includes('^H19'));
});

test('texte nettoyé : pas de retour à la ligne injecté dans les commandes', () => {
  const ez = buildGodexLabel({ ref: '12\r\nE', name: 'A\r\n^Z', price: 10 });
  assert.ok(!ez.split('\r\n').includes('^Z'));
});

test('nom long sur deux lignes, petit code-barres pour une réf. longue', () => {
  const t = titleLayout('BUFFET 3 PORTES CHENE MASSIF NATUREL GRAND MODELE', 316);
  assert.equal(t.lines.length, 2);
  assert.ok(t.h >= 14 && t.h <= 24);
  assert.ok(code128Modules('ABCDEFGHIJ') * 1 <= 168);
  assert.ok(/BQ,12,58,1,1,/.test(buildGodexJob([{ ref: 'ABCDEFGHIJ', name: 'x', price: 5 }])));
});

test('lignes : regroupe, borne, ignore les quantités nulles', () => {
  const { rows, total } = sanitizeLabelLines([{ ref: 'a', qty: 2 }, { ref: 'A', qty: 3 }, { ref: 'b', qty: 0 }, { ref: '', qty: 4 }]);
  assert.deepEqual(rows, [{ ref: 'A', qty: 5 }]);
  assert.equal(total, 5);
  assert.equal(sanitizeLabelLines(Array.from({ length: 6 }, (_, i) => ({ ref: `R${i}`, qty: 99 }))).tooMany, true);
  assert.equal(formatPriceF(18200), '18 200');
});
