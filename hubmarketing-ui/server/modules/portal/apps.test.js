import test from 'node:test';
import assert from 'node:assert/strict';
import { appsFor, createTicketStore } from './apps.js';
import { DEFAULT_ROLES } from '../campaigns/access.js';

const as = (role) => ({ username: 'x', role, permissions: new Set(DEFAULT_ROLES[role].permissions) });
const ids = (who) => appsFor(who).map((a) => a.id);

test('portail : tuiles selon le rôle', () => {
  assert.deepEqual(ids(as('admin')), ['inventaire', 'hflow', 'inventaire-direction', 'hsocial', 'articles', 'campagnes', 'house-insight', 'cadran']);
  // Gérants : pas de Cadran tant que l'administrateur ne l'a pas coché : Insight en premier, puis l'ordre commun.
  assert.deepEqual(ids(as('gerant')), ['house-insight', 'inventaire', 'hflow', 'inventaire-direction', 'hsocial', 'articles', 'campagnes']);
  // Équipe de vente : pas d'application complète (prix d'achat), pas de direction.
  assert.deepEqual(ids(as('vendeur')), ['inventaire', 'hflow', 'inventaire-direction', 'campagnes']);
  assert.deepEqual(ids(as('lecture')), ['campagnes', 'house-insight']);
  assert.deepEqual(ids(null), []);
  // Validation seule : la page direction suffit.
  assert.deepEqual(ids({ permissions: new Set(['inventory.validate']) }), ['inventaire-direction', 'house-insight']);
  assert.ok(appsFor(as('admin')).every((a) => !('app' in a)));
});

test('tickets H-Flow : usage unique et expiration', () => {
  let t0 = 1000;
  const store = createTicketStore({ ttlMs: 60_000, now: () => t0 });
  const a = store.issue({ username: 'amat.arnaud', isAdmin: true });
  assert.match(a, /^[A-Za-z0-9_-]{40,}$/);
  assert.deepEqual(store.consume(a), { username: 'amat.arnaud', isAdmin: true });
  assert.equal(store.consume(a), null);
  const b = store.issue({ username: 'v' });
  t0 += 60_001;
  assert.equal(store.consume(b), null);
  assert.equal(store.consume(''), null);
});
