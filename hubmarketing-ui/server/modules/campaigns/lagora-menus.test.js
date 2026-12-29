// Menus de Lagora par rôle (droits « lagora.… »).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ROLES, PERMISSIONS, resolveAccess, sanitizeAccess } from './access.js';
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
