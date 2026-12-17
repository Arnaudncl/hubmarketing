// Catalogue hors ligne des vendeurs (/api/inventaire/articles/catalog) : contenu, ETag/304, compression.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import { createInventoryRouter } from './router.js';

// Sage simulé : réponses choisies d'après la table lue par la requête.
function fakeSage() {
  const state = { queries: 0 };
  const runQuery = async (sql) => {
    state.queries++;
    if (sql.includes('FROM F_DEPOT')) return [{ DE_No: 1, name: 'NORMANDIE' }, { DE_No: 2, name: 'MAGENTA' }];
    if (sql.includes('AS seq')) return [
      { seq: 10, ref: 'CHA01', name: 'Chaise rotin', barcode: '2000000000031', family: 'Mobilier', price: 15900, priceIsTtc: 1, gamme1: 0 },
      { seq: 20, ref: 'COU01', name: 'Coussin lin', barcode: null, family: 'Déco', price: 4200, priceIsTtc: 1, gamme1: 1 },
    ];
    if (sql.includes('F_ARTGAMME')) return [
      { ref: 'COU01', no: 5, label: 'Bleu', DE_No: 1, qty: 2 },
      { ref: 'COU01', no: 6, label: 'Rouge', DE_No: 2, qty: 1 },
    ];
    if (sql.includes('F_ARTENUMREF') && sql.includes('AG_No2')) return [{ ref: 'COU01', no: 5, barcode: '00002215', enumRef: '' }];
    if (sql.includes('F_ARTENUMREF')) return [{ ref: 'COU01', no: 5, barcode: '00002215', enumRef: 'COU01BL' }];
    if (sql.includes('F_ARTFOURNISS')) return [{ ref: 'CHA01', code: '3760000000011' }, { ref: 'CHA01', code: '2000000000031' }];
    if (sql.includes('F_ARTSTOCK')) return [
      { ref: 'CHA01', DE_No: 1, qty: 3 }, { ref: 'CHA01', DE_No: 2, qty: 0 }, { ref: 'COU01', DE_No: 2, qty: 3 },
    ];
    return [];
  };
  return { state, runQuery };
}

async function fixture(t, sage) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magasin-catalog-'));
  const app = express();
  app.use('/api/inventaire', createInventoryRouter({
    dataDir: dir,
    identify: (req) => (req.headers['x-anonymous'] ? { status: 401, error: 'Connexion requise.' }
      : { who: { username: 'vendeur', permissions: new Set(['inventory.count']) } }),
    runQuery: sage.runQuery, runReportingQuery: async () => [], isReportingEnabled: () => false, readDatabase: () => 'HOUSE',
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const port = server.address().port;
  // http brut : fetch de Node ajoute et défait lui-même la compression, ce qui masquerait l'en-tête.
  return (headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/inventaire/articles/catalog', headers }, (r) => {
      const parts = [];
      r.on('data', (c) => parts.push(c));
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(parts) }));
    }).on('error', reject);
  });
}

test('catalogue : articles actifs, stock par dépôt magasin, coloris et autres codes scannables', async (t) => {
  const get = await fixture(t, fakeSage());
  assert.equal((await get({ 'x-anonymous': '1' })).status, 401);
  const res = await get();
  assert.equal(res.status, 200);
  assert.match(res.headers.etag, /^".+"$/);
  const body = JSON.parse(res.body);
  assert.equal(body.database, 'HOUSE');
  assert.deepEqual(body.depots, ['NORMANDIE', 'MAGENTA']);
  const cha = body.rows.find((r) => r.ref === 'CHA01');
  assert.deepEqual(cha.stocks, { NORMANDIE: 3, MAGENTA: 0 });
  assert.equal(cha.priceTtc, 15900);
  assert.equal(cha.seq, 10);
  // Le code-barres article n'est pas répété dans les autres codes.
  assert.deepEqual(cha.codes, { '3760000000011': 0 });
  assert.equal(cha.cost, undefined, 'aucun coût d’achat dans le catalogue');
  const cou = body.rows.find((r) => r.ref === 'COU01');
  assert.equal(cou.gammes.length, 2);
  assert.equal(cou.gammes.find((g) => g.no === 5).code, '00002215');
  assert.deepEqual(cou.codes, { '00002215': 5, COU01BL: 5 });
});

test('catalogue : 304 si inchangé, compressé si demandé, Sage relu au plus toutes les 2 minutes', async (t) => {
  const sage = fakeSage();
  const get = await fixture(t, sage);
  const first = await get();
  const queries = sage.state.queries;
  const again = await get({ 'If-None-Match': first.headers.etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal(sage.state.queries, queries, 'catalogue gardé en mémoire : Sage non relu');
  const zipped = await get({ 'Accept-Encoding': 'gzip' });
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.ok(zipped.body.length < first.body.length);
  assert.equal(JSON.parse(zlib.gunzipSync(zipped.body)).rows.length, 2);
});
