// API des campagnes marketing (/api/campaigns).
//  - Droits : chaque route exige une permission (voir access.js). Connexion Windows avec mot de passe
//    obligatoire (le mode "identifiant seul" du réseau local ne suffit pas à prouver l'identité).
//  - CRUD des campagnes (fichier partagé sur le serveur central, voir store.js)
//  - /data/sales-window : quantités vendues par référence sur N jours, lues dans HOUSE_REPORTING
//    (base de reporting en lecture seule ; jamais de repli sur la base de production HOUSE)
//  - /outlook/* : synchronisation avec le calendrier Outlook (voir outlook-sync.js)
//  - /admin/* : gestion des droits et tableau de bord administrateur
import express from 'express';
import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createCampaignStore, sanitizeCampaignInput } from './store.js';
import { readOutlookConfig, createGraphClient, createOutlookSync } from './outlook-sync.js';
import { buildPromotionPlan, mergePromotionResults } from './promotions.js';
import {
  PERMISSIONS, PASSWORD_MIN_LENGTH, createAccessStore, resolveAccess, checkItemsChange, publicAccess,
  normalizeUser, verifyPassword, signSession, verifySession,
} from './access.js';
import { buildDashboard } from './dashboard.js';
import { createVisualStore, VISUAL_MAX_BYTES } from './visuals.js';
import { buildCampaignZip, campaignRows } from './export.js';
import { sanitizeStrategy } from './strategy.js';
import { createChatStore, createChatRouter } from './chat.js';

const SALES_CACHE_TTL_MS = 5 * 60 * 1000;
const SESSION_COOKIE = 'hi_campaigns';
const SESSION_HOURS = 12;
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
const readCookie = (req, name) => {
  const part = String(req.headers?.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : '';
};
// Secret de signature des sessions : réglage serveur, sinon fichier généré une fois dans le dossier de données.
function loadSessionSecret(dataDir) {
  const fromEnv = String(process.env.CAMPAIGNS_SESSION_SECRET || process.env.ACCESS_CONTROL_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  const file = path.join(dataDir, 'campaigns', 'session-secret');
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* à créer */ }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret, { encoding: 'utf8', mode: 0o600 });
  return secret;
}
const STATUS_LABELS = { draft: 'Brouillon', validated: 'Validée', published: 'Publiée', done: 'Terminée' };

