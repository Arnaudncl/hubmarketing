// Étiquettes d'une campagne imprimées depuis House Store, données fictives : node tests/etiquettes-campagne.browser.mjs [dossier captures]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createRequire } from 'node:module';
import { createCampaignsRouter } from '../server/modules/campaigns/router.js';
import { createAccessStore, DEFAULT_ROLES } from '../server/modules/campaigns/access.js';
import { createCampaignStore } from '../server/modules/campaigns/store.js';
import { createInventoryRouter } from '../server/modules/inventory/router.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const shots = process.argv[2];
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'etiquettes-campagne-'));
createAccessStore({ dataDir: dir }).save({ roles: DEFAULT_ROLES, users: [{ username: 'essai', role: 'vendeur', auth: 'windows' }] }, 'essai');
const store = createCampaignStore({ dataDir: dir });
const item = (ref, name, priceTtc, remisePct) => ({ ref, name, remisePct, snapshot: { stock: 5, priceTtc, discountedTtc: Math.round(priceTtc * (1 - remisePct / 100)) } });
const camp = store.create({ name: 'Soldes test', startDate: day(5), endDate: day(20), status: 'validated', notes: '', items: [item('T1001', 'Table acacia', 45900, 20), item('L2001', 'Parure de lit', 9900, 30), item('C3001', 'Canapé lin', 149000, 0)] }, 'essai');
store.create({ name: 'Brouillon caché', startDate: day(1), endDate: day(9), status: 'draft', notes: '', items: [] }, 'essai');

const app = express();
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}`;
const campaigns = createCampaignsRouter({ dataDir: dir, internalApiBase: url, resolveSession: () => ({ username: 'essai', mode: 'password' }), isReportingEnabled: () => false, runReportingQuery: async () => [], salesLinesTable: 'V', salesDateColumn: 'D', salesFilterSql: '1=1', createPromotionsBatch: async () => { throw new Error('non'); } });
app.use('/api/campaigns', campaigns);
// Fiches Sage du jour : aucune promotion en cours, la remise ne peut venir que de la campagne.
const article = (ref, name, priceTtc) => ({ ref, name, family: 'DÉMO', priceTtc, remisePct: 0, discountedTtc: priceTtc, stocks: {}, gammes: [] });
const ARTICLES = [article('T1001', 'Table acacia', 45900), article('L2001', 'Parure de lit', 9900), article('C3001', 'Canapé lin', 149000)];
app.get('/api/inventaire/articles', (q, r) => r.json({ rows: ARTICLES.filter((a) => a.ref === q.query.q) }));
app.use('/api/inventaire', createInventoryRouter({ dataDir: dir, identify: (r) => campaigns.identify(r), runQuery: async () => [], runReportingQuery: async () => [], isReportingEnabled: () => false }));
for (const [n, s] of [['fontawesome', '@fortawesome/fontawesome-free'], ['jsbarcode', 'jsbarcode/dist']]) app.use(`/campagnes/vendor/${n}`, express.static(fileURLToPath(new URL(`../node_modules/${s}`, import.meta.url))));
app.get('/campagne', (_q, r) => r.sendFile(path.join(PUBLIC, 'campagnes/index.html')));
app.get('/inventaire', (_q, r) => r.sendFile(path.join(PUBLIC, 'inventaire/index.html')));
app.use(express.static(PUBLIC));

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  for (const [format, viewport] of [['pc', { width: 1366, height: 900 }], ['tel', { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = (n) => shots && page.screenshot({ path: path.join(shots, `${format}-${n}.png`), fullPage: true });
    // 1. Campagnes : plus d'onglet Étiquettes, un lien vers House Store.
    await page.goto(`${url}/campagne?campaign=${camp.id}`);
    const link = page.locator('[data-labels-link]');
    await link.waitFor();
    assert.equal(await page.locator('[data-tab=labels]').count(), 0);
    await shot('1-campagnes');
    await link.click();
    // 2. House Store : campagne chargée, articles remisés seulement.
    const lines = page.locator('article.item');
    await lines.first().waitFor();
    assert.equal(await lines.count(), 2);
    assert.match((await lines.first().innerText()).replace(/\s/g, ' '), /36 720/);
    assert.match(await page.locator('#view').innerText(), /Ne posez pas ces étiquettes avant le/);
    await page.reload();
    assert.equal(await lines.count() || (await lines.first().waitFor(), await lines.count()), 2);
    // 3. Bouton « Charger une campagne » : sans doublon ; article non remisé en option ; brouillon absent.
    await page.locator('[data-act=load-campaign]').click();
    await page.locator('[data-campaign]').waitFor();
    assert.equal(await page.locator('[data-campaign]').count(), 1);
    await shot('2-choix');
    await page.locator('#campAll').check();
    await page.locator('[data-campaign]').click();
    await page.locator('.modal').waitFor({ state: 'detached' });
    assert.equal(await lines.count(), 3);
    await shot('3-liste');
    // 4. Aperçu : la relecture Sage n'écrase pas le prix de la campagne.
    const popup = format === 'pc' ? context.waitForEvent('page') : null;
    await page.locator('[data-act=print]').click();
    const preview = popup ? await popup : page.frameLocator('#labelsPrintFrame');
    const layer = popup ? preview : (await page.locator('#labelsPrintFrame iframe').count() ? page.frameLocator('#labelsPrintFrame iframe') : null);
    if (layer) {
      await layer.locator('.lbl.gon').first().waitFor({ state: 'attached' });
      assert.match((await layer.locator('body').innerText()).replace(/\s/g, ' '), /36 720/);
      if (popup && shots) await preview.screenshot({ path: path.join(shots, `${format}-4-apercu.png`) });
    }
    assert.deepEqual(errors, []);
    // 5. Ancien lien
    await page.goto(`${url}/campagne?tab=labels`);
    await page.waitForURL(/\/inventaire\/\?tab=etiquettes/);
    await context.close();
    console.log(`${format} : OK`);
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await fs.rm(dir, { recursive: true, force: true });
}
