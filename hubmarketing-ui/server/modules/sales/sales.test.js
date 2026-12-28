import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { sanitizeSale } from './logic.js';
import { createSageSalesClient } from './client.js';
import { createInventoryRouter } from '../inventory/router.js';
import { DEFAULT_ROLES, sanitizeAccess } from '../campaigns/access.js';

const sale = () => ({ type: 'DEVIS', clientCode: 'CLIENT01', sellerCode: 'VENDEUR TEST', note: '',
  lines: [{ articleRef: 'REF01', quantity: 2, depotCode: 'NORMANDIE', discountPercent: null }] });

test('vente : quantités/remises validées, tarif Sage conservé et aucune entrée sensible acceptée', () => {
  const clean = sanitizeSale({ ...sale(), status: 'sent', database: 'AUTRE', lines: [{ ...sale().lines[0], price: 1 }] });
  assert.equal(clean.lines[0].discountPercent, null);
  assert.equal(clean.status, undefined); assert.equal(clean.database, undefined); assert.equal(clean.lines[0].price, undefined);
  for (const quantity of [0, -1, 'abc', Infinity, 100001]) assert.throws(() => sanitizeSale({ ...sale(), lines: [{ ...sale().lines[0], quantity }] }));
  for (const discountPercent of [-1, 101, 'abc', Infinity]) assert.throws(() => sanitizeSale({ ...sale(), lines: [{ ...sale().lines[0], discountPercent }] }));
  assert.throws(() => sanitizeSale({ ...sale(), type: 'FACTURE' }));
  assert.throws(() => sanitizeSale({ ...sale(), lines: [] }));
});
test('vente : migration du droit, choix administrateur conservé', () => {
  const access = sanitizeAccess({ roles: DEFAULT_ROLES, users: [], knownPermissions: ['view'] });
  assert.ok(access.roles.vendeur.permissions.includes('sales.create'));
  const disabled = sanitizeAccess({ ...access, roles: { ...access.roles, vendeur: { ...access.roles.vendeur, permissions: ['view'] } } });
  assert.ok(!disabled.roles.vendeur.permissions.includes('sales.create'));
});
test('client Sage : erreur métier distinguée d’un envoi incertain', async () => {
  const known = createSageSalesClient({ baseUrl: 'http://localhost:5300', fetchImpl: async () => new Response(JSON.stringify({ error: 'Refus', uncertain: false }), { status: 400 }) });
  await assert.rejects(known.send(sale()), e => e.uncertain === false && e.message === 'Refus');
  const ambiguous = createSageSalesClient({ baseUrl: 'http://localhost:5300', fetchImpl: async () => new Response('Erreur interne', { status: 500 }) });
  await assert.rejects(ambiguous.send(sale()), e => e.uncertain === true);
});
async function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magasin-sales-'));
  let calls = 0;
  const app = express();
  app.use('/api/inventaire', createInventoryRouter({
    dataDir: dir, identify: req => req.headers['x-anonymous'] ? { status: 401, error: 'Connexion requise.' } : {
      who: { username: String(req.headers['x-user'] || 'vendeur'), permissions: new Set(req.headers['x-readonly'] ? ['inventory.count'] : req.headers['x-draft-only'] ? ['sales.create'] : ['inventory.count', 'sales.create', 'sales.send']) }
    },
    runQuery: async () => [], runReportingQuery: async () => [], readDatabase: () => 'HOUSE',
    scopedDatabase: () => options.scoped || '',
    sageSalesApi: {
      status: async () => ({ ok: true, salesVersion: 1, database: options.database || 'HOUSE' }),
      send: async body => { calls++; if (options.error) throw options.error;
        return { requestId: body.requestId, database: body.database, piece: options.piece ?? 'DE0001', totalHt: 100, totalTtc: 106 }; },
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/inventaire/sales';
  return { calls: () => calls, call: (p, method = 'GET', body, headers = {}) => fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
  }) };
}
test('API vente : droits, brouillon, envoi unique et isolation entre vendeurs', async t => {
  const f = await fixture(t);
  assert.equal((await f.call('/documents', 'GET', null, { 'x-anonymous': '1' })).status, 401);
  assert.equal((await f.call('/documents', 'POST', sale(), { 'x-readonly': '1' })).status, 403);
  const create = await f.call('/documents', 'POST', sale());
  assert.equal(create.status, 201); const doc = await create.json();
  assert.equal(doc.status, 'draft'); assert.equal(f.calls(), 0);
  assert.equal((await f.call('/documents/' + doc.id, 'GET', null, { 'x-user': 'autre' })).status, 404);
  assert.equal((await f.call('/documents/' + doc.id + '/send', 'POST', {}, { 'x-draft-only': '1' })).status, 403);
  const sent = await f.call('/documents/' + doc.id + '/send', 'POST', {});
  assert.equal(sent.status, 200); assert.equal((await sent.json()).result.piece, 'DE0001');
  assert.equal((await f.call('/documents/' + doc.id + '/send', 'POST', {})).status, 200);
  assert.equal(f.calls(), 1);
});
test('API vente : base en consultation et connecteur sur autre base bloquent l’écriture', async t => {
  const scoped = await fixture(t, { scoped: 'TEST' });
  assert.equal((await scoped.call('/documents', 'POST', sale())).status, 409);
  const wrong = await fixture(t, { database: 'AUTRE' });
  const doc = await (await wrong.call('/documents', 'POST', sale())).json();
  assert.equal((await wrong.call('/documents/' + doc.id + '/send', 'POST', {})).status, 503);
  assert.equal(wrong.calls(), 0);
});
test('API vente : absence de numéro Sage et coupure réseau ne deviennent jamais des succès', async t => {
  for (const option of [{ piece: '' }, { error: new Error('Coupure réseau') }]) {
    const f = await fixture(t, option);
    const doc = await (await f.call('/documents', 'POST', sale())).json();
    const response = await f.call('/documents/' + doc.id + '/send', 'POST', {});
    assert.equal(response.status, 409, await response.text());
    const saved = await (await f.call('/documents/' + doc.id)).json();
    assert.equal(saved.status, 'uncertain'); assert.equal(saved.result, undefined);
  }
});
