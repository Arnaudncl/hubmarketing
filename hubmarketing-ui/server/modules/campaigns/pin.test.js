// Code PIN des comptes House Insight et reprise des comptes H-Flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { DEFAULT_ROLES, createAccessStore, resolveAccess, publicAccess, convertHFlowHash } from './access.js';
import { canAccessApp } from './applications.js';
import { createCampaignsRouter } from './router.js';

// Hachage au format H-Flow (server/auth.js de H-Flow).
const hflowHash = (secret) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(secret, salt, 64).toString('hex')}`;
};
const tmpStore = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'house-pin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: createAccessStore({ dataDir: dir }) };
};

test('code PIN : 4 ou 6 chiffres, unique, jamais exposé', (t) => {
  const { store } = tmpStore(t);
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'anne', role: 'vendeur', auth: 'local' }, { username: 'bob', role: 'vendeur', auth: 'local' }] }, 'test');
  assert.ok(store.setPin('anne', '12345', 'test').error);
  assert.ok(store.setPin('anne', '12a4', 'test').error);
  assert.equal(store.setPin('anne', '1234', 'test').hasPin, true);
  assert.ok(store.setPin('bob', '1234', 'test').error, 'code déjà pris');
  assert.equal(store.setPin('bob', '654321', 'test').hasPin, true);
  assert.equal(store.findByPin('654321').username, 'bob');
  assert.equal(store.findByPin('0000'), null);
  const pub = publicAccess(store.get()).users.find((u) => u.username === 'anne');
  assert.equal(pub.hasPin, true);
  assert.equal(pub.pinHash, undefined);
  // Le code survit à un enregistrement des droits (qui ne transporte jamais les hachages).
  store.save({ ...store.get(), users: publicAccess(store.get()).users }, 'test');
  assert.equal(store.findByPin('1234').username, 'anne');
  assert.equal(store.setPin('anne', '', 'test').hasPin, false);
  assert.equal(store.findByPin('1234'), null);
});

test('reprise H-Flow : mots de passe et codes conservés, rôle H-Flow seulement', (t) => {
  const { store } = tmpStore(t);
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'marie', role: 'gerant', auth: 'local' }] }, 'test');
  const hflow = [
    { username: 'Jean Quai', role: 'dock', passwordHash: hflowHash('4321') },
    { username: 'Admin Flow', role: 'admin', passwordHash: hflowHash('MotDePasse9'), codeHash: hflowHash('7777') },
    { username: 'Marie', role: 'vendeur', passwordHash: hflowHash('autre-mdp'), codeHash: hflowHash('5555') },
  ];
  const preview = store.importHFlow(hflow).report;
  assert.deepEqual(preview.map((r) => r.action), ['created', 'created', 'linked']);
  assert.equal(store.get().users.length, 1, 'aperçu sans écriture');
  store.importHFlow(hflow, { apply: true, by: 'test' });
  const access = store.get();
  const jean = resolveAccess(access, 'jean.quai');
  assert.equal(jean.hflowRole, 'dock');
  assert.ok(canAccessApp(jean, 'hflow'));
  assert.ok(!canAccessApp(jean, 'insight'), 'aucun accès House Insight pour un compte repris');
  assert.equal(store.findByPin('4321').username, 'jean.quai');
  assert.equal(store.findByPin('7777').username, 'admin.flow');
  assert.equal(resolveAccess(access, 'admin.flow').hflowRole, 'admin');
  assert.ok(!resolveAccess(access, 'admin.flow').permissions.has('admin'), 'admin H-Flow ≠ admin House Insight');
  // Compte existant : rattaché sans toucher à son rôle ni à son mot de passe.
  const marie = access.users.find((u) => u.username === 'marie');
  assert.equal(marie.role, 'gerant');
  assert.equal(marie.passwordHash, undefined);
  assert.equal(store.findByPin('5555').username, 'marie');
  assert.equal(convertHFlowHash('pas-un-hachage'), '');
});

test('connexion par identifiant + code, blocage et alerte administrateur', async (t) => {
  const { dir, store } = tmpStore(t);
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'anne', role: 'vendeur', auth: 'local' }] }, 'test');
  store.setPin('anne', '2468', 'test');
  const router = createCampaignsRouter({ dataDir: dir, isServerLocal: () => false, resolveSession: () => null, runReportingQuery: async () => [], isReportingEnabled: () => false });
  const alerts = [];
  router.onSecurityAlert = (a) => alerts.push(a);
  const app = express(); app.use(router);
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = (pin) => fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'anne', pin }) });
  assert.equal((await login('2468')).status, 200);
  for (let i = 0; i < 5; i += 1) assert.equal((await login('0000')).status, 401);
  assert.equal((await login('2468')).status, 429, 'bloqué même avec le bon code');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].body, /anne/);
  // Pavé du quai : le code seul.
  assert.equal(router.authenticateCode('2468').username, 'anne');
  for (let i = 0; i < 10; i += 1) router.authenticateCode('1111');
  assert.equal(router.authenticateCode('2468').status, 429);
  assert.equal(alerts.length, 2);
});

test('administrateur : compte bloqué listé puis débloqué sans changer le code', async (t) => {
  const { dir, store } = tmpStore(t);
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'anne', role: 'vendeur', auth: 'local' }] }, 'test');
  store.setPin('anne', '2468', 'test');
  // En-tête x-local = requête du serveur lui-même (administrateur sans connexion).
  const router = createCampaignsRouter({ dataDir: dir, isServerLocal: (req) => req.headers['x-local'] === '1', resolveSession: () => null, runReportingQuery: async () => [], isReportingEnabled: () => false });
  const app = express(); app.use(router);
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = (pin) => fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'anne', pin }) });
  const admin = (p, method = 'GET') => fetch(`${base}${p}`, { method, headers: { 'x-local': '1', 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  for (let i = 0; i < 5; i += 1) await login('0000');
  assert.equal((await login('2468')).status, 429);
  const locks = (await (await admin('/admin/access')).json()).locks;
  assert.ok(locks.anne > Date.now(), 'compte bloqué listé');
  assert.equal((await (await admin('/admin/users/Anne/unlock', 'POST')).json()).wasLocked, true);
  assert.deepEqual((await (await admin('/admin/access')).json()).locks, {});
  assert.equal((await login('2468')).status, 200, 'même code accepté après déblocage');
  // Un vendeur ne peut pas débloquer.
  assert.equal((await fetch(`${base}/admin/users/anne/unlock`, { method: 'POST' })).status, 401);
});

test('connexion : la session Insight suit le compte qui se connecte au portail', async (t) => {
  const { dir, store } = tmpStore(t);
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'mimsy', role: 'gerant', auth: 'local' }] }, 'test');
  store.setPassword('mimsy', 'MotDePasse8');
  const router = createCampaignsRouter({ dataDir: dir, isServerLocal: () => false, insightSessionCookie: (_req, username) => `hi_auth=${username}; Path=/` });
  const app = express(); app.use(express.json()); app.use('/c', router);
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const login = (password) => fetch(`http://127.0.0.1:${server.address().port}/c/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'hi_auth=admin' }, body: JSON.stringify({ username: 'mimsy', password }),
  });
  const cookies = (await login('MotDePasse8')).headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.match(cookies[0], /^hi_campaigns=.+Max-Age=43200$/);
  assert.equal(cookies[1], 'hi_auth=mimsy; Path=/');
  // Mot de passe refusé : aucune session n'est touchée.
  assert.deepEqual((await login('mauvais')).headers.getSetCookie(), []);
});
