import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ROLES, sanitizeAccess, aliasConflict, resolveLoginName, createAccessStore, publicAccess } from './access.js';

test('alias de connexion : nettoyés, sans doublon ni identifiant déjà pris', () => {
  const access = sanitizeAccess({ roles: DEFAULT_ROLES, users: [
    { username: 'amat.arnaud', role: 'admin', aliases: ['Arnaud', 'arnaud', 'amat.arnaud', 'x', 'pas bon!', 'mimsy.l'] },
    { username: 'mimsy.l', role: 'gerant', aliases: ['arnaud', 'mimsy'] },
  ] });
  assert.deepEqual(access.users[0].aliases, ['arnaud']);
  assert.deepEqual(access.users[1].aliases, ['mimsy']);
  assert.equal(resolveLoginName(access, 'Arnaud'), 'amat.arnaud');
  assert.equal(resolveLoginName(access, 'HOUSE\\amat.arnaud'), 'amat.arnaud');
  assert.equal(resolveLoginName(access, 'inconnu'), 'inconnu');
  assert.ok(publicAccess(access).users[0].aliases.includes('arnaud'));
});

test('alias de connexion : conflit avec un autre compte détecté', () => {
  assert.equal(aliasConflict([{ username: 'a.b', aliases: ['ab'] }, { username: 'c.d', aliases: ['cd'] }]), '');
  assert.match(aliasConflict([{ username: 'a.b', aliases: ['c.d'] }, { username: 'c.d' }]), /c\.d/);
  assert.match(aliasConflict([{ username: 'a.b', aliases: ['x.y'] }, { username: 'c.d', displayName: 'Charles', aliases: ['x.y'] }]), /x\.y/);
});

test('API : connexion par alias, session sur l’identifiant principal, enregistrement en conflit refusé', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaigns-alias-'));
  const store = createAccessStore({ dataDir: dir });
  store.save({ roles: DEFAULT_ROLES, users: [
    { username: 'amat.arnaud', role: 'admin', auth: 'local', aliases: ['arnaud'] },
    { username: 'gerant.test', role: 'gerant', auth: 'local' },
  ] }, 'test');
  const secretPwd = `Test-${Math.random().toString(36).slice(2)}-Pwd`;
  store.setPassword('amat.arnaud', secretPwd, 'test');
  // Une sauvegarde sans le champ (ancien écran) garde les alias.
  store.save({ roles: DEFAULT_ROLES, users: store.get().users.map(({ aliases, ...u }) => u) }, 'test');
  assert.deepEqual(store.get().users[0].aliases, ['arnaud']);
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null,
    runReportingQuery: async () => [], isReportingEnabled: () => false,
    salesLinesTable: 'x', salesDateColumn: 'x', salesFilterSql: '1=1', createPromotionsBatch: async () => ({ status: 200, json: { results: [] } }),
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    const ok = await call('/auth/login', { method: 'POST', body: { username: 'Arnaud', password: secretPwd } });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await (await call('/me', { cookie })).json()).username, 'amat.arnaud');
    assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'amat.arnaud', password: secretPwd } })).status, 200);
    const access = await (await call('/admin/access', { cookie })).json();
    const users = access.users.map((u) => (u.username === 'gerant.test' ? { ...u, aliases: ['arnaud'] } : u));
    const refused = await call('/admin/access', { method: 'PUT', cookie, body: { roles: access.roles, users } });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /arnaud/);
  } finally {
    server.close();
  }
});
