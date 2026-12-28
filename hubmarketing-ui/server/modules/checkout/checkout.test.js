import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { buildConnectorRequest } from './logic.js';
import { createCheckoutConnector } from './client.js';
import { createCheckoutRouter } from './router.js';

const id = '11111111-1111-4111-8111-111111111111';
const config = { database: 'HOUSE_TEST', depot: 'MGT' };
const sale = (extra = {}) => ({
  requestId: id, type: 'FA', clientCode: '1000017', sellerCode: 'VENDEUR', note: 'C1-261105-0001', soldAt: '2026-11-05',
  lines: [{ articleRef: 'ref01', quantity: 2, discountPercent: null, unitTtc: 1, depotCode: 'AUTRE' }],
  payments: [{ mode: 'carte', amount: 1000, given: 1000 }], ...extra,
});

test('demande : base et dépôt imposés par le serveur, prix de la page jamais transmis', () => {
  const { kind, body } = buildConnectorRequest(sale({ database: 'HOUSE' }), config);
  assert.equal(kind, 'invoice');
  assert.equal(body.database, 'HOUSE_TEST');
  assert.deepEqual(body.lines[0], { articleRef: 'REF01', quantity: 2, discountPercent: null, depotCode: 'MGT' });
  assert.deepEqual(body.payments[0], { mode: 'carte', amount: 1000, reference: null, schedule: null });
});

test('demande : devis, commande et solde vont vers la bonne route', () => {
  const quote = buildConnectorRequest(sale({ type: 'DEVIS', payments: undefined }), config);
  assert.equal(quote.kind, 'quote');
  assert.equal('payments' in quote.body, false);
  assert.equal(buildConnectorRequest(sale({ type: 'BC', payments: [] }), config).kind, 'order');
  const balance = buildConnectorRequest(sale({ orderPiece: 'MABC011187', payments: [] }), config);
  assert.equal(balance.kind, 'balance');
  assert.equal(balance.body.orderPiece, 'MABC011187');
  assert.equal('lines' in balance.body, false);
});

test('demande : entrées invalides refusées', () => {
  for (const bad of [
    { requestId: 'x' }, { type: 'AUTRE' }, { soldAt: 'hier' }, { lines: [] }, { payments: [] },
    { lines: [{ articleRef: 'A', quantity: 0 }] }, { lines: [{ articleRef: 'A', quantity: 1, discountPercent: 101 }] },
    { payments: [{ mode: 'bitcoin', amount: 1 }] }, { payments: [{ mode: 'carte', amount: 1.5 }] },
    { payments: [{ mode: 'especes', amount: 100, schedule: [{ date: '2026-12-01', amount: 50 }, { date: '2027-01-01', amount: 50 }] }] },
    { payments: [{ mode: 'carte', amount: 100, schedule: [{ date: '2026-12-01', amount: 40 }, { date: '2027-01-01', amount: 50 }] }] },
  ]) assert.throws(() => buildConnectorRequest(sale(bad), config), undefined, JSON.stringify(bad));
});

test('connecteur : pas d’adresse, pas de connecteur ; erreurs distinguées', async () => {
  assert.equal(createCheckoutConnector({ baseUrl: '' }), null);
  const known = createCheckoutConnector({ baseUrl: 'http://x', fetchImpl: async () => new Response(JSON.stringify({ error: 'Stock', uncertain: false, reason: 'stock' }), { status: 400 }) });
  await assert.rejects(known.send('invoice', {}), (e) => e.uncertain === false && e.reason === 'stock');
  const ambiguous = createCheckoutConnector({ baseUrl: 'http://x', fetchImpl: async () => new Response('boom', { status: 500 }) });
  await assert.rejects(ambiguous.send('invoice', {}), (e) => e.uncertain === true);
  const down = createCheckoutConnector({ baseUrl: 'http://x', fetchImpl: async () => { throw new Error('reset'); } });
  await assert.rejects(down.send('invoice', {}), (e) => e.uncertain === true);
});

