// File des comptages hors ligne (public/inventaire/count-queue.js) : application locale, reprise, envoi dans l'ordre.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLocal, rebase, createQueue, flushOps } from '../../../public/inventaire/count-queue.js';

const fakeStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const inventory = () => ({ id: 'INV1', scope: { type: 'family' }, lines: [
  { ref: 'LAM01', name: 'Lampe', barcode: '2000000000053', counted: null, theoAtCount: null },
  { ref: 'COU01', name: 'Coussin', barcode: '', counted: 3, theoAtCount: 4 },
] });
const httpError = (status, message = 'Refus') => Object.assign(new Error(message), { status });

test('comptage local : mêmes règles que le serveur (ajout, quantité fixe, code-barres, pas de négatif)', () => {
  const inv = inventory();
  assert.equal(applyLocal(inv, '2000000000053', { delta: 2 }, { by: 'Vendeur' }).line.counted, 2);
  assert.equal(inv.lines[0].pending, true);
  assert.equal(applyLocal(inv, 'cou01', { set: 0 }).line.counted, 0);
  assert.match(applyLocal(inv, 'COU01', { delta: -1 }).error, /négative/);
  assert.match(applyLocal(inv, 'INCONNU', { delta: 1 }).error, /inconnu/);
  // Article du catalogue de l'appareil, hors périmètre : ajouté comme ligne « Ajouté », pas encore connue du serveur.
  const added = applyLocal(inv, 'VAS01', { delta: 1 }, { article: { ref: 'VAS01', name: 'Vase' } }).line;
  assert.deepEqual([added.ref, added.counted, added.extra, added.localOnly], ['VAS01', 1, true, true]);
});

test('reprise : inventaire du serveur + comptages encore en attente', () => {
  const server = inventory();
  server.lines[0].counted = 5;
  const inv = rebase(server, [
    { code: 'LAM01', delta: 1, countedAt: '2026-12-18T08:00:00.000Z' },
    { code: 'VAS01', delta: 2, article: { ref: 'VAS01', name: 'Vase' } },
  ]);
  assert.equal(inv.lines.find((l) => l.ref === 'LAM01').counted, 6);
  assert.equal(inv.lines.find((l) => l.ref === 'VAS01').counted, 2);
  assert.equal(server.lines[0].counted, 5, 'inventaire du serveur non modifié');
});

test('envoi : dans l’ordre, arrêt sans réseau, comptage refusé écarté, file par vendeur', async () => {
  const queue = createQueue(fakeStorage());
  queue.push({ opId: 'a', invId: 'INV1', user: 'paul', code: 'LAM01', delta: 1 });
  queue.push({ opId: 'b', invId: 'INV1', user: 'paul', code: 'LAM01', delta: 1 });
  queue.push({ opId: 'c', invId: 'INV1', user: 'marie', code: 'COU01', delta: 1 });
  queue.push({ opId: 'd', invId: 'INV2', user: 'paul', code: 'X', delta: 1 });

  // Réseau coupé au 2e envoi : le 1er est parti, le reste attend.
  let calls = [];
  let out = await flushOps(queue, { user: 'paul', send: async (op) => { calls.push(op.opId); if (op.opId === 'b') throw new TypeError('Failed to fetch'); return {}; } });
  assert.deepEqual(calls, ['a', 'b']);
  assert.deepEqual([out.sent, out.stopped], [1, true]);
  assert.deepEqual(queue.all().map((o) => o.opId), ['b', 'c', 'd']);

  // Retour du réseau : « d » refusé (inventaire clos) puis écarté, « c » (autre vendeur) attend sa session.
  calls = [];
  const refused = [];
  out = await flushOps(queue, { user: 'paul', send: async (op) => { calls.push(op.opId); if (op.opId === 'd') throw httpError(409, 'Inventaire clos'); return { line: {} }; }, onRejected: (op) => refused.push(op.opId) });
  assert.deepEqual(calls, ['b', 'd']);
  assert.deepEqual([out.sent, out.stopped, refused], [1, false, ['d']]);
  assert.deepEqual(queue.all().map((o) => o.opId), ['c']);

  // Serveur en erreur (5xx) : on garde le comptage pour plus tard.
  out = await flushOps(queue, { user: 'marie', send: async () => { throw httpError(500, 'Sage arrêté'); } });
  assert.equal(out.stopped, true);
  assert.deepEqual(queue.all().map((o) => o.opId), ['c']);
});
