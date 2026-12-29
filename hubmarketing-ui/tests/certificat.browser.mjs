// Page /certificat (Android, iPhone, PC) et son ouverture sans redirection HTTPS :
//   node tests/certificat.browser.mjs [dossier captures]
// Les routes et la redirection du port 80 sont celles de server/index.js, relues dans le source.
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const source = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const shots = process.argv[2];
const cut = (from, to) => {
  const a = source.indexOf(from);
  const b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `introuvable dans server/index.js : ${from}`);
  return source.slice(a, b);
};

const app = express();
const sendWebDistFile = (res, file) => { res.setHeader('Content-Type', 'application/x-x509-ca-cert'); res.send(fs.readFileSync(file)); };
new Function('app', 'path', 'CAMPAIGNS_PAGE_DIR', 'WEB_DIST_DIR', 'sendWebDistFile', cut("app.get(['/certificat'", '// Messagerie interne'))(app, path, path.join(PUBLIC, 'campagnes'), PUBLIC, sendWebDistFile);
const redirectServer = new Function('app', 'http', 'HTTPS_PORT', 'standardHttpsServer', `${cut('const CERTIFICATE_PATHS', "redirectServer.on('error'")} return redirectServer;`)(app, http, 4443, { listening: true });
await new Promise((r) => redirectServer.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${redirectServer.address().port}`;

const ca = new X509Certificate(fs.readFileSync(path.join(PUBLIC, 'house-store-ca.crt')));
const get = (p, ua = '') => fetch(url + p, { redirect: 'manual', headers: { 'User-Agent': ua } });
for (const p of ['/', '/app/', '/certificats', '/certificat/../app', '/ca.crt.key']) assert.equal((await get(p)).status, 307, `${p} doit rester redirigé`);
const file = await get('/ca.crt', 'Android');
assert.equal(file.status, 200);
assert.match(file.headers.get('content-disposition'), /^attachment/);
assert.equal(new X509Certificate(Buffer.from(await file.arrayBuffer())).fingerprint256, ca.fingerprint256);
assert.match((await get('/ca.crt', 'iPhone')).headers.get('content-disposition'), /^inline/);
assert.ok(ca.ca && new Date(ca.validTo) > new Date());

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
const devices = {
  android: { viewport: { width: 360, height: 760 }, userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-A556B) Chrome/140 Mobile' },
  iphone: { viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1' },
  pc: { viewport: { width: 1280, height: 900 } },
};
for (const [os, options] of Object.entries(devices)) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}/certificat`);
  assert.deepEqual(await page.locator('section:visible').evaluateAll((l) => l.map((s) => s.dataset.guide)), [os]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${os} : débordement`);
  if (shots) await page.screenshot({ path: path.join(shots, `certificat-${os}.png`), fullPage: true });
  if (os === 'pc') {
    assert.equal((await page.locator('code').textContent()).replace(/ /g, ''), ca.fingerprint.replace(/:/g, ''));
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#telecharger')]);
    assert.equal(download.suggestedFilename(), 'house-store-ca.crt');
    await page.click('[data-os="iphone"]');
    assert.ok(await page.locator('[data-guide="iphone"]').isVisible());
  }
  assert.deepEqual(errors, []);
  await context.close();
}
await browser.close();
redirectServer.close();
console.log('Page certificat : OK');
