import test from 'node:test';
import assert from 'node:assert/strict';
import { colorisName, buildGodexLabel, buildGodexJob, code128Modules, sanitizeLabelLines, titleLayout, formatPriceF, degriffePrice } from './godex.js';

test('étiquette EZPL : format, texte, code-barres, prix', () => {
  const ez = buildGodexLabel({ ref: '110002', name: 'Canapé Monaco', price: 299900, copies: 2 });
  const lines = ez.split('\r\n');
  assert.equal(lines[0], '^Q20,3');
  assert.ok(lines.includes('^P2'));
  assert.ok(lines.includes('^L'));
  assert.equal(lines.at(-1), 'E');
  assert.ok(lines.some((l) => /^AT,24,\d+,\d+,\d+,0,0,E,0,CANAPÉ MONACO$/.test(l)));
  assert.ok(lines.some((l) => /^BQ,20,58,2,2,54,0,0,110002$/.test(l)), 'Code 128, barres de 2 points');
  assert.ok(lines.some((l) => l.endsWith(',299 900')));
  assert.ok(lines.some((l) => /^R\d+,56,328,108,3,3$/.test(l)));
});

test('étiquette sans prix : code-barres élargi et centré, ni prix ni mention', () => {
  const ez = buildGodexLabel({ ref: '110002', name: 'Canapé Monaco', price: 299900, mention: 'Promo -20 %', showPrice: false });
  const lines = ez.split('\r\n');
  assert.ok(lines.includes('BQ,68,58,3,3,54,0,0,110002'));
  assert.ok(lines.some((l) => l.startsWith('AT,24,116,') && l.endsWith(',110002')) && ez.includes(',House.'));
  assert.ok(!ez.includes('299 900') && !ez.includes('PROMO') && !lines.some((l) => /^R\d+,\d+,/.test(l)));
  assert.equal(lines.at(-1), 'E');
  assert.deepEqual(sanitizeLabelLines([{ ref: 'A', qty: 1, standard: true }, { ref: 'A', qty: 1 }]).rows, [{ ref: 'A', qty: 1, standard: true }, { ref: 'A', qty: 1 }]);
  // Même article avec et sans prix : deux lignes distinctes.
  assert.deepEqual(sanitizeLabelLines([{ ref: 'a', qty: 1 }, { ref: 'A', qty: 2, noPrice: true, degriffe: { mode: 'pct', value: 10 } }]).rows, [{ ref: 'A', qty: 1 }, { ref: 'A', qty: 2, noPrice: true }]);
});

test('promotion, déstockage, dégriffé : bandeau noir et prix en blanc', () => {
  const ez = buildGodexLabel({ ref: '953127', name: 'FAUTEUIL 1P DILI', price: 15920, oldPrice: 19900, mention: 'Promo' });
  for (const t of [',PROMO -20%', ',15 920', ',House.', 'Le,0,0,339,35', 'Le,180,62,330,110']) assert.ok(ez.includes(t), t);
  // Déstockage sans remise : mention seule.
  assert.ok(!buildGodexLabel({ ref: '953127', name: 'X', price: 500, oldPrice: 500, mention: 'Déstockage' }).includes('%'));
  // Rien ne déborde, même avec un prix à sept chiffres et un nom long.
  const big = buildGodexLabel({ ref: 'ABCDEFGHIJ', name: 'BUFFET 3 PORTES CHENE MASSIF NATUREL GRAND MODELE', price: 1249900, oldPrice: 1499900, mention: 'Déstockage' }).split('\r\n');
  for (const a of big.filter((x) => x.startsWith('AT,')).map((x) => x.split(','))) {
    const end = Number(a[1]) + a[9].length * Number(a[3]) * 0.43;
    assert.ok(Number(a[1]) >= 24 && end <= 330, a.join(','));
  }
  // Modèle d'expo : mention propre, ligne distincte d'un dégriffé de même remise.
  assert.ok(buildGodexLabel({ ref: '953127', name: 'X', price: 700, oldPrice: 1000, mention: 'Modèle expo' }).includes(',MODÈLE EXPO -30%'));
  const d = { mode: 'pct', value: 30 };
  assert.deepEqual(sanitizeLabelLines([{ ref: 'A', qty: 1, degriffe: d }, { ref: 'A', qty: 2, degriffe: { ...d, expo: true } }]).rows, [{ ref: 'A', qty: 1, degriffe: d }, { ref: 'A', qty: 2, degriffe: { ...d, expo: true } }]);
  // Référence trop longue : ancienne présentation avec la mention.
  const long = buildGodexLabel({ ref: 'ABCDEFGHIJKLMNOPQR', name: 'X', price: 10, oldPrice: 20, mention: 'Promo' });
  assert.ok(!long.includes('Le,') && long.includes(',PROMO'));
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
  assert.ok(/BQ,20,58,1,1,/.test(buildGodexJob([{ ref: 'ABCDEFGHIJ', name: 'x', price: 5 }])));
});

