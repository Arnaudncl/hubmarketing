// Onglets de House Store masqués par rôle (droits « Voir »).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DEFAULT_ROLES, PERMISSIONS, isStoreRole, resolveAccess, sanitizeAccess } from './access.js';
import { createInventoryRouter } from '../inventory/router.js';
import { createDockRouter } from '../dock/router.js';
import { appsFor } from '../portal/apps.js';

const TABS = ['stock.view', 'labels.view', 'inventory.view', 'dock.view', 'docs.view'];
const users = [{ username: 'v', role: 'vendeur' }, { username: 'g', role: 'gerant' }, { username: 'a', role: 'admin' }];
const hide = (source) => {
  const access = structuredClone(source);
  for (const id of ['vendeur', 'gerant']) access.roles[id].permissions = access.roles[id].permissions.filter((p) => !TABS.includes(p));
  return sanitizeAccess(access);
};

test('onglets : visibles à la mise à jour, puis le choix de l’administrateur est conservé', () => {
  const before = PERMISSIONS.map((p) => p.key).filter((k) => !TABS.includes(k));
  const access = sanitizeAccess({ knownPermissions: before, users, roles: { ...DEFAULT_ROLES, lecture: { label: 'Lecture', permissions: ['view'], applications: { store: false, inventory: false } } } });
  for (const u of ['v', 'g', 'a']) assert.deepEqual(resolveAccess(access, u).hiddenTabs, [], u);
  assert.ok(!access.roles.lecture.permissions.some((p) => TABS.includes(p)));
  const hidden = hide(access);
  assert.deepEqual(resolveAccess(hidden, 'v').hiddenTabs, ['stock', 'labels', 'inventory', 'dock', 'docs']);
  assert.deepEqual(resolveAccess(hidden, 'a').hiddenTabs, []);
  // Les droits d'action restent enregistrés, et l'équipe de vente ne voit toujours pas les marges.
  assert.ok(hidden.roles.vendeur.permissions.includes('labels.print') && hidden.roles.vendeur.permissions.includes('inventory.count'));
  assert.ok(isStoreRole(resolveAccess(hidden, 'v')));
  // Portail : plus de tuile pour compter, la direction garde sa page.
  assert.ok(appsFor(resolveAccess(access, 'v')).some((a) => a.id === 'inventaire-direction'));
  assert.ok(!appsFor(resolveAccess(hidden, 'v')).some((a) => a.id === 'inventaire-direction'));
  assert.ok(appsFor(resolveAccess(hidden, 'v')).some((a) => a.id === 'inventaire'));
  assert.ok(appsFor(resolveAccess(hidden, 'g')).some((a) => a.id === 'inventaire-direction'));
});

test('Magasin et Inventaire réunis : un rôle qui n’avait que l’un des deux garde exactement ses onglets', () => {
  const before = PERMISSIONS.map((p) => p.key).filter((k) => !TABS.includes(k));
  const apps = (store, inventory) => ({ portal: true, store, inventory });
  const raw = { knownPermissions: before, roles: {
    ...DEFAULT_ROLES,
    docker: { label: 'Docker', permissions: ['inventory.count', 'inventory.additions'], applications: apps(false, true) },
    caisse: { label: 'Caisse', permissions: ['sales.create', 'inventory.validate'], applications: apps(true, false) },
    special: { label: 'Spécial', permissions: ['inventory.count', 'sales.create'], applications: apps(false, true) },
  }, users: [{ username: 'd', role: 'docker' }, { username: 'c', role: 'caisse' }, { username: 's', role: 'special', applicationOverrides: { store: true } }] };
  const access = sanitizeAccess(raw);
  const docker = resolveAccess(access, 'd');
  assert.deepEqual([docker.applications.store, docker.applications.inventory, docker.hiddenTabs], [true, true, ['stock', 'labels', 'dock']]);
  const caisse = resolveAccess(access, 'c');
  assert.deepEqual([caisse.applications.inventory, caisse.hiddenTabs, caisse.permissions.has('inventory.validate')], [true, ['inventory'], false]);
  // Une exception de compte s'appuie sur ce rôle : il n'est pas modifié.
  assert.equal(access.roles.special.applications.store, false);
  assert.ok(resolveAccess(access, 's').permissions.has('sales.create'));
  // Reprise faite une seule fois.
  assert.deepEqual(sanitizeAccess(access).roles.docker, access.roles.docker);
});

test('API : un onglet masqué est aussi refusé par le serveur', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-tabs-'));
  const open = sanitizeAccess({ roles: DEFAULT_ROLES, users });
  const hidden = hide(sanitizeAccess({ roles: DEFAULT_ROLES, users }));
  let access = open;
  const identify = (req) => ({ who: resolveAccess(access, req.headers['x-user']) });
  const app = express();
  app.use('/inv', createInventoryRouter({ dataDir: dir, identify, runQuery: async () => [], log: () => {}, readDatabase: () => 'HOUSE', scopedDatabase: () => '' }));
  app.use('/dock', createDockRouter({ dataDir: dir, identify, runQuery: async () => [], sage: { mode: 'demo', status: async () => ({ ok: true }) } }));
  const server = app.listen(0);
  const call = async (user, url, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: body ? 'POST' : 'GET', headers: { 'x-user': user, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  try {
    assert.equal((await call('v', '/dock/transfers')).status, 200);
    assert.equal((await call('v', '/inv/labels/printer')).status, 200);
    assert.notEqual((await call('v', '/inv/additions', {})).status, 403);
    access = hidden;
    for (const u of ['v', 'g']) {
      assert.equal((await call(u, '/dock/transfers')).status, 403);
      assert.equal((await call(u, '/inv/labels/printer')).status, 403);
      assert.equal((await call(u, '/inv/additions', {})).status, 403);
      assert.equal((await call(u, '/inv/free', {})).status, 403);
    }
    const me = (await call('v', '/inv/me')).json;
    assert.deepEqual(me.hiddenTabs, ['stock', 'labels', 'inventory', 'dock', 'docs']);
    assert.ok(!me.permissions.includes('labels.print') && !me.permissions.includes('inventory.count') && me.permissions.includes('sales.create'));
    // Comptage fait hors ligne avant la fermeture de l'onglet : pas refusé pour ce motif (ici, demande inexistante).
    assert.equal((await call('v', '/inv/inconnu/count', { code: 'A', delta: 1 })).status, 404);
    // L'administrateur garde tout pour faire ses essais.
    assert.equal((await call('a', '/dock/transfers')).status, 200);
    assert.equal((await call('a', '/inv/labels/printer')).status, 200);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
