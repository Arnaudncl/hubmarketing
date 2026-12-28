import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { applyScan, compareLines, planTransfer, allowedActions } from './logic.js';
import { createDockRouter } from './router.js';
import { createDemoTransferClient, createSageTransferClient } from './client.js';

test('scan : ajout, retrait, remplacement et lignes vides retirées', () => {
  let r = applyScan([], { ref: ' 952660 ', name: 'Tabouret', delta: 1 }, 'sent');
  r = applyScan(r.lines, { ref: '952660', delta: 3 }, 'sent');
  assert.deepEqual(r.lines, [{ ref: '952660', name: 'Tabouret', sent: 4, received: 0 }]);
  r = applyScan(r.lines, { ref: '952660', delta: 10, set: true }, 'sent');
  assert.equal(r.lines[0].sent, 10);
  assert.match(applyScan(r.lines, { ref: '952660', delta: -11 }, 'sent').error, /négative/);
  assert.deepEqual(applyScan(r.lines, { ref: '952660', delta: 0, set: true }, 'sent').lines, []);
  assert.match(applyScan([], { ref: 'X', delta: -1 }, 'sent').error, /absent/);
});

test('comparaison et plan Sage', () => {
  const lines = [{ ref: 'A', sent: 2, received: 2 }, { ref: 'B', sent: 3, received: 1 }, { ref: 'C', sent: 0, received: 1 }];
  const cmp = compareLines(lines);
  assert.equal(cmp.matches, false);
  assert.deepEqual(cmp.rows.map((r) => r.state), ['ok', 'missing', 'unexpected']);
  assert.match(planTransfer({ lines }).error, /correspondent/);
  assert.deepEqual(planTransfer({ lines }, { force: true }), {
    lines: [{ articleRef: 'A', quantity: 2 }, { articleRef: 'B', quantity: 1 }, { articleRef: 'C', quantity: 1 }], forced: true,
  });
  const ok = [{ ref: 'A', sent: 2, received: 2 }];
  assert.deepEqual(planTransfer({ lines: ok }), { lines: [{ articleRef: 'A', quantity: 2 }], forced: false });
  // Bon terminé : un article jamais reçu devient un manquant (écart), plus « à recevoir ».
  const partial = [{ ref: 'A', sent: 3, received: 3 }, { ref: 'B', sent: 4, received: 0 }];
  assert.deepEqual(compareLines(partial).rows.map((r) => r.state), ['ok', 'pending']);
  const closed = compareLines(partial, { closed: true });
  assert.deepEqual(closed.rows.map((r) => r.state), ['ok', 'missing']);
  assert.equal(closed.missing, 1);
  assert.equal(allowedActions({ status: 'receiving', lines }, (k) => k !== 'dock.force').force, false);
  assert.equal(allowedActions({ status: 'receiving', lines }, () => true).force, true);
});

