// Comptages faits hors ligne puis renvoyés (/api/inventaire/:id/count avec opId et countedAt) : jamais comptés deux fois.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createInventoryRouter } from './router.js';

const runQuery = async (sql) => {
  if (sql.includes('FROM F_DEPOT')) return [{ DE_No: 1, name: 'NORMANDIE' }];
  if (sql.includes('AS suiviStock')) return [{ ref: 'LAM01', name: 'Lampe laiton', barcode: '2000000000053', family: 'Luminaires', gamme1: 0, suiviStock: 1, unitsPerPack: '' }];
  if (sql.includes('AS_QteSto')) return [{ ref: 'LAM01', qty: 4, value: 40000 }];
  return [];
};

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magasin-count-offline-'));
  const app = express();
  app.use('/api/inventaire', createInventoryRouter({
    dataDir: dir,
    identify: () => ({ who: { username: 'vendeur', displayName: 'Vendeur', permissions: new Set(['inventory.count']) } }),
    runQuery, runReportingQuery: async () => [], isReportingEnabled: () => false, readDatabase: () => 'HOUSE',
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/api/inventaire`;
  const call = async (p, method = 'GET', body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const inv = (await call('/free', 'POST', { depot: 'NORMANDIE', note: 'Rayon test' })).body;
  return { call, id: inv.id };
}

test('comptage renvoyé avec le même opId : appliqué une seule fois', async (t) => {
  const { call, id } = await fixture(t);
  const first = await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 2, opId: 'op-1' });
  assert.equal(first.status, 200);
  assert.equal(first.body.line.counted, 2);
  const again = await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 2, opId: 'op-1' });
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.line.counted, 2, 'renvoi : pas de double comptage');
  const next = await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 1, opId: 'op-2' });
  assert.equal(next.body.line.counted, 3);
  // Sans opId (ancienne version de l'app) : comportement inchangé.
  assert.equal((await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 1 })).body.line.counted, 4);
  const inv = (await call(`/${id}`)).body;
  assert.equal(inv.countOps, undefined, 'identifiants de comptage non renvoyés à la page');
});

test('heure du comptage hors ligne gardée si plausible, sinon heure du serveur', async (t) => {
  const { call, id } = await fixture(t);
  const earlier = new Date(Date.now() - 3600_000).toISOString();
  assert.equal((await call(`/${id}/count`, 'POST', { code: 'LAM01', set: 5, opId: 'a', countedAt: earlier })).body.line.countedAt, earlier);
  const future = new Date(Date.now() + 86400_000).toISOString();
  const kept = (await call(`/${id}/count`, 'POST', { code: 'LAM01', set: 6, opId: 'b', countedAt: future })).body.line.countedAt;
  assert.ok(Date.parse(kept) <= Date.now(), 'heure future refusée');
});

test('renvoi d’un comptage déjà appliqué après l’envoi à la direction : pas d’erreur', async (t) => {
  const { call, id } = await fixture(t);
  await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 1, opId: 'x' });
  assert.equal((await call(`/${id}/submit`, 'POST', {})).status, 200);
  const again = await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 1, opId: 'x' });
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  // Un nouveau comptage, lui, est refusé : l'inventaire est clos.
  assert.equal((await call(`/${id}/count`, 'POST', { code: 'LAM01', delta: 1, opId: 'y' })).status, 409);
});
