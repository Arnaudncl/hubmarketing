// Menus de Lagora par rôle (droits « lagora.… »).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ROLES, PERMISSIONS, createAccessStore, resolveAccess, sanitizeAccess } from './access.js';
import { LAGORA_MENUS, lagoraMenus } from './applications.js';

const RIGHTS = Object.keys(LAGORA_MENUS);
const ALL = Object.values(LAGORA_MENUS);
const before = PERMISSIONS.map((p) => p.key).filter((k) => !RIGHTS.includes(k));

test('menus Lagora : tous ouverts à la mise à jour, puis le choix de l’administrateur est conservé', () => {
  assert.deepEqual(PERMISSIONS.filter((p) => p.group === 'Lagora').map((p) => p.key), RIGHTS);
  const access = sanitizeAccess({
    knownPermissions: before,
    roles: { ...structuredClone(DEFAULT_ROLES),
      com: { label: 'Communication', permissions: ['view'], applications: { hsocial: true } },
      exception: { label: 'Exception', permissions: ['view'], applications: { hsocial: false } },
      ferme: { label: 'Fermé', permissions: ['view'], applications: { hsocial: false } } },
    users: [{ username: 'a', role: 'admin' }, { username: 'c', role: 'com' }, { username: 'e', role: 'exception', applicationOverrides: { hsocial: true } }, { username: 'f', role: 'ferme' }],
  });
  const menus = (source, name) => lagoraMenus(resolveAccess(source, name));
  assert.deepEqual(menus(access, 'c'), ALL);
  assert.deepEqual(menus(access, 'e'), ALL, 'accès donné au compte seul');
  assert.deepEqual(menus(access, 'f'), []);
  const chosen = structuredClone(access);
  chosen.roles.com.permissions = chosen.roles.com.permissions.filter((p) => !['lagora.home', 'lagora.studio'].includes(p));
  chosen.roles.admin.permissions = [];
  const saved = sanitizeAccess(chosen);
  assert.deepEqual(menus(saved, 'c'), ['calendrier', 'campagne', 'publicites', 'idees']);
  assert.deepEqual(menus(saved, 'a'), ALL, 'administrateur : toujours tout');
  assert.deepEqual(lagoraMenus(null), []);
});

test('menus Lagora : même réponse par le profil transmis à Lagora (profileFor)', async (t) => {
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lagora-menus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const roles = structuredClone(DEFAULT_ROLES);
  roles.gerant = { label: 'Gérant', permissions: ['view', 'lagora.calendar', 'lagora.ads'], applications: { hsocial: true } };
  createAccessStore({ dataDir: dir }).save({ knownPermissions: PERMISSIONS.map((p) => p.key), roles, users: [{ username: 'mg', role: 'gerant' }, { username: 'ad', role: 'admin' }] }, 'test');
  const router = createCampaignsRouter({ dataDir: dir, isServerLocal: () => false, resolveSession: () => null });
  assert.deepEqual(lagoraMenus(router.profileFor('mg')), ['calendrier', 'publicites']);
  assert.deepEqual(lagoraMenus(router.profileFor('ad')), ALL);
});
