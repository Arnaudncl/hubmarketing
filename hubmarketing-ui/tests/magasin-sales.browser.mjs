// Run with PLAYWRIGHT_MODULE pointing to an installed Playwright package, or install it in the test environment.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve('public');
const documents = [];
const article = { ref: 'ARTICLE01', name: 'Table de démonstration', priceTtc: 12000, priceIsTtc: true, remisePct: 0, stocks: { NORMANDIE: 5 } };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let data;
    const read = async () => { let body = ''; for await (const c of req) body += c; return JSON.parse(body || '{}'); };
    if (url.pathname === '/api/inventaire/me') data = { username: 'vendeur.test', displayName: 'Vendeur test', roleLabel: 'Équipe de vente', permissions: ['inventory.count', 'sales.create'], depots: ['NORMANDIE'], statuses: {} };
    else if (url.pathname === '/api/inventaire/') data = { rows: [] };
    else if (url.pathname === '/api/inventaire/articles') data = { rows: [article] };
    else if (url.pathname === '/api/inventaire/sales/status') data = { ok: true, salesVersion: 1, database: 'TEST' };
    else if (url.pathname === '/api/inventaire/sales/sellers') data = { rows: [{ code: 'VENDEUR TEST' }] };
    else if (url.pathname === '/api/inventaire/sales/clients') data = { rows: [{ code: 'CLIENT01', name: 'Client de démonstration', city: 'Nouméa' }] };
    else if (url.pathname === '/api/inventaire/sales/documents' && req.method === 'POST') {
      data = { ...await read(), id: 'document-test', status: 'draft', createdAt: new Date().toISOString() }; documents.unshift(data);
    } else if (url.pathname === '/api/inventaire/sales/documents') data = { rows: documents };
    else if (url.pathname === '/api/inventaire/sales/documents/document-test/send') {
      const d = documents[0];
      d.status = 'sent'; d.result = { piece: 'DE-TEST-001', totalHt: 33962, totalTtc: 36000 };
      data = d;
    } else if (url.pathname === '/api/inventaire/sales/documents/document-test') data = documents[0];
    if (data !== undefined) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); return; }
    const vendors = [['/campagnes/vendor/fontawesome/', path.resolve('node_modules/@fortawesome/fontawesome-free')], ['/campagnes/vendor/jsbarcode/', path.resolve('node_modules/jsbarcode/dist')]];
    const vendor = vendors.find(([prefix]) => url.pathname.startsWith(prefix));
    const allowedRoot = vendor ? vendor[1] : root;
    const relative = vendor ? url.pathname.slice(vendor[0].length) : '.' + url.pathname;
    const file = path.resolve(allowedRoot, decodeURIComponent(relative));
    if (!file.startsWith(allowedRoot + path.sep)) { res.writeHead(403).end(); return; }
    const content = await fs.readFile(file);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream'); res.end(content);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/inventaire/index.html');
  await page.locator('#navSale').click();
  await page.locator('[data-sale-field="sellerCode"]').selectOption('VENDEUR TEST');
  await page.locator('#saleClientQuery').fill('Client');
  await page.locator('[data-sale="clients"]').click();
  await page.locator('[data-sale="client"]').click();
  await page.locator('#saleArticleQuery').fill('ARTICLE01');
  await page.locator('[data-sale="articles"]').click();
  await page.locator('[data-sale="article"]').click();
  await page.locator('[data-sale-field="quantity"]').fill('3');
  await page.locator('[data-sale-field="quantity"]').press('Tab');
  await page.locator('[data-sale="save"]').click();
  await page.getByText('Brouillon', { exact: true }).waitFor();
  assert.equal(documents[0].lines[0].quantity, 3);
  assert.equal(documents[0].lines[0].discountPercent, null);
  assert.equal(documents[0].clientCode, 'CLIENT01');
  await page.locator('[data-sale="send"]').click();
  await page.getByRole('button', { name: 'Confirmer l’envoi', exact: true }).click();
  await page.getByText('DE-TEST-001', { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('[data-sale="send"]').isDisabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.waitForFunction(() => !document.querySelector('.toast'));
  await page.evaluate(() => window.scrollTo(0, 0));
  await fs.mkdir('exports/verification-magasin', { recursive: true });
  await page.screenshot({ path: 'exports/verification-magasin/vente-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: 'exports/verification-magasin/vente-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 320, height: 700 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.setViewportSize({ width:390, height:844 });
  await page.locator('[data-tab="suivi"]').click();
  await page.locator('[data-act="sale-open"]').click();
  await page.getByText('DE-TEST-001', { exact:true }).waitFor();
  await page.locator('[data-sale="new"]').click();
  await page.getByRole('button', {name:'Nouveau document',exact:true}).last().click();
  await page.locator('[data-tab="stock"]').click();
  await page.locator('#q').fill('ARTICLE01'); await page.locator('#q').press('Enter');
  await page.locator('[data-act="add-sale"]').click();
  await page.locator('#btnSale').click();
  assert.equal(await page.locator('[data-sale-field="quantity"]').inputValue(),'1');
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('.dot').evaluate(e=>getComputedStyle(e).animationName),'none');
  assert.equal(await page.locator('#navDirection').isHidden(),true);
  assert.equal(await page.locator('.brand-letter').evaluate(e=>{const a=e.getBoundingClientRect(),b=e.parentElement.getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom}),true);
  await page.locator('[data-tab="stock"]').click();
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.waitForFunction(()=>!document.querySelector('.toast'));
  await page.screenshot({path:'exports/verification-magasin/stock-mobile.png',fullPage:true});
  assert.deepEqual(errors, []);
  console.log('OK mobile + desktop : vente, suivi, reprise du document, ajout depuis Stock et mouvements réduits. Pièce et totaux Sage simulés. Aucune écriture Sage réelle.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
