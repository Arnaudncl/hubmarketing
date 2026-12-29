// Animations de l'écran Gestion, données fictives : node tests/gestion-animations.browser.mjs [dossier captures]
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { buildResults, buildTreasury } from '../server/modules/finance.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const shots = process.argv[2];
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({
  stdin: { contents: "import React from 'react';import{createRoot}from'react-dom/client';import './components/SalesCollection.css';import F from './components/FinanceModule.jsx';createRoot(document.getElementById('root')).render(<F/>);", resolveDir: path.join(ROOT, 'src'), loader: 'jsx' },
  bundle: true, write: false, format: 'esm', jsx: 'automatic', outdir: 'x', external: ['*.woff2', '*.png', '*.svg'],
});
const asset = (ext) => bundle.outputFiles.find((f) => f.path.endsWith(ext)).text;

const exercise = { key: '2026', label: '2026-2027', from: '2026-07-01', to: '2027-06-30' };
const today = '2026-12-29';
const list = ['07', '08', '09', '10', '11', '12'];
const entries = list.flatMap((m, i) => [2026, 2025].flatMap((y) => [['70700011', -(60 + i * 4) * 1e6], ['64110000', 9e6], ['61320000', 5e6], ['62300000', (1 + i) * 5e5], ['60611000', 8e5], ['75800000', -4e5]]
  .map(([account, amount]) => ({ month: `${y}-${m}`, account, label: `Compte ${account}`, amount: y === 2025 ? amount * 0.9 : amount }))));
const costs = list.map((m) => ({ month: `2026-${m}`, coveredHt: 100, costHt: 60 }));
const finance = { ok: true, loadedAt: new Date().toISOString(), exercises: [exercise], exercise, freshness: { sales: today, charges: today, staff: '2026-12' }, ...buildResults({ entries, costs, exercise, today }) };
const treasury = { ok: true, loadedAt: new Date().toISOString(), ...buildTreasury({
  today, balances: [{ account: '1', label: 'Banque A', balance: -3e6, lastEntry: today }, { account: '2', label: 'Banque B', balance: 9e6, lastEntry: today }],
  flows: list.flatMap((m, i) => [{ month: `2026-${m}`, counterpart: '511', inflow: (40 + i) * 1e6, outflow: 0 }, { month: `2026-${m}`, counterpart: '401', inflow: 0, outflow: (38 + (i % 3) * 3) * 1e6 }]),
  transit: 1e6, toBank: 5e5, loans: [{ account: '164', label: 'Emprunt', balance: -2e7, lastRepayment: 5e5 }], deferred: [{ month: '2027-01', amount: 3e6, count: 4 }],
}) };

const app = express();
let wait = 700;
app.get('/api/sage/finance', (_q, r) => setTimeout(() => r.json(finance), wait));
app.get('/api/sage/finance/treasury', (_q, r) => setTimeout(() => r.json(treasury), wait));
app.use('/api', (_q, r) => r.json({ ok: true, rows: [] }));
app.get('/b.js', (_q, r) => r.type('js').send(asset('.js')));
app.get('/b.css', (_q, r) => r.type('css').send(asset('.css')));
app.get('/', (_q, r) => r.send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/b.css"><body style="margin:0;background:#f3efea"><div id="root"></div><script type="module" src="/b.js"></script>'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
const errors = [];
const open = async (options) => {
  const page = await (await browser.newContext({ viewport: { width: 1300, height: 900 }, ...options })).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(() => { window.started = []; document.addEventListener('animationstart', (e) => window.started.push(e.animationName)); });
  await page.goto(url);
  return page;
};
const started = (page) => page.evaluate(() => { const s = [...new Set(window.started)].filter((x) => x.startsWith('fi-') && x !== 'fi-spin').sort(); window.started = []; return s; });
const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `gestion-${name}.png`) });
const tab = (page, name) => page.locator('.fi-root .sc-nav').getByRole('button', { name, exact: true }).click();
try {
  const page = await open();
  // Chargement : les quatre cartes sont là, sans chiffre, et ne rejouent pas d'apparition.
  await page.locator('.fi-wait .sc-kpi').nth(3).waitFor();
  assert.equal(await page.locator('.fi-wait .sc-kpi .hi-loading-value').count(), 4);
  assert.deepEqual(await started(page), []);
  await shot(page, 'chargement');
  // Arrivée des chiffres.
  await page.locator('.fi-gauge').waitFor();
  assert.equal(await page.locator('.fi-wait').count(), 0);
  await page.waitForTimeout(250);
  await shot(page, 'apparition');
  await page.waitForTimeout(1500);
  assert.deepEqual(await started(page), ['fi-draw', 'fi-gauge', 'fi-grow-x', 'fi-grow-y', 'fi-in', 'fi-show']);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'rien ne reste en cours');
  await shot(page, 'final');
  // Actualiser : les chiffres restent, rien n'est rejoué.
  await page.getByRole('button', { name: 'Actualiser' }).click();
  await page.waitForTimeout(1200);
  assert.deepEqual(await started(page), []);
  // Changer d'onglet rejoue l'apparition ; le volet glisse à l'ouverture et à la fermeture.
  await tab(page, 'Charges et produits');
  await page.waitForTimeout(300);
  assert.ok((await started(page)).includes('fi-in'));
  await page.waitForTimeout(900);
  await page.locator('.fi-family').first().click();
  assert.equal(await page.locator('.sc-drawer').evaluate((el) => getComputedStyle(el).animationName), 'sc-slide-in');
  await page.waitForTimeout(150);
  await page.waitForTimeout(700);
  await shot(page, 'volet');
  await page.getByRole('button', { name: 'Fermer' }).click();
  assert.equal(await page.locator('.sc-drawer').evaluate((el) => getComputedStyle(el).animationName), 'sc-slide-out');
  await page.waitForFunction(() => !document.querySelector('.sc-drawer'));
  await tab(page, 'Trésorerie');
  await page.locator('.fi-stroke').waitFor();
  await page.waitForTimeout(1600);
  await shot(page, 'tresorerie');

  // « Réduire les animations » : aucune, et tout est visible tout de suite.
  const calm = await open({ reducedMotion: 'reduce' });
  await calm.locator('.fi-gauge').waitFor();
  assert.deepEqual(await started(calm), []);
  // Téléphone : pas de débordement pendant le chargement.
  const phone = await open({ viewport: { width: 390, height: 844 } });
  await phone.locator('.fi-wait').waitFor({ state: 'attached' });
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'débordement au chargement');
  await phone.locator('.fi-gauge').waitFor();
  assert.deepEqual(errors, []);
  console.log('Animations Gestion : OK');
} finally {
  await browser.close();
  server.close();
}
