// Onglets de House Store masqués par rôle, données fictives : node tests/onglets-magasin.browser.mjs [dossier captures]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createRequire } from 'node:module';
import { createCampaignsRouter } from '../server/modules/campaigns/router.js';
import { createAccessStore } from '../server/modules/campaigns/access.js';
import { createInventoryRouter } from '../server/modules/inventory/router.js';
import { createDockRouter } from '../server/modules/dock/router.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const shots = process.argv[2];
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onglets-magasin-'));
const access = createAccessStore({ dataDir: dir });
const base = access.get();
access.save({ ...base, users: [{ username: 'essai', displayName: 'Essai', role: 'gerant', auth: 'windows' }] }, 'essai');
const setTabs = (role, keys) => {
  const a = access.get();
  a.users[0].role = role;
  if (keys) a.roles[role].permissions = [...a.roles[role].permissions.filter((p) => !['stock.view', 'labels.view', 'inventory.view', 'dock.view', 'docs.view'].includes(p)), ...keys];
  access.save(a, 'essai');
};

const app = express();
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}`;
const campaigns = createCampaignsRouter({ dataDir: dir, internalApiBase: url, resolveSession: () => ({ username: 'essai', mode: 'password' }), isReportingEnabled: () => false, runReportingQuery: async () => [], salesLinesTable: 'V', salesDateColumn: 'D', salesFilterSql: '1=1', createPromotionsBatch: async () => { throw new Error('non'); } });
app.use('/api/campaigns', campaigns);
const rows = [{ ref: 'T1001', name: 'Table acacia', family: 'DÉMO', priceTtc: 45900, remisePct: 0, discountedTtc: 45900, stocks: {}, gammes: [], priceIsTtc: true }];
app.get('/api/inventaire/articles', (_q, r) => r.json({ rows }));
app.use('/api/inventaire', createInventoryRouter({ dataDir: dir, identify: (r) => campaigns.identify(r), runQuery: async () => [], runReportingQuery: async () => [], isReportingEnabled: () => false, sageSalesApi: { status: async () => ({ ok: false }) } }));
app.use('/api/dock', createDockRouter({ dataDir: dir, identify: (r) => campaigns.identify(r), runQuery: async () => [], sage: { mode: 'demo', status: async () => ({ ok: true }) } }));
app.use('/campagnes/vendor/fontawesome', express.static(fileURLToPath(new URL('../node_modules/@fortawesome/fontawesome-free', import.meta.url))));
app.get('/inventaire', (_q, r) => r.sendFile(path.join(PUBLIC, 'inventaire/index.html')));
app.use(express.static(PUBLIC));

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
const errors = [];
const open = async (query, width = 1280) => {
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await context.addInitScript(() => { try { localStorage.setItem('hi-tour-store', 'done'); } catch { /* rien */ } });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}/inventaire${query}`);
  await page.waitForFunction(() => /Essai/.test(document.querySelector('#who')?.textContent || ''));
  await page.waitForTimeout(500);
  return { page, tabs: await page.evaluate(() => [...document.querySelectorAll('.bottomnav button[data-tab]')].filter((b) => !b.hidden).map((b) => b.dataset.tab)), on: await page.evaluate(() => document.querySelector('.bottomnav button.on')?.dataset.tab) };
};
const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
try {
  let r = await open('');
  assert.deepEqual(r.tabs, ['stock', 'vente', 'etiquettes', 'inventaires', 'dock', 'suivi', 'direction']);
  assert.equal((await r.page.locator('#navDock').innerText()).trim(), 'Transfert');
  await shot(r.page, 'onglets-tous');

  setTabs('gerant', ['stock.view', 'docs.view']);
  for (const width of [1280, 390]) {
    r = await open('', width);
    assert.deepEqual(r.tabs, ['stock', 'vente', 'suivi', 'direction']);
    assert.equal(await r.page.locator('#btnLabels:visible, #btnInventory:visible, [data-act="open-labels"], [data-act="add-label"]').count(), 0);
    await shot(r.page, `onglets-masques-${width}`);
  }
  // Un ancien lien ou une notification ne rouvre pas un onglet masqué.
  for (const tab of ['dock', 'etiquettes', 'inventaires']) assert.equal((await open(`?tab=${tab}`)).on, 'stock', tab);
  await r.page.locator('.bottomnav [data-tab="suivi"]').click();
  assert.equal(await r.page.getByText('Aucun inventaire.').count(), 0);

  // Stock masqué : l'écran s'ouvre sur le premier onglet restant.
  setTabs('gerant', []);
  r = await open('');
  assert.deepEqual([r.tabs, r.on], [['vente', 'direction'], 'vente']);
  assert.equal(await r.page.locator('#fabSearch:visible').count(), 0);
  setTabs('lecture', []);
  { const a = access.get(); a.roles.lecture.applications.store = true; access.save(a, 'essai'); }
  r = await open('');
  assert.deepEqual(r.tabs, []);
  assert.equal(await r.page.getByText('Aucun onglet de House Store').count(), 1);

  setTabs('gerant', ['dock.view']);
  r = await open('?tab=dock');
  assert.deepEqual([r.tabs.includes('dock'), r.tabs.includes('etiquettes'), r.on], [true, false, 'dock']);

  setTabs('admin');
  assert.equal((await open('')).tabs.length, 7);
  assert.deepEqual(errors, []);
  console.log('Onglets House Store : OK');
} finally {
  await browser.close();
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
}
