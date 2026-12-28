import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { requiredRight, rightDenied, SYSTEM } from './insight-rights.js';
import { PERMISSIONS, sanitizeAccess } from './campaigns/access.js';

// Écritures POST de index.js qui ne font que lire ou calculer, ou qui portent leur propre contrôle.
const OPEN = new Set([
  '/system/access-config', // administrateur, contrôlé dans la route (chemin public avant connexion)
  '/system/auth/login', '/system/auth/logout', '/system/sage-db/session', '/system/sync/trigger', '/system/email-report/preview',
  '/portal/hflow-login', '/assistant/table', '/assistant/enrich-xlsx-cmup', '/assistant/contextual/chat', '/assistant/chat',
  '/assistant/gemini/chat', '/assistant/ollama/chat', '/sage/first-arrivals', '/sage/sales-by-refs', '/sage/sales-by-refs-segments',
  '/sage/supplier-pieces', '/sage/supplier-top-articles', '/sage/sales-doc-lines', '/prestashop/products-by-ids',
  '/prestashop/sales-by-refs', '/prestashop/verify-prices',
]);

test('House Insight : toute écriture de index.js exige un droit connu, ou figure dans la liste ouverte', () => {
  const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const routes = [...src.matchAll(/^\s*app\.(post|put|patch|delete)\('\/api([^']+)'/gm)];
  assert.ok(routes.length > 60);
  const keys = new Set(PERMISSIONS.map((p) => p.key));
  for (const [, method, path] of routes) {
    const right = requiredRight(method, path.replace(/:\w+/g, '12'));
    if (OPEN.has(path) && path !== '/system/access-config') { assert.equal(right, null, path); continue; }
    assert.ok(right, `sans droit : ${method} ${path}`);
    if (right !== SYSTEM) right.forEach((k) => assert.ok(keys.has(k), k));
  }
});

test('House Insight : refus selon les droits, casse et barre finale comprises', () => {
  const seller = { isAdmin: false, permissions: ['insight.products.edit'] };
  const ask = (path, profile, method = 'POST', serverLocal = false) => rightDenied({ method, path, profile, serverLocal });
  assert.equal(ask('/prestashop/update-designation', seller), '');
  for (const p of ['/prestashop/delete-product', '/Prestashop/DELETE-product/', '/sage/bulk-update-prices', '/system/backend/stop']) assert.ok(ask(p, seller), p);
  assert.equal(ask('/prestashop/image/1/2', seller, 'GET'), '');
  assert.ok(ask('/prestashop/image/1/2', seller, 'DELETE'));
  assert.equal(ask('/system/backend/stop', { isAdmin: true, permissions: [] }), '');
  assert.equal(ask('/system/backend/stop', null, 'POST', true), '', 'poste serveur');
  assert.ok(ask('/system/backend/stop', null), 'IP de confiance sans compte');
});

test('nouveaux droits : donnés une fois aux rôles qui ouvrent l’application, puis choix conservés', () => {
  const knownPermissions = PERMISSIONS.map((p) => p.key).filter((k) => !/^(dock|insight|articles)\./.test(k));
  const apps = (on) => Object.fromEntries(['campaigns', 'store', 'inventory', 'insight', 'articles'].map((k) => [k, on.includes(k)]));
  const a = sanitizeAccess({ knownPermissions, roles: {
    insight: { permissions: ['view'], applications: apps(['insight']) },
    magasin: { permissions: ['labels.print'], applications: apps(['store']) },
    direction: { permissions: ['inventory.validate'], applications: apps(['store', 'inventory']) },
    exception: { permissions: ['view'], applications: apps([]) },
  }, users: [{ username: 'zoe', role: 'exception', applicationOverrides: { articles: true } }] });
  const has = (r, k) => a.roles[r].permissions.includes(k);
  assert.ok(has('insight', 'insight.products.delete') && !has('insight', 'dock.create') && !has('insight', 'articles.create'));
  assert.ok(has('magasin', 'dock.validate') && !has('magasin', 'dock.force') && !has('magasin', 'insight.prices'));
  assert.ok(has('direction', 'dock.force') && has('direction', 'dock.recall'));
  assert.ok(has('exception', 'articles.create') && !has('exception', 'insight.prices'));
  a.roles.insight.permissions = a.roles.insight.permissions.filter((k) => k !== 'insight.products.delete');
  assert.ok(!sanitizeAccess(a).roles.insight.permissions.includes('insight.products.delete'));
});
