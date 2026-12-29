// Suggestion d'un gérant sur la page affichée (bulle de messagerie), données fictives :
//   npx vite build --outDir <dossier> ; INSIGHT_DIST=<dossier> node tests/commentaire-page.browser.mjs [dossier captures]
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

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const DIST = process.env.INSIGHT_DIST || fileURLToPath(new URL('../dist/', import.meta.url));
const shots = process.argv[2];
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commentaire-page-'));
const access = createAccessStore({ dataDir: dir });
access.save({ ...access.get(), users: [
  { username: 'gerant.test', displayName: 'Gérant Test', role: 'gerant', auth: 'windows' },
  { username: 'admin.test', displayName: 'Admin Test', role: 'admin', auth: 'windows' },
] }, 'essai');

const userOf = (req) => /(?:^|; )essai=([\w.]+)/.exec(req.headers.cookie || '')?.[1] || '';
const app = express();
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}`;
const campaigns = createCampaignsRouter({ dataDir: dir, internalApiBase: url, isServerLocal: () => false, resolveSession: (req) => ({ username: userOf(req), mode: 'password' }), isReportingEnabled: () => false, runReportingQuery: async () => [], salesLinesTable: 'V', salesDateColumn: 'D', salesFilterSql: '1=1', createPromotionsBatch: async () => { throw new Error('non'); } });
app.use('/api/campaigns', campaigns);
app.get('/api/inventaire/articles', (_q, r) => r.json({ rows: [] }));
app.use('/api/inventaire', createInventoryRouter({ dataDir: dir, identify: (r) => campaigns.identify(r), runQuery: async () => [], runReportingQuery: async () => [], isReportingEnabled: () => false, sageSalesApi: { status: async () => ({ ok: false }) } }));
app.get('/api/portal/me', (_q, r) => r.json({ apps: [{ id: 'inventaire', label: 'House Store', href: '/inventaire' }] }));
app.get('/api/system/auth/session', (q, r) => r.json({ ok: true, webEnabled: true, authRequired: true, client: {}, session: { authenticated: true, username: userOf(q), mode: 'password' },
  profile: { username: userOf(q), displayName: 'Gérant Test', isAdmin: false, menus: ['home', 'sales'], permissions: ['finance.view'] } }));
app.use('/api', (_q, r) => r.status(503).json({ ok: false, error: 'Données indisponibles (essai).' }));
app.use('/campagnes/vendor/fontawesome', express.static(fileURLToPath(new URL('../node_modules/@fortawesome/fontawesome-free', import.meta.url))));
app.get('/inventaire', (_q, r) => r.sendFile(path.join(PUBLIC, 'inventaire/index.html')));
for (const d of ['chat', 'inventaire', 'portail', 'campagnes']) app.use(`/${d}`, express.static(path.join(PUBLIC, d)));
app.use('/app', express.static(DIST));

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
const errors = [];
const session = async (user, viewport = { width: 1366, height: 860 }) => {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await context.addCookies([{ name: 'essai', value: user, url }]);
  await context.addInitScript(() => { try { localStorage.setItem('hi-tour-store', 'done'); } catch { /* rien */ } });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
};
const chatOf = (page) => page.frameLocator('#hi-chat-panel iframe');
const pageLabel = async (page, expected) => {
  const label = chatOf(page).locator('#feedbackPage');
  await label.waitFor();
  assert.equal(await label.textContent(), expected);
};
const comment = async (page, text) => {
  const chat = chatOf(page);
  await chat.locator('#feedbackBtn').click();
  await chat.locator('#contextChip').waitFor();
  await chat.locator('#input').fill(text);
  await chat.locator('#input').press('Enter');
  await chat.locator('.msg .text', { hasText: text }).waitFor();
  assert.equal(await chat.locator('#contextChip').isVisible(), false);
};
const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });

try {
  // House Store : l'onglet actif est indiqué.
  const store = await session('gerant.test');
  await store.goto(`${url}/inventaire?tab=inventaires`);
  await store.waitForFunction(() => /Test/.test(document.querySelector('#who')?.textContent || ''));
  await store.locator('#hi-chat-btn').click();
  await pageLabel(store, 'House Store › Inventaire');
  await comment(store, 'Ajouter le stock par dépôt');

  // House Insight › Gestion › sous-onglet, puis outil affiché dans House Insight.
  const insight = await session('gerant.test');
  await insight.goto(`${url}/app/`);
  await insight.getByRole('button', { name: 'Gestion', exact: true }).first().click();
  await insight.locator('.fi-root .sc-nav button').nth(1).click();
  const sub = await insight.locator('.fi-root .sc-nav [aria-current="page"]').textContent();
  await insight.locator('#hi-chat-btn').click();
  await pageLabel(insight, `Insight › Gestion › ${sub}`);
  await shot(insight, 'insight-liste');
  await chatOf(insight).locator('#feedbackBtn').click();
  await chatOf(insight).locator('#contextChip').waitFor();
  await shot(insight, 'insight-saisie');
  await chatOf(insight).locator('[data-uncontext]').click();
  assert.equal(await chatOf(insight).locator('#contextChip').isVisible(), false);
  await chatOf(insight).locator('#contextBtn').click();
  await chatOf(insight).locator('#input').fill('Il serait intéressant d’ajouter ici la marge par famille');
  await chatOf(insight).locator('#sendBtn').click();
  await chatOf(insight).locator('.msg .text', { hasText: 'marge par famille' }).waitFor();
  await shot(insight, 'insight-envoye');

  // Page changée pendant que la bulle est ouverte.
  await chatOf(insight).locator('#backBtn').click();
  await insight.getByRole('button', { name: 'Accueil', exact: true }).first().click();
  await insight.mouse.move(5, 5);
  await insight.locator('#hi-chat-panel').hover();
  await insight.waitForTimeout(200);
  await pageLabel(insight, 'Insight › Accueil');

  // Outil ouvert dans House Insight : son nom et son onglet, pas ceux du menu derrière.
  await insight.locator('#hi-chat-close').click();
  await insight.getByRole('button', { name: /^Insight/ }).first().hover(); // la barre des outils se déplie au survol
  await insight.getByRole('button', { name: 'House Store', exact: true }).first().click({ timeout: 8000 });
  await insight.frameLocator('iframe.hi-tool-frame').locator('.bottomnav button[data-tab="suivi"]').click();
  await insight.locator('#hi-chat-btn').click();
  await insight.waitForTimeout(200);
  await pageLabel(insight, 'House Store › Suivi Docs');
  await shot(insight, 'insight-outil');

  // L'administrateur reçoit les deux commentaires avec leur page ; il n'a pas de bouton pour s'écrire à lui-même.
  const admin = await session('admin.test');
  await admin.goto(`${url}/chat/?conv=dm-admin.test--gerant.test`);
  await admin.locator('.about').nth(1).waitFor();
  assert.deepEqual((await admin.locator('.about').allTextContents()).map((t) => t.trim()), ['House Store › Inventaire', `Insight › Gestion › ${sub}`]);
  assert.equal(await admin.locator('#feedbackBtn').isVisible(), false);
  await shot(admin, 'admin');

  // Téléphone.
  const phone = await session('gerant.test', { width: 390, height: 844 });
  await phone.goto(`${url}/inventaire`);
  await phone.waitForFunction(() => /Test/.test(document.querySelector('#who')?.textContent || ''));
  await phone.locator('#hi-chat-btn').click();
  await pageLabel(phone, 'House Store › Stock');
  await chatOf(phone).locator('#feedbackBtn').click();
  await chatOf(phone).locator('#contextChip').waitFor();
  await shot(phone, 'telephone');

  assert.deepEqual(errors, []);
  console.log('Commentaire sur une page : OK');
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
  await fs.rm(dir, { recursive: true, force: true });
}