async function fixture(t, { user = { username: 'v', permissions: new Set(['sales.checkout', 'inventory.count']) }, status = { ok: true, database: 'HOUSE_TEST' }, send, connectorOff = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caisse-'));
  const calls = [];
  const connector = connectorOff ? null : {
    status: async () => status,
    send: async (kind, body) => { calls.push({ kind, body }); return send ? send(kind, body) : { piece: 'MAFA1', totalTtc: 1000, totalHt: 900, settlements: [{ piece: 'RC1' }], needsReview: false }; },
  };
  const app = express();
  app.use('/api/encaissement', createCheckoutRouter({
    identify: () => (user ? { who: user } : { status: 401, code: 'AUTH', error: 'Connectez-vous.' }),
    runQueryOn: async (database, sql) => {
      assert.equal(database, 'HOUSE_TEST');
      if (sql.includes('F_DEPOT')) return [{ no: 10, name: 'MAGENTA' }];
      if (sql.includes('F_ARTICLE')) return [{ ref: 'A1', name: 'Article', barcode: null, family: null, price: 1000, priceIsTtc: 0, stock: 3 }];
      if (sql.includes('F_COLLABORATEUR')) return [{ code: 'VENDEUR' }];
      if (sql.includes('F_COMPTET')) return [{ code: '1000017', name: 'Comptant' }];
      return [];
    },
    connector, dataDir: dir, database: 'HOUSE_TEST', depot: 'MGT', clientCodes: ['1000017'],
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}/api/encaissement`;
  const post = (body) => fetch(url + '/documents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { url, post, calls, dir };
}

test('sans configuration : mode démo, aucune écriture possible', async (t) => {
  const { url, post } = await fixture(t, { connectorOff: true });
  assert.deepEqual(await (await fetch(url + '/session')).json(), { configured: false });
  assert.equal((await post(sale())).status, 404);
});

test('droits : session absente ou compte sans droit de vente', async (t) => {
  const anonymous = await fixture(t, { user: null });
  assert.equal((await fetch(anonymous.url + '/session')).status, 401);
  assert.equal((await anonymous.post(sale())).status, 401);
  assert.equal(anonymous.calls.length, 0);
  const noRight = await fixture(t, { user: { username: 'x', permissions: new Set(['inventory.count']), applications: { store: true } } });
  assert.equal((await noRight.post(sale())).status, 403);
  assert.equal(noRight.calls.length, 0);
});

test('base différente sur le connecteur : rien n’est envoyé', async (t) => {
  const { post, calls } = await fixture(t, { status: { ok: true, database: 'HOUSE' } });
  const res = await post(sale());
  assert.equal(res.status, 503);
  assert.equal((await res.json()).notSent, true);
  assert.equal(calls.length, 0);
});

test('référentiel : prix HT converti, dépôt du serveur', async (t) => {
  const { url } = await fixture(t);
  const data = await (await fetch(url + '/bootstrap')).json();
  assert.equal(data.articles[0].unitTtc, 1110);
  assert.equal(data.depot.code, 'MGT');
  assert.deepEqual(data.sellers, ['VENDEUR']);
});

test('envoi : réussite, refus motivé et envoi incertain, tous tracés', async (t) => {
  const ok = await fixture(t);
  const res = await ok.post(sale());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.piece, 'MAFA1');
  assert.equal(body.settlement, 'RC1');
  assert.equal(body.requestId, id);
  assert.equal(ok.calls[0].body.database, 'HOUSE_TEST');
  const lines = fs.readFileSync(path.join(ok.dir, 'encaissement', 'documents.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].status, 'sent');
  assert.equal(lines[0].username, 'v');

  const refused = await fixture(t, { send: () => { throw Object.assign(new Error('Stock'), { uncertain: false, reason: 'stock' }); } });
  const r2 = await refused.post(sale());
  assert.equal(r2.status, 422);
  assert.deepEqual(await r2.json(), { refused: true, reason: 'stock', error: 'Stock' });

  const lost = await fixture(t, { send: () => { throw Object.assign(new Error('Coupure'), { uncertain: true }); } });
  const r3 = await lost.post(sale());
  assert.equal(r3.status, 409);
  assert.equal((await r3.json()).uncertain, true);

  const noPiece = await fixture(t, { send: () => ({}) });
  assert.equal((await noPiece.post(sale())).status, 409);
});

test('entrée invalide : refus sans appel au connecteur', async (t) => {
  const { post, calls } = await fixture(t);
  const res = await post(sale({ requestId: 'x' }));
  assert.equal(res.status, 422);
  assert.equal(calls.length, 0);
});