const perms = (list) => new Set(list);
async function startApp(sage, who) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-'));
  const app = express();
  let current = who;
  app.use('/api/dock', createDockRouter({
    dataDir, identify: () => ({ who: current }), sage,
    runQuery: async (sql) => (sql.includes('F_ARTSTOCK') ? [{ depot: 'NORMANDIE', qty: 22 }] : [{ ref: '952660', name: 'TABOURET', gamme: 0, sommeil: 0 }]),
  }));
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/dock`;
  const call = async (p, body) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, type: r.headers.get('content-type') || '' };
  };
  return { call, setWho: (w) => { current = w; }, close: () => server.close() };
}

test('parcours complet en démo : préparation, expédition, réception, MT', async () => {
  const seller = { username: 'v', displayName: 'Vendeur', permissions: perms(['dock.create', 'dock.scan', 'dock.ship', 'dock.validate', 'dock.cancel']), applications: { store: true } };
  const { call, setWho, close } = await startApp(createDemoTransferClient(), seller);
  try {
    const art = await call('/article?code=952660');
    assert.equal(art.status, 200, JSON.stringify(art.data));
    assert.equal(art.data.stock.NORMANDIE, 22);
    let r = await call('/transfers', { from: 'NORMANDIE', to: 'MAGENTA' });
    const id = r.data.transfer.id;
    assert.match(r.data.transfer.number, /^DK-\d{4}-0001$/);
    await call(`/transfers/${id}/scan`, { ref: '952660', name: 'TABOURET', delta: 16, set: true });
    setWho({ ...seller, permissions: perms(['dock.scan']) });
    assert.equal((await call('/transfers', { from: 'NORMANDIE', to: 'MAGENTA' })).status, 403);
    assert.equal((await call(`/transfers/${id}/ship`, {})).status, 403);
    assert.equal((await call(`/transfers/${id}/cancel`, {})).status, 403);
    setWho(seller);
    r = await call(`/transfers/${id}/ship`, {});
    assert.equal(r.data.transfer.status, 'in_transit');
    assert.equal(r.data.actions.cancel, false, 'annuler un bon expédié : droit distinct');
    assert.equal((await call(`/transfers/${id}/cancel`, {})).status, 403);
    assert.equal((await call(`/transfers/${id}/reopen`, {})).status, 403);
    r = await call(`/transfers/${id}/scan`, { ref: '952660', delta: 15, set: true });
    assert.equal(r.data.transfer.status, 'receiving');
    assert.equal((await call(`/transfers/${id}/validate`, {})).status, 409);
    assert.equal((await call(`/transfers/${id}/validate`, { force: true })).status, 403);
    await call(`/transfers/${id}/scan`, { ref: '952660', delta: 1 });
    r = await call(`/transfers/${id}/validate`, {});
    assert.equal(r.status, 200);
    assert.equal(r.data.transfer.status, 'done');
    assert.match(r.data.transfer.piece, /^MT-DEMO-/);
    assert.deepEqual(r.data.transfer.sageRequest.lines, [{ articleRef: '952660', quantity: 16 }]);
    assert.equal((await call(`/transfers/${id}/scan`, { ref: '952660' })).status, 409);
    // Journal : réservé aux administrateurs, CSV « ; » avec une ligne par article.
    assert.equal((await call('/export')).status, 403);
    setWho({ ...seller, permissions: perms(['admin']) });
    const csv = await call(`/export?from=2000-01-01&to=2999-12-31`);
    assert.equal(csv.status, 200);
    assert.match(csv.type, /text\/csv/);
    const rows = csv.data.replace(/^\uFEFF/, '').split('\r\n').map((l) => l.split(';'));
    assert.equal(rows[0][0], 'N° bon');
    assert.equal(rows.length, 2);
    assert.equal(rows[1][0], r.data.transfer.number);
    assert.equal(rows[1][5], r.data.transfer.piece);
    assert.deepEqual(rows[1].slice(-5), ['952660', 'TABOURET', '16', '16', '0']);
    assert.equal(rows[1][12], 'Vendeur');
    assert.equal((await call('/export?from=2999-01-01')).data.replace(/^\uFEFF/, '').split('\r\n').length, 1);
    setWho({ ...seller, permissions: perms([]), applications: { store: false } });
    assert.equal((await call('/transfers')).status, 403);
  } finally { close(); }
});

test('Sage incertain : le bon reste à vérifier et la relance garde la même demande', async () => {
  const manager = { username: 'd', displayName: 'Direction', permissions: perms(['store', 'admin']), applications: ['store'] };
  const seen = [];
  let fail = true;
  const sage = { mode: 'live', status: async () => ({ ok: true }), send: async (body) => {
    seen.push(body.requestId);
    if (fail) { const e = new Error('coupure'); e.uncertain = true; throw e; }
    return { piece: 'MT007999' };
  } };
  const { call, close } = await startApp(sage, manager);
  try {
    const id = (await call('/transfers', { from: 'MAGENTA', to: 'NORMANDIE' })).data.transfer.id;
    await call(`/transfers/${id}/scan`, { ref: 'A', delta: 2, set: true });
    await call(`/transfers/${id}/ship`, {});
    await call(`/transfers/${id}/scan`, { ref: 'A', delta: 2, set: true });
    let r = await call(`/transfers/${id}/validate`, {});
    assert.equal(r.status, 409);
    assert.equal(r.data.transfer.status, 'uncertain');
    fail = false;
    r = await call(`/transfers/${id}/validate`, {});
    assert.equal(r.data.transfer.piece, 'MT007999');
    assert.equal(seen[0], seen[1]);
  } finally { close(); }
});

test('client Sage : refus net non incertain, coupure incertaine', async () => {
  const refused = createSageTransferClient({ baseUrl: 'http://x', fetchImpl: async () => new Response(JSON.stringify({ error: 'Article introuvable' }), { status: 400 }) });
  await assert.rejects(refused.send({ lines: [] }), (e) => e.uncertain === false && /introuvable/.test(e.message));
  const cut = createSageTransferClient({ baseUrl: 'http://x', fetchImpl: async () => { throw new Error('reset'); } });
  await assert.rejects(cut.send({ lines: [] }), (e) => e.uncertain === true);
});
