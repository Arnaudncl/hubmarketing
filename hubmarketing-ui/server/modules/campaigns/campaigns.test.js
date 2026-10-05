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
  hashPassword, verifyPassword, signSession, verifySession, publicAccess, createAccessStore,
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
  assert.deepEqual(access.roles.x.permissions, ['view']);
  assert.equal(access.users[0].role, 'lecture');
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