export function createCampaignsRouter({
  dataDir,
  resolveSession = () => null, // -> { username, mode } ou null
  isServerLocal = () => false, // requête émise depuis le serveur lui-même
  runReportingQuery,
  isReportingEnabled,
  salesLinesTable,
  salesDateColumn,
  salesFilterSql,
  createPromotionsBatch = null,
  // API locale (photos PrestaShop pour le dossier ZIP), appelée depuis le serveur lui-même.
  internalApiBase = `http://127.0.0.1:${process.env.PORT || 4000}`,
}) {
  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));
  const store = createCampaignStore({ dataDir });
  const accessStore = createAccessStore({ dataDir });
  const visualStore = createVisualStore({ dataDir });
  const envAdmins = String(process.env.CAMPAIGNS_ADMINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const sessionSecret = loadSessionSecret(dataDir);
  const failures = new Map(); // identifiant -> { count, until }

  const outlookCfg = readOutlookConfig();
  const outlook = outlookCfg.enabled
    ? createOutlookSync({ store, cfg: outlookCfg, graph: createGraphClient(outlookCfg) })
    : null;
  outlook?.start();

  // ── Connexion par compte House Insight (avant le contrôle des droits) ───────
  router.post('/auth/login', (req, res) => {
    const username = normalizeUser(req.body?.username);
    const password = String(req.body?.password || '');
    if (!username || !password) return res.status(400).json({ error: 'Saisissez votre identifiant et votre mot de passe.' });
    const lock = failures.get(username);
    if (lock?.until > Date.now()) {
      return res.status(429).json({ error: `Trop d’essais. Réessayez dans ${Math.ceil((lock.until - Date.now()) / 60000)} min.` });
    }
    const user = accessStore.get().users.find((u) => u.username === username && u.active);
    // Compte Windows (ou inconnu ici) : le navigateur bascule sur la connexion Windows.
    if (!user || user.auth !== 'local') return res.status(404).json({ code: 'NOT_LOCAL_ACCOUNT', error: 'Compte Windows.' });
    if (!user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      const count = (lock?.until > Date.now() ? 0 : (lock?.count || 0)) + 1;
      failures.set(username, { count, until: count >= LOGIN_MAX_FAILURES ? Date.now() + LOGIN_LOCK_MS : 0 });
      accessStore.log({ user: username, action: 'Connexion refusée', detail: count >= LOGIN_MAX_FAILURES ? 'compte bloqué 5 min' : `essai ${count}` });
      return res.status(401).json({ error: user.passwordHash ? 'Identifiant ou mot de passe incorrect.' : 'Aucun mot de passe défini pour ce compte : demandez-le à l’administrateur.' });
    }
    failures.delete(username);
    const token = signSession({ u: username, exp: Date.now() + SESSION_HOURS * 3600_000 }, sessionSecret);
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`);
    accessStore.log({ user: user.displayName || username, action: 'Connexion' });
    res.json({ ok: true });
  });
  router.post('/auth/logout', (_req, res) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  // ── Identification et droits ───────────────────────────────────────────────
  router.use((req, res, next) => {
    const serverLocal = isServerLocal(req);
    const local = verifySession(readCookie(req, SESSION_COOKIE), sessionSecret);
    const session = local ? { username: local.u, mode: 'local' } : resolveSession(req);
    const validMode = session?.mode === 'local' || session?.mode === 'password';
    if (!serverLocal && (!session?.username || !validMode)) {
      return res.status(401).json({
        code: 'CAMPAIGNS_LOGIN_REQUIRED',
        error: 'Connectez-vous avec votre identifiant et votre mot de passe Windows.',
      });
    }
    const who = resolveAccess(accessStore.get(), session?.username, { serverLocal, envAdmins });
    // Un compte House Insight ne s'ouvre qu'avec son mot de passe House Insight, un compte Windows qu'avec Windows.
    if (who && !serverLocal && who.auth && (who.auth === 'local') !== (session.mode === 'local')) {
      return res.status(401).json({ code: 'CAMPAIGNS_LOGIN_REQUIRED', error: 'Connectez-vous avec le mot de passe de ce compte.' });
    }
    if (!who || !who.permissions.has('view')) {
      return res.status(403).json({
        code: 'CAMPAIGNS_FORBIDDEN',
        error: `Le compte « ${session?.username || ''} » n’a pas accès aux campagnes. Demandez l’accès à l’administrateur.`,
      });
    }
    req.campaignUser = who;
    next();
  });
  const can = (req, perm) => req.campaignUser.permissions.has(perm);
  const need = (perm, message) => (req, res, next) =>
    (can(req, perm) ? next() : res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: message || 'Action non autorisée pour votre profil.' }));
  const userFrom = (req) => req.campaignUser.displayName || req.campaignUser.username;
  const log = (req, action, campaign, detail = '') => accessStore.log({
    user: userFrom(req), action, campaignId: campaign?.id || '', campaignName: campaign?.name || '', detail,
  });

  // Messagerie interne : comptes actifs ayant accès à la page (administrateurs CAMPAIGNS_ADMINS compris).
  router.use('/chat', createChatRouter({
    store: createChatStore({ dataDir }),
    listMembers: () => {
      const access = accessStore.get();
      const names = new Set([...(access.users || []).filter((u) => u.active !== false).map((u) => u.username), ...envAdmins.map(normalizeUser)]);
      return [...names].map((name) => resolveAccess(access, name, { envAdmins }))
        .filter((who) => who?.permissions.has('view'))
        .map((who) => ({ username: who.username, displayName: who.displayName || who.username }));
    },
    listCampaigns: () => store.list(),
    log,
  }));

  router.get('/me', (req, res) => {
    const u = req.campaignUser;
    res.json({ username: u.username, displayName: u.displayName || '', role: u.role, roleLabel: u.roleLabel, permissions: [...u.permissions] });
  });

  // ── Ventes sur une fenêtre glissante (défaut 90 jours = délai de réapprovisionnement) ──
  const salesCache = new Map();
  router.get('/data/sales-window', async (req, res) => {
    const days = Math.max(7, Math.min(365, Math.round(Number(req.query.days) || 90)));
    if (!isReportingEnabled()) {
      return res.status(503).json({ error: 'La base de reporting (HOUSE_REPORTING) n’est pas configurée sur ce serveur.' });
    }
    // Dates locales du serveur (Nouméa, UTC+11) : toISOString() donnerait la veille le matin.
    const localYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = new Date();
    const to = localYmd(today);
    const fromDate = new Date(today);
    fromDate.setDate(fromDate.getDate() - days + 1);
    const from = localYmd(fromDate);
    const key = `${days}|${to}`;
    const cached = salesCache.get(key);
    if (cached && req.query.nocache !== '1' && Date.now() - cached.at < SALES_CACHE_TTL_MS) return res.json(cached.payload);
    try {
      const rows = await runReportingQuery(`
        SELECT
          UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
          SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
          SUM(CASE WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_MontantHT) END) AS amountHt
        FROM ${salesLinesTable} l
        WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
          AND l.${salesDateColumn} >= @from
          AND l.${salesDateColumn} < DATEADD(day, 1, @to)
          AND ${salesFilterSql}
        GROUP BY UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
      `, { from, to });
      const byRef = {};
      for (const r of rows || []) {
        if (!r?.ref) continue;
        byRef[r.ref] = { qty: Math.round(Number(r.qty) || 0), amountHt: Math.round(Number(r.amountHt) || 0) };
      }
      const payload = { from, to, days, byRef, generatedAt: new Date().toISOString() };
      salesCache.clear();
      salesCache.set(key, { at: Date.now(), payload });
      res.json(payload);
    } catch (e) {
      res.status(502).json({ error: `Lecture des ventes impossible : ${e.message}` });
    }
  });

  // ── Outlook ────────────────────────────────────────────────────────────────
  const outlookStatus = () => ({
    configured: !!outlook,
    calendarName: outlookCfg.calendarName,
    mailbox: outlook ? outlookCfg.user : '',
    intervalMin: outlookCfg.intervalMin,
    ...(outlook ? outlook.status() : {}),
  });
  router.get('/outlook/status', (_req, res) => res.json(outlookStatus()));
  router.post('/outlook/sync', need('outlook.sync'), async (req, res) => {
    if (!outlook) return res.status(503).json({ error: 'La synchronisation Outlook n’est pas encore configurée sur le serveur.' });
    const result = await outlook.run();
    const s = result.summary || {};
    log(req, 'Synchronisation Outlook', null, result.ok ? `${s.imported || 0} importée(s), ${s.pulled || 0} reçue(s), ${(s.pushedNew || 0) + (s.pushedUpdates || 0)} envoyée(s)` : `Erreur : ${result.error}`);
    res.status(result.ok ? 200 : 502).json(result);
  });

  // ── Administration ─────────────────────────────────────────────────────────
  router.get('/admin/access', need('admin'), (_req, res) => {
    res.json({ ...publicAccess(accessStore.get()), permissions: PERMISSIONS, envAdmins, passwordMinLength: PASSWORD_MIN_LENGTH });
  });
  router.post('/admin/users/:username/password', need('admin'), (req, res) => {
    const result = accessStore.setPassword(req.params.username, req.body?.password, userFrom(req));
    if (result.error) return res.status(400).json({ error: result.error });
    failures.delete(normalizeUser(req.params.username));
    log(req, 'Mot de passe défini', null, normalizeUser(req.params.username));
    res.json({ ok: true });
  });
  router.put('/admin/access', need('admin'), (req, res) => {
    try {
      const saved = accessStore.save(req.body, userFrom(req));
      log(req, 'Droits modifiés', null, `${saved.users.length} utilisateur(s), ${Object.keys(saved.roles).length} rôle(s)`);
      res.json({ ...publicAccess(saved), permissions: PERMISSIONS, envAdmins, passwordMinLength: PASSWORD_MIN_LENGTH });
    } catch (e) { res.status(500).json({ error: `Enregistrement des droits impossible : ${e.message}` }); }
  });
  router.get('/admin/dashboard', need('admin'), (_req, res) => {
    try {
      res.json(buildDashboard({
        campaigns: store.list(),
        activity: accessStore.activity(40),
        access: accessStore.get(),
        outlook: outlookStatus(),
      }));
    } catch (e) { res.status(500).json({ error: `Tableau de bord indisponible : ${e.message}` }); }
  });

  // ── Campagnes ──────────────────────────────────────────────────────────────
  router.get('/', (_req, res) => {
    try { res.json({ campaigns: store.list() }); }
    catch (e) { res.status(500).json({ error: `Lecture des campagnes impossible : ${e.message}` }); }
  });

  router.get('/:id', (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    res.json({ campaign });
  });

  router.post('/', need('planning.edit', 'Vous n’avez pas le droit de créer une campagne.'), (req, res) => {
    try {
      const { campaign: input, error } = sanitizeCampaignInput(req.body);
      if (error) return res.status(400).json({ error });
      if (input.items.length && !can(req, 'products.edit')) return res.status(403).json({ error: 'Vous n’avez pas le droit d’ajouter des produits.' });
      if (input.items.some((i) => i.remisePct > 0) && !can(req, 'discounts.edit')) return res.status(403).json({ error: 'Vous n’avez pas le droit de saisir des remises.' });
      const campaign = store.create(input, userFrom(req));
      log(req, 'Campagne créée', campaign, `${campaign.startDate} → ${campaign.endDate}`);
      outlook?.pushOne(campaign.id);
      res.status(201).json({ campaign });
    } catch (e) { res.status(500).json({ error: `Création impossible : ${e.message}` }); }
  });

  router.put('/:id', (req, res) => {
    try {
      const current = store.get(req.params.id);
      if (!current) return res.status(404).json({ error: 'Campagne introuvable.' });
      const { campaign: patch, error } = sanitizeCampaignInput(req.body, { partial: true });
      if (error) return res.status(400).json({ error });
      const planningKeys = ['name', 'startDate', 'endDate', 'status', 'notes'];
      const planningChanged = planningKeys.some((k) => patch[k] !== undefined && patch[k] !== current[k]);
      if (planningChanged && !can(req, 'planning.edit')) return res.status(403).json({ error: 'Vous n’avez pas le droit de modifier la période ou le statut.' });
      if (patch.items) {
        if ((current.promotions || []).some((p) => p.created)) return res.status(409).json({ error: 'Les promotions sont déjà créées dans Sage : produits et remises sont figés.' });
        const denied = checkItemsChange(current.items || [], patch.items, req.campaignUser.permissions);
        if (denied) return res.status(403).json({ error: denied });
      }
      const result = store.update(req.params.id, patch, userFrom(req), String(req.body?.baseUpdatedAt || ''));
      if (result.conflict) {
        return res.status(409).json({
          error: `${result.campaign.updatedBy || 'Quelqu’un'} a modifié cette campagne entre-temps. Rechargez-la avant d’enregistrer.`,
          campaign: result.campaign,
        });
      }
      if (result.error) return res.status(400).json({ error: result.error });
      const parts = [];
      if (planningChanged) parts.push(planningKeys.filter((k) => patch[k] !== undefined && patch[k] !== current[k]).map((k) => (k === 'status' ? `statut ${STATUS_LABELS[patch.status] || patch.status}` : k)).join(', '));
      if (patch.items) parts.push(`${patch.items.length} produit(s), ${patch.items.filter((i) => i.remisePct > 0).length} remisé(s)`);
      log(req, 'Campagne modifiée', result.campaign, parts.join(' · '));
      outlook?.pushOne(result.campaign.id);
      res.json({ campaign: result.campaign });
    } catch (e) { res.status(500).json({ error: `Enregistrement impossible : ${e.message}` }); }
  });

  // ── Ajout de produits depuis le catalogue House Insight (sans remise, sans écraser l'existant) ──
  router.post('/:id/items/add', need('products.edit', 'Vous n’avez pas le droit d’ajouter des produits aux campagnes.'), (req, res) => {
    try {
      const campaign = store.get(req.params.id);
      if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
      if ((campaign.promotions || []).some((p) => p.created)) {
        return res.status(409).json({ error: 'Les promotions de cette campagne sont déjà créées dans Sage : elle ne peut plus recevoir de produits.' });
      }
      const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
      const existing = new Set((campaign.items || []).map((i) => i.ref));
      const additions = incoming
        .map((i) => ({ ref: i?.ref, name: i?.name, productId: i?.productId, remisePct: 0 }))
        .filter((i) => String(i.ref || '').trim() && !existing.has(String(i.ref).trim().toUpperCase()));
      const { campaign: patch, error } = sanitizeCampaignInput({ items: [...(campaign.items || []), ...additions] }, { partial: true });
      if (error) return res.status(400).json({ error });
      const added = patch.items.length - (campaign.items || []).length;
      const saved = store.update(campaign.id, patch, userFrom(req));
      if (saved.error) return res.status(400).json({ error: saved.error });
      if (added > 0) {
        log(req, 'Produits ajoutés depuis le catalogue', saved.campaign, `${added} référence(s)`);
        outlook?.pushOne(campaign.id);
      }
      res.json({ campaign: saved.campaign, added, alreadyPresent: incoming.length - added });
    } catch (e) { res.status(500).json({ error: `Ajout impossible : ${e.message}` }); }
  });

  // ── Remises validées -> promotions Sage + PrestaShop ──────────────────────
  router.get('/:id/promotions/plan', (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    res.json(buildPromotionPlan(campaign));
  });

  const applying = new Set();
  router.post('/:id/promotions/apply', need('promotions.apply', 'La création des promotions dans Sage et PrestaShop est réservée à l’administrateur.'), async (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    if (!createPromotionsBatch) return res.status(503).json({ error: 'Création de promotions indisponible sur ce serveur.' });
    const base = String(req.body?.baseUpdatedAt || '');
    if (base && base !== campaign.updatedAt) {
      return res.status(409).json({ error: 'La campagne a été modifiée entre-temps. Rechargez-la avant de créer les promotions.', campaign });
    }
    if (applying.has(campaign.id)) return res.status(409).json({ error: 'Création des promotions déjà en cours pour cette campagne.' });
    const { toCreate } = buildPromotionPlan(campaign);
    if (!toCreate.length) return res.status(400).json({ error: 'Aucune nouvelle promotion à créer (aucune remise, ou promotions déjà créées).' });
    applying.add(campaign.id);
    try {
      const { status, json } = await createPromotionsBatch(toCreate);
      const results = Array.isArray(json?.results) ? json.results : [];
      if (!results.length) {
        log(req, 'Échec création promotions', campaign, json?.message || `HTTP ${status}`);
        return res.status(502).json({ error: json?.message || `Création des promotions impossible (HTTP ${status}).` });
      }
      const promotions = mergePromotionResults(campaign.promotions, toCreate, results);
      const allCreated = promotions.every((p) => p.created);
      const patch = { promotions };
      if (allCreated && campaign.status === 'draft') patch.status = 'validated';
      const saved = store.update(campaign.id, patch, userFrom(req));
      log(req, 'Promotions Sage et PrestaShop', saved.campaign || campaign,
        promotions.map((p) => `−${p.remisePct} % : ${p.created ? `Sage n° ${p.promoId}` : 'échec'}${p.created ? (p.prestaOk ? ', Presta OK' : ', Presta à vérifier') : ''}`).join(' · '));
      if (saved.campaign) outlook?.pushOne(saved.campaign.id);
      res.status(allCreated && promotions.every((p) => p.prestaOk) ? 200 : 207).json({
        campaign: saved.campaign,
        message: json?.message || '',
        summary: json?.summary || null,
      });
    } catch (e) {
      res.status(502).json({ error: `Création des promotions impossible : ${e.message}` });
    } finally {
      applying.delete(campaign.id);
    }
  });

  // ── Visuels finaux (étape 5) ───────────────────────────────────────────────
  const withCampaign = (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) { res.status(404).json({ error: 'Campagne introuvable.' }); return null; }
    return campaign;
  };
  router.get('/:id/visuals', (req, res) => {
    if (!withCampaign(req, res)) return;
    res.json({ visuals: visualStore.list(req.params.id) });
  });
  router.post('/:id/visuals', need('publish', 'Vous n’avez pas le droit de déposer des visuels.'),
    express.raw({ type: () => true, limit: VISUAL_MAX_BYTES + 1024 }), (req, res) => {
      const campaign = withCampaign(req, res);
      if (!campaign) return;
      let name = '';
      try { name = decodeURIComponent(String(req.get('x-filename') || '')); } catch { name = ''; }
      const result = visualStore.add(campaign.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { originalName: name, user: userFrom(req) });
      if (result.error) return res.status(400).json({ error: result.error });
      log(req, 'Visuel déposé', campaign, name);
      res.status(201).json({ visual: result.visual });
    });
  router.put('/:id/visuals/:vid', need('publish', 'Vous n’avez pas le droit de modifier les visuels.'), (req, res) => {
    const campaign = withCampaign(req, res);
    if (!campaign) return;
    const result = visualStore.update(campaign.id, req.params.vid, req.body || {}, userFrom(req));
    if (result.notFound) return res.status(404).json({ error: 'Visuel introuvable.' });
    if (req.body?.status === 'published') log(req, 'Visuel publié', campaign, result.visual.originalName);
    res.json({ visual: result.visual });
  });
  router.delete('/:id/visuals/:vid', need('publish', 'Vous n’avez pas le droit de supprimer les visuels.'), (req, res) => {
    const campaign = withCampaign(req, res);
    if (!campaign) return;
    if (!visualStore.remove(campaign.id, req.params.vid)) return res.status(404).json({ error: 'Visuel introuvable.' });
    log(req, 'Visuel supprimé', campaign);
    res.json({ ok: true });
  });
  router.get('/:id/visuals/:vid/file', (req, res) => {
    const campaign = withCampaign(req, res);
    if (!campaign) return;
    const file = visualStore.filePath(campaign.id, req.params.vid);
    if (!file) return res.status(404).json({ error: 'Visuel introuvable.' });
    res.type(file.mime);
    if (req.query.download === '1') res.attachment(file.name);
    // Chemin construit par le serveur (jamais par le client) : le dossier de données peut s'appeler
    // « .offline-cache », que sendFile refuserait par défaut.
    res.sendFile(file.path, { dotfiles: 'allow' });
  });

  // ── Dossier de campagne (ZIP : photos + Excel), réservé à l'administrateur ──
  // ── Stratégie marketing et budget (étape 5) ───────────────────────────────
  // Enregistrée sans changer la version de la campagne : pas de conflit avec le tableau des remises.
  router.put('/:id/strategy', need('publish', 'La stratégie marketing est réservée à l’administrateur.'), (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    const strategy = { ...sanitizeStrategy(req.body || {}), updatedAt: new Date().toISOString(), updatedBy: userFrom(req) };
    const saved = store.patchInternal(campaign.id, { strategy });
    const spent = strategy.channels.reduce((a, c) => a + c.spent, 0);
    log(req, 'Stratégie enregistrée', campaign, `budget ${strategy.budget.toLocaleString('fr-FR')} F, dépensé ${spent.toLocaleString('fr-FR')} F`);
    res.json({ campaign: saved });
  });

  // Photo de couverture PrestaShop, copiée dans le ZIP (aucune adresse publique n'est diffusée :
  // les visuels finaux sont générés à part, par IA ou dans des modèles).
  const fetchProductImage = async (ref) => {
    const r1 = await fetch(`${internalApiBase}/api/prestashop/url-by-reference?ref=${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(20_000) });
    if (!r1.ok) return null;
    const info = await r1.json().catch(() => ({}));
    const id = Number(info?.productId || 0);
    if (!id) return null;
    const cover = await fetch(`${internalApiBase}/api/prestashop/product-cover/${id}`, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    const imageId = String(cover.headers.get('location') || '').match(/\/image\/\d+\/(\d+)/)?.[1];
    if (!imageId) return null;
    const r2 = await fetch(`${internalApiBase}/api/prestashop/image/${id}/${imageId}`, { signal: AbortSignal.timeout(30_000) });
    if (!r2.ok) return null;
    return { buffer: Buffer.from(await r2.arrayBuffer()), contentType: r2.headers.get('content-type') || '' };
  };
  // Infos Sage actuelles : prix public TTC (AR_PrixVen, saisi TTC chez House Store) pour les produits
  // pas encore enregistrés dans le tableau des remises, et famille (sous-titre des visuels Canva).
  const fetchProductInfo = async (ref) => {
    const r = await fetch(`${internalApiBase}/api/labels/product/${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const p = (await r.json().catch(() => ({})))?.product || {};
    const price = Number(p.price || 0);
    return { price: price > 0 ? Math.round(price) : null, family: p.collection && p.collection !== 'Collection House' ? p.collection : '' };
  };
  // Studio Canva (administrateur) : produits de la campagne pour le volet gauche, photos servies
  // par le serveur (jamais d'URL publique), mises en cache quelques minutes.
  const studioImages = new Map(); // ref -> { at, img }
  const STUDIO_IMAGE_TTL_MS = 10 * 60 * 1000;
  router.get('/:id/studio', need('admin', 'Le Studio Canva est réservé à l’administrateur.'), async (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    try {
      const rows = await campaignRows(campaign, fetchProductInfo);
      res.json({
        campaign: { id: campaign.id, name: campaign.name, startDate: campaign.startDate, endDate: campaign.endDate, status: campaign.status },
        products: rows.map((r) => ({ ...r, image: `/api/campaigns/${campaign.id}/studio/image/${encodeURIComponent(r.ref)}` })),
      });
    } catch (e) { res.status(500).json({ error: `Lecture des produits impossible : ${e.message}` }); }
  });
  router.get('/:id/studio/image/:ref', need('admin', 'Le Studio Canva est réservé à l’administrateur.'), async (req, res) => {
    const campaign = store.get(req.params.id);
    const ref = String(req.params.ref || '').toUpperCase();
    if (!campaign || !(campaign.items || []).some((i) => i.ref === ref)) return res.status(404).json({ error: 'Produit introuvable.' });
    let hit = studioImages.get(ref);
    if (!hit || Date.now() - hit.at > STUDIO_IMAGE_TTL_MS) {
      let img = null;
      try { img = await fetchProductImage(ref); } catch { img = null; }
      hit = { at: Date.now(), img };
      studioImages.set(ref, hit);
      if (studioImages.size > 300) studioImages.delete(studioImages.keys().next().value);
    }
    if (!hit.img) return res.status(404).json({ error: 'Pas de photo pour ce produit.' });
    res.setHeader('Content-Type', hit.img.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(hit.img.buffer);
  });

  router.get('/:id/export.zip', need('admin', 'Le dossier de campagne est réservé à l’administrateur.'), async (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    if (!(campaign.items || []).length) return res.status(400).json({ error: 'Aucun produit dans cette campagne.' });
    try {
      const zip = await buildCampaignZip(campaign, { fetchImage: fetchProductImage, fetchInfo: fetchProductInfo });
      log(req, 'Dossier ZIP téléchargé', campaign, `${zip.products} produit(s), ${zip.images} photo(s)`);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="campagne.zip"; filename*=UTF-8''${encodeURIComponent(zip.fileName)}`);
      res.send(zip.buffer);
    } catch (e) {
      res.status(500).json({ error: `Création du dossier impossible : ${e.message}` });
    }
  });

  router.delete('/:id', need('planning.edit', 'Vous n’avez pas le droit de supprimer une campagne.'), (req, res) => {
    try {
      const campaign = store.get(req.params.id);
      if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
      store.remove(campaign.id);
      visualStore.removeCampaign(campaign.id);
      log(req, 'Campagne supprimée', campaign, `${campaign.startDate} → ${campaign.endDate}`);
      outlook?.deleteOne(campaign);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: `Suppression impossible : ${e.message}` }); }
  });

  // Pour le contrôle global de l'API : identifiant de la session Campagnes (compte House Insight) si elle
  // est valide et que l'utilisateur a toujours accès à la page, sinon ''.
  router.sessionUser = (req) => {
    const s = verifySession(readCookie(req, SESSION_COOKIE), sessionSecret);
    if (!s) return '';
    const who = resolveAccess(accessStore.get(), s.u, { envAdmins });
    return who?.permissions.has('view') ? who.username : '';
  };

  return router;
}
