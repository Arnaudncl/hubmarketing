// API des campagnes marketing (/api/campaigns).
//  - Droits : chaque route exige une permission (voir access.js). Connexion Windows avec mot de passe
//    obligatoire (le mode "identifiant seul" du réseau local ne suffit pas à prouver l'identité).
//  - CRUD des campagnes (fichier partagé sur le serveur central, voir store.js)
//  - /data/sales-window : quantités vendues par référence sur N jours, lues dans HOUSE_REPORTING
//    (base de reporting en lecture seule ; jamais de repli sur la base de production HOUSE)
//  - /outlook/* : synchronisation avec le calendrier Outlook (voir outlook-sync.js)
//  - /admin/* : gestion des droits et tableau de bord administrateur
import express from 'express';
import { APPLICATIONS, effectiveApplications, canAccessApp } from './applications.js';
import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createCampaignStore, sanitizeCampaignInput } from './store.js';
import { readOutlookConfig, createGraphClient, createOutlookSync } from './outlook-sync.js';
import { buildPromotionPlan, mergePromotionResults } from './promotions.js';
import { resolveCampaignOverlaps, withoutRefs } from './overlap.js';
import {
  PERMISSIONS, PASSWORD_MIN_LENGTH, createAccessStore, resolveAccess, checkItemsChange, publicAccess,
  normalizeUser, verifyPassword, signSession, verifySession, isStoreRole, storeVisible, stripMargins, tabHidden, PREPARATION_PERMISSIONS,
  PIN_PATTERN, cleanEmail, aliasConflict, resolveLoginName,
} from './access.js';
import QRCode from 'qrcode';
import { buildDashboard } from './dashboard.js';
import { createVisualStore, VISUAL_MAX_BYTES } from './visuals.js';
import { buildCampaignZip, campaignRows } from './export.js';
import {
  reportPeriods, buildReportSql, chunkRefs, assembleReport, transferredItems, reportQueryGroups, createReportCustomStore, sanitizeXlsxPayload, buildReportXlsx,
} from './report.js';
import ExcelJS from 'exceljs';
import {
  SAGE_PROMOS_SQL, groupSagePromos, clearanceRefs, sagePromoCampaign, buildDiscountedRefsSql, discountedCampaign, localYmd as todayYmdOf,
} from './sage-promos.js';
import { sanitizeStrategy } from './strategy.js';
import { parseSelectionWorkbook, sanitizeHouseExport, buildHouseXlsx } from './house-xlsx.js';
import { stockAgeEntry, createCoverageStore } from './coverage.js';
import { createChatStore, createChatRouter, dmId } from './chat.js';
import { createChatMailer } from '../mail/alerts.js';

