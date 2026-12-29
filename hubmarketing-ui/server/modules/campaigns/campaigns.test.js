import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import os from 'node:os';
import path from 'node:path';
import {
  buildProducts, lineMetrics, campaignTotals, rotationStatus, suggestProducts, pickTaxRate,
} from '../../../public/campagnes/campaign-math.js';
import { createCampaignStore, sanitizeCampaignInput } from './store.js';
import { campaignToEvent, eventToCampaignFields, decideSync } from './outlook-sync.js';
import { buildPromotionIntitule, buildPromotionPlan, mergePromotionResults } from './promotions.js';
import {
  DEFAULT_ROLES, sanitizeAccess, resolveAccess, checkItemsChange, normalizeUser,
  hashPassword, verifyPassword, signSession, verifySession, publicAccess, createAccessStore, isStoreRole,
} from './access.js';
import { sanitizeStrategy } from './strategy.js';
import { allocate, defaultPhases, strategyTotals, buildStrategyPrompt, parseAiStrategy, channelKeyOf } from '../../../public/campagnes/strategy.js';

test('comptes House Insight : mot de passe haché, jamais renvoyé, conservé à la sauvegarde', () => {
  const h = hashPassword('Bonjour2026!');
  assert.ok(h.startsWith('scrypt$'));
  assert.ok(verifyPassword('Bonjour2026!', h));
  assert.ok(!verifyPassword('bonjour2026!', h));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-'));
  try {
    const store = createAccessStore({ dataDir: dir });
    store.save({ roles: DEFAULT_ROLES, users: [{ username: 'mimsy.l', role: 'gerant', auth: 'local' }] }, 'test');
    assert.ok(store.setPassword('mimsy.l', 'court').error);
    assert.ok(store.setPassword('MIMSY.L', 'MotDePasse8').ok);
    // Sauvegarde des droits depuis le navigateur (sans hachage) : le mot de passe reste valable.
    store.save({ roles: DEFAULT_ROLES, users: [{ username: 'mimsy.l', role: 'gerant', auth: 'local', passwordHash: 'scrypt$pirate$x' }] }, 'test');
    const user = store.get().users[0];
    assert.ok(verifyPassword('MotDePasse8', user.passwordHash));
    const pub = publicAccess(store.get()).users[0];
    assert.equal(pub.passwordHash, undefined);
    assert.equal(pub.hasPassword, true);
    // Repasser en compte Windows efface le mot de passe local.
    store.save({ roles: DEFAULT_ROLES, users: [{ username: 'mimsy.l', role: 'gerant', auth: 'windows' }] }, 'test');
    assert.equal(store.get().users[0].passwordHash, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('portail : ordre des tuiles choisi par rôle, conservé et complété', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portail-ordre-'));
  try {
    const store = createAccessStore({ dataDir: dir });
    const users = [{ username: 'ana', role: 'gerant' }, { username: 'bob', role: 'vendeur' }];
    const order = (name, opts) => resolveAccess(store.get(), name, opts).portalOrder;
    store.save({ roles: DEFAULT_ROLES, users }, 'test');
    assert.deepEqual([order('ana')[0], order('bob')[0]], ['insight', 'store']);
    const roles = { ...DEFAULT_ROLES, admin: { ...DEFAULT_ROLES.admin, portalOrder: ['articles'] }, vendeur: { ...DEFAULT_ROLES.vendeur, portalOrder: ['hflow', 'inconnu', 'hflow', 'campaigns'] } };
    store.save({ roles, users }, 'test');
    // Outils inconnus ou en double retirés, outils manquants ajoutés à la fin.
    assert.deepEqual(order('bob'), ['hflow', 'campaigns', 'store', 'inventory', 'hsocial', 'articles', 'insight', 'cadran']);
    assert.equal(order('chef', { envAdmins: ['chef'] })[0], 'articles');
    // Page Campagnes : enregistre sans l'ordre, rien n'est perdu.
    store.save({ roles: DEFAULT_ROLES, users }, 'test');
    assert.deepEqual([order('bob')[0], order('chef', { envAdmins: ['chef'] })[0]], ['hflow', 'articles']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('menus House Insight : choisis par rôle, menus propres au compte prioritaires et réversibles', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menus-role-'));
  try {
    const store = createAccessStore({ dataDir: dir });
    const roles = { ...DEFAULT_ROLES, lecture: { ...DEFAULT_ROLES.lecture, menus: ['Home', 'products', 'bad id!'] } };
    const users = [{ username: 'ana', role: 'lecture' }, { username: 'bob', role: 'lecture', menus: ['sales'] }];
    store.save({ roles, users }, 'test');
    const who = (name) => resolveAccess(store.get(), name);
    assert.deepEqual([who('ana').menus, who('ana').roleMenus], [null, ['home', 'products']]);
    assert.deepEqual(who('bob').menus, ['sales']);
    // Page Campagnes : enregistre sans les menus, rien n'est perdu.
    store.save({ roles: DEFAULT_ROLES, users: users.map((u) => ({ username: u.username, role: u.role })) }, 'test');
    assert.deepEqual([who('bob').menus, who('bob').roleMenus], [['sales'], ['home', 'products']]);
    // Rôle sans aucun menu : liste vide respectée. menus: null = retour aux menus du rôle.
    store.save({ roles: { ...roles, lecture: { ...roles.lecture, menus: [] } }, users: [users[0], { ...users[1], menus: null }] }, 'test');
    assert.deepEqual([who('bob').menus, who('bob').roleMenus], [null, []]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('profils : menus par compte conservés, mot de passe = compte House Insight', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-'));
  try {
    const store = createAccessStore({ dataDir: dir });
    store.save({ roles: DEFAULT_ROLES, users: [{ username: 'g.menus', role: 'gerant', auth: 'windows', menus: ['home', 'Sales', 'bad id!'] }] }, 'test');
    assert.deepEqual(store.get().users[0].menus, ['home', 'sales']);
    // Enregistrement depuis la page Campagnes (sans menus) : les menus restent.
    store.save({ roles: DEFAULT_ROLES, users: [{ username: 'g.menus', role: 'gerant', auth: 'windows' }] }, 'test');
    assert.deepEqual(store.get().users[0].menus, ['home', 'sales']);
    assert.ok(store.setPassword('g.menus', 'MotDePasse8').ok);
    assert.equal(store.get().users[0].auth, 'local');
    assert.deepEqual(resolveAccess(store.get(), 'g.menus').menus, ['home', 'sales']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API : compte gérant House Insight connecté, sans droit de créer les promotions, blocage après 5 échecs', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaigns-api-'));
  const store = createAccessStore({ dataDir: dir });
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'gerant.test', role: 'gerant', auth: 'local' }] }, 'test');
  const secretPwd = `Test-${Math.random().toString(36).slice(2)}-Pwd`;
  store.setPassword('gerant.test', secretPwd, 'test');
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
    assert.equal((await call('/')).status, 401);
    assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'inconnu', password: 'x' } })).status, 404);
    const ok = await call('/auth/login', { method: 'POST', body: { username: 'Gerant.Test', password: secretPwd } });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    const me = await (await call('/me', { cookie })).json();
    assert.equal(me.role, 'gerant');
    assert.ok(!me.permissions.includes('promotions.apply'));
    const c = await (await call('/', { method: 'POST', cookie, body: { name: 'Test', startDate: '2026-11-01', endDate: '2026-11-10', items: [] } })).json();
    assert.ok(c.campaign?.id);
    assert.equal((await call(`/${c.campaign.id}/promotions/apply`, { method: 'POST', cookie, body: {} })).status, 403);
    // « Valider les remises » : le gérant passe la campagne en Validée.
    const v = await call(`/${c.campaign.id}`, { method: 'PUT', cookie, body: { status: 'validated', baseUpdatedAt: c.campaign.updatedAt } });
    assert.equal(v.status, 200);
    assert.equal((await v.json()).campaign.status, 'validated');
    assert.equal((await call('/admin/access', { cookie })).status, 403);
    // Étape 5 réservée : un gérant ne peut pas déposer de visuel, mais peut les lister.
    assert.equal((await call(`/${c.campaign.id}/visuals`, { method: 'POST', cookie, body: {} })).status, 403);
    assert.equal((await call(`/${c.campaign.id}/visuals`, { cookie })).status, 200);
    // Dossier ZIP : administrateur uniquement.
    assert.equal((await call(`/${c.campaign.id}/export.zip`, { cookie })).status, 403);
    // Stratégie et budget : administrateur uniquement.
    assert.equal((await call(`/${c.campaign.id}/strategy`, { method: 'PUT', cookie, body: { budget: 100000 } })).status, 403);
    for (let i = 0; i < 5; i++) await call('/auth/login', { method: 'POST', body: { username: 'gerant.test', password: 'mauvais' } });
    assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'gerant.test', password: secretPwd } })).status, 429);
    // Blocage écoulé : une seule erreur ne rebloque pas, le bon mot de passe passe ensuite.
    const realNow = Date.now;
    const later = realNow() + 5 * 60 * 1000 + 1000;
    Date.now = () => later;
    try {
      assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'gerant.test', password: 'mauvais' } })).status, 401);
      assert.equal((await call('/auth/login', { method: 'POST', body: { username: 'gerant.test', password: secretPwd } })).status, 200);
    } finally {
      Date.now = realNow;
    }
    assert.equal((await call('/me', { cookie: `${cookie}x` })).status, 401);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('consignes ChatGPT : prix exacts au format « 189 900 F », ancien prix et remise', async () => {
  const { buildImagePrompt, buildCaptionsPrompt, formatPriceF } = await import('../../../public/campagnes/prompts.js');
  assert.equal(formatPriceF(189900), '189 900 F');
  const p = buildImagePrompt({ name: 'Ailsa', subtitle: 'Salon extérieur', priceTtc: 189900, discountedTtc: 151920, remisePct: 20, format: 'story', ambiance: 'patio' });
  assert.match(p, /« AILSA »/);
  assert.match(p, /« 151 920 F »/);
  assert.match(p, /barré.*« 189 900 F »/);
  assert.match(p, /« -20 % »/);
  assert.match(p, /9:16/);
  assert.match(p, /patio méditerranéen/);
  const sansAncien = buildImagePrompt({ name: 'X', priceTtc: 1000, discountedTtc: 800, remisePct: 20, showOldPrice: false });
  assert.doesNotMatch(sansAncien, /barré/);
  assert.match(sansAncien, /« 800 F »/);
  const t = buildCaptionsPrompt({ campaignName: 'Outdoor', startDate: '2026-10-10', endDate: '2026-10-25', products: [{ name: 'Ailsa', priceTtc: 189900, discountedTtc: 151920, remisePct: 20 }] });
  assert.match(t, /151 920 F au lieu de 189 900 F \(-20 %\)/);
  assert.match(t, /du 10\/10\/2026 au 25\/10\/2026/);
});

