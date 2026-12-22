import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { createPushService } from '../server/modules/push/service.js';
import { createBroadcastRouter, parseBroadcast } from '../server/modules/push/broadcast.js';

const PEOPLE = [
  { username: 'lea', displayName: 'Léa', role: 'admin', roleLabel: 'Administrateur' },
  { username: 'paul', displayName: 'Paul', role: 'vendeur', roleLabel: 'Équipe de vente' },
  { username: 'nina', displayName: 'Nina', role: 'vendeur', roleLabel: 'Équipe de vente' },
];
const MSG = { title: 'Réunion', body: 'À 8 h', page: 'store', target: { kind: 'all' } };

async function withServer({ who, deliver }, run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'broadcast-'));
  const calls = [];
  const app = express();
  app.use('/n', createBroadcastRouter({
    dataDir,
    identify: () => who,
    people: () => PEOPLE,
    push: {
      devices: () => [{ username: 'lea', mobile: true }, { username: 'paul', mobile: false }],
      deliver: async (match, payload) => {
        const users = ['lea', 'paul'].filter((username) => match({ username }));
        calls.push({ users, payload });
        return deliver ? deliver(users) : { sent: users.length, users, failedUsers: [] };
      },
    },
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/n`;
  const send = async (body) => {
    const r = await fetch(`${base}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  const read = async () => { const r = await fetch(base); return { status: r.status, json: await r.json() }; };
  try { await run({ send, read, calls }); } finally { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
}
const admin = { who: { username: 'lea', displayName: 'Léa', permissions: new Set(['admin']) } };

test('message : textes, page et destinataires contrôlés', () => {
  const known = { usernames: ['lea'], roles: ['admin'] };
  assert.match(parseBroadcast({ ...MSG, title: ' ' }, known).error, /titre/);
  assert.match(parseBroadcast({ ...MSG, body: 'x'.repeat(301) }, known).error, /trop long/);
  assert.match(parseBroadcast({ ...MSG, page: 'https://ailleurs.example' }, known).error, /page/);
  assert.match(parseBroadcast({ ...MSG, target: { kind: 'users', values: [] } }, known).error, /au moins un/);
  assert.match(parseBroadcast({ ...MSG, target: { kind: 'users', values: ['lea', 'parti'] } }, known).error, /a changé/);
  assert.match(parseBroadcast({ ...MSG, target: undefined }, known).error, /destinataires/);
  assert.equal(parseBroadcast(MSG, known).page.url, '/inventaire/');
});

test('réservé aux administrateurs', async () => {
  await withServer({ who: { who: { username: 'paul', permissions: new Set(['view']) } } }, async ({ send, read, calls }) => {
    assert.equal((await read()).status, 403);
    assert.equal((await send(MSG)).status, 403);
    assert.equal(calls.length, 0);
  });
  await withServer({ who: { status: 401, error: 'Connectez-vous' } }, async ({ send, calls }) => {
    assert.equal((await send(MSG)).status, 401);
    assert.equal(calls.length, 0);
  });
});

test('envoi par rôle, personnes non abonnées signalées, historique', async () => {
  await withServer({ who: admin }, async ({ send, read, calls }) => {
    const { status, json } = await send({ ...MSG, target: { kind: 'roles', values: ['vendeur'] } });
    assert.equal(status, 200);
    assert.deepEqual(calls[0].users, ['paul']);
    assert.equal(calls[0].payload.url, '/inventaire/');
    assert.deepEqual(json.result.notSubscribed, ['Nina']);
    assert.equal(json.result.target, 'Équipe de vente');
    const state = (await read()).json;
    assert.equal(state.history.length, 1);
    assert.equal(state.history[0].by, 'Léa');
    assert.deepEqual(state.people.map((p) => [p.phones, p.computers]), [[1, 0], [0, 1], [0, 0]]);
  });
});

test('service push : appareil injoignable compté en échec, clés jamais exposées', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-'));
  try {
    const push = createPushService({ dataDir, subject: 'mailto:test@example.com', identify: () => ({}), accessFor: (username) => ({ username }) });
    const ecdh = crypto.createECDH('prime256v1');
    const keys = { p256dh: ecdh.generateKeys('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
    const item = { endpoint: 'https://127.0.0.1:1/x', keys, username: 'paul', ua: 'Android Mobile', at: '2026-01-01T00:00:00.000Z' };
    fs.writeFileSync(path.join(dataDir, 'push', 'subscriptions.json'), JSON.stringify({ items: [item] }));
    assert.deepEqual(push.devices(), [{ username: 'paul', mobile: true, at: item.at }]);
    assert.deepEqual(await push.deliver(() => true, { title: 'x' }), { sent: 0, users: [], failedUsers: ['paul'] });
    assert.deepEqual(await push.deliver(() => false, { title: 'x' }), { sent: 0, users: [], failedUsers: [] });
    assert.equal(push.devices().length, 1); // injoignable n'est pas révoqué : l'abonnement reste
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('aucun abonné : refusé sans envoi ; échec du téléphone signalé', async () => {
  await withServer({ who: admin }, async ({ send, calls }) => {
    assert.equal((await send({ ...MSG, target: { kind: 'users', values: ['nina'] } })).status, 409);
    assert.equal(calls.length, 0);
  });
  await withServer({ who: admin, deliver: () => ({ sent: 0, users: [], failedUsers: ['lea'] }) }, async ({ send }) => {
    const { json } = await send({ ...MSG, target: { kind: 'users', values: ['lea'] } });
    assert.equal(json.result.devices, 0);
    assert.deepEqual(json.result.failed, ['Léa']);
  });
});