const SALES_CACHE_TTL_MS = 5 * 60 * 1000;
const IMPORT_MAX_BYTES = 25 * 1024 * 1024;
const STOCK_AGE_CACHE_TTL_MS = 30 * 60 * 1000;
const SESSION_COOKIE = 'hi_campaigns';
export const CLEAR_SESSION_COOKIE = `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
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
  insightSessionCookie = null, // (req, username) -> cookie de session Insight du compte, ou cookie qui la ferme
  dataDir,
  resolveSession = () => null, // -> { username, mode } ou null
  isServerLocal = () => false, // requête émise depuis le serveur lui-même
  runReportingQuery,
  isReportingEnabled,
  salesLinesTable,
  salesDateColumn,
  salesFilterSql,
  createPromotionsBatch = null,
  // Lignes Sage (article × promotion) qui chevauchent une période : [{ ref, promoId, intitule, debut, fin }].
  fetchPromoRowsInWindow = null,
  // Retrait d'articles de promotions Sage existantes (+ prix spécifiques PrestaShop) : items [{ promoId, refs }].
  removeRefsFromPromotions = null,
  // Base Sage de la requête si l'administrateur en consulte une autre que HOUSE ('' sinon) : cloisonne les caches.
  sageDbKey = () => '',
  // API locale (photos PrestaShop pour le dossier ZIP), appelée depuis le serveur lui-même.
  internalApiBase = `http://127.0.0.1:${process.env.PORT || 4000}`,
}) {
  const router = express.Router();
  router.use(express.json({ limit: '10mb' }));
  const store = createCampaignStore({ dataDir });
  const accessStore = createAccessStore({ dataDir });
  const visualStore = createVisualStore({ dataDir });
  const coverageStore = createCoverageStore({ dataDir });
  const envAdmins = String(process.env.CAMPAIGNS_ADMINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const sessionSecret = loadSessionSecret(dataDir);
  const failures = new Map(); // identifiant -> { count, until }

  const outlookCfg = readOutlookConfig();
  const outlook = outlookCfg.enabled
    ? createOutlookSync({ store, cfg: outlookCfg, graph: createGraphClient(outlookCfg) })
    : null;
  outlook?.start();

  // ── Connexion par compte House Insight (avant le contrôle des droits) ───────
  // Partagée avec la connexion de l'interface principale (router.authenticate).
  // Alerte des administrateurs (notification push) : branchée par index.js une fois le service push créé.
  router.onSecurityAlert = null;
  const alertAdmins = (title, body) => {
    try { router.onSecurityAlert?.({ title, body }); } catch { /* une alerte perdue ne bloque pas la connexion */ }
  };
  // Identifiant + mot de passe, ou identifiant + code PIN (kind = 'pin').
  const authenticate = (rawUsername, rawSecret, kind = 'password') => {
    // Identifiant principal ou alias (ex. "arnaud" -> "amat.arnaud") : la session porte toujours le principal.
    const username = resolveLoginName(accessStore.get(), rawUsername);
    const secret = String(rawSecret || '');
    const isPin = kind === 'pin';
    if (!username || !secret) return { status: 400, error: isPin ? 'Saisissez votre identifiant et votre code.' : 'Saisissez votre identifiant et votre mot de passe.' };
    const lock = failures.get(username);
    if (lock?.until > Date.now()) {
      return { status: 429, error: `Trop d’essais. Réessayez dans ${Math.ceil((lock.until - Date.now()) / 60000)} min.` };
    }
    const user = accessStore.get().users.find((u) => u.username === username && u.active);
    // Compte Windows (ou inconnu ici) : seul un administrateur CAMPAIGNS_ADMINS peut encore passer par Windows.
    if (!user || user.auth !== 'local') return { status: 404, code: 'NOT_LOCAL_ACCOUNT', username, error: 'Compte House Insight inconnu.' };
    const stored = isPin ? user.pinHash : user.passwordHash;
    if (!stored || (isPin && !PIN_PATTERN.test(secret)) || !verifyPassword(secret, stored)) {
      // Blocage écoulé : on repart de zéro (sinon une seule erreur rebloquerait 5 min).
      const count = (lock?.until ? 0 : (lock?.count || 0)) + 1;
      const locked = count >= LOGIN_MAX_FAILURES;
      failures.set(username, { count, until: locked ? Date.now() + LOGIN_LOCK_MS : 0 });
      accessStore.log({ user: username, action: 'Connexion refusée', detail: `${isPin ? 'code' : 'mot de passe'} · ${locked ? 'compte bloqué 5 min' : `essai ${count}`}` });
      if (locked) alertAdmins('Compte bloqué', `${user.displayName || username} : ${LOGIN_MAX_FAILURES} ${isPin ? 'codes' : 'mots de passe'} erronés, connexion bloquée 5 min.`);
      if (!stored) return { status: 401, error: isPin ? 'Aucun code défini pour ce compte : demandez-le à l’administrateur.' : 'Aucun mot de passe défini pour ce compte : demandez-le à l’administrateur.' };
      return { status: 401, error: isPin ? 'Identifiant ou code incorrect.' : 'Identifiant ou mot de passe incorrect.' };
    }
    failures.delete(username);
    accessStore.log({ user: user.displayName || username, action: 'Connexion', detail: isPin ? 'par code' : '' });
    return { ok: true, username };
  };
  router.authenticate = authenticate;
  // Pavé du quai H-Flow : le code seul identifie le compte. Essais limités pour tout le pavé
  // (10 codes faux en 5 min -> pavé bloqué 5 min et administrateurs prévenus).
  const codePad = { count: 0, since: 0, until: 0 };
  router.authenticateCode = (rawCode) => {
    const now = Date.now();
    if (codePad.until > now) return { status: 429, error: `Trop de codes erronés. Réessayez dans ${Math.ceil((codePad.until - now) / 60000)} min.` };
    if (now - codePad.since > LOGIN_LOCK_MS) { codePad.count = 0; codePad.since = now; }
    const user = accessStore.findByPin(rawCode);
    if (!user) {
      codePad.count += 1;
      if (codePad.count >= 10) {
        codePad.until = now + LOGIN_LOCK_MS; codePad.count = 0;
        accessStore.log({ user: 'pavé H-Flow', action: 'Connexion refusée', detail: '10 codes erronés, pavé bloqué 5 min' });
        alertAdmins('Pavé H-Flow bloqué', '10 codes erronés en moins de 5 min au pavé du quai : bloqué 5 min.');
      }
      return { status: 401, error: 'Code invalide' };
    }
    accessStore.log({ user: user.displayName || user.username, action: 'Connexion', detail: 'pavé H-Flow' });
    return { ok: true, username: user.username };
  };
  router.isEnvAdmin = (name) => envAdmins.map(normalizeUser).includes(resolveLoginName(accessStore.get(), name));
  router.resolveLoginName = (name) => resolveLoginName(accessStore.get(), name);
  // Profil de l'interface principale pour un compte : rôle, administrateur ou non, menus du compte (null = ceux du rôle) et du rôle (null = défaut).
  router.profileFor = (name, { serverLocal = false } = {}) => {
    const who = resolveAccess(accessStore.get(), name, { serverLocal, envAdmins });
    if (!who) return null;
    return {
      username: who.username, displayName: who.displayName || '', role: who.role, roleLabel: who.roleLabel,
      isAdmin: who.permissions.has('admin'), menus: who.menus || null, roleMenus: who.roleMenus || null, permissions: [...who.permissions], applications: effectiveApplications(who), hflowRole: who.hflowRole || (who.permissions.has('admin') ? 'admin' : 'vendeur'),
    };
  };

  router.post('/auth/login', (req, res) => {
    const usePin = req.body?.pin !== undefined && req.body?.pin !== null && req.body?.pin !== '';
    const result = usePin ? authenticate(req.body?.username, req.body?.pin, 'pin') : authenticate(req.body?.username, req.body?.password);
    if (!result.ok) return res.status(result.status).json({ code: result.code, error: result.error });
    const username = result.username;
    const token = signSession({ u: username, exp: Date.now() + SESSION_HOURS * 3600_000 }, sessionSecret);
    // Insight a sa propre session : elle suit le compte qui se connecte ici, sinon celle d'une autre personne
    // (un administrateur, par exemple) resterait ouverte sur le poste.
    const insightCookie = insightSessionCookie?.(req, username);
    res.setHeader('Set-Cookie', [`${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`, ...(insightCookie ? [insightCookie] : [])]);
    res.json({ ok: true });
  });
  router.post('/auth/logout', (_req, res) => {
    res.setHeader('Set-Cookie', CLEAR_SESSION_COOKIE);
    res.json({ ok: true });
  });

  // ── Identification et droits ───────────────────────────────────────────────
  // -> { who } ou { status, code, error } ; partagé avec la page Inventaire (router.identify).
  const identify = (req) => {
    const serverLocal = isServerLocal(req);
    const local = verifySession(readCookie(req, SESSION_COOKIE), sessionSecret);
    const session = local ? { username: local.u, mode: 'local' } : resolveSession(req);
    const validMode = session?.mode === 'local' || session?.mode === 'password';
    if (!serverLocal && (!session?.username || !validMode)) {
      return { status: 401, code: 'CAMPAIGNS_LOGIN_REQUIRED', error: 'Connectez-vous avec votre identifiant et votre mot de passe Windows.' };
    }
    const who = resolveAccess(accessStore.get(), session?.username, { serverLocal, envAdmins });
    // Un compte House Insight ne s'ouvre qu'avec son mot de passe House Insight, un compte Windows qu'avec Windows.
    if (who && !serverLocal && who.auth && (who.auth === 'local') !== (session.mode === 'local')) {
      return { status: 401, code: 'CAMPAIGNS_LOGIN_REQUIRED', error: 'Connectez-vous avec le mot de passe de ce compte.' };
    }
    return { who, username: session?.username || '' };
  };
  router.identify = identify;
  // Droits actuels d'un compte, hors requête (destinataires des notifications push).
  router.accessFor = (name) => resolveAccess(accessStore.get(), name, { envAdmins });
  router.hasAccount = (name) => accessStore.get().users.some(u => u.username === normalizeUser(name)) || router.isEnvAdmin(name);
  router.log = (entry) => accessStore.log(entry);
  // Comptes actifs, pour choisir les destinataires d'une notification (administrateurs CAMPAIGNS_ADMINS compris).
  router.activePeople = () => {
    const names = new Set([...accessStore.get().users.filter((u) => u.active).map((u) => u.username), ...envAdmins.map(normalizeUser)]);
    return [...names].map((name) => router.accessFor(name)).filter(Boolean)
      .map(({ username, displayName, role, roleLabel }) => ({ username, displayName: displayName || username, role, roleLabel }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));
  };
  router.use((req, res, next) => {
    const { who, username, status, code, error } = identify(req);
    if (status) return res.status(status).json({ code, error });
    const session = { username };
    // Messagerie : ouverte à tout compte actif, quelles que soient ses applications (filtrage des fils de campagne dans le routeur chat).
    const chatPath = req.path === '/chat' || req.path.startsWith('/chat/');
    // Données des étiquettes (photo, caractéristiques, QR, prix des campagnes validées) : ouvertes aux comptes qui impriment des étiquettes
    // depuis l'app magasin, même sans l'application Campagnes (vendeurs). Le droit labels.print est vérifié par la route.
    const labelsPath = /^\/labels\/(extras$|campaigns(\/|$))/.test(req.path) && who?.permissions?.has('labels.print');
    if (!who || (!['/me','/me/password'].includes(req.path) && !chatPath && !labelsPath && !who.permissions.has('admin') && (!canAccessApp(who, 'campaigns') || !who.permissions.has('view')))) {
      return res.status(403).json({
        code: 'CAMPAIGNS_FORBIDDEN',
        error: `Le compte « ${session?.username || ''} » n’a pas accès aux campagnes. Demandez l’accès à l’administrateur.`,
      });
    }
    req.campaignUser = who;
    next();
  });
  // Onglet Étiquettes masqué pour le rôle : ses données ne sont plus servies.
  const can = (req, perm) => req.campaignUser.permissions.has(perm) && !(perm === 'labels.print' && tabHidden(req.campaignUser, 'labels'));
  const need = (perm, message) => (req, res, next) =>
    (can(req, perm) ? next() : res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: message || 'Action non autorisée pour votre profil.' }));
  const userFrom = (req) => req.campaignUser.displayName || req.campaignUser.username;
  // Équipe de vente : campagnes validées seulement, sans coût ni marge (voir access.js).
  const storeUser = (req) => isStoreRole(req.campaignUser);
  const forUser = (req, campaign) => (storeUser(req) ? stripMargins(campaign) : campaign);
  const log = (req, action, campaign, detail = '') => accessStore.log({
    user: userFrom(req), action, campaignId: campaign?.id || '', campaignName: campaign?.name || '', detail,
  });

  // Messagerie interne : tous les comptes actifs, quelle que soit l'application (administrateurs CAMPAIGNS_ADMINS compris).
  // Fils de campagne : seulement pour qui a accès aux campagnes ; l'équipe de vente ne voit pas les brouillons.
  const campaignsAccess = (who) => !!who && (who.permissions.has('admin') || (canAccessApp(who, 'campaigns') && who.permissions.has('view')));
  const chatStore = createChatStore({ dataDir });
  const listMembers = () => {
    const access = accessStore.get();
    const names = new Set([...(access.users || []).filter((u) => u.active !== false).map((u) => u.username), ...envAdmins.map(normalizeUser)]);
    return [...names].map((name) => resolveAccess(access, name, { envAdmins }))
      .filter(Boolean)
      .map((who) => ({ username: who.username, displayName: who.displayName || who.username }));
  };
  // Suggestions sur les applications (bulle de messagerie) : CHAT_FEEDBACK_TO, sinon le premier administrateur.
  const feedbackTo = () => {
    const members = listMembers().map((m) => m.username);
    const wanted = [process.env.CHAT_FEEDBACK_TO, ...envAdmins].map((v) => normalizeUser(v || '')).find((u) => u && members.includes(u));
    return wanted || members.find((u) => router.accessFor(u)?.permissions.has('admin')) || '';
  };
  const listCampaigns = (req) => {
    if (!req) return store.list();
    if (!campaignsAccess(req.campaignUser)) return [];
    return storeUser(req) ? store.list().filter(storeVisible) : store.list();
  };
  // Emails d'alerte : comptes actifs dont l'administrateur a saisi l'adresse.
  router.mailRecipients = () => {
    const access = accessStore.get();
    return access.users.filter((u) => u.active && u.email)
      .map((u) => ({ who: resolveAccess(access, u.username, { envAdmins }), email: u.email })).filter((r) => r.who);
  };
  // Messages restés non lus envoyés par email ; send et adresse publique fournis par index.js.
  router.createChatMailer = (options) => createChatMailer({
    dataDir, store: chatStore, recipients: router.mailRecipients,
    conversationsFor: (who) => [
      { id: 'general', kind: 'general', title: 'Général' },
      ...listMembers().filter((m) => m.username !== who.username).map((m) => ({ id: dmId(who.username, m.username), kind: 'dm', title: `Message privé de ${m.displayName}` })),
      ...listCampaigns({ campaignUser: who }).map((c) => ({ id: `campaign-${c.id}`, kind: 'campaign', title: `Campagne « ${c.name} »` })),
    ],
    ...options,
  });
  const chatRouter = createChatRouter({
    store: chatStore,
    listMembers,
    listCampaigns,
    feedbackTo,
    isAdmin: (req) => req.campaignUser.permissions.has('admin'),
    log,
    logChat: (req, action, detail) => accessStore.log({ user: userFrom(req), action, detail }),
  });
  router.use('/chat', chatRouter);
  router.postChatAs = chatRouter.postAs;

  router.get('/me', (req, res) => {
    const u = req.campaignUser;
    res.json({ username: u.username, displayName: u.displayName || '', role: u.role, roleLabel: u.roleLabel, menus: u.menus || null, permissions: [...u.permissions], applications: effectiveApplications(u) });
  });
  // Changement de son propre mot de passe (compte House Insight) : l'ancien est exigé.
  router.post('/me/password', (req, res) => {
    const u = req.campaignUser;
    const user = accessStore.get().users.find((x) => x.username === u.username);
    if (!user || user.auth !== 'local') return res.status(400).json({ error: 'Ce compte n’a pas encore de mot de passe House Insight : demandez-le à l’administrateur.' });
    if (!user.passwordHash || !verifyPassword(String(req.body?.currentPassword || ''), user.passwordHash)) {
      return res.status(401).json({ error: 'Mot de passe actuel incorrect.' });
    }
    const result = accessStore.setPassword(u.username, req.body?.newPassword, userFrom(req));
    if (result.error) return res.status(400).json({ error: result.error });
    log(req, 'Mot de passe changé', null, u.username);
    res.json({ ok: true });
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
    const key = `${sageDbKey()}|${days}|${to}`;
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

  // ── Catalogue Sage (catégories CL_No1 / sous-catégories CL_No2 des articles) : CL_No -> intitulé ──
  router.get('/data/catalogues', async (_req, res) => {
    if (!isReportingEnabled()) return res.json({ byNo: {} });
    const key = `catalogues|${sageDbKey()}`;
    const cached = salesCache.get(key);
    if (cached && Date.now() - cached.at < SALES_CACHE_TTL_MS) return res.json(cached.payload);
    try {
      const rows = await runReportingQuery('SELECT CL_No, LTRIM(RTRIM(CL_Intitule)) AS label FROM F_CATALOGUE');
      const byNo = {};
      for (const r of rows || []) if (r?.CL_No && r.label) byNo[String(r.CL_No)] = String(r.label);
      const payload = { byNo };
      salesCache.set(key, { at: Date.now(), payload });
      res.json(payload);
    } catch (e) { res.status(502).json({ error: `Lecture du catalogue Sage impossible : ${e.message}` }); }
  });

  // ── Âge et couverture du stock (archipel : un import couvre souvent plusieurs mois de ventes) ──
  // Par référence, sur 24 mois : ventes 12 mois, dernière vente, dernière réception et rythme des réceptions
  // (bons de réception fournisseur, à défaut factures d'achat — mêmes types que le module inventaire).
  const stockAgeCache = new Map();
  router.get('/data/stock-age', async (req, res) => {
    if (!isReportingEnabled()) return res.status(503).json({ error: 'La base de reporting (HOUSE_REPORTING) n’est pas configurée sur ce serveur.' });
    const localYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = new Date();
    const key = `${sageDbKey()}|${localYmd(today)}`;
    const cached = stockAgeCache.get(key);
    if (cached && req.query.nocache !== '1' && Date.now() - cached.at < STOCK_AGE_CACHE_TTL_MS) return res.json(cached.payload);
    const back = (months) => { const d = new Date(today); d.setMonth(d.getMonth() - months); return localYmd(d); };
    try {
      const qty = 'ISNULL(TRY_CONVERT(float, l.DL_Qte), 0)';
      const sale = `(${salesFilterSql})`;
      const bl = '(l.DO_Domaine = 1 AND l.DO_Type = 13)';
      const inv = '(l.DO_Domaine = 1 AND l.DO_Type IN (16, 17))';
      const rows = await runReportingQuery(`
        SELECT
          UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
          SUM(CASE WHEN ${sale} AND l.${salesDateColumn} >= @from12 THEN ${qty} ELSE 0 END) AS sales12,
          MAX(CASE WHEN ${sale} AND ${qty} > 0 THEN l.${salesDateColumn} END) AS lastSale,
          MAX(CASE WHEN ${bl} AND ${qty} > 0 THEN l.DO_Date END) AS lastBl,
          MIN(CASE WHEN ${bl} AND ${qty} > 0 THEN l.DO_Date END) AS firstBl,
          COUNT(DISTINCT CASE WHEN ${bl} AND ${qty} > 0 THEN l.DO_Piece END) AS nBl,
          MAX(CASE WHEN ${inv} AND ${qty} > 0 THEN l.DO_Date END) AS lastInv,
          MIN(CASE WHEN ${inv} AND ${qty} > 0 THEN l.DO_Date END) AS firstInv,
          COUNT(DISTINCT CASE WHEN ${inv} AND ${qty} > 0 THEN l.DO_Piece END) AS nInv
        FROM ${salesLinesTable} l
        WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
          AND l.DO_Date >= @from24
          AND (${sale} OR ${bl} OR ${inv})
        GROUP BY UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
      `, { from12: back(12), from24: back(24) });
      const byRef = {};
      for (const r of rows || []) {
        if (!r?.ref) continue;
        byRef[r.ref] = stockAgeEntry(r);
      }
      const payload = { from: back(24), to: localYmd(today), byRef, generatedAt: new Date().toISOString() };
      stockAgeCache.clear();
      stockAgeCache.set(key, { at: Date.now(), payload });
      res.json(payload);
    } catch (e) { res.status(502).json({ error: `Lecture de l’historique du stock impossible : ${e.message}` }); }
  });

  // Durée de couverture visée par catégorie (au-delà : surstock), réglée par l'administrateur.
  router.get('/settings/coverage', (_req, res) => res.json(coverageStore.get()));
  router.put('/settings/coverage', need('admin', 'Les durées de couverture sont réglées par l’administrateur.'), (req, res) => {
    try {
      const saved = coverageStore.set(req.body, userFrom(req));
      log(req, 'Durées de couverture modifiées', null, `défaut ${saved.defaultMonths} mois, ${Object.keys(saved.byCategory).length} catégorie(s)`);
      res.json(saved);
    } catch (e) { res.status(500).json({ error: `Enregistrement impossible : ${e.message}` }); }
  });

  // ── Promotions Sage de la base active (HOUSE, ou la base de session de l'administrateur, ex. EXP_REDSTORE) ──
  // Lecture seule (F_TARIF / F_TARIFSELECT). Le reporting d'une promotion réutilise celui des campagnes.
  const readSagePromos = async () => groupSagePromos(await runReportingQuery(SAGE_PROMOS_SQL), todayYmdOf(new Date()));
  router.get('/sage-promos', async (req, res) => {
    if (storeUser(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'Réservé aux gérants et à l’administrateur.' });
    if (!isReportingEnabled()) return res.status(503).json({ error: 'La base de reporting (HOUSE_REPORTING) n’est pas configurée sur ce serveur.' });
    try {
      const promos = await readSagePromos();
      res.json({ promos: promos.map(({ refs, ...p }) => ({ ...p, articles: refs.length })) });
    } catch (e) {
      res.status(502).json({ error: `Lecture des promotions Sage impossible : ${e.message}` });
    }
  });
  router.get('/sage-promos/:key/report', async (req, res) => {
    if (storeUser(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'Le reporting (coûts et marges) n’est pas accessible à l’équipe de vente.' });
    if (!isReportingEnabled()) return res.status(503).json({ error: 'La base de reporting (HOUSE_REPORTING) n’est pas configurée sur ce serveur.' });
    try {
      const key = String(req.params.key || '');
      const today = todayYmdOf(new Date());
      const promos = await readSagePromos();
      const discounted = key === 'sage-discounted';
      // Ventes remisées : 90 derniers jours par défaut, articles recalculés sur la période demandée.
      let campaign = discounted
        ? { id: key, startDate: sagePromoCampaign([], 'sage-all', today).startDate, endDate: today }
        : sagePromoCampaign(promos, key, today);
      if (!campaign) return res.status(404).json({ error: 'Promotion Sage introuvable dans cette base.' });
      const periods = reportPeriods({ campaign, from: req.query.from, to: req.query.to, compare: req.query.compare });
      if (periods.error) return res.status(400).json({ error: periods.error });
      if (discounted) {
        const refs = await runReportingQuery(
          buildDiscountedRefsSql({ table: salesLinesTable, dateColumn: salesDateColumn, filterSql: salesFilterSql }),
          { from: periods.from, to: periods.to },
        );
        campaign = discountedCampaign({ refs: refs || [], promos, from: periods.from, to: periods.to });
      }
      const rows = [];
      for (const chunk of chunkRefs(campaign.items.map((i) => i.ref))) {
        const params = { from: periods.from, to: periods.to, prevFrom: periods.prevFrom, prevTo: periods.prevTo };
        chunk.forEach((ref, i) => { params[`r${i}`] = ref; });
        const sql = buildReportSql({ table: salesLinesTable, dateColumn: salesDateColumn, filterSql: salesFilterSql, refCount: chunk.length, discountedOnly: discounted });
        rows.push(...((await runReportingQuery(sql, params)) || []));
      }
      res.json(assembleReport({ campaign, rows, periods }));
    } catch (e) {
      res.status(502).json({ error: `Lecture des ventes impossible : ${e.message}` });
    }
  });

  // ── Reporting par promotion : ventes de la période, CMUP des ventes, marge (pas pour l'équipe de vente) ──
  const reportCache = new Map();
  router.get('/:id/report', async (req, res) => {
    if (storeUser(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'Le reporting (coûts et marges) n’est pas accessible à l’équipe de vente.' });
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    if (!isReportingEnabled()) {
      return res.status(503).json({ error: 'La base de reporting (HOUSE_REPORTING) n’est pas configurée sur ce serveur.' });
    }
    const periods = reportPeriods({ campaign, from: req.query.from, to: req.query.to, compare: req.query.compare });
    if (periods.error) return res.status(400).json({ error: periods.error });
    // Articles transférés vers une démarque suivante : comptés jusqu'à la veille de celle-ci.
    const extraItems = transferredItems(campaign, (id) => store.get(id)?.startDate || null);
    const groups = reportQueryGroups(campaign, periods, extraItems);
    const key = `${sageDbKey()}|${campaign.id}|${campaign.updatedAt}|${periods.from}|${periods.to}|${periods.compare}|${groups.map((g) => g.to).join(',')}`;
    const cached = reportCache.get(key);
    if (cached && req.query.nocache !== '1' && Date.now() - cached.at < SALES_CACHE_TTL_MS) return res.json(cached.payload);
    try {
      const rows = [];
      for (const group of groups) {
        for (const chunk of chunkRefs(group.refs)) {
          const params = { from: periods.from, to: group.to, prevFrom: periods.prevFrom, prevTo: periods.prevTo };
          chunk.forEach((ref, i) => { params[`r${i}`] = ref; });
          const sql = buildReportSql({ table: salesLinesTable, dateColumn: salesDateColumn, filterSql: salesFilterSql, refCount: chunk.length });
          rows.push(...((await runReportingQuery(sql, params)) || []));
        }
      }
      const payload = assembleReport({ campaign, rows, periods, extraItems });
      if (reportCache.size > 50) reportCache.clear();
      reportCache.set(key, { at: Date.now(), payload });
      res.json(payload);
    } catch (e) {
      res.status(502).json({ error: `Lecture des ventes impossible : ${e.message}` });
    }
  });

  // ── Reporting : colonnes personnalisées partagées et export Excel ──
  // Lecture : tous ceux qui voient le reporting. Création / saisie : profils de préparation (gérant, admin).
  const reportCustom = createReportCustomStore({ dataDir, fs, path });
  const canEditReport = (req) => !storeUser(req) && PREPARATION_PERMISSIONS.some((p) => req.campaignUser.permissions.has(p));
  const REPORT_DENIED = 'Le reporting (coûts et marges) n’est pas accessible à l’équipe de vente.';
  const EDIT_DENIED = 'Votre profil peut consulter le reporting mais pas créer de colonnes ni saisir de valeurs.';
  router.get('/:id/report/custom', (req, res) => {
    if (storeUser(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: REPORT_DENIED });
    if (!store.get(req.params.id)) return res.status(404).json({ error: 'Campagne introuvable.' });
    try {
      res.json({ columns: reportCustom.columns(), values: reportCustom.values(req.params.id), canEdit: canEditReport(req) });
    } catch (e) { res.status(500).json({ error: `Lecture des colonnes impossible : ${e.message}` }); }
  });
  router.put('/report/columns', (req, res) => {
    if (!canEditReport(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: EDIT_DENIED });
    try {
      const before = reportCustom.columns().map((c) => c.label);
      const columns = reportCustom.saveColumns(req.body?.columns, userFrom(req));
      const after = columns.map((c) => c.label);
      const added = after.filter((l) => !before.includes(l));
      const removed = before.filter((l) => !after.includes(l));
      log(req, 'Reporting : colonnes personnalisées', null, [added.length ? `ajout ${added.join(', ')}` : '', removed.length ? `suppression ${removed.join(', ')}` : ''].filter(Boolean).join(' · ') || 'modification');
      res.json({ columns });
    } catch (e) { res.status(500).json({ error: `Enregistrement des colonnes impossible : ${e.message}` }); }
  });
  router.put('/:id/report/values', (req, res) => {
    if (!canEditReport(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: EDIT_DENIED });
    if (!store.get(req.params.id)) return res.status(404).json({ error: 'Campagne introuvable.' });
    try {
      const result = reportCustom.setValue(req.params.id, req.body?.ref, String(req.body?.columnId || ''), req.body?.value, userFrom(req));
      if (result.error) return res.status(400).json({ error: result.error });
      res.json({ value: result.value });
    } catch (e) { res.status(500).json({ error: `Enregistrement impossible : ${e.message}` }); }
  });
  router.post('/:id/report.xlsx', async (req, res) => {
    if (storeUser(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: REPORT_DENIED });
    const payload = sanitizeXlsxPayload(req.body);
    // Promotion Sage (sage-<TF_No> / sage-all) : pas de campagne enregistrée, le titre vient du tableau exporté.
    const sagePromo = /^sage-(all|discounted|\d+)$/.test(String(req.params.id));
    const campaign = sagePromo ? { id: req.params.id, name: String(req.body?.title || 'promotion-sage').split(' · ')[0] } : store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    if (!payload.columns.length) return res.status(400).json({ error: 'Aucune colonne à exporter.' });
    try {
      const buffer = await buildReportXlsx(ExcelJS, payload);
      const name = `reporting-${String(campaign.name || 'campagne').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.xlsx`;
      log(req, 'Reporting exporté (Excel)', campaign, `${payload.rows.length} ligne(s), ${payload.columns.length} colonne(s)`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="reporting.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.send(buffer);
    } catch (e) { res.status(500).json({ error: `Création du fichier Excel impossible : ${e.message}` }); }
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
    // Comptes bloqués après trop d'essais : { identifiant: heure de fin (ms) }.
    const now = Date.now();
    const locks = Object.fromEntries([...failures].filter(([, f]) => f.until > now).map(([u, f]) => [u, f.until]));
    res.json({ ...publicAccess(accessStore.get()), permissions: PERMISSIONS, applications: APPLICATIONS, envAdmins, passwordMinLength: PASSWORD_MIN_LENGTH, locks });
  });
  // Débloque un compte (trop d'essais) sans toucher à son mot de passe ni à son code.
  router.post('/admin/users/:username/unlock', need('admin'), (req, res) => {
    const username = normalizeUser(req.params.username);
    const wasLocked = failures.get(username)?.until > Date.now();
    failures.delete(username);
    log(req, 'Compte débloqué', null, username);
    res.json({ ok: true, wasLocked });
  });
  router.post('/admin/users/:username/password', need('admin'), (req, res) => {
    const result = accessStore.setPassword(req.params.username, req.body?.password, userFrom(req));
    if (result.error) return res.status(400).json({ error: result.error });
    failures.delete(normalizeUser(req.params.username));
    log(req, 'Mot de passe défini', null, normalizeUser(req.params.username));
    res.json({ ok: true });
  });
  // Email de test à l'adresse enregistrée du compte (router.sendTestMail : fourni par index.js).
  router.post('/admin/users/:username/test-mail', need('admin'), async (req, res) => {
    const username = normalizeUser(req.params.username);
    const to = accessStore.get().users.find((u) => u.username === username)?.email;
    if (!to) return res.status(400).json({ error: 'Aucune adresse email enregistrée pour ce compte.' });
    if (!router.sendTestMail) return res.status(503).json({ error: 'Envoi d’emails indisponible sur ce serveur.' });
    try {
      const via = await router.sendTestMail({ to });
      log(req, 'Email de test envoyé', null, username);
      res.json({ ok: true, to, via });
    } catch (e) { res.status(502).json({ error: `Email non envoyé : ${e.message}` }); }
  });
  // Code PIN d'un compte (4 ou 6 chiffres, vide = retiré).
  router.post('/admin/users/:username/pin', need('admin'), (req, res) => {
    const result = accessStore.setPin(req.params.username, req.body?.pin, userFrom(req));
    if (result.error) return res.status(400).json({ error: result.error });
    failures.delete(normalizeUser(req.params.username));
    log(req, result.hasPin ? 'Code défini' : 'Code retiré', null, normalizeUser(req.params.username));
    res.json(result);
  });
  // Reprise des comptes H-Flow (fichier users.json de H-Flow sur ce poste) : GET = aperçu, POST = import.
  const readHFlowUsers = () => {
    const file = String(process.env.HFLOW_USERS_FILE || 'F:/H-FLOW/server/data/users.json');
    try { return { users: JSON.parse(fs.readFileSync(file, 'utf8')), file }; } catch (e) {
      return { error: e?.code === 'ENOENT' ? `Comptes H-Flow introuvables (${file}). Réglez HFLOW_USERS_FILE dans server.env.` : `Lecture des comptes H-Flow impossible : ${e.message}`, file };
    }
  };
  router.get('/admin/hflow-import', need('admin'), (_req, res) => {
    const { users, error, file } = readHFlowUsers();
    if (error) return res.status(404).json({ error, file });
    res.json({ file, ...accessStore.importHFlow(users, { apply: false }) });
  });
  router.post('/admin/hflow-import', need('admin'), (req, res) => {
    const { users, error, file } = readHFlowUsers();
    if (error) return res.status(404).json({ error, file });
    const result = accessStore.importHFlow(users, { apply: true, by: userFrom(req) });
    log(req, 'Comptes H-Flow repris', null, `${result.report.filter((r) => r.action === 'created').length} créé(s), ${result.report.filter((r) => r.action === 'linked').length} rattaché(s)`);
    res.json({ file, ...result, access: { ...publicAccess(accessStore.get()), permissions: PERMISSIONS, applications: APPLICATIONS, envAdmins, passwordMinLength: PASSWORD_MIN_LENGTH } });
  });
  router.put('/admin/access', need('admin'), (req, res) => {
    try {
      const incomingRoles = req.body?.roles || {};
      const incomingUsers = Array.isArray(req.body?.users) ? req.body.users : [];
      if (incomingUsers.some(u => !incomingRoles[u.role] && !['admin','lecture','vendeur'].includes(u.role))) return res.status(400).json({error:'Un rôle utilisé par un compte ne peut pas être supprimé.'});
      const badEmail = incomingUsers.find(u => String(u?.email || '').trim() && !cleanEmail(u.email));
      if (badEmail) return res.status(400).json({error:`Adresse email invalide pour le compte « ${badEmail.username} ».`});
      const aliasError = aliasConflict(incomingUsers);
      if (aliasError) return res.status(400).json({error:aliasError});
      const self = incomingUsers.find(u => normalizeUser(u.username) === req.campaignUser.username);
      if (req.campaignUser.auth === 'local' && (!self || self.active === false || !(self.role === 'admin' || incomingRoles[self.role]?.permissions?.includes('admin')))) return res.status(400).json({error:'Vous ne pouvez pas retirer votre propre accès administrateur.'});
      const saved = accessStore.save(req.body, userFrom(req));
      log(req, 'Droits modifiés', null, `${saved.users.length} utilisateur(s), ${Object.keys(saved.roles).length} rôle(s)`);
      res.json({ ...publicAccess(saved), permissions: PERMISSIONS, applications: APPLICATIONS, envAdmins, passwordMinLength: PASSWORD_MIN_LENGTH });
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
  // Un brouillon n'existe pas pour l'équipe de vente, quelle que soit la route.
  router.param('id', (req, res, next, id) => {
    if (!storeUser(req)) return next();
    const campaign = store.get(id);
    if (campaign && !storeVisible(campaign)) return res.status(404).json({ error: 'Campagne introuvable.' });
    next();
  });

  router.get('/', (req, res) => {
    try {
      const list = store.list();
      res.json({ campaigns: storeUser(req) ? list.filter(storeVisible).map(stripMargins) : list });
    } catch (e) { res.status(500).json({ error: `Lecture des campagnes impossible : ${e.message}` }); }
  });

  router.get('/:id', (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    res.json({ campaign: forUser(req, campaign) });
  });

  router.post('/', need('planning.create', 'Vous n’avez pas le droit de créer une campagne.'), (req, res) => {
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
    if (storeUser(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'L’équipe de vente consulte les campagnes sans les modifier.' });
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

  // ── Échange Excel « format House » (sélection + remises) ──────────────────
  // Lecture d'un classeur de sélection : rien n'est enregistré ici, le client fusionne puis enregistre (PUT).
  const canPrepare = (req) => !storeUser(req) && ['products.edit', 'discounts.edit', 'admin'].some((p) => can(req, p));
  router.post('/import/parse', express.raw({ type: () => true, limit: IMPORT_MAX_BYTES }), async (req, res) => {
    if (!canPrepare(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'Vous n’avez pas le droit d’importer une sélection.' });
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) return res.status(400).json({ error: 'Le fichier doit être un classeur Excel .xlsx.' });
    try {
      const { sheets } = await parseSelectionWorkbook(ExcelJS, buffer);
      if (!sheets.length) return res.status(400).json({ error: 'Aucune feuille avec une colonne « Référence Article » n’a été trouvée.' });
      res.json({ sheets });
    } catch (e) { res.status(400).json({ error: `Lecture du classeur impossible : ${e.message}` }); }
  });
  router.post('/:id/house.xlsx', async (req, res) => {
    if (!canPrepare(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'Vous n’avez pas le droit d’exporter la sélection.' });
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    const payload = sanitizeHouseExport(req.body);
    if (!payload.lines.length) return res.status(400).json({ error: 'Aucun produit à exporter.' });
    try {
      const buffer = await buildHouseXlsx(ExcelJS, { campaign, ...payload });
      const name = `selection-${String(campaign.name || 'campagne').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.xlsx`;
      log(req, 'Sélection exportée (Excel House)', campaign, `${payload.lines.length} produit(s)`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="selection.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.send(buffer);
    } catch (e) { res.status(500).json({ error: `Création du fichier Excel impossible : ${e.message}` }); }
  });

  // Tableau Excel générique de la page (catalogue, tableau des remises) : contient les coûts d'achat.
  router.post('/export.xlsx', async (req, res) => {
    if (!canPrepare(req)) return res.status(403).json({ code: 'CAMPAIGNS_FORBIDDEN', error: 'Vous n’avez pas le droit d’exporter ce tableau.' });
    const payload = sanitizeXlsxPayload(req.body);
    if (!payload.columns.length) return res.status(400).json({ error: 'Aucune colonne à exporter.' });
    const sheetName = String(req.body?.sheetName || 'Export').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Export';
    try {
      const buffer = await buildReportXlsx(ExcelJS, { ...payload, sheetName });
      log(req, `Export Excel : ${sheetName}`, null, `${payload.rows.length} ligne(s)`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="export.xlsx"');
      res.send(buffer);
    } catch (e) { res.status(500).json({ error: `Création du fichier Excel impossible : ${e.message}` }); }
  });

  // ── Remises validées -> promotions Sage + PrestaShop ──────────────────────
  router.get('/:id/promotions/plan', (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    res.json(buildPromotionPlan(campaign));
  });

  // Chevauchements avec le déstockage permanent et les autres démarques (voir overlap.js).
  const computeOverlaps = async (campaign) => {
    const sageRows = fetchPromoRowsInWindow ? await fetchPromoRowsInWindow(campaign.startDate, campaign.endDate) : [];
    return resolveCampaignOverlaps(campaign, { campaigns: store.list(), sageRows });
  };
  router.get('/:id/overlaps', async (req, res) => {
    const campaign = store.get(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
    try {
      res.json({ ...(await computeOverlaps(campaign)), sageChecked: !!fetchPromoRowsInWindow });
    } catch (e) { res.status(502).json({ error: `Vérification des promotions Sage impossible : ${e.message}` }); }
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
    if (!buildPromotionPlan(campaign).toCreate.length) return res.status(400).json({ error: 'Aucune nouvelle promotion à créer (aucune remise, ou promotions déjà créées).' });
    applying.add(campaign.id);
    try {
      // 1. Chevauchements : exclusion (déstockage, démarque plus récente) puis retrait de la démarque précédente.
      let overlaps;
      try { overlaps = await computeOverlaps(campaign); } catch (e) {
        return res.status(502).json({ error: `Vérification des promotions Sage impossible : ${e.message}` });
      }
      const at = new Date().toISOString();
      const user = userFrom(req);
      if (overlaps.excluded.length) {
        const { items } = withoutRefs(campaign, overlaps.excluded.map((x) => x.ref));
        const saved = store.update(campaign.id, { items, overlapExcluded: [...(campaign.overlapExcluded || []), ...overlaps.excluded.map((x) => ({ ...x, at }))] }, user);
        if (saved.campaign) Object.assign(campaign, saved.campaign);
        log(req, 'Articles exclus (chevauchement)', campaign, overlaps.excluded.map((x) => `${x.ref} : ${x.label}`).join(' · '));
      }
      const sageRemovals = overlaps.transfers.sage.map((p) => ({ promoId: p.promoId, refs: p.refs }));
      if (sageRemovals.length) {
        if (!removeRefsFromPromotions) return res.status(503).json({ error: 'Retrait des articles de la démarque précédente indisponible sur ce serveur.' });
        const { json: removal } = await removeRefsFromPromotions(sageRemovals);
        const failed = (removal?.results || []).filter((r) => !r.ok);
        if (!Array.isArray(removal?.results) || failed.length) {
          log(req, 'Échec retrait démarque précédente', campaign, removal?.message || failed.map((r) => r.message).join(' · '));
          return res.status(502).json({
            error: `Retrait des articles de la démarque précédente impossible : ${removal?.message || failed.map((r) => r.message).join(' · ')}. Aucune promotion n’a été créée.`,
            campaign: store.get(campaign.id),
          });
        }
      }
      for (const t of overlaps.transfers.campaigns) {
        const other = store.get(t.id);
        if (!other) continue;
        const patch = withoutRefs(other, t.refs);
        // until / items : le reporting de l'ancienne campagne compte encore ces articles jusqu'à cette date.
        const moved = new Set(t.refs.map((r) => String(r).toUpperCase()));
        const items = (other.items || []).filter((i) => moved.has(String(i.ref || '').trim().toUpperCase()))
          .map((i) => ({ ref: i.ref, name: i.name || '', remisePct: Number(i.remisePct) || 0, ...(i.snapshot ? { snapshot: i.snapshot } : {}) }));
        const until = new Date(`${campaign.startDate}T00:00:00`);
        until.setDate(until.getDate() - 1);
        const untilYmd = `${until.getFullYear()}-${String(until.getMonth() + 1).padStart(2, '0')}-${String(until.getDate()).padStart(2, '0')}`;
        patch.overlapTransferred = [...(other.overlapTransferred || []), { refs: t.refs, toCampaignId: campaign.id, toName: campaign.name, at, until: untilYmd, items }];
        const saved = store.update(other.id, patch, user);
        if (saved.campaign) {
          log(req, 'Articles transférés vers la démarque suivante', saved.campaign, `${t.refs.length} réf. → ${campaign.name}`);
          outlook?.pushOne(other.id);
        }
      }
      // Sage seule (promotion non créée par une campagne) : trace sur la campagne.
      const sageOnly = overlaps.transfers.sage.filter((p) => !p.campaignId);
      if (sageOnly.length) log(req, 'Articles retirés de promotions Sage existantes', campaign, sageOnly.map((p) => `n° ${p.promoId} : ${p.refs.length} réf.`).join(' · '));

      // 2. Création des promotions de la campagne.
      const { toCreate } = buildPromotionPlan(campaign);
      if (!toCreate.length) {
        return res.status(400).json({ error: 'Plus aucun article remisé à mettre en promotion : tous sont déjà dans une autre promotion prioritaire.', campaign: store.get(campaign.id), overlaps });
      }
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
        overlaps,
        campaigns: overlaps.transfers.campaigns.map((t) => store.get(t.id)).filter(Boolean),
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
  router.post('/:id/visuals', need('visuals.create', 'Vous n’avez pas le droit de déposer des visuels.'),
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
  router.put('/:id/visuals/:vid', need('visuals.edit', 'Vous n’avez pas le droit de modifier les visuels.'), (req, res) => {
    const campaign = withCampaign(req, res);
    if (!campaign) return;
    const result = visualStore.update(campaign.id, req.params.vid, req.body || {}, userFrom(req));
    if (result.notFound) return res.status(404).json({ error: 'Visuel introuvable.' });
    if (req.body?.status === 'published') log(req, 'Visuel publié', campaign, result.visual.originalName);
    res.json({ visual: result.visual });
  });
  router.delete('/:id/visuals/:vid', need('visuals.delete', 'Vous n’avez pas le droit de supprimer les visuels.'), (req, res) => {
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
  router.put('/:id/strategy', need('publish', 'Vous n’avez pas le droit de modifier la stratégie marketing.'), (req, res) => {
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

  // ── Étiquettes promo et PLV (magasin), une fois les remises validées ──────
  // Fiche Sage complète (dimensions, matière, adresse de la fiche produit pour le QR code).
  const fetchLabelProduct = async (ref) => {
    const r = await fetch(`${internalApiBase}/api/labels/product/${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    return (await r.json().catch(() => ({})))?.product || null;
  };
  // Fiche boutique (House Insight / PrestaShop) : photo et caractéristiques imprimées sur l'étiquette 7 × 20.
  // Sans fiche boutique, l'étiquette se contente des données Sage.
  const fetchLabelShopInfo = async (ref) => {
    try {
      const r = await fetch(`${internalApiBase}/api/prestashop/url-by-reference?ref=${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(20_000) });
      const match = r.ok ? await r.json().catch(() => ({})) : {};
      const id = Number(match?.productId || 0);
      const url = /^https?:\/\//i.test(String(match?.url || '')) ? String(match.url) : '';
      if (!id) return { image: '', features: [], url };
      let features = [];
      try {
        const f = await fetch(`${internalApiBase}/api/prestashop/product-label-features?productId=${id}`, { signal: AbortSignal.timeout(30_000) });
        const json = f.ok ? await f.json().catch(() => ({})) : {};
        features = (Array.isArray(json.features) ? json.features : [])
          .map((x) => ({ name: String(x?.name || '').trim(), value: String(x?.value || '').trim() }))
          .filter((x) => x.name && x.value);
      } catch { features = []; }
      return { image: `/api/prestashop/product-cover/${id}`, features, url };
    } catch { return { image: '', features: [], url: '' }; }
  };
  const LABELS_DENIED = 'La préparation des étiquettes n’est pas ouverte à votre profil.';
  // Déstockage : produits d'une promotion Sage commencée et sans date de fin (bandeau jaune).
  const readClearance = async () => {
    if (!isReportingEnabled()) return new Set();
    try { return clearanceRefs(await readSagePromos(), todayYmdOf(new Date())); } catch { return new Set(); }
  };
  // Données imprimées en plus du prix (étiquette 7 × 20) : fiche Sage (dimensions, matière), fiche boutique
  // (photo, caractéristiques), QR code vers house-store.com et déstockage. Ni coût ni marge.
  const labelExtras = async (ref, p = {}, clearance = new Set()) => {
    const shop = await fetchLabelShopInfo(ref);
    // QR code : fiche du produit sur house-store.com (adresse du site, sinon celle de la fiche Sage).
    const qrUrl = shop.url || (/^https?:\/\//i.test(String(p.url || '')) ? String(p.url) : '');
    let qr = '';
    if (qrUrl) {
      try { qr = await QRCode.toDataURL(qrUrl, { margin: 1, width: 240, errorCorrectionLevel: 'M' }); } catch { qr = ''; }
    }
    const dim = (v) => (Number(v) > 0 ? Number(v) : 0);
    return {
      material: String(p.material || ''), lengthCm: dim(p.lengthCm), depthCm: dim(p.depthCm), heightCm: dim(p.heightCm), qr,
      image: shop.image, features: shop.features, clearance: clearance.has(String(ref).toUpperCase()),
    };
  };
  // Étiquettes hors campagne (module Inventaire, « Étiquettes magasin ») : mêmes données, par référence.
  router.get('/labels/extras', need('labels.print', LABELS_DENIED), async (req, res) => {
    const refs = [...new Set(String(req.query.refs || '').split(',').map((r) => r.trim().toUpperCase()).filter(Boolean))].slice(0, 60);
    if (!refs.length) return res.status(400).json({ error: 'Références manquantes.' });
    try {
      const clearance = await readClearance();
      const items = {};
      await Promise.all(refs.map(async (ref) => {
        let p = null;
        try { p = await fetchLabelProduct(ref); } catch { p = null; }
        items[ref] = await labelExtras(ref, p || {}, clearance);
      }));
      res.json({ items });
    } catch (e) { res.status(500).json({ error: `Lecture des produits impossible : ${e.message}` }); }
  });
  // Étiquettes d'une campagne, imprimées depuis House Store (/inventaire, onglet Étiquettes) : prix validés,
  // même avant le début de la promotion Sage. Ni brouillon, ni campagne terminée. Ni coût ni marge.
  const labelCampaign = (id) => {
    const c = store.get(id);
    return c && ['validated', 'published'].includes(c.status) && c.endDate >= todayYmdOf(new Date()) ? c : null;
  };
  const labelRows = (campaign) => {
    const priced = new Set((campaign.items || []).filter((i) => Number.isFinite(i.snapshot?.priceTtc)).map((i) => i.ref));
    // Prix enregistré à la validation ; à défaut, prix Sage du jour.
    return campaignRows(campaign, async (ref) => {
      const price = priced.has(ref) ? 0 : Number((await fetchLabelProduct(ref))?.price || 0);
      return price > 0 ? { price: Math.round(price) } : null;
    });
  };
  const campaignHead = (c) => ({ id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate });
  const LABEL_CAMPAIGN_GONE = 'Cette campagne n’est pas disponible pour les étiquettes : remises non validées, campagne terminée ou supprimée.';
  router.get('/labels/campaigns', need('labels.print', LABELS_DENIED), (_req, res) => {
    try {
      const campaigns = store.list().map((c) => labelCampaign(c.id)).filter(Boolean)
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
        .map((c) => ({ ...campaignHead(c), products: (c.items || []).length, discounted: (c.items || []).filter((i) => i.remisePct > 0).length }));
      res.json({ campaigns });
    } catch (e) { res.status(500).json({ error: `Lecture des campagnes impossible : ${e.message}` }); }
  });
  router.get('/labels/campaigns/:campaignId', need('labels.print', LABELS_DENIED), async (req, res) => {
    try {
      const campaign = labelCampaign(req.params.campaignId);
      if (!campaign) return res.status(404).json({ error: LABEL_CAMPAIGN_GONE });
      const labels = (await labelRows(campaign)).map(({ ref, name, priceTtc, remisePct, discountedTtc }) => ({ ref, name, priceTtc, remisePct, discountedTtc }));
      res.json({ campaign: campaignHead(campaign), labels });
    } catch (e) { res.status(500).json({ error: `Lecture des produits impossible : ${e.message}` }); }
  });
  // Trace dans le journal (tableau de bord de l'administrateur) : qui a préparé quoi.
  router.post('/labels/campaigns/:campaignId/printed', need('labels.print', LABELS_DENIED), (req, res) => {
    const campaign = labelCampaign(req.params.campaignId);
    if (!campaign) return res.status(404).json({ error: LABEL_CAMPAIGN_GONE });
    const count = Math.max(0, Math.min(10_000, Math.round(Number(req.body?.count) || 0)));
    log(req, 'Étiquettes préparées', campaign, `${count} étiquette(s) depuis House Store`);
    res.json({ ok: true });
  });
  // Impression Godex (module Inventaire) : { campaign, prices: Map(ref -> ligne) }, ou null si indisponible.
  router.labelPrices = async (id) => {
    const campaign = labelCampaign(id);
    return campaign ? { campaign: campaignHead(campaign), prices: new Map((await labelRows(campaign)).map((r) => [String(r.ref).toUpperCase(), r])) } : null;
  };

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

  router.delete('/:id', need('planning.delete', 'Vous n’avez pas le droit de supprimer une campagne.'), (req, res) => {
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
  // catalog : lecture des données Sage brutes (prix d'achat compris), refusée à l'équipe de vente.
  router.sessionUser = (req, { catalog = false } = {}) => {
    const s = verifySession(readCookie(req, SESSION_COOKIE), sessionSecret);
    if (!s) return '';
    const who = resolveAccess(accessStore.get(), s.u, { envAdmins });
    if (!who?.permissions.has('view') || !canAccessApp(who, 'campaigns') || (catalog && isStoreRole(who))) return '';
    return who.username;
  };
  // Photos produits du site : page Campagnes, et comptes qui impriment des étiquettes (caisses, vendeurs) même
  // sans l'application Campagnes. Même identification et même droit que /labels/extras, qui donne l'adresse de la photo.
  router.canReadProductPhotos = (req) => {
    const { who } = identify(req);
    return !!who && (who.permissions.has('labels.print') || (who.permissions.has('view') && canAccessApp(who, 'campaigns')));
  };
  // Administrateur House Insight connecté avec un mot de passe (compte House Insight ou Windows), sinon null.
  // Le poste serveur sans session n'est pas retenu : les appels internes en 127.0.0.1 passent aussi par là.
  router.adminUser = (req) => {
    const local = verifySession(readCookie(req, SESSION_COOKIE), sessionSecret);
    const session = local ? { username: local.u, mode: 'local' } : resolveSession(req);
    if (!session?.username || !(session.mode === 'local' || session.mode === 'password')) return null;
    const who = resolveAccess(accessStore.get(), session.username, { envAdmins });
    if (!who || (who.auth && (who.auth === 'local') !== (session.mode === 'local'))) return null;
    return who.permissions.has('admin') ? who : null;
  };

  return router;
}