test('visuels : formats reconnus par signature, chemins protégés', async () => {
  const { detectImageType, createVisualStore, sanitizeVisualPatch } = await import('./visuals.js');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  assert.equal(detectImageType(png).mime, 'image/png');
  assert.equal(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.deepEqual(sanitizeVisualPatch({ channels: ['instagram', 'pirate'], scheduledAt: '2026-10-12T09:30', status: 'nimporte' }), { channels: ['instagram'], scheduledAt: '2026-10-12T09:30' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visuals-'));
  try {
    const vs = createVisualStore({ dataDir: dir });
    const cid = '11111111-2222-3333-4444-555555555555';
    assert.ok(vs.add(cid, Buffer.from('pas une image du tout')).error);
    const { visual } = vs.add(cid, png, { originalName: 'ailsa.png', user: 'test' });
    assert.equal(vs.list(cid).length, 1);
    assert.equal(vs.update(cid, visual.id, { caption: 'Hello', checked: true }, 'test').visual.checked, true);
    assert.ok(fs.existsSync(vs.filePath(cid, visual.id).path));
    assert.throws(() => vs.list('../../etc'));
    assert.equal(vs.remove(cid, visual.id), true);
    assert.equal(vs.list(cid).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dossier ZIP : images nommées par désignation + Excel des prix et remises', async () => {
  const { buildCampaignZip, safeFileName } = await import('./export.js');
  const { default: JSZip } = await import('jszip');
  const { default: ExcelJS } = await import('exceljs');
  const used = new Set();
  assert.equal(safeFileName('SALON D\'EXTERIEUR GIULIA 5P', used), 'SALON D\'EXTERIEUR GIULIA 5P');
  assert.equal(safeFileName('SALON D\'EXTERIEUR GIULIA 5P', used), 'SALON D\'EXTERIEUR GIULIA 5P (2)');
  assert.equal(safeFileName('PLAID 130/170 : "velours"?'), 'PLAID 130 170 velours');
  const campaign = {
    name: 'Outdoor promo', items: [
      { ref: 'A', name: 'SALON GIULIA', remisePct: 20, snapshot: { priceTtc: 179900, discountedTtc: 143920 } },
      { ref: 'B', name: 'HOUSSE COUETTE', remisePct: 0, snapshot: { priceTtc: 7500, discountedTtc: 7500 } },
    ],
  };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const out = await buildCampaignZip(campaign, { fetchImage: async (ref) => (ref === 'A' ? { buffer: jpeg, contentType: 'image/jpeg' } : null) });
  assert.equal(out.fileName, 'Campagne Outdoor promo.zip');
  assert.equal(out.images, 1);
  const zip = await JSZip.loadAsync(out.buffer);
  const names = Object.keys(zip.files);
  assert.ok(names.includes('Campagne Outdoor promo/Images/SALON GIULIA.jpg'));
  const xlsxName = names.find((n) => n.endsWith('.xlsx'));
  assert.equal(xlsxName, 'Campagne Outdoor promo/Produits - Outdoor promo.xlsx');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await zip.file(xlsxName).async('nodebuffer'));
  const ws = wb.getWorksheet('Produits');
  assert.deepEqual(ws.getRow(1).values.slice(1), ['Référence', 'Désignation', 'Prix public TTC', 'Remise', 'Prix remisé TTC', 'Image']);
  assert.deepEqual(ws.getRow(2).values.slice(1), ['A', 'SALON GIULIA', 179900, 0.2, 143920, 'Images/SALON GIULIA.jpg']);
  assert.equal(ws.getRow(3).getCell(6).value, 'pas de photo sur le site');

  // Produits tout juste sélectionnés (pas encore enregistrés dans le tableau) : prix Sage actuel.
  const draft = { name: 'Brouillon', items: [{ ref: 'C', name: 'PLAID', remisePct: 25 }] };
  const out2 = await buildCampaignZip(draft, { fetchImage: async () => null, fetchInfo: async (ref) => (ref === "C" ? { price: 4000, family: "" } : null) });
  const wb2 = new ExcelJS.Workbook();
  const zip2 = await JSZip.loadAsync(out2.buffer);
  await wb2.xlsx.load(await zip2.file('Campagne Brouillon/Produits - Brouillon.xlsx').async('nodebuffer'));
  assert.deepEqual(wb2.getWorksheet('Produits').getRow(2).values.slice(1, 6), ['C', 'PLAID', 4000, 0.25, 3000]);
});

test('sessions House Insight : signature et expiration', () => {
  const t = signSession({ u: 'mimsy.l', exp: 2_000 }, 'secret');
  assert.equal(verifySession(t, 'secret', 1_000).u, 'mimsy.l');
  assert.equal(verifySession(t, 'secret', 3_000), null);
  assert.equal(verifySession(t, 'autre', 1_000), null);
  assert.equal(verifySession(`${t.split('.')[0]}x.${t.split('.')[1]}`, 'secret', 1_000), null);
});
import { buildDashboard } from './dashboard.js';
import { PERMISSIONS, SPLIT_FROM } from './access.js';

test('droits : gérant sans création de promotions, admin forcé, compte inconnu refusé', () => {
  const access = sanitizeAccess({ roles: DEFAULT_ROLES, users: [{ username: 'HOUSE\\Gerant.Un', role: 'gerant' }, { username: 'ancien', role: 'gerant', active: false }] });
  assert.equal(access.users[0].username, 'gerant.un');
  const g = resolveAccess(access, 'gerant.un@house-store.com');
  assert.ok(g.permissions.has('discounts.edit'));
  assert.ok(!g.permissions.has('promotions.apply'));
  assert.ok(!g.permissions.has('admin'));
  assert.equal(resolveAccess(access, 'inconnu'), null);
  assert.equal(resolveAccess(access, 'ancien'), null);
  assert.ok(resolveAccess(access, 'Amat.Arnaud', { envAdmins: ['amat.arnaud'] }).permissions.has('promotions.apply'));
  assert.ok(resolveAccess(access, '', { serverLocal: true }).permissions.has('admin'));
  assert.equal(normalizeUser('HOUSE/Amat.Arnaud'), 'amat.arnaud');
});

test('droits : le rôle admin garde toutes les permissions, permissions inconnues ignorées', () => {
  const access = sanitizeAccess({ roles: { admin: { permissions: ['view'] }, x: { label: 'X', permissions: ['view', 'pirate'] } }, users: [{ username: 'a', role: 'nexiste-pas' }] });
  assert.ok(access.roles.admin.permissions.includes('promotions.apply'));
  assert.ok(access.roles.x.permissions.includes('view') && !access.roles.x.permissions.includes('pirate'));
  assert.equal(access.users[0].role, 'lecture');
});

test('droits détachés : anciens rôles repris à l’identique, puis choix de l’administrateur conservés', () => {
  const newApps = PERMISSIONS.map((p) => p.key).filter((k) => /^(dock|insight|articles|lagora)\.|^(stock|labels|inventory|docs)\.view$/.test(k)); // autre reprise, testée dans insight-rights.test.js
  const old = [...newApps, 'view', 'planning.edit', 'products.edit', 'discounts.edit', 'promotions.apply', 'creation.ai', 'publish', 'outlook.sync', 'labels.print', 'inventory.count', 'inventory.request', 'inventory.validate', 'sales.create', 'hflow', 'admin'];
  const migrated = sanitizeAccess({ knownPermissions: old, roles: {
    chef: { label: 'Chef', permissions: ['view', 'planning.edit', 'publish', 'inventory.validate'] },
    gerant: { label: 'Gérant', permissions: ['view', 'products.edit'] },
    vendeur: { label: 'Vente', permissions: ['view', 'labels.print'] },
  } });
  assert.deepEqual([...migrated.roles.chef.permissions].sort(), ['inventory.recount', 'inventory.reject', 'inventory.validate', 'planning.create', 'planning.delete', 'planning.edit', 'publish', 'view', 'visuals.create', 'visuals.delete', 'visuals.edit']);
  // Un droit d'origine décoché ne revient pas par les droits détachés, même pour un rôle par défaut.
  assert.deepEqual([...migrated.roles.gerant.permissions].sort(), ['products.edit', 'products.remove', 'view']);
  assert.deepEqual(migrated.roles.vendeur.permissions, ['view', 'labels.print']);
  migrated.roles.chef.permissions = migrated.roles.chef.permissions.filter((p) => p !== 'planning.delete');
  assert.ok(!sanitizeAccess(migrated).roles.chef.permissions.includes('planning.delete'));
  for (const [key, parents] of Object.entries(SPLIT_FROM)) for (const k of [key, ...parents]) assert.ok(PERMISSIONS.some((p) => p.key === k), k);
});

test('API : créer, modifier et supprimer une campagne sont trois droits distincts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camp-split-'));
  const store = createAccessStore({ dataDir: dir });
  const base = store.get();
  const rights = { createur: ['view', 'planning.create'], editeur: ['view', 'planning.edit', 'products.edit'], suppr: ['view', 'planning.delete'] };
  store.save({ roles: { ...base.roles, ...Object.fromEntries(Object.entries(rights).map(([id, permissions]) => [id, { label: id, permissions, applications: { campaigns: true } }])) },
    users: Object.keys(rights).map((id) => ({ username: id, role: id, auth: 'local' })) }, 'test');
  Object.keys(rights).forEach((id) => store.setPassword(id, 'motdepasse1', 'test'));
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({ dataDir: dir, isServerLocal: () => false, resolveSession: () => null }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  const cookies = {};
  const call = async (who, p, method, body) => {
    const r = await fetch(url + p, { method, headers: { 'Content-Type': 'application/json', cookie: cookies[who] || '' }, body: body && JSON.stringify(body) });
    if (r.headers.get('set-cookie')) cookies[who] = r.headers.get('set-cookie').split(';')[0];
    return { status: r.status, json: await r.json() };
  };
  for (const id of Object.keys(rights)) assert.equal((await call(id, '/auth/login', 'POST', { username: id, password: 'motdepasse1' })).status, 200);
  const input = { name: 'Soldes', startDate: '2027-01-02', endDate: '2027-01-20', status: 'draft', items: [] };
  assert.equal((await call('editeur', '/', 'POST', input)).status, 403);
  assert.equal((await call('suppr', '/', 'POST', input)).status, 403);
  const made = await call('createur', '/', 'POST', input);
  assert.equal(made.status, 201);
  const p = `/${made.json.campaign.id}`;
  assert.equal((await call('createur', p, 'PUT', { name: 'X' })).status, 403);
  assert.equal((await call('suppr', p, 'PUT', { name: 'X' })).status, 403);
  assert.equal((await call('editeur', p, 'PUT', { name: 'Soldes 2', items: [{ ref: 'A' }] })).status, 200);
  assert.equal((await call('editeur', p, 'PUT', { items: [] })).status, 403, 'ajouter ne permet pas de retirer');
  assert.equal((await call('createur', p, 'DELETE')).status, 403);
  assert.equal((await call('editeur', p, 'DELETE')).status, 403);
  assert.equal((await call('suppr', p, 'DELETE')).status, 200);
});

test('droits : remises et sélection contrôlées séparément', () => {
  const before = [{ ref: 'A', remisePct: 0 }];
  const remisesOnly = new Set(['view', 'discounts.edit']);
  assert.equal(checkItemsChange(before, [{ ref: 'A', remisePct: 20 }], remisesOnly), '');
  assert.ok(checkItemsChange(before, [{ ref: 'A', remisePct: 0 }, { ref: 'B', remisePct: 0 }], remisesOnly));
  const productsOnly = new Set(['view', 'products.edit']);
  assert.equal(checkItemsChange(before, [{ ref: 'A', remisePct: 0 }, { ref: 'B', remisePct: 0 }], productsOnly), '');
  assert.ok(checkItemsChange(before, [{ ref: 'A', remisePct: 10 }], productsOnly));
});

test('tableau de bord : en cours, à venir, points à traiter', () => {
  const d = buildDashboard({
    today: '2026-10-10',
    campaigns: [
      { id: '1', name: 'Outdoor', startDate: '2026-10-10', endDate: '2026-10-25', status: 'draft', items: [{ ref: 'A', remisePct: 20, snapshot: { discountedTtc: 1000, stock: 5, discountedMarginPct: 25 } }] },
      { id: '2', name: 'Black Friday', startDate: '2026-10-27', endDate: '2026-10-29', status: 'draft', items: [] },
      { id: '3', name: 'Passée', startDate: '2026-01-01', endDate: '2026-01-31', status: 'done', items: [], promotions: [{ remisePct: 10, created: true, promoId: 4, prestaOk: true }] },
    ],
  });
  assert.equal(d.kpis.running, 1);
  assert.equal(d.kpis.upcoming30, 1);
  assert.equal(d.kpis.activePotentialTtc, 5000);
  assert.equal(d.kpis.marginAlerts, 1);
  assert.equal(d.kpis.promosCreated, 1);
  assert.deepEqual(d.next.map((c) => c.name), ['Outdoor', 'Black Friday']);
  assert.ok(d.todo.some((t) => t.campaignId === '2' && /Aucun produit/.test(t.text)));
  assert.ok(d.todo.some((t) => t.campaignId === '1' && /Promotions Sage à créer/.test(t.text)));
  const v = buildDashboard({ today: '2026-10-10', campaigns: [{ id: '9', name: 'Validée', startDate: '2026-10-12', endDate: '2026-10-20', status: 'validated', updatedBy: 'Mimsy', items: [{ ref: 'A', remisePct: 10 }] }] });
  assert.ok(v.todo.some((t) => /Remises validées par Mimsy : promotions Sage à créer/.test(t.text)));
});

test('promotions : une promotion Sage par taux, intitulé ≤ 35 caractères', () => {
  const campaign = {
    name: 'Soldes d’hiver textile maison et décoration', startDate: '2027-01-07', endDate: '2027-02-03',
    items: [{ ref: 'A', remisePct: 20 }, { ref: 'B', remisePct: 30 }, { ref: 'C', remisePct: 20 }, { ref: 'D', remisePct: 0 }],
  };
  const { toCreate } = buildPromotionPlan(campaign);
  assert.deepEqual(toCreate.map((p) => [p.remisePct, p.refs]), [[20, ['A', 'C']], [30, ['B']]]);
  assert.ok(toCreate.every((p) => p.intitule.length <= 35 && p.dateDebut === '2027-01-07' && p.dateFin === '2027-02-03'));
  assert.equal(buildPromotionIntitule('Noël', 12.5), 'Noël -12,5%');
});

test('promotions : relance des seuls groupes en échec', () => {
  const campaign = { name: 'X', startDate: '2027-01-01', endDate: '2027-01-02', items: [{ ref: 'A', remisePct: 20 }, { ref: 'B', remisePct: 30 }] };
  const first = buildPromotionPlan(campaign).toCreate;
  const promotions = mergePromotionResults([], first, [
    { index: 0, created: true, promoId: 41, syncOk: true, refs: ['A'] },
    { index: 1, created: false, blockedRefs: ['B'], message: 'Conflit' },
  ], '2026-10-02T00:00:00Z');
  assert.equal(promotions[0].promoId, 41);
  assert.equal(promotions[1].created, false);
  const retry = buildPromotionPlan({ ...campaign, promotions });
  assert.deepEqual(retry.toCreate.map((p) => p.remisePct), [30]);
  assert.deepEqual(retry.alreadyCreated.map((p) => p.remisePct), [20]);
});

const taxMap = { C11: 11, C22: 22 };
const article = (over = {}) => ({ AR_Ref: 'a1', AR_Design: 'Plaid', AR_PrixVen: 11100, AR_PrixTTC: 1, AR_PrixAch: 5000, ACP_ComptaCPT_Taxe1: 'C11', ...over });

test('prix TTC Sage, TGC et stock global des trois dépôts', () => {
  const [p] = buildProducts({
    articles: [article()],
    stockRows: [
      { AR_Ref: 'A1', LIB_DEPOT: 'NORMANDIE', AS_QteSto: 4, AS_MontSto: 16000 },
      { AR_Ref: 'A1', LIB_DEPOT: 'MAGENTA', AS_QteSto: 2, AS_MontSto: 8000 },
      { AR_Ref: 'A1', LIB_DEPOT: 'Expo  MA', AS_QteSto: 1, AS_MontSto: 4000 },
      { AR_Ref: 'A1', LIB_DEPOT: 'EXPO QL', AS_QteSto: 5, AS_MontSto: 0 },
      { AR_Ref: 'A1', LIB_DEPOT: 'ANCIEN MODELE NORM', AS_QteSto: 3, AS_MontSto: 0 },
      { AR_Ref: 'A1', LIB_DEPOT: 'DEGRIFFES', AS_QteSto: 9, AS_MontSto: 0 },
    ],
    taxMap,
  });
  assert.equal(p.ref, 'A1');
  assert.equal(p.priceTtc, 11100);
  assert.equal(Math.round(p.priceHt), 10000);
  assert.equal(p.taxRate, 11);
  assert.deepEqual(p.stockByDepot, { normandie: 4, magenta: 2, expo: 1 });
  assert.equal(p.stock, 7); // le dépôt "Retours" n'est pas compté
  assert.equal(p.costHt, 4000); // CMUP = 28000 / 7, prioritaire sur AR_PrixAch
  assert.equal(p.costSource, 'cmup');
});

test('article saisi HT et coût de repli sur le prix d’achat', () => {
  const [p] = buildProducts({ articles: [article({ AR_PrixTTC: 0, AR_PrixVen: 10000, ACP_ComptaCPT_Taxe1: 'C22' })], taxMap });
  assert.equal(p.priceTtc, 12200);
  assert.equal(p.costHt, 5000);
  assert.equal(p.costSource, 'prix-achat');
  assert.equal(p.stock, 0);
});

test('taux de taxe inconnu signalé', () => {
  assert.equal(pickTaxRate({ ACP_ComptaCPT_Taxe1: 'ZZ' }, taxMap), 0);
  assert.equal(pickTaxRate({ ACP_ComptaCPT_Taxe1: 'TGC 22%' }, taxMap), 22);
});

test('rotation : ventes 3 mois ÷ stock', () => {
  assert.equal(rotationStatus(2, 10), 'surstock');
  assert.equal(rotationStatus(10, 10), 'ok');
  assert.equal(rotationStatus(13, 10), 'rupture');
  assert.equal(rotationStatus(3, 0), 'rupture');
  assert.equal(rotationStatus(0, 0), 'none');
});

test('remise : prix TTC exact au franc, marge remisée et alerte sous 30 %', () => {
  const product = { stock: 10, priceTtc: 11100, taxRate: 11, costHt: 5000 };
  const base = lineMetrics(product, 3, 0);
  assert.equal(Math.round(base.marginPct), 50);
  const l = lineMetrics(product, 3, 30);
  assert.equal(l.discountedTtc, 7770);
  assert.equal(Math.round(l.discountedHt), 7000);
  assert.equal(Math.round(l.discountedMarginPct), 29);
  assert.equal(l.marginAlert, true);
  assert.equal(l.coverageDays, 300);
  assert.equal(lineMetrics(product, 3, 10).marginAlert, false);
  assert.equal(lineMetrics(product, 3, 33).discountedTtc, 7437); // arrondi au franc, sans prix psychologique
});

test('totaux pondérés et coûts manquants', () => {
  const lines = [
    lineMetrics({ stock: 10, priceTtc: 11100, taxRate: 11, costHt: 5000 }, 0, 0),
    lineMetrics({ stock: 5, priceTtc: 2220, taxRate: 11, costHt: 0 }, 0, 0),
  ];
  const t = campaignTotals(lines);
  assert.equal(t.potentialTtc, 122100);
  assert.equal(t.missingCost, 1);
  assert.equal(Math.round(t.avgDiscountedMarginPct), 50);
});

test('propositions : surstock trié par valeur immobilisée', () => {
  const products = [
    { ref: 'A', stock: 10, costHt: 100, dormant: false },
    { ref: 'B', stock: 10, costHt: 900, dormant: false },
    { ref: 'C', stock: 10, costHt: 900, dormant: false },
    { ref: 'D', stock: 10, costHt: 900, dormant: true },
  ];
  const out = suggestProducts(products, { C: { qty: 20 } }, { exclude: new Set(['A']) });
  assert.deepEqual(out.map((s) => s.product.ref), ['B']);
});

test('validation des campagnes', () => {
  assert.ok(sanitizeCampaignInput({ name: '', startDate: '2027-01-07', endDate: '2027-02-03' }).error);
  assert.ok(sanitizeCampaignInput({ name: 'X', startDate: '2027-02-31', endDate: '2027-03-01' }).error);
  assert.ok(sanitizeCampaignInput({ name: 'X', startDate: '2027-02-10', endDate: '2027-02-01' }).error);
  const { campaign } = sanitizeCampaignInput({
    name: 'Soldes', startDate: '2027-01-07', endDate: '2027-02-03',
    items: [{ ref: 'a1', remisePct: 150 }, { ref: 'A1', remisePct: 10 }, { ref: '' }],
  });
  assert.equal(campaign.status, 'draft');
  assert.deepEqual(campaign.items.map((i) => [i.ref, i.remisePct]), [['A1', 90]]);
});

test('stockage partagé avec détection des modifications concurrentes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaigns-'));
  try {
    const store = createCampaignStore({ dataDir: dir });
    const c = store.create({ name: 'Noël', startDate: '2026-12-01', endDate: '2026-12-24', status: 'draft', notes: '', items: [] }, 'Arnaud');
    const first = store.update(c.id, { notes: 'v2' }, 'Gérant 1', c.updatedAt);
    assert.equal(first.campaign.updatedBy, 'Gérant 1');
    const stale = store.update(c.id, { notes: 'v3' }, 'Gérant 2', c.updatedAt);
    assert.equal(stale.conflict, true);
    assert.equal(store.list().length, 1);
    assert.equal(store.remove(c.id), true);
    assert.equal(store.list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Outlook : événement journée entière, fin incluse', () => {
  const ev = campaignToEvent({ id: 'x', name: 'Soldes', startDate: '2027-01-07', endDate: '2027-02-03', status: 'draft', items: [{}] }, 'Central Pacific Standard Time');
  assert.equal(ev.isAllDay, true);
  assert.equal(ev.end.dateTime, '2027-02-04T00:00:00');
  assert.deepEqual(eventToCampaignFields({ subject: 'Soldes', isAllDay: true, start: ev.start, end: ev.end }),
    { name: 'Soldes', startDate: '2027-01-07', endDate: '2027-02-03' });
  assert.deepEqual(eventToCampaignFields({ subject: 'Réunion', isAllDay: false, start: { dateTime: '2027-03-02T09:00:00' }, end: { dateTime: '2027-03-02T10:00:00' } }),
    { name: 'Réunion', startDate: '2027-03-02', endDate: '2027-03-02' });
});

test('Outlook : décision de synchronisation', () => {
  const synced = { eventId: 'e', changeKey: 'k1', lastSyncedAt: '2026-10-02T10:00:00.000Z' };
  const c = (updatedAt, outlook = synced) => ({ updatedAt, outlook });
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z', null), null), 'push-create');
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z'), null), 'mark-missing');
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z'), { changeKey: 'k1' }), 'none');
  assert.equal(decideSync(c('2026-10-02T11:00:00.000Z'), { changeKey: 'k1' }), 'push-update');
  assert.equal(decideSync(c('2026-10-02T09:00:00.000Z'), { changeKey: 'k2' }), 'pull');
  assert.equal(decideSync(c('2026-10-02T11:00:00.000Z'), { changeKey: 'k2', lastModifiedDateTime: '2026-10-02T12:00:00Z' }), 'pull');
  assert.equal(decideSync(c('2026-10-02T13:00:00.000Z'), { changeKey: 'k2', lastModifiedDateTime: '2026-10-02T12:00:00Z' }), 'push-update');
});

test('stratégie : répartition exacte du budget, dépensé et notes conservés', () => {
  const ch = allocate(500000, 'destockage');
  assert.equal(ch.reduce((a, c) => a + c.planned, 0), 500000);
  assert.equal(ch.find((c) => c.key === 'meta').planned, 250000);
  const odd = allocate(123456, 'trafic', [{ key: 'tiktok', spent: 15000, notes: 'Reels' }]);
  assert.equal(odd.reduce((a, c) => a + c.planned, 0), 123456);
  assert.deepEqual([odd.find((c) => c.key === 'tiktok').spent, odd.find((c) => c.key === 'tiktok').notes], [15000, 'Reels']);
  assert.equal(allocate(0).reduce((a, c) => a + c.planned, 0), 0);
});

test('stratégie : temps forts selon la durée de la campagne', () => {
  const long = defaultPhases('2026-11-10', '2026-11-30');
  assert.deepEqual(long.map((p) => [p.label, p.date]), [['Teaser', '2026-11-07'], ['Lancement', '2026-11-10'], ['Relance', '2026-11-20'], ['Dernière chance', '2026-11-28']]);
  assert.deepEqual(defaultPhases('2026-12-01', '2026-12-02').map((p) => p.label), ['Teaser', 'Lancement']);
});

test('stratégie : indicateurs, dépassements et consigne ChatGPT', () => {
  const st = { budget: 100000, objective: 'ca', caTarget: 2000000, channels: [{ key: 'meta', planned: 80000, spent: 120000, notes: '' }, { key: 'tiktok', planned: 30000, spent: 0, notes: 'Reels' }], phases: [{ label: 'Lancement', date: '2026-11-10', actions: 'Go' }] };
  const t = strategyTotals(st);
  assert.deepEqual([t.planned, t.spent, t.remaining, t.overPlanned, t.overSpent, t.shareOfCa, t.roi], [110000, 120000, -20000, true, true, 5, 20]);
  assert.equal(strategyTotals({ budget: 0, channels: [] }).roi, null);
  const p = buildStrategyPrompt({ campaign: { name: 'Black Friday', startDate: '2026-11-10', endDate: '2026-11-30' }, strategy: st, products: [{ name: 'Canapé Ailsa', priceTtc: 189900, discountedTtc: 151920, remisePct: 20 }] });
  assert.match(p, /Budget total : 100 000 F/);
  assert.ok(p.includes('TikTok Ads : 30 000 F (Reels)'));
  assert.ok(p.includes('151 920 F au lieu de 189 900 F (-20 %)'));
  assert.ok(p.includes('Lancement (10/11/2026)'));
});

test('stratégie : nettoyage des données reçues', () => {
  const s = sanitizeStrategy({ budget: '250000.4', objective: 'pirate', caTarget: -5,
    channels: [{ key: 'meta', planned: 1000, spent: 'x' }, { key: 'meta', planned: 9 }, { key: 'tv', planned: 5 }],
    phases: [{ label: '', date: '2026-13', actions: 'a'.repeat(2000) }] });
  assert.equal(s.budget, 250000);
  assert.equal(s.objective, 'destockage');
  assert.equal(s.caTarget, 0);
  assert.deepEqual(s.channels, [{ key: 'meta', planned: 1000, spent: 0, notes: '' }]);
  assert.equal(s.phases[0].label, 'Temps fort');
  assert.equal(s.phases[0].actions.length, 1000);
  assert.equal(sanitizeStrategy(null).channels.length, 0);
});

test('stratégie : budget sur les canaux numériques uniquement', () => {
  for (const key of ['radio', 'print', 'plv']) assert.equal(sanitizeStrategy({ channels: [{ key, planned: 1000 }] }).channels.length, 0);
  assert.deepEqual(allocate(100000).map((c) => c.key), ['meta', 'google', 'tiktok', 'influence', 'newsletter', 'reserve']);
});

test('stratégie : lecture de la réponse collée depuis une IA', () => {
  const answer = [
    'Voici ton plan média…', '', '```json',
    '{ "budget": "300 000", "canaux": [',
    '  { "canal": "Meta Ads (Instagram)", "montant": 150000, "notes": "Reels 25-45 ans" },',
    '  { "canal": "Facebook", "montant": "20 000 F" },',
    '  { "canal": "Google Shopping", "montant": 70000 },',
    '  { "canal": "Radio NRJ", "montant": 60000 } ],',
    '  "temps_forts": [ { "nom": "Lancement", "date": "10/11/2026", "actions": ["Reels", "Newsletter"] } ] }',
    '```',
  ].join('\n');
  const r = parseAiStrategy(answer);
  assert.equal(r.budget, 300000);
  assert.deepEqual(r.channels.find((c) => c.key === 'meta'), { key: 'meta', planned: 170000, notes: 'Reels 25-45 ans' });
  assert.equal(r.channels.find((c) => c.key === 'google').planned, 70000);
  assert.deepEqual(r.ignored, ['Radio NRJ']);
  assert.deepEqual(r.phases, [{ label: 'Lancement', date: '2026-11-10', actions: 'Reels ; Newsletter' }]);
  assert.ok(parseAiStrategy('Pas de JSON ici').error);
  assert.equal(channelKeyOf('Créateurs de contenu UGC'), 'influence');
  assert.equal(channelKeyOf('Emailing'), 'newsletter');
  assert.match(buildStrategyPrompt({ campaign: { name: 'X', startDate: '2026-11-10', endDate: '2026-11-30' }, strategy: { budget: 1, channels: [], phases: [] } }), /Propose toi-même la répartition[\s\S]*```json/);
});

test('messagerie : conversations, accès aux messages privés et mentions', async () => {
  const { dmId, parseConvId, canAccessConv, extractMentions } = await import('./chat.js');
  assert.equal(dmId('mimsy.l', 'amat.arnaud'), 'dm-amat.arnaud--mimsy.l');
  assert.deepEqual(parseConvId('dm-amat.arnaud--mimsy.l'), { kind: 'dm', users: ['amat.arnaud', 'mimsy.l'] });
  assert.equal(parseConvId('dm-mimsy.l--amat.arnaud'), null); // ordre non canonique refusé
  assert.equal(parseConvId('../../etc'), null);
  assert.equal(canAccessConv(parseConvId('dm-amat.arnaud--mimsy.l'), 'charles-henri.b'), false);
  assert.equal(canAccessConv(parseConvId('general'), 'charles-henri.b'), true);
  const members = [{ username: 'mimsy.l', displayName: 'Mimsy' }, { username: 'charles-henri.b', displayName: 'Charles-Henri' }, { username: 'amat.arnaud', displayName: 'Arnaud' }];
  assert.deepEqual(extractMentions('Bonjour @Mimsy, tu valides ?', members), ['mimsy.l']);
  assert.deepEqual(extractMentions('@charles-henri et @arnaud.', members), ['charles-henri.b', 'amat.arnaud']);
  assert.equal(extractMentions('Réunion à 10h @tous', members).length, 3);
  assert.deepEqual(extractMentions('mail@house-store.com', members), []);
});

test('API messagerie : envoi, non-lus, pièce jointe et message privé protégé', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-api-'));
  const access = createAccessStore({ dataDir: dir });
  access.save({ roles: DEFAULT_ROLES, users: ['user.a', 'user.b', 'user.c'].map((username) => ({ username, role: 'gerant', auth: 'local', displayName: username.toUpperCase() })) }, 'test');
  const pwd = `Chat-${Math.random().toString(36).slice(2)}-Pwd`;
  for (const u of ['user.a', 'user.b', 'user.c']) access.setPassword(u, pwd, 'test');
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null,
    runReportingQuery: async () => [], isReportingEnabled: () => false,
    salesLinesTable: 'x', salesDateColumn: 'x', salesFilterSql: '1=1', createPromotionsBatch: async () => ({ status: 200, json: {} }),
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  const call = (p, { method = 'GET', body, cookie, raw, headers = {} } = {}) => fetch(base + p, {
    method, headers: { ...(raw ? headers : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}) }, body: raw || (body ? JSON.stringify(body) : undefined),
  });
  const login = async (username) => (await call('/auth/login', { method: 'POST', body: { username, password: pwd } })).headers.get('set-cookie').split(';')[0];
  try {
    assert.equal((await call('/chat/bootstrap')).status, 401);
    const [a, b, c] = [await login('user.a'), await login('user.b'), await login('user.c')];
    const boot = await (await call('/chat/bootstrap', { cookie: a })).json();
    assert.equal(boot.me.username, 'user.a');
    assert.deepEqual(boot.conversations.map((x) => x.id), ['general', 'dm-user.a--user.b', 'dm-user.a--user.c']);
    const sent = await call('/chat/messages', { method: 'POST', cookie: a, body: { conv: 'general', text: 'Salut @user.b' } });
    assert.equal(sent.status, 201);
    assert.deepEqual((await sent.json()).message.mentions, ['user.b']);
    const bBoot = await (await call('/chat/bootstrap', { cookie: b })).json();
    assert.deepEqual([bBoot.conversations[0].unread, bBoot.conversations[0].mentions], [1, 1]);
    await call('/chat/read', { method: 'POST', cookie: b, body: { conv: 'general' } });
    assert.equal((await (await call('/chat/bootstrap', { cookie: b })).json()).conversations[0].unread, 0);
    // Suggestion sur une application : la page commentée suit le message, nettoyée ; sans application, rien n'est gardé.
    const about = async (context) => (await (await call('/chat/messages', { method: 'POST', cookie: a, body: { conv: 'dm-user.a--user.c', text: 'Ajouter la marge ici', context } })).json()).message.context;
    assert.deepEqual(await about({ app: ' Insight ', section: 'Gestion\n› Trésorerie', autre: 'x' }), { app: 'Insight', section: 'Gestion › Trésorerie' });
    assert.equal((await about({ app: 'x'.repeat(500) })).app.length, 80);
    for (const bad of [undefined, null, 'Insight', { section: 'Gestion' }, { app: { a: 1 } }]) assert.equal(await about(bad), undefined);
    const read = (await (await call('/chat/messages?conv=dm-user.a--user.c', { cookie: c })).json()).messages;
    assert.deepEqual(read[0].context, { app: 'Insight', section: 'Gestion › Trésorerie' });
    // Destinataire des suggestions : aucun sans administrateur, sinon CHAT_FEEDBACK_TO, qui ne s'écrit pas à lui-même.
    assert.equal(boot.feedback, null);
    process.env.CHAT_FEEDBACK_TO = 'User.C';
    try {
      assert.deepEqual((await (await call('/chat/bootstrap', { cookie: a })).json()).feedback, { conv: 'dm-user.a--user.c', name: 'USER.C' });
      assert.equal((await (await call('/chat/bootstrap', { cookie: c })).json()).feedback, null);
    } finally { delete process.env.CHAT_FEEDBACK_TO; }
    // Message privé A↔B : invisible pour C, pièce jointe comprise.
    const up = await call('/chat/files?conv=dm-user.a--user.b', { method: 'POST', cookie: a, raw: Buffer.from('bonjour'), headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'note.txt' } });
    assert.equal(up.status, 201);
    const { file } = await up.json();
    assert.equal((await call('/chat/messages', { method: 'POST', cookie: a, body: { conv: 'dm-user.a--user.b', text: '', attachments: [{ id: file.id }] } })).status, 201);
    assert.equal((await call('/chat/messages?conv=dm-user.a--user.b', { cookie: c })).status, 404);
    assert.equal((await call(`/chat/files/${file.id}`, { cookie: c })).status, 404);
    assert.equal(await (await call(`/chat/files/${file.id}`, { cookie: b })).text(), 'bonjour');
    assert.equal((await call('/chat/files?conv=general', { method: 'POST', cookie: a, raw: Buffer.from('MZ'), headers: { 'X-Filename': 'virus.exe' } })).status, 400);
    assert.equal((await call('/chat/messages', { method: 'POST', cookie: a, body: { conv: 'general', text: '   ' } })).status, 400);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API messagerie : ouverte à tous les comptes, suppression de messages et administration', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-admin-'));
  const access = createAccessStore({ dataDir: dir });
  access.save({ roles: DEFAULT_ROLES, users: [
    { username: 'user.a', role: 'gerant', auth: 'local', displayName: 'A' },
    { username: 'user.b', role: 'gerant', auth: 'local', displayName: 'B' },
    // Compte sans l'application Campagnes (ex. dock / magasin seul) : la messagerie lui est quand même ouverte.
    { username: 'user.d', role: 'vendeur', auth: 'local', displayName: 'D', applicationOverrides: { campaigns: false } },
    { username: 'boss', role: 'admin', auth: 'local', displayName: 'Boss' },
  ] }, 'test');
  const pwd = `Chat-${Math.random().toString(36).slice(2)}-Pwd`;
  for (const u of ['user.a', 'user.b', 'user.d', 'boss']) access.setPassword(u, pwd, 'test');
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null,
    runReportingQuery: async () => [], isReportingEnabled: () => false,
    salesLinesTable: 'x', salesDateColumn: 'x', salesFilterSql: '1=1', createPromotionsBatch: async () => ({ status: 200, json: {} }),
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const login = async (username) => (await call('/auth/login', { method: 'POST', body: { username, password: pwd } })).headers.get('set-cookie').split(';')[0];
  const post = async (cookie, text) => (await (await call('/chat/messages', { method: 'POST', cookie, body: { conv: 'general', text } })).json()).message;
  try {
    const [a, b, d, boss] = [await login('user.a'), await login('user.b'), await login('user.d'), await login('boss')];
    // Le compte sans Campagnes n'ouvre pas les campagnes, mais a la messagerie et voit tous les comptes.
    assert.equal((await call('/', { cookie: d })).status, 403);
    const dBoot = await call('/chat/bootstrap', { cookie: d });
    assert.equal(dBoot.status, 200);
    const dJson = await dBoot.json();
    assert.equal(dJson.me.isAdmin, false);
    assert.deepEqual(dJson.members.map((m) => m.username).sort(), ['boss', 'user.a', 'user.b', 'user.d']);
    assert.ok(dJson.conversations.every((c) => c.kind !== 'campaign'));
    assert.equal((await call(`/chat/messages?conv=campaign-${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, { cookie: d })).status, 404);
    // Suppression : l'auteur oui, un autre non, l'administrateur oui.
    const m1 = await post(a, 'premier');
    const m2 = await post(a, 'second');
    const m3 = await post(d, 'troisième');
    assert.equal((await call(`/chat/messages/${m1.id}?conv=general`, { method: 'DELETE', cookie: b })).status, 403);
    assert.equal((await call(`/chat/messages/${m1.id}?conv=general`, { method: 'DELETE', cookie: a })).status, 200);
    assert.equal((await call(`/chat/messages/${m1.id}?conv=general`, { method: 'DELETE', cookie: a })).status, 404);
    assert.equal((await call(`/chat/messages/${m3.id}?conv=general`, { method: 'DELETE', cookie: boss })).status, 200);
    const left = (await (await call('/chat/messages?conv=general', { cookie: b })).json()).messages;
    assert.deepEqual(left.map((m) => m.id), [m2.id]);
    // Suppression conservée après redémarrage (fichier réécrit).
    const onDisk = fs.readFileSync(path.join(dir, 'chat', 'conversations', 'general.jsonl'), 'utf8').trim().split('\n');
    assert.equal(onDisk.length, 1);
    // Administration : réservée aux administrateurs ; vue d'ensemble, vidage, purge.
    await call('/chat/messages', { method: 'POST', cookie: a, body: { conv: 'dm-user.a--user.b', text: 'privé' } });
    assert.equal((await call('/chat/admin/overview', { cookie: a })).status, 403);
    const ov = await (await call('/chat/admin/overview', { cookie: boss })).json();
    assert.deepEqual(ov.conversations.map((c) => [c.id, c.count]).sort(), [['dm-user.a--user.b', 1], ['general', 1]]);
    assert.equal(ov.conversations.find((c) => c.kind === 'dm').title, 'A ↔ B');
    assert.equal(ov.totals.messages, 2);
    // L'administrateur ne lit pas les messages privés des autres, mais peut vider la conversation.
    assert.equal((await call('/chat/messages?conv=dm-user.a--user.b', { cookie: boss })).status, 404);
    assert.equal((await call('/chat/admin/clear', { method: 'POST', cookie: a, body: { conv: 'general' } })).status, 403);
    assert.deepEqual(await (await call('/chat/admin/clear', { method: 'POST', cookie: boss, body: { conv: 'dm-user.a--user.b' } })).json(), { ok: true, removed: 1 });
    assert.equal((await (await call('/chat/messages?conv=dm-user.a--user.b', { cookie: a })).json()).messages.length, 0);
    assert.equal((await call('/chat/admin/purge', { method: 'POST', cookie: boss, body: { days: 0 } })).status, 400);
    assert.deepEqual(await (await call('/chat/admin/purge', { method: 'POST', cookie: boss, body: { days: 30 } })).json(), { ok: true, removed: 0 });
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Studio Canva : lignes produits (prix enregistré ou prix Sage actuel) et accès administrateur', async () => {
  const { campaignRows } = await import('./export.js');
  const rows = await campaignRows({ items: [
    { ref: 'A1', name: 'Canapé', remisePct: 20, snapshot: { priceTtc: 189900, discountedTtc: 151920 } },
    { ref: 'B2', name: 'Lampe', remisePct: 10 },
  ] }, async (ref) => (ref === 'B2' ? { price: 5000, family: 'Luminaires' } : null));
  assert.deepEqual(rows.map((r) => [r.ref, r.priceTtc, r.discountedTtc, r.family]), [['A1', 189900, 151920, ''], ['B2', 5000, 4500, 'Luminaires']]);
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-api-'));
  const access = createAccessStore({ dataDir: dir });
  access.save({ roles: DEFAULT_ROLES, users: [{ username: 'gerant.s', role: 'gerant', auth: 'local' }] }, 'test');
  const pwd = `Studio-${Math.random().toString(36).slice(2)}-Pwd`;
  access.setPassword('gerant.s', pwd, 'test');
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null,
    runReportingQuery: async () => [], isReportingEnabled: () => false,
    salesLinesTable: 'x', salesDateColumn: 'x', salesFilterSql: '1=1', createPromotionsBatch: async () => ({ status: 200, json: {} }),
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  try {
    const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gerant.s', password: pwd }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const created = await (await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ name: 'Test', startDate: '2026-11-01', endDate: '2026-11-30' }) })).json();
    assert.equal((await fetch(`${base}/${created.campaign.id}/studio`, { headers: { Cookie: cookie } })).status, 403);
    assert.equal((await fetch(`${base}/${created.campaign.id}/studio/image/A1`, { headers: { Cookie: cookie } })).status, 403);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('équipe de vente : campagnes validées seulement, sans coût ni marge, étiquettes sans modification', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendeur-api-'));
  const access = createAccessStore({ dataDir: dir });
  access.save({ roles: DEFAULT_ROLES, users: [{ username: 'vendeur.a', role: 'vendeur', auth: 'local' }] }, 'test');
  const pwd = `Vente-${Math.random().toString(36).slice(2)}-Pwd`;
  access.setPassword('vendeur.a', pwd, 'test');
  const campaigns = createCampaignStore({ dataDir: dir });
  const snapshot = { priceTtc: 100000, discountedTtc: 70000, costHt: 40000, marginPct: 55, discountedMarginPct: 35, stock: 4, sales3m: 2, rotation: 0.5 };
  const validated = campaigns.create({ name: 'Soldes', startDate: '2026-11-01', endDate: '2099-11-30', status: 'validated', notes: '', items: [{ ref: 'A1', name: 'Canapé', remisePct: 30, snapshot }] }, 'test');
  const ended = campaigns.create({ name: 'Finie', startDate: '2020-01-01', endDate: '2020-01-31', status: 'validated', notes: '', items: [{ ref: 'A1', name: 'Canapé', remisePct: 50, snapshot }] }, 'test');
  campaigns.patchInternal(validated.id, { strategy: { budget: 500000 } });
  const draft = campaigns.create({ name: 'Brouillon', startDate: '2026-12-01', endDate: '2026-12-31', status: 'draft', notes: '', items: [{ ref: 'B2', name: 'Lampe', remisePct: 10, snapshot }] }, 'test');
  const app = express();
  const router = createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null,
    runReportingQuery: async () => [], isReportingEnabled: () => false,
    salesLinesTable: 'x', salesDateColumn: 'x', salesFilterSql: '1=1', createPromotionsBatch: async () => ({ status: 200, json: {} }),
    internalApiBase: 'http://127.0.0.1:9', // fiche Sage indisponible : prix enregistrés à la validation
  });
  app.use('/api/campaigns', router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  try {
    const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'vendeur.a', password: pwd }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const call = (p, opts = {}) => fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json', Cookie: cookie } });
    const me = await (await call('/me')).json();
    assert.equal(me.role, 'vendeur');
    assert.deepEqual(me.permissions.sort(), ['dock.cancel', 'dock.create', 'dock.scan', 'dock.ship', 'dock.validate', 'dock.view', 'docs.view', 'hflow', 'inventory.additions', 'inventory.count', 'inventory.uncount', 'inventory.view', 'labels.print', 'labels.view', 'sales.checkout', 'sales.create', 'sales.send', 'stock.view', 'view']);
    const listText = await (await call('/')).text();
    const list = JSON.parse(listText).campaigns;
    assert.deepEqual(list.map((c) => c.name).sort(), ['Finie', 'Soldes']);
    list.sort((a) => (a.name === 'Soldes' ? -1 : 1));
    assert.equal(list[0].items[0].remisePct, 30); // les remises restent visibles
    assert.equal(list[0].items[0].snapshot.discountedTtc, 70000);
    for (const hidden of ['costHt', 'marginPct', 'discountedMarginPct', 'strategy']) assert.ok(!listText.includes(hidden), hidden);
    assert.ok(!(await (await call(`/${validated.id}`)).text()).includes('costHt'));
    assert.equal((await call(`/${draft.id}`)).status, 404);
    // Étiquettes : ni brouillon, ni campagne terminée.
    for (const c of [draft, ended]) assert.equal((await call(`/labels/campaigns/${c.id}`)).status, 404);
    assert.deepEqual((await (await call('/labels/campaigns')).json()).campaigns.map((c) => [c.name, c.products, c.discounted]), [['Soldes', 1, 1]]);
    assert.equal(await router.labelPrices(ended.id), null);
    assert.equal((await router.labelPrices(validated.id)).prices.get('A1').discountedTtc, 70000);
    assert.equal((await call(`/${validated.id}`, { method: 'PUT', body: JSON.stringify({ status: 'done' }) })).status, 403);
    assert.equal((await call(`/${validated.id}/items/add`, { method: 'POST', body: JSON.stringify({ items: [{ ref: 'Z' }] }) })).status, 403);
    assert.equal((await call('/admin/access')).status, 403);
    const labelsRes = await call(`/labels/campaigns/${validated.id}`);
    const labelsText = await labelsRes.text();
    assert.equal(labelsRes.status, 200);
    assert.ok(!labelsText.includes('costHt') && !labelsText.includes('arginPct'));
    const { labels } = JSON.parse(labelsText);
    assert.deepEqual(labels.map((l) => [l.ref, l.priceTtc, l.remisePct, l.discountedTtc]), [['A1', 100000, 30, 70000]]);
    assert.equal((await call(`/labels/campaigns/${validated.id}/printed`, { method: 'POST', body: JSON.stringify({ count: 3 }) })).status, 200);
    assert.ok(access.activity(5).some((a) => a.action === 'Étiquettes préparées' && a.detail === '3 étiquette(s) depuis House Store'));
    // Contrôle global de l'API : pas de lecture des données Sage brutes (prix d'achat).
    const req = { headers: { cookie } };
    assert.equal(router.sessionUser(req), 'vendeur.a');
    assert.equal(router.sessionUser(req, { catalog: true }), '');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rôles : équipe de vente toujours présente, admin avec les étiquettes', () => {
  const access = sanitizeAccess({ roles: { admin: {}, gerant: { label: 'Gérant', permissions: ['view', 'labels.print', 'discounts.edit'] } }, users: [{ username: 'v', role: 'vendeur' }] });
  assert.deepEqual([...access.roles.vendeur.permissions].sort(), ['dock.cancel', 'dock.create', 'dock.scan', 'dock.ship', 'dock.validate', 'dock.view', 'docs.view', 'hflow', 'inventory.additions', 'inventory.count', 'inventory.uncount', 'inventory.view', 'labels.print', 'labels.view', 'sales.checkout', 'sales.create', 'sales.send', 'stock.view', 'view']);
  assert.equal(access.users[0].role, 'vendeur');
  assert.ok(access.roles.admin.permissions.includes('labels.print'));
  // Défini par les droits : un rôle créé à la main avec les seules étiquettes est traité comme l'équipe de vente.
  const custom = sanitizeAccess({ roles: { 'equipe-de-vente': { label: 'Équipe de vente', permissions: ['view', 'labels.print'] }, gerant: DEFAULT_ROLES.gerant }, users: [{ username: 'x', role: 'equipe-de-vente' }, { username: 'g', role: 'gerant' }] });
  assert.ok(isStoreRole(resolveAccess(custom, 'x')));
  assert.ok(!isStoreRole(resolveAccess(custom, 'g'))); // gérant avec étiquettes : garde ses marges
  assert.ok(!isStoreRole(resolveAccess(custom, '', { serverLocal: true })));
});

test('déstockage : promotion Sage sans date de fin (avec ou sans date de début)', async () => {
  const { clearanceRefs } = await import('./sage-promos.js');
  const promos = [
    { startDate: '2026-11-01', endDate: null, refs: ['A1', 'b2'] },
    { startDate: '2026-11-01', endDate: '2026-12-31', refs: ['C3'] },
    { startDate: null, endDate: null, refs: ['D4'] }, // ex. « DESTOCKAGE -40% » : ni début ni fin dans Sage
    { startDate: '2027-01-10', endDate: null, refs: ['E5'] },
  ];
  assert.deepEqual([...clearanceRefs(promos, '2026-12-15')].sort(), ['A1', 'B2', 'D4']);
});

test('étiquettes : réglette 9 × 3 et format choisi par article (une suite de pages par format)', async () => {
  const { buildPrintDocument, LABEL_FORMATS } = await import('../../../public/campagnes/labels.js');
  assert.deepEqual([LABEL_FORMATS.shelf.widthMm, LABEL_FORMATS.shelf.heightMm, LABEL_FORMATS.shelf.sheet.cols * LABEL_FORMATS.shelf.sheet.rows], [90, 30, 18]);
  const plant = { ref: '952679', name: 'Plante artificielle fiole verre 13cm M18', priceTtc: 1190, remisePct: 0, discountedTtc: 1190 };
  const shelf = buildPrintDocument({ formatId: 'shelf', mode: 'sheet', rows: Array(20).fill(plant), campaign: { name: 'Rayon' }, barcode: () => '<svg></svg>' });
  assert.equal((shelf.match(/<section class="page f-shelf">/g) || []).length, 2); // 18 par planche A4
  assert.ok(shelf.includes('PLANTE ARTIFICIELLE FIOLE VERRE 13CM M18') && shelf.includes('1 190 F') && shelf.includes('>952679<'));
  const plat = { ref: '950234', name: 'Plat en porcelaine', priceTtc: 2490, remisePct: 40, discountedTtc: 1494, labelFormat: 'big' };
  const mixed = buildPrintDocument({ formatId: 'shelf', mode: 'sheet', rows: [plant, plat, plant], campaign: { name: 'Mix' } });
  assert.equal((mixed.match(/<section class="page f-shelf">/g) || []).length, 1);
  assert.equal((mixed.match(/<section class="page f-big">/g) || []).length, 1);
  assert.ok(mixed.includes('@page f-shelf{size:A4 portrait;margin:13.5mm 15mm}') && mixed.includes('.page.f-big{page:f-big;'));
  assert.ok(mixed.includes('réglette 9×3 + 7×20') && mixed.includes('1 étiquette en promotion ou en déstockage'));
});

test('étiquettes : formats 7 × 20 et gondole 8 × 4, planche A4 ou une par page', async () => {
  const { buildPrintDocument, expandCopies, isPromo, dimensions, LABEL_FORMATS } = await import('../../../public/campagnes/labels.js');
  assert.deepEqual([LABEL_FORMATS.big.widthMm, LABEL_FORMATS.big.heightMm, LABEL_FORMATS.gondole.widthMm, LABEL_FORMATS.gondole.heightMm], [70, 200, 80, 40]);
  const row = { ref: 'A1', name: 'Canapé <3 places>', family: 'Salon', priceTtc: 189900, remisePct: 20, discountedTtc: 151920, lengthCm: 210, depthCm: 95.5, heightCm: 0, qr: '' };
  assert.ok(isPromo(row));
  assert.ok(!isPromo({ ...row, remisePct: 0 }));
  assert.equal(dimensions(row), 'L 210 × P 95,5 cm');
  const rows = expandCopies([row, { ...row, ref: 'B2' }], (r) => (r.ref === 'A1' ? 4 : 0));
  assert.equal(rows.length, 4);
  const campaign = { name: 'Soldes', startDate: '2026-11-01', endDate: '2026-11-30' };
  const big = buildPrintDocument({ formatId: 'big', mode: 'sheet', rows, campaign, barcode: () => '<svg></svg>' });
  assert.equal((big.match(/<section class="page f-/g) || []).length, 2); // 2 par planche A4
  assert.ok(big.includes('size:A4 portrait') && big.includes('name="viewport"'));
  assert.ok(big.includes('189 900 F') && big.includes('151 920 F') && big.includes('-20 %') && big.includes('PROMOTION'));
    // Caractéristiques de la fiche boutique (5 lignes au plus) et photo.
  const withShop = buildPrintDocument({
    formatId: 'big', mode: 'roll', campaign, image: (r) => r.image,
    rows: [{ ...row, image: '/api/prestashop/product-cover/7', features: [
      { name: 'Soutien', value: 'Ferme' }, { name: 'Garantie', value: '5 ans' }, { name: 'Tissu', value: 'Tissu respirant' }, { name: 'Coloris', value: 'Gris' },
      { name: 'Pieds', value: 'Bois' }, { name: 'Origine', value: 'Europe' },
    ] }],
  });
  assert.ok(withShop.includes('Soutien ferme') && withShop.includes('Garantie 5 ans') && withShop.includes('>Tissu respirant<'));
  const { featureText } = await import('../../../public/campagnes/labels.js');
  assert.equal(featureText({ name: 'Hauteur [cm]', value: '23 cm' }), 'Hauteur 23 cm');
  assert.ok(withShop.includes('Pieds bois') && !withShop.includes('Origine europe')); // 5 au plus
  assert.ok(withShop.includes('>210 × 95,5 cm<'));
  assert.ok(withShop.includes('src="/api/prestashop/product-cover/7"'));
  const noPhoto = buildPrintDocument({ formatId: 'big', mode: 'roll', campaign, image: (r) => r.image, photo: false, rows: [{ ...row, image: '/api/prestashop/product-cover/7' }] });
  assert.ok(!noPhoto.includes('product-cover/7') && !noPhoto.includes('<div class="photo">'));
  const plain = buildPrintDocument({ formatId: 'big', mode: 'roll', campaign, rows: [{ ...row, remisePct: 0, family: 'Literie' }] });
  assert.ok(plain.includes('lbl big standard') && plain.includes('>Literie<') && !plain.includes('PROMOTION'));
  // Déstockage (marqué par le serveur) : bandeau jaune « DÉSTOCKAGE », remise exacte.
  const clear = buildPrintDocument({ formatId: 'big', mode: 'roll', campaign, rows: [{ ...row, remisePct: 40.1, clearance: true }] });
  assert.ok(clear.includes('lbl big clearance') && clear.includes('>DÉSTOCKAGE<') && clear.includes('-40,1 %'));
  assert.ok(big.includes('Canapé &lt;3 places&gt;') && !big.includes('<3 places>'));
  // Promo ou déstockage : les deux versions sont préparées, l'aperçu demande laquelle imprimer.
  const { standardVersion } = await import('../../../public/campagnes/labels.js');
  const std = standardVersion(row);
  assert.deepEqual([std.priceTtc, std.discountedTtc, std.remisePct, std.clearance], [189900, 189900, 0, false]); // prix de base, pas le prix promo
  const stdHtml = buildPrintDocument({ formatId: 'big', mode: 'sheet', campaign, rows: [row] }).split('class="v-std"')[1];
  assert.ok(stdHtml.includes('189 900 F') && !stdHtml.includes('151 920 F'));
  const both = buildPrintDocument({ formatId: 'big', mode: 'sheet', campaign, rows: [row, { ...row, remisePct: 0 }] });
  assert.equal((both.match(/class="slot"/g) || []).length, 1);
  assert.ok(both.includes('1 étiquette en promotion ou en déstockage') && both.includes('data-all="std"'));
  assert.ok(!buildPrintDocument({ formatId: 'big', mode: 'sheet', campaign, rows: [{ ...row, remisePct: 0 }] }).includes('id="versions"'));
  const gon = buildPrintDocument({ formatId: 'gondole', mode: 'sheet', rows: expandCopies([row], () => 15), campaign });
  assert.equal((gon.match(/<section class="page f-/g) || []).length, 2); // 14 par planche A4
  const roll = buildPrintDocument({ formatId: 'gondole', mode: 'roll', rows: expandCopies([row], () => 3), campaign });
  assert.ok(roll.includes('size:80mm 40mm'));
  assert.equal((roll.match(/<section class="page f-/g) || []).length, 3);
});

test('reporting : périodes (campagne, fin plafonnée, N-1) et assemblage CMUP pondéré', async () => {
  const { reportPeriods, buildReportSql, chunkRefs, assembleReport } = await import('./report.js');
  const campaign = {
    id: 'c1', name: 'Soldes', startDate: '2026-10-01', endDate: '2026-10-31',
    items: [{ ref: 'a1', name: 'Lampe', remisePct: 20 }, { ref: 'B2', name: 'Table', remisePct: 30 }],
    promotions: [{ remisePct: 20, intitule: 'Soldes -20%', promoId: 12, created: true, refs: ['A1'] }],
  };
  const p = reportPeriods({ campaign, today: '2026-10-10' });
  assert.deepEqual([p.from, p.to, p.days, p.prevFrom, p.prevTo], ['2026-10-01', '2026-10-10', 10, '2026-09-21', '2026-09-30']);
  const n1 = reportPeriods({ campaign, compare: 'n1', today: '2026-12-01' });
  assert.deepEqual([n1.to, n1.prevFrom, n1.prevTo], ['2026-10-31', '2025-10-01', '2025-10-31']);
  assert.ok(reportPeriods({ campaign, from: '2026-10-05', to: '2026-10-01' }).error);
  assert.ok(reportPeriods({ campaign, from: '2026-02-30', to: '2026-03-01' }).error);
  assert.ok(reportPeriods({ campaign, from: '2024-01-01', to: '2026-01-01' }).error);
  assert.equal(reportPeriods({ campaign, today: '2026-09-01' }).upcoming, true);

  const sql = buildReportSql({ table: 'F_DOCLIGNE', dateColumn: 'DO_Date', filterSql: '1=1', refCount: 3 });
  assert.match(sql, /IN \(@r0,@r1,@r2\)/);
  assert.match(sql, /DL_CMUP/);
  assert.deepEqual(chunkRefs([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);

  const report = assembleReport({
    campaign, periods: p,
    rows: [
      { ref: 'A1', depot: 2, period: 'cur', qty: 2, amountHt: 2000, amountTtc: 2220, cost: 1000, qtyCost: 2, docs: 2 },
      { ref: 'A1', depot: 10, period: 'cur', qty: 2, amountHt: 2000, amountTtc: 2220, cost: 1200, qtyCost: 2, docs: 1 },
      { ref: 'A1', depot: 10, period: 'prev', qty: 1, amountHt: 1250, amountTtc: 1388, cost: 0, qtyCost: 0, docs: 1 },
      { ref: 'B2', depot: 10, period: 'cur', kind: 'cmd', qty: 1, amountHt: 900, amountTtc: 999, cost: 400, qtyCost: 1, docs: 1 },
    ],
  });
  const [a1, b2] = report.items;
  assert.equal(a1.ref, 'A1');
  assert.deepEqual(a1.promotion, { intitule: 'Soldes -20%', promoId: 12, created: true });
  assert.deepEqual([a1.cur.qty, a1.cur.amountHt, a1.cur.cost, a1.cur.cmup, a1.cur.docs], [4, 4000, 2200, 550, 3]);
  assert.deepEqual(a1.cur.byDepot, { 2: 2, 10: 2 });
  assert.equal(a1.prev.cmup, null); // aucune ligne avec coût Sage
  assert.equal(a1.prev.costCoverage, 0);
  assert.deepEqual([b2.cur.qty, b2.cur.qtyOrdered, b2.cur.amountOrderedHt, b2.cur.cmup], [1, 1, 900, 400]); // commande non facturée comptée
  assert.equal(a1.cur.qtyOrdered, 0);
  assert.match(sql, /DO_Type IN \(1, 2, 3\)/); // commandes clients
  assert.match(sql, /DL_PieceBC = l\.DO_Piece/); // commande déjà transformée : ignorée
  assert.match(sql, /DL_DateBC/); // datée du jour de la commande
});

test('reporting : articles transférés à la démarque suivante comptés jusqu’à la veille de celle-ci', async () => {
  const { transferredItems, reportQueryGroups, assembleReport } = await import('./report.js');
  const campaign = {
    id: 'm', name: 'Matelas', startDate: '2026-11-07', endDate: '2026-12-06',
    items: [{ ref: 'K1', remisePct: 20 }, { ref: 'K2', remisePct: 20 }],
    promotions: [{ intitule: 'MATELAS -20%', promoId: 136, created: true, refs: ['K1', 'K2'] }],
    overlapTransferred: [
      // Ancien transfert (sans until ni items) : veille du début de la campagne suivante.
      { refs: ['T1', 'T2', 'K1'], toCampaignId: 'next', toName: 'Tout le magasin', at: '2026-11-26T21:44:28.356Z' },
      // Nouveau transfert : until et remise enregistrés.
      { refs: ['T3'], toCampaignId: 'gone', toName: 'Autre', at: '2026-11-20T10:00:00.000Z', until: '2026-11-19', items: [{ ref: 'T3', name: 'Sommier', remisePct: 30 }] },
    ],
  };
  const extra = transferredItems(campaign, (id) => (id === 'next' ? '2026-11-27' : null));
  assert.deepEqual(extra.map((i) => [i.ref, i.transferred.until, i.remisePct]), [['T1', '2026-11-26', 20], ['T2', '2026-11-26', 20], ['T3', '2026-11-19', 30]]);
  assert.deepEqual(extra[0].promotion, { intitule: 'MATELAS -20%', promoId: 136, created: true });
  // Campagne suivante supprimée : date du transfert.
  assert.equal(transferredItems(campaign)[0].transferred.until, '2026-11-26');

  const periods = { from: '2026-11-07', to: '2026-11-27', prevFrom: '2026-10-17', prevTo: '2026-11-06' };
  assert.deepEqual(reportQueryGroups(campaign, periods, extra), [
    { to: '2026-11-27', refs: ['K1', 'K2'] },
    { to: '2026-11-26', refs: ['T1', 'T2'] },
    { to: '2026-11-19', refs: ['T3'] },
  ]);
  // Période demandée plus courte que le transfert : fin de la période.
  assert.deepEqual(reportQueryGroups(campaign, { ...periods, to: '2026-11-10' }, extra).map((g) => g.to), ['2026-11-10']);

  const report = assembleReport({ campaign, periods, extraItems: extra, rows: [{ ref: 'T1', depot: 10, period: 'cur', qty: 3, amountHt: 300, amountTtc: 333, cost: 0, qtyCost: 0, docs: 3 }] });
  assert.deepEqual(report.items.map((i) => i.ref), ['K1', 'K2', 'T1', 'T2', 'T3']);
  const t1 = report.items[2];
  assert.equal(t1.cur.qty, 3);
  assert.equal(t1.transferred.toName, 'Tout le magasin');
  assert.equal(report.items[0].transferred, undefined);
});

test('API reporting : refusé à l’équipe de vente, chiffres pour le gérant', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaigns-report-'));
  const store = createAccessStore({ dataDir: dir });
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'g.test', role: 'gerant', auth: 'local' }, { username: 'v.test', role: 'vendeur', auth: 'local' }] }, 'test');
  const pwd = `Test-${Math.random().toString(36).slice(2)}-Pwd`;
  store.setPassword('g.test', pwd, 'test');
  store.setPassword('v.test', pwd, 'test');
  const queries = [];
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null,
    runReportingQuery: async (q, params) => {
      queries.push(params);
      return [{ ref: 'A1', depot: 2, period: 'cur', qty: 3, amountHt: 3000, amountTtc: 3330, cost: 1500, qtyCost: 3, docs: 3 }];
    },
    isReportingEnabled: () => true,
    salesLinesTable: 'F_DOCLIGNE', salesDateColumn: 'DO_Date', salesFilterSql: '1=1',
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const login = async (username) => (await call('/auth/login', { method: 'POST', body: { username, password: pwd } })).headers.get('set-cookie').split(';')[0];
  try {
    const g = await login('g.test');
    const c = (await (await call('/', { method: 'POST', cookie: g, body: { name: 'Test', startDate: '2026-01-05', endDate: '2026-01-11', status: 'validated', items: [{ ref: 'A1', remisePct: 20 }] } })).json()).campaign;
    const r = await call(`/${c.id}/report?compare=n1`, { cookie: g });
    assert.equal(r.status, 200);
    const json = await r.json();
    assert.equal(json.items[0].cur.cmup, 500);
    assert.deepEqual([queries[0].from, queries[0].to, queries[0].prevFrom, queries[0].r0], ['2026-01-05', '2026-01-11', '2025-01-05', 'A1']);
    assert.equal((await call(`/${c.id}/report?from=2026-01-10&to=2026-01-01`, { cookie: g })).status, 400);
    const v = await login('v.test');
    assert.equal((await call(`/${c.id}/report`, { cookie: v })).status, 403);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reporting (page) : lignes, CMUP de repli, ventes par magasin, totaux et colonnes', async () => {
  const { buildReportRows, reportTotals, sanitizeColumnKeys, moveColumn, DEFAULT_REPORT_COLUMNS, reportColumn } = await import('../../../public/campagnes/report.js');
  const report = { items: [
    { ref: 'A1', remisePct: 20, promotion: { intitule: 'Soldes -20%' }, cur: { qty: 4, amountHt: 4000, amountTtc: 4440, cmup: 550, docs: 3, byDepot: { 2: 3, 6: 1 } }, prev: { qty: 2, amountHt: 2500 } },
    { ref: 'B2', remisePct: 30, cur: { qty: 2, amountHt: 1000, amountTtc: 1110, cmup: null, docs: 2, byDepot: { 10: 2 } }, prev: { qty: 0, amountHt: 0 } },
    { ref: 'C3', remisePct: 30, cur: { qty: 1, amountHt: 500, cmup: null, byDepot: {} }, prev: {} },
  ] };
  const products = new Map([
    ['A1', { ref: 'A1', name: 'Lampe', family: 'Luminaire', priceTtc: 11100, costHt: 600, stock: 6 }],
    ['B2', { ref: 'B2', name: 'Table', family: 'Mobilier', priceTtc: 5550, costHt: 200, stock: 0 }],
  ]);
  const rows = buildReportRows(report, products, { 2: 'normandie', 10: 'magenta' });
  const [a, b, c] = rows;
  assert.deepEqual([a.cmup, a.cmupSource, a.cost, a.margin, a.marginPct], [550, 'ventes', 2200, 1800, 45]);
  assert.deepEqual([a.salesByDepot.normandie, a.salesOther, a.evolQty, a.evolAmount, a.sellThrough], [3, 1, 100, 60, 40]);
  assert.equal(a.discountedTtc, 8880);
  assert.deepEqual([b.cmup, b.cmupSource, b.margin, b.evolQty], [200, 'fiche', 600, null]); // repli sur le CMUP de la fiche
  assert.deepEqual([c.cmup, c.margin, c.name], [null, null, 'C3']); // produit inconnu, coût inconnu
  const t = reportTotals(rows);
  assert.deepEqual([t.qty, t.amountHt, t.cost, t.margin, t.missingCost, t.sold], [7, 5500, 2600, 2400, 1, 3]);
  assert.equal(t.marginPct, 48); // 2400 / 5000 (CA des produits au coût connu)
  assert.equal(t.cmup, null); // un produit vendu sans coût : pas de CMUP global
  assert.equal(reportColumn('sales_normandie').total(t), 3);
  assert.deepEqual(sanitizeColumnKeys(['qty', 'inconnue', 'qty', 'cmup']), ['qty', 'cmup']);
  assert.deepEqual(sanitizeColumnKeys('n’importe quoi'), DEFAULT_REPORT_COLUMNS);
  assert.deepEqual(moveColumn(['a', 'b', 'c'], 'c', -1), ['a', 'c', 'b']);
  assert.deepEqual(moveColumn(['a', 'b'], 'a', -1), ['a', 'b']);
});

test('reporting : formules (syntaxe, erreurs, boucles) et colonnes personnalisées', async () => {
  const { compileFormula, evalFormula, formulaOrder } = await import('../../../public/campagnes/formula.js');
  const { buildReportRows, reportTotals, buildCustomColumns, applyCustomColumns, customTotals } = await import('../../../public/campagnes/report.js');
  const keys = { 'ca ht': 'amountHt', 'qte vendue': 'qty' };
  const resolve = (n) => keys[n.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()] || null;
  const f = compileFormula('([CA HT] / [Qté vendue]) - 10 % * 2,5', resolve);
  assert.deepEqual(f.refs, ['amountHt', 'qty']);
  assert.equal(evalFormula(f.ast, (k) => ({ amountHt: 1000, qty: 4 })[k]), 249.75);
  assert.equal(evalFormula(f.ast, (k) => ({ amountHt: 1000, qty: 0 })[k]), null); // division par zéro : vide
  assert.match(compileFormula('[CA HT] /', resolve).error, /incomplète/);
  assert.match(compileFormula('[Inconnue] * 2', resolve).error, /inconnue/);
  assert.match(compileFormula('alert(1)', resolve).error, /inattendu/); // aucun code exécuté
  assert.deepEqual([...formulaOrder({ a: ['b'], b: ['a'], c: ['d'], d: [] }).cyclic].sort(), ['a', 'b']);
  assert.deepEqual(formulaOrder({ a: ['b'], b: ['a'], c: ['d'], d: [] }).order, ['d', 'c']); // le reste reste calculable

  const built = buildCustomColumns([
    { id: 'pm', label: 'Prix moyen', kind: 'formula', formula: '[CA HT] / [Qté vendue]', format: 'money', total: 'formula' },
    { id: 'obj', label: 'Objectif', kind: 'number', format: 'int', total: 'sum' },
    { id: 'att', label: 'Atteinte', kind: 'formula', formula: '[Qté vendue] / [Objectif] * 100', format: 'pct', total: 'formula' },
    { id: 'ecart', label: 'Écart', kind: 'formula', formula: '[Qté vendue] - [Qté comparaison]', format: 'int', total: 'sum' },
    { id: 'note', label: 'Commentaire', kind: 'text' },
    { id: 'x1', label: 'Boucle 1', kind: 'formula', formula: '[Boucle 2]' }, { id: 'x2', label: 'Boucle 2', kind: 'formula', formula: '[Boucle 1]' },
  ]);
  assert.match(built.byKey.get('c:x1').error, /boucle/);
  const rows = applyCustomColumns(buildReportRows({ items: [
    { ref: 'A', cur: { qty: 4, amountHt: 1000 }, prev: { qty: 1 } }, { ref: 'B', cur: { qty: 1, amountHt: 500 }, prev: { qty: 3 } },
  ] }), built, { A: { obj: 8, note: 'vitrine' } });
  assert.deepEqual(rows.map((r) => [r.custom.pm, r.custom.att, r.custom.ecart, r.custom.note ?? null]), [[250, 50, 3, 'vitrine'], [500, null, -2, null]]);
  const t = reportTotals(rows);
  assert.deepEqual(customTotals(rows, t, built), { pm: 300, obj: 8, att: 62.5, ecart: 1 }); // 1500 / 5, pas 250 + 500
});

test('API reporting : colonnes partagées, saisie par cellule, droits et export Excel', async () => {
  const { default: express } = await import('express');
  const { default: ExcelJS } = await import('exceljs');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaigns-custom-'));
  const store = createAccessStore({ dataDir: dir });
  store.save({ roles: DEFAULT_ROLES, users: [{ username: 'g.test', role: 'gerant', auth: 'local' }, { username: 'l.test', role: 'lecture', auth: 'local' }, { username: 'v.test', role: 'vendeur', auth: 'local' }] }, 'test');
  const pwd = `Test-${Math.random().toString(36).slice(2)}-Pwd`;
  ['g.test', 'l.test', 'v.test'].forEach((u) => store.setPassword(u, pwd, 'test'));
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({
    dataDir: dir, isServerLocal: () => false, resolveSession: () => null, runReportingQuery: async () => [], isReportingEnabled: () => true,
    salesLinesTable: 'F_DOCLIGNE', salesDateColumn: 'DO_Date', salesFilterSql: '1=1',
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/campaigns`;
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const login = async (username) => (await call('/auth/login', { method: 'POST', body: { username, password: pwd } })).headers.get('set-cookie').split(';')[0];
  try {
    const g = await login('g.test'); const l = await login('l.test'); const v = await login('v.test');
    const c = (await (await call('/', { method: 'POST', cookie: g, body: { name: 'Été', startDate: '2026-01-05', endDate: '2026-01-11', status: 'validated', items: [{ ref: 'A1', remisePct: 20 }] } })).json()).campaign;
    const put = await call('/report/columns', { method: 'PUT', cookie: g, body: { columns: [
      { label: 'Objectif [qté]', kind: 'number', format: 'int' }, { label: 'Prix moyen', kind: 'formula', formula: '[CA HT] / [Qté vendue]', format: 'money' }, { label: 'Note', kind: 'text' }, { label: '' },
    ] } });
    assert.equal(put.status, 200);
    const cols = (await put.json()).columns;
    assert.deepEqual(cols.map((x) => [x.label, x.kind, x.total ?? null]), [['Objectif qté', 'number', 'sum'], ['Prix moyen', 'formula', 'formula'], ['Note', 'text', null]]);
    const [obj, pm, note] = cols;
    assert.equal((await call(`/${c.id}/report/values`, { method: 'PUT', cookie: g, body: { ref: 'a1', columnId: obj.id, value: '1 250,5' } })).status, 200);
    assert.equal((await call(`/${c.id}/report/values`, { method: 'PUT', cookie: g, body: { ref: 'A1', columnId: note.id, value: 'Vitrine' } })).status, 200);
    assert.equal((await call(`/${c.id}/report/values`, { method: 'PUT', cookie: g, body: { ref: 'A1', columnId: obj.id, value: 'abc' } })).status, 400);
    assert.equal((await call(`/${c.id}/report/values`, { method: 'PUT', cookie: g, body: { ref: 'A1', columnId: pm.id, value: '3' } })).status, 400); // formule : pas de saisie
    // Lecture seule : voit les colonnes et valeurs, ne peut rien modifier.
    const seen = await (await call(`/${c.id}/report/custom`, { cookie: l })).json();
    assert.deepEqual([seen.canEdit, seen.values.A1], [false, { [obj.id]: 1250.5, [note.id]: 'Vitrine' }]);
    assert.equal((await call(`/${c.id}/report/values`, { method: 'PUT', cookie: l, body: { ref: 'A1', columnId: note.id, value: 'x' } })).status, 403);
    assert.equal((await call('/report/columns', { method: 'PUT', cookie: l, body: { columns: [] } })).status, 403);
    assert.equal((await call(`/${c.id}/report/custom`, { cookie: v })).status, 403);
    assert.equal((await call(`/${c.id}/report.xlsx`, { method: 'POST', cookie: v, body: {} })).status, 403);
    // Suppression d'une colonne de saisie : ses valeurs disparaissent.
    await call('/report/columns', { method: 'PUT', cookie: g, body: { columns: [pm, note] } });
    assert.deepEqual((await (await call(`/${c.id}/report/custom`, { cookie: g })).json()).values.A1, { [note.id]: 'Vitrine' });
    // Export Excel : en-tête, formats (montant, %), totaux.
    const x = await call(`/${c.id}/report.xlsx`, { method: 'POST', cookie: g, body: {
      title: 'Été · résultats', subtitle: 'du 05/01 au 11/01',
      columns: [{ label: 'Référence', type: 'text' }, { label: 'CA HT', type: 'money' }, { label: 'Taux de marge', type: 'pct' }, { label: 'Note', type: 'text' }],
      rows: [['A1', 3000, 45.5, 'Vitrine'], ['B2', null, null, null]], totals: ['Total', 3000, 45.5, ''],
    } });
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
    const ws = wb.getWorksheet('Reporting');
    assert.equal(ws.getCell('A1').value, 'Été · résultats');
    assert.deepEqual([ws.getCell('A4').value, ws.getCell('B5').value, ws.getCell('C5').value, ws.getCell('D5').value], ['Référence', 3000, 0.455, 'Vitrine']);
    assert.equal(ws.getColumn(3).numFmt, '0.0%');
    assert.equal(ws.getCell('A7').value, 'Total');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('administration : connexion requise, rôles chargés, création puis connexion du nouveau compte', async () => {
  const { default: express } = await import('express');
  const { createCampaignsRouter } = await import('./router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-admin-'));
  const access = createAccessStore({ dataDir: dir });
  access.save({ roles: DEFAULT_ROLES, users: [{ username: 'admin.test', role: 'admin', auth: 'local' }] }, 'test');
  access.setPassword('admin.test', 'AdminTest-2026!', 'test');
  const app = express();
  app.use('/api/campaigns', createCampaignsRouter({ dataDir: dir, isServerLocal: () => false, resolveSession: () => null }));
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port + '/api/campaigns';
  const call = (p, { method = 'GET', body, cookie } = {}) => fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  try {
    assert.equal((await call('/admin/access')).status, 401);
    assert.equal((await call('/admin/access', { method: 'PUT', body: { roles: {}, users: [] } })).status, 401);
    const login = await call('/auth/login', { method: 'POST', body: { username: 'admin.test', password: 'AdminTest-2026!' } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const response = await call('/admin/access', { cookie });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.roles.gerant.label, 'Gérant');
    assert.equal(data.roles.vendeur.label, 'Équipe de vente');
    const saved = await call('/admin/access', { method: 'PUT', cookie, body: {
      roles: data.roles, users: [...data.users, { username: 'nouveau.test', role: 'vendeur', auth: 'local', active: true }],
    } });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).users.find(u => u.username === 'nouveau.test').role, 'vendeur');
    assert.equal((await call('/admin/users/nouveau.test/password', { method: 'POST', cookie, body: { password: 'NouveauTest-2026!' } })).status, 200);
    const createdLogin = await call('/auth/login', { method: 'POST', body: { username: 'nouveau.test', password: 'NouveauTest-2026!' } });
    assert.equal(createdLogin.status, 200);
    const createdCookie = createdLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await (await call('/me', { cookie: createdCookie })).json()).role, 'vendeur');
    assert.equal((await call('/admin/access', { cookie: createdCookie })).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('étiquettes : dégriffé (% ou F sur le prix de base) et modèles promo / déstockage / dégriffé pour tous les formats', async () => {
  const { applyDegriffe, isDegriffe, isSpecial, labelKind, buildPrintDocument } = await import('../../../public/campagnes/labels.js');
  const eros = { ref: '320009', name: 'Matelas Eros 140x190cm', priceTtc: 42900, remisePct: 20, discountedTtc: 34320 };
  const pct = applyDegriffe({ ...eros, degriffe: { mode: 'pct', value: 30 } });
  assert.deepEqual([pct.discountedTtc, pct.remisePct], [30030, 30]); // sur 42 900, promo Sage non cumulée
  const amount = applyDegriffe({ ...eros, degriffe: { mode: 'amount', value: 10000 } });
  assert.deepEqual([amount.discountedTtc, amount.remisePct], [32900, 23.31]);
  assert.ok(!isDegriffe({ ...eros, degriffe: { mode: 'pct', value: 100 } }) && !isDegriffe({ ...eros, degriffe: { mode: 'pct', value: 0 } }));
  const deg = { ...eros, degriffe: { mode: 'amount', value: 10000 } };
  assert.ok(!isSpecial(deg) && isSpecial(eros)); // pas de bascule promo ⇄ standard pour un dégriffé
  assert.deepEqual([labelKind(deg), labelKind({ ...eros, clearance: true }), labelKind(eros), labelKind({ ...eros, remisePct: 0, discountedTtc: 42900 })], ['deg', 'clearance', 'promo', '']);
  for (const formatId of ['big', 'gondole', 'shelf', 'barcode']) {
    const html = buildPrintDocument({ formatId, mode: 'sheet', campaign: { name: 'T' }, rows: [deg] });
    assert.ok(html.includes('DÉGRIFFÉ') && !html.includes('class="slot"'), formatId);
    assert.ok(html.includes(formatId === 'barcode' ? '32 900' : '32 900 F'), formatId);
    const clear = buildPrintDocument({ formatId, mode: 'sheet', campaign: { name: 'T' }, rows: [{ ...eros, clearance: true }] });
    assert.ok(clear.includes('DÉSTOCKAGE') && clear.includes('class="slot"'), formatId); // promo / déstockage : version standard au choix
  }
  // Modèle d'expo : même remise que le dégriffé, mention et affiche dédiées.
  const expo = { ...eros, degriffe: { mode: 'pct', value: 30, expo: true } };
  assert.equal(labelKind(expo), 'expo');
  for (const formatId of ['big', 'gondole', 'shelf', 'barcode']) {
    const html = buildPrintDocument({ formatId, mode: 'sheet', campaign: { name: 'T' }, rows: [expo] });
    assert.ok(html.includes(formatId === 'big' ? 'Exemplaire unique' : 'MODÈLE EXPO') && html.includes('30 030') && !html.includes('DÉGRIFFÉ'), formatId);
  }
  const shelf = buildPrintDocument({ formatId: 'shelf', mode: 'sheet', campaign: { name: 'T' }, rows: [eros] });
  assert.ok(shelf.includes('lbl sh k-promo') && shelf.includes('>PROMO<') && shelf.includes('lbl sh"'));
});

test('étiquettes : avec ou sans prix, choisi dans l’aperçu ou fixé par la ligne', async () => {
  const { buildPrintDocument } = await import('../../../public/campagnes/labels.js');
  const eros = { ref: '320009', name: 'Matelas Eros', priceTtc: 42900, remisePct: 20, discountedTtc: 34320 };
  const barcode = (ref) => `<svg data-ref="${ref}"></svg>`;
  const body = (html) => html.slice(html.indexOf('<section'), html.lastIndexOf('</section>'));
  const noPrice = { noPrice: true };
  const rows = [{ ...eros, ...noPrice }, { ...eros, ...noPrice, clearance: true }, { ...eros, ...noPrice, degriffe: { mode: 'amount', value: 10000 } }];
  for (const formatId of ['big', 'gondole', 'shelf', 'barcode']) {
    const fixed = body(buildPrintDocument({ formatId, mode: 'sheet', campaign: { name: 'T' }, rows, barcode }));
    assert.equal((fixed.match(/<svg data-ref="320009">/g) || []).length, 3, formatId);
    assert.ok(!/42.900|34.320|32.900|PROMO|DÉSTOCKAGE|DÉGRIFFÉ|-20 %|class="slot"/.test(fixed), formatId);
    // Aperçu : pastille par étiquette et choix global, prix affiché au départ.
    const html = buildPrintDocument({ formatId, mode: 'sheet', campaign: { name: 'T' }, rows: [eros, { ...eros, remisePct: 0, discountedTtc: 42900 }], barcode, priceChoice: true });
    assert.equal((html.match(/data-p="1"><div class="slot-tools">/g) || []).length, 2, formatId);
    assert.equal((html.match(/<button type="button" class="slot-toggle" data-toggle="p"/g) || []).length, 2, formatId);
    assert.equal((html.match(/data-toggle="v" aria/g) || []).length, 1, formatId); // promo seulement
    assert.ok(html.includes('data-price="0">Sans prix') && html.includes('function syncAll'), formatId);
  }
  assert.ok(!buildPrintDocument({ formatId: 'big', mode: 'sheet', campaign: { name: 'T' }, rows: [eros] }).includes('<div id="prices">'));
});