test('lignes : regroupe, borne, ignore les quantités nulles', () => {
  const { rows, total } = sanitizeLabelLines([{ ref: 'a', qty: 2 }, { ref: 'A', qty: 3 }, { ref: 'b', qty: 0 }, { ref: '', qty: 4 }]);
  assert.deepEqual(rows, [{ ref: 'A', qty: 5 }]);
  assert.equal(total, 5);
  assert.equal(sanitizeLabelLines(Array.from({ length: 6 }, (_, i) => ({ ref: `R${i}`, qty: 99 }))).tooMany, true);
  assert.equal(formatPriceF(18200), '18 200');
});

test('Godex : lignes dégriffées séparées, prix sur la base Sage et mention à la place du slogan', () => {
  const { rows } = sanitizeLabelLines([{ ref: '320009', qty: 2 }, { ref: '320009', qty: 1, degriffe: { mode: 'amount', value: 10000 } }, { ref: '320009', qty: 1, degriffe: { mode: 'pct', value: 150 } }]);
  assert.deepEqual(rows, [{ ref: '320009', qty: 3 }, { ref: '320009', qty: 1, degriffe: { mode: 'amount', value: 10000 } }]);
  assert.equal(degriffePrice(42900, { mode: 'pct', value: 30 }), 30030);
  assert.equal(degriffePrice(42900, { mode: 'amount', value: 50000 }), 0);
  const job = buildGodexLabel({ ref: '320009', name: 'MATELAS EROS', price: 32900, mention: 'Dégriffé' });
  assert.ok(job.includes(',DÉGRIFFÉ') && !job.includes('Bien chez nous'));
  assert.ok(buildGodexLabel({ ref: '320009', name: 'MATELAS EROS', price: 42900 }).includes('Bien chez nous'));
});

test('article à gamme : une ligne par coloris, nom avec coloris, code du coloris bien lisible', () => {
  const { rows, total } = sanitizeLabelLines([{ ref: '000023', gammeNo: 498, qty: 2 }, { ref: '000023', gammeNo: 499, qty: 1 }, { ref: '000023', gammeNo: '498', qty: 1 }, { ref: '000023', gammeNo: 498, qty: 1, noPrice: true }]);
  assert.deepEqual(rows, [{ ref: '000023', qty: 3, gammeNo: 498 }, { ref: '000023', qty: 1, gammeNo: 499 }, { ref: '000023', qty: 1, gammeNo: 498, noPrice: true }]);
  assert.equal(total, 5);
  const name = colorisName("TAIE D'OREILLER HB 65X65 (X2)", 'ROSE CLAIR');
  assert.equal(name, "TAIE D'OREILLER HB 65X65 (X2) ROSE CLAIR");
  assert.equal(colorisName('COUETTE BLANC 140', 'Blanc'), 'COUETTE BLANC 140');
  const label = { ref: '00002317', name, price: 1432, oldPrice: 1790 };
  // Barres de 2 points au moins, avec prix, en promotion et sans prix.
  for (const x of [{}, { mention: 'Promo' }, { showPrice: false }]) {
    const ez = buildGodexLabel({ ...label, ...x });
    assert.match(ez, /BQ,\d+,\d+,([23]),\1,\d+,0,0,00002317/);
    assert.ok(ez.includes('ROSE CLAIR'));
  }
});
