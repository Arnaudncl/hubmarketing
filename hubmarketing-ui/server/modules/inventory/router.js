// API des inventaires magasin (/api/inventaire), pages /inventaire (vendeurs) et /inventaire/direction.
//  - Droits (comptes House Insight, voir campaigns/access.js) :
//      inventory.count    : compter et envoyer à la direction (aucune écriture dans Sage)
//      inventory.request  : demander un inventaire (famille, fournisseur, références), consulter les comptages
//      inventory.validate : contrôler les écarts et ajuster le stock Sage
//  - Stock et articles lus dans la base Sage (HOUSE) ; ventes et achats dans HOUSE_REPORTING.
//  - Ajustement Sage : service SageStockApi (Objets Métiers), un mouvement d'entrée ou de sortie par article.
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';
import express from 'express';
import { canAccessApp, effectiveApplications } from '../campaigns/applications.js';
import { tabHidden } from '../campaigns/access.js';
import { createSalesRouter } from '../sales/router.js';
import { canonicalScanCode } from '../barcode.js';
import {
  DEFAULT_DEPOTS, SCOPE_TYPES, STATUS, THRESHOLDS, normRef, cleanText, sanitizeScope, scopeWhereSql, buildScopeArticlesSql,
  lineFromArticle, applyCount, computeReview, DEFAULT_PACK_FIELD, packFieldSql, parsePack, planPush, statusAfterPush, sellerView, summary,
} from './logic.js';
import { createInventoryStore } from './store.js';
import {
  ADD_STATUS, lineKey, sanitizeAdditionLines, additionLineFromArticle, computeAdditionReview, planAdditions, statusAfterAdditions,
  additionSellerView, additionSummary,
} from './additions.js';
import { SAGE_PROMOS_SQL, groupSagePromos, clearanceRefs, localYmd } from '../campaigns/sage-promos.js';
import { buildGodexJob, colorisName, degriffePrice, sanitizeLabelLines, sendRaw } from './godex.js';
import { createPrintersStore, renderPdfWithEdge, sanitizeSheetHtml, sendPdfToPrinter } from './printers.js';

const CACHE_MS = 30 * 60 * 1000;
const SQL_CHUNK = 500; // SQL Server : 2100 paramètres au plus par requête
const chunks = (list, size = SQL_CHUNK) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const dayOf = (v) => { if (!v) return null; const d = v instanceof Date ? v : new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); };
const REF_SQL = 'UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64)))))';
const STOCK_REF_SQL = 'UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))))';
// Champs d'un article affiché aux vendeurs (recherche et catalogue hors ligne), sans coût d'achat.
const ARTICLE_SELECT = `
  ${REF_SQL} AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
    NULLIF(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64)))), '') AS barcode,
    LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family,
    TRY_CONVERT(float, p.AR_PrixVen) AS price, TRY_CONVERT(int, p.AR_PrixTTC) AS priceIsTtc,
    TRY_CONVERT(int, p.AR_Gamme1) AS gamme1
  FROM F_ARTICLE p LEFT JOIN F_FAMILLE fam ON fam.FA_CodeFamille = p.FA_CodeFamille`;
// Catalogue hors ligne des vendeurs : reconstruit au plus toutes les 2 minutes (stock assez frais, Sage peu sollicité).
const CATALOG_MS = 2 * 60 * 1000;

export function createInventoryRouter({
  dataDir,
  identify, // req -> { who } | { status, code, error } (session House Insight, voir campaigns/router.js)
  log = () => {},
  runQuery,
  runReportingQuery,
  isReportingEnabled = () => true,
  salesLinesTable = 'F_DOCLIGNE',
  salesFilterSql = '((DO_Domaine = 0 AND DO_Type IN (6, 7)) OR (DO_Domaine = 3 AND DO_Type = 30))',
  stockTable = 'F_ARTSTOCK',
  depotNames = DEFAULT_DEPOTS,
  readDatabase = () => '', // base Sage lue par House Insight (HOUSE)
  scopedDatabase = () => '', // base de session de l'administrateur si ce n'est pas HOUSE ('' sinon)
  sageSalesApi = null,
  sageApi = null, // { status(): { ok, database, error }, push({ depot, ref, realQty, user }): { ok, error } }
  packField = DEFAULT_PACK_FIELD, // information libre Sage « unités par colis »
  gammeTable = 'F_ARTGAMME', // coloris (énumérés de gamme)
  gamStockTable = 'F_GAMSTOCK', // stock par coloris
  enumRefTable = 'F_ARTENUMREF', // code-barres par coloris
  // Ajouts de quantité : bases Sage au choix du vendeur, lues explicitement (sans la base de session administrateur).
  databases = [],
  runQueryOn = null, // (database, sql, params, { reporting }) -> lignes
  // Pont Objets Métiers (HouseArticleBridge) : input { operation: 'stock-entry', database, requestId, stockEntry } -> reçu
  // { ok, piece, uncertain, error }. Mouvement d'entrée dans la base demandée, coloris compris.
  stockEntry = null,
  // Notifications push : notify(match(who), { title, body, url, tag }, { exclude }) ; ne bloque jamais l'action.
  notify = () => {},
  // Email à la direction pour un ajout de quantité : mailAddition(add, match(who), { exclude }) ; ne bloque jamais l'envoi.
  mailAddition = () => {},
  // Godex G300 réseau (étiquettes code-barres 42,5 × 18) : { host, port } ; null = impression serveur indisponible.
  labelPrinter = null,
  // Prix d'une campagne validée pour ses étiquettes : (id) -> { campaign, prices: Map(ref -> ligne) } ou null.
  campaignLabelPrices = async () => null,
  sendToPrinter = sendRaw,
  // Planches A4 imprimées par le serveur sur l'imprimante du compte (réglage administrateur) : HTML -> PDF -> IPPS.
  renderPdf = renderPdfWithEdge,
  printPdf = sendPdfToPrinter,
}) {
  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));
  const store = createInventoryStore({ dataDir });
  const addStore = createInventoryStore({ dataDir, fileName: 'additions.json', prefix: 'AJ', createdLabel: 'Ajout de quantité envoyé à la direction' });
  const printers = createPrintersStore({ dataDir });
  let sheetBusy = 0;
  const validating = new Set();
  const cache = new Map();
  const cached = async (key, fn) => {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = await fn();
    cache.set(key, { value, until: Date.now() + CACHE_MS });
    return value;
  };

  // ── Identification ─────────────────────────────────────────────────────────
  router.use((req, res, next) => {
    const { who, status, code, error } = identify(req);
    if (status) return res.status(status).json({ code, error });
    const perms = who?.permissions;
    if (!perms || (!canAccessApp(who, 'store') && !canAccessApp(who, 'inventory'))) {
      return res.status(403).json({ code: 'INVENTORY_FORBIDDEN', error: 'Votre compte n’a pas accès aux inventaires. Demandez l’accès à l’administrateur.' });
    }
    req.invUser = who;
    next();
  });
  const allowed = (req, perm) => req.invUser.permissions.has(perm) && (!perm.startsWith('inventory.') || canAccessApp(req.invUser, 'inventory'));
  // Onglet masqué pour le rôle (droit « Voir » décoché) : ses actions sont refusées. La direction garde sa page.
  const TAB_ACTIONS = { 'labels.print': 'labels', 'inventory.count': 'inventory', 'inventory.uncount': 'inventory', 'inventory.additions': 'inventory' };
  const can = (req, perm) => allowed(req, perm) && !(TAB_ACTIONS[perm] && tabHidden(req.invUser, TAB_ACTIONS[perm]));
  const needStore = (req,res,next) => canAccessApp(req.invUser,'store') ? next() : res.status(403).json({error:'Votre rôle ne donne pas accès à House Store.'});
  const need = (perm, message) => (req, res, next) => (can(req, perm) ? next() : res.status(403).json({ code: 'INVENTORY_FORBIDDEN', error: message }));
  const userOf = (req) => req.invUser.displayName || req.invUser.username;
  const isManager = (req) => ['inventory.request', 'inventory.validate', 'inventory.recount', 'inventory.cancel', 'inventory.reject'].some((p) => can(req, p));
  const needManager = (req, res, next) => (isManager(req) ? next() : res.status(403).json({ code: 'INVENTORY_FORBIDDEN', error: 'Réservé à la direction.' }));
  // Même route pour annuler et rejeter ({ reject: true }) : un droit pour chacun.
  const needClose = (req, res, next) => (req.body?.reject
    ? need('inventory.reject', 'Vous n’avez pas le droit de rejeter un comptage ou un ajout.')
    : need('inventory.cancel', 'Vous n’avez pas le droit d’annuler une demande.'))(req, res, next);
  const audit = (req, action, inv, detail = '') => log({ user: userOf(req), action: `Inventaire · ${action}`, campaignName: inv?.number || '', detail });
  const fail = (res, e, what) => res.status(500).json({ error: `${what} : ${e.message}` });
  // Destinataires des notifications : la direction (validation) et les vendeurs (comptage, hors direction).
  const isDirection = (who) => who.permissions.has('inventory.validate') && canAccessApp(who, 'inventory');
  const isSeller = (who) => !tabHidden(who, 'inventory') && who.permissions.has('inventory.count') && !who.permissions.has('inventory.validate') && canAccessApp(who, 'inventory');
  const notifyFrom = (req, match, payload) => notify(match, { url: '/inventaire/', ...payload }, { exclude: req.invUser.username });

  // Base explicite (ajouts de quantité) : '' = base lue par House Insight, avec la base de session administrateur.
  const mainDatabase = () => String(readDatabase() || '').trim().toUpperCase();
  const addDatabases = () => [...new Set([mainDatabase(), ...databases.map((d) => String(d).trim().toUpperCase())].filter(Boolean))];
  // Choix de la base réservé à l'administrateur ; les autres comptes travaillent sur la base principale (HOUSE).
  const databasesFor = (req) => (req.invUser.permissions.has('admin') ? addDatabases() : [mainDatabase()]);
  const pickDatabase = (raw, req) => { const d = String(raw || '').trim().toUpperCase() || mainDatabase(); return databasesFor(req).includes(d) ? d : null; };
  const runOn = (db) => (db && runQueryOn ? (sql, p) => runQueryOn(db, sql, p) : runQuery);
  // Achats et ventes : HOUSE_REPORTING pour la base principale, la base elle-même sinon (connexion en anglais pour les dates).
  const reportingOn = (db) => (!db || db === mainDatabase() ? (isReportingEnabled() ? runReportingQuery : null)
    : runQueryOn ? (sql, p) => runQueryOn(db, sql, p, { reporting: true }) : null);
  const badDatabase = (res, req) => res.status(400).json({ error: req.invUser.permissions.has('admin')
    ? `Base Sage non autorisée (choix possibles : ${addDatabases().join(', ')}).`
    : `Seul l’administrateur peut choisir une autre base que ${mainDatabase()}.` });

  // ── Référentiels Sage ──────────────────────────────────────────────────────
  const depots = (db = '') => cached(`depots:${db || `${readDatabase()}:${scopedDatabase()}`}`, async () => {
    const rows = await runOn(db)('SELECT DE_No, LTRIM(RTRIM(CAST(DE_Intitule AS NVARCHAR(80)))) AS name FROM F_DEPOT');
    const byName = new Map((rows || []).map((r) => [String(r.name || '').toUpperCase(), Number(r.DE_No)]));
    return depotNames.map((name) => ({ name, no: byName.get(name.toUpperCase()) ?? null })).filter((d) => d.no !== null);
  });
  const depotByName = async (name, db = '') => (await depots(db)).find((d) => d.name === String(name || '').trim().toUpperCase()) || null;
  const inList = (params, prefix, values) => values.map((v, i) => { params[`${prefix}${i}`] = v; return `@${prefix}${i}`; }).join(',');

  // Stock au dépôt : Map ref -> { qty, value }.
  const stockAt = async (depotNo, refs, db = '') => {
    const out = new Map();
    for (const part of chunks([...new Set(refs)])) {
      if (!part.length) continue;
      const params = { depotNo };
      const rows = await runOn(db)(`
        SELECT ${STOCK_REF_SQL} AS ref, TRY_CONVERT(float, AS_QteSto) AS qty, TRY_CONVERT(float, AS_MontSto) AS value
        FROM ${stockTable} WHERE DE_No = @depotNo AND ${STOCK_REF_SQL} IN (${inList(params, 'r', part)})`, params);
      for (const r of rows || []) out.set(r.ref, { qty: num(r.qty), value: num(r.value) });
    }
    return out;
  };

  // Ventes (tickets + factures) et achats reçus (BL, factures) par référence, depuis HOUSE_REPORTING.
  const activityOf = async (depotNo, refs, since) => {
    const out = new Map();
    if (!isReportingEnabled() || !refs.length) return out;
    const from90 = new Date(Date.now() - 90 * 86400000);
    const sinceDate = since ? new Date(since) : from90;
    const from = sinceDate < from90 ? sinceDate : from90;
    const qty = 'ISNULL(TRY_CONVERT(float, DL_Qte), 0)';
    const sale = `(${salesFilterSql})`;
    const buy = '(DO_Domaine = 1 AND DO_Type IN (13, 16, 17))';
    for (const part of chunks([...new Set(refs)])) {
      const params = { depotNo, from: dayOf(from), from90: dayOf(from90), since: dayOf(sinceDate) };
      const rows = await runReportingQuery(`
        SELECT ${STOCK_REF_SQL} AS ref,
          SUM(CASE WHEN ${sale} AND DE_No = @depotNo AND DO_Date >= @from90 THEN ${qty} ELSE 0 END) AS sales90,
          SUM(CASE WHEN ${sale} AND DO_Date >= @from90 THEN ${qty} ELSE 0 END) AS salesAll90,
          SUM(CASE WHEN ${sale} AND DE_No = @depotNo AND DO_Date >= @since THEN ${qty} ELSE 0 END) AS salesSince,
          MAX(CASE WHEN ${sale} AND DE_No = @depotNo THEN DO_Date END) AS lastSale,
          SUM(CASE WHEN ${buy} AND DE_No = @depotNo AND DO_Date >= @from90 THEN ${qty} ELSE 0 END) AS purchases90,
          SUM(CASE WHEN ${buy} AND DE_No = @depotNo AND DO_Date >= @since THEN ${qty} ELSE 0 END) AS purchasesSince,
          MAX(CASE WHEN ${buy} AND DE_No = @depotNo THEN DO_Date END) AS lastPurchase
        FROM ${salesLinesTable}
        WHERE ${STOCK_REF_SQL} IN (${inList(params, 'r', part)}) AND DO_Date >= @from
        GROUP BY ${STOCK_REF_SQL}`, params);
      for (const r of rows || []) {
        out.set(r.ref, {
          sales90: num(r.sales90), salesAll90: num(r.salesAll90), salesSince: num(r.salesSince), lastSale: dayOf(r.lastSale),
          purchases90: num(r.purchases90), purchasesSince: num(r.purchasesSince), lastPurchase: dayOf(r.lastPurchase),
        });
      }
    }
    return out;
  };

  // Prix d'achat de repli (valorisation d'un écart quand le dépôt n'a pas de valeur de stock).
  const purchaseCosts = async (refs) => {
    const out = new Map();
    for (const part of chunks([...new Set(refs)])) {
      if (!part.length) continue;
      const params = {};
      const rows = await runQuery(`SELECT ${REF_SQL} AS ref, TRY_CONVERT(float, p.AR_PrixAch) AS cost FROM F_ARTICLE p WHERE ${REF_SQL} IN (${inList(params, 'r', part)})`, params);
      for (const r of rows || []) out.set(r.ref, num(r.cost));
    }
    return out;
  };

  // Promotions Sage en cours : ref -> remise % (la plus forte si plusieurs).
  // Avec map.clearance : articles en déstockage (promo commencée, sans date de fin).
  const activePromos = () => cached(`promos:${localYmd(new Date())}:${scopedDatabase()}`, async () => {
    const map = new Map();
    map.clearance = new Set();
    if (!isReportingEnabled()) return map;
    const promos = groupSagePromos(await runReportingQuery(SAGE_PROMOS_SQL), localYmd(new Date()));
    map.clearance = clearanceRefs(promos, localYmd(new Date()));
    for (const p of promos) {
      // groupSagePromos donne la remise dans remisePct (lire « remise » laissait toutes les promos à 0 %).
      const remise = num(p.remisePct);
      if (p.status !== 'en_cours' || !(remise > 0)) continue;
      for (const ref of p.refs) map.set(ref, Math.max(map.get(ref) || 0, remise));
    }
    return map;
  }).catch(() => Object.assign(new Map(), { clearance: new Set() }));

  // Code d'un coloris (F_ARTENUMREF) : code-barres de gamme (ex. 00002215) ou référence énumérée (ex. 000022BL).
  const enumCodeSql = (alias, param) => `EXISTS (SELECT 1 FROM ${enumRefTable} en WHERE en.AR_Ref = ${alias}.AR_Ref AND (
    UPPER(LTRIM(RTRIM(CAST(en.AE_CodeBarre AS NVARCHAR(64))))) = ${param} OR UPPER(LTRIM(RTRIM(CAST(en.AE_Ref AS NVARCHAR(64))))) = ${param}))`;

  // Code à imprimer pour chaque coloris : code-barres de gamme, à défaut référence énumérée. Map « REF|AG_No » -> code.
  const colorisCodes = async (refs) => {
    const out = new Map();
    for (const part of chunks([...new Set(refs)])) {
      if (!part.length) continue;
      const params = {};
      const rows = await runQuery(`
        SELECT UPPER(LTRIM(RTRIM(CAST(en.AR_Ref AS NVARCHAR(64))))) AS ref, TRY_CONVERT(int, en.AG_No1) AS no,
          LTRIM(RTRIM(CAST(en.AE_CodeBarre AS NVARCHAR(64)))) AS barcode, LTRIM(RTRIM(CAST(en.AE_Ref AS NVARCHAR(64)))) AS enumRef
        FROM ${enumRefTable} en
        WHERE UPPER(LTRIM(RTRIM(CAST(en.AR_Ref AS NVARCHAR(64))))) IN (${inList(params, 'r', part)}) AND ISNULL(en.AG_No2, 0) = 0`, params);
      for (const r of rows || []) out.set(`${r.ref}|${Number(r.no)}`, r.barcode || r.enumRef || '');
    }
    return out;
  };

  // Articles à gamme : stock de chaque coloris (gamme 1) par dépôt magasin, coloris sans stock compris.
  // Map ref -> Map(n° de coloris -> { no, label, stocks, code }).
  const colorisOf = async (gammeRefs, dep) => {
    const coloris = new Map();
    if (!gammeRefs.length || !dep.length) return coloris;
    for (const part of chunks([...new Set(gammeRefs)], 400)) {
      const gp = {};
      const grows = await runQuery(`
        SELECT UPPER(LTRIM(RTRIM(CAST(ag.AR_Ref AS NVARCHAR(64))))) AS ref, TRY_CONVERT(int, ag.AG_No) AS no,
          LTRIM(RTRIM(CAST(ag.EG_Enumere AS NVARCHAR(60)))) AS label, gs.DE_No, SUM(TRY_CONVERT(float, gs.GS_QteSto)) AS qty
        FROM ${gammeTable} ag
        LEFT JOIN ${gamStockTable} gs ON gs.AR_Ref = ag.AR_Ref AND gs.AG_No1 = ag.AG_No AND gs.DE_No IN (${inList(gp, 'd', dep.map((d) => d.no))})
        WHERE UPPER(LTRIM(RTRIM(CAST(ag.AR_Ref AS NVARCHAR(64))))) IN (${inList(gp, 'r', part)})
          AND ISNULL(ag.AG_Type, 0) = 0 AND LTRIM(RTRIM(ISNULL(ag.EG_Enumere, ''))) <> ''
        GROUP BY ag.AR_Ref, ag.AG_No, ag.EG_Enumere, gs.DE_No
        ORDER BY ag.EG_Enumere`, gp).catch(() => []);
      for (const g of grows || []) {
        if (!coloris.has(g.ref)) coloris.set(g.ref, new Map());
        const byNo = coloris.get(g.ref);
        const no = Number(g.no);
        if (!byNo.has(no)) byNo.set(no, { no, label: g.label, stocks: Object.fromEntries(dep.map((d) => [d.name, 0])) });
        const d = dep.find((x) => x.no === Number(g.DE_No));
        if (d) byNo.get(no).stocks[d.name] = num(g.qty);
      }
    }
    const codes = await colorisCodes(gammeRefs).catch(() => new Map());
    for (const [ref, byNo] of coloris) for (const g of byNo.values()) g.code = codes.get(`${ref}|${g.no}`) || '';
    return coloris;
  };

  // Article tel que l'affiche la page vendeurs (prix, promo, stock par dépôt magasin, coloris).
  const articleRow = (r, dep, stocks, coloris, promos) => {
    const priceTtc = num(r.price);
    const remisePct = promos.get(r.ref) || 0;
    return {
      ref: r.ref, name: r.name, barcode: r.barcode || '', family: r.family || '', priceTtc, priceIsTtc: Number(r.priceIsTtc) === 1,
      remisePct, discountedTtc: remisePct ? Math.round(priceTtc * (1 - remisePct / 100)) : priceTtc,
      clearance: promos.clearance?.has(String(r.ref).toUpperCase()) || false,
      stocks: Object.fromEntries(dep.map((d) => [d.name, stocks.get(r.ref)?.[d.name] ?? 0])),
      gamme: num(r.gamme1) > 0,
      gammes: [...(coloris.get(r.ref)?.values() || [])],
    };
  };

  // Article par référence ou code-barres exact (scan), coloris de gamme compris.
  const findArticle = async (code, db = '') => {
    const exact = await canonicalScanCode(String(code || '').trim().toUpperCase().slice(0, 64), runOn(db));
    if (!exact) return null;
    const rows = await runOn(db)(`
      SELECT TOP 1 ${REF_SQL} AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
        NULLIF(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64)))), '') AS barcode,
        LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family, TRY_CONVERT(int, p.AR_Gamme1) AS gamme1,
        TRY_CONVERT(int, p.AR_SuiviStock) AS suiviStock, CAST(${packFieldSql(packField)} AS NVARCHAR(40)) AS unitsPerPack
      FROM F_ARTICLE p LEFT JOIN F_FAMILLE fam ON fam.FA_CodeFamille = p.FA_CodeFamille
      WHERE ${REF_SQL} = @code OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @code
        OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = @code)
        OR ${enumCodeSql('p', '@code')}
      ORDER BY CASE WHEN ${REF_SQL} = @code THEN 0 ELSE 1 END`, { code: exact });
    return rows?.[0] || null;
  };

  router.use('/sales', needStore, need('sales.create', 'Votre compte ne peut pas créer de document Sage.'), createSalesRouter({ dataDir, runQuery, readDatabase, scopedDatabase, sageSalesApi, log }));

  // ── Session et référentiels ────────────────────────────────────────────────
  router.get('/me', async (req, res) => {
    try {
      const u = req.invUser;
      res.json({
        username: u.username, displayName: u.displayName || '', roleLabel: u.roleLabel,
        applications: effectiveApplications(u), hiddenTabs: u.hiddenTabs || [],
        permissions: [...u.permissions].filter((p) => can(req, p)).filter((p) => p.startsWith('inventory.') || p.startsWith('sales.') || p === 'admin' || p === 'labels.print'),
        depots: (await depots()).map((d) => d.name), addDatabases: databasesFor(req), scopeTypes: SCOPE_TYPES, statuses: STATUS, thresholds: THRESHOLDS,
        printer: (({ name, paper } = {}) => (name ? { name, paper } : null))(printers.forUser(u.username) || {}),
      });
    } catch (e) { fail(res, e, 'Lecture des dépôts Sage impossible'); }
  });

  router.get('/sage-status', needManager, async (_req, res) => {
    const read = readDatabase();
    if (!sageApi) return res.json({ ok: false, readDatabase: read, error: 'Service d’ajustement Sage non configuré (SAGE_STOCK_API_URL).' });
    const s = await sageApi.status().catch((e) => ({ ok: false, error: e.message }));
    const mismatch = s.ok && read && s.database && s.database.toUpperCase() !== read.toUpperCase();
    res.json({ ...s, readDatabase: read, scoped: scopedDatabase() || '', mismatch: !!mismatch });
  });

  router.get('/families', need('inventory.request', 'Réservé à la direction.'), async (_req, res) => {
    try {
      const rows = await cached(`families:${scopedDatabase()}`, () => runQuery(`
        SELECT LTRIM(RTRIM(CAST(f.FA_CodeFamille AS NVARCHAR(35)))) AS code, LTRIM(RTRIM(CAST(f.FA_Intitule AS NVARCHAR(255)))) AS label,
          COUNT(p.AR_Ref) AS articles
        FROM F_FAMILLE f
        LEFT JOIN F_ARTICLE p ON p.FA_CodeFamille = f.FA_CodeFamille AND ISNULL(p.AR_Sommeil, 0) = 0 AND ISNULL(p.AR_SuiviStock, 0) <> 0
        WHERE ISNULL(f.FA_Type, 0) = 0
        GROUP BY f.FA_CodeFamille, f.FA_Intitule
        HAVING COUNT(p.AR_Ref) > 0
        ORDER BY f.FA_Intitule`));
      res.json({ rows });
    } catch (e) { fail(res, e, 'Lecture des familles impossible'); }
  });

  router.get('/suppliers', need('inventory.request', 'Réservé à la direction.'), async (_req, res) => {
    try {
      const rows = await cached(`suppliers:${scopedDatabase()}`, () => runQuery(`
        SELECT LTRIM(RTRIM(CAST(ct.CT_Num AS NVARCHAR(35)))) AS code, LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))) AS label,
          COUNT(DISTINCT af.AR_Ref) AS articles
        FROM F_COMPTET ct
        JOIN F_ARTFOURNISS af ON af.CT_Num = ct.CT_Num AND af.AF_Principal = 1
        JOIN F_ARTICLE p ON p.AR_Ref = af.AR_Ref AND ISNULL(p.AR_Sommeil, 0) = 0 AND ISNULL(p.AR_SuiviStock, 0) <> 0
        WHERE ct.CT_Type = 1
        GROUP BY ct.CT_Num, ct.CT_Intitule
        ORDER BY ct.CT_Intitule`));
      res.json({ rows });
    } catch (e) { fail(res, e, 'Lecture des fournisseurs impossible'); }
  });

  // Recherche d'articles (consultation du stock, étiquettes). Sans coût d'achat : page ouverte aux vendeurs.
  router.get('/articles', async (req, res) => {
    try {
      const q = cleanText(req.query.q, 60);
      const browse = req.query.browse === '1' && q.length < 2;
      if (q.length < 2 && !browse) return res.json({ rows: [] });
      const dep = await depots();
      const select = ARTICLE_SELECT;
      let rows;
      if (browse) {
        // Sans recherche : derniers articles créés ayant du stock dans les dépôts magasin.
        const bp = {};
        rows = dep.length ? await runQuery(`
          SELECT TOP 60 ${select}
          WHERE ISNULL(p.AR_Sommeil, 0) = 0 AND EXISTS (
            SELECT 1 FROM ${stockTable} s WHERE s.AR_Ref = p.AR_Ref AND s.DE_No IN (${inList(bp, 'd', dep.map((d) => d.no))}) AND s.AS_QteSto > 0)
          ORDER BY p.cbMarq DESC`, bp) : [];
      } else {
        const words = q.split(/\s+/).filter(Boolean).slice(0, 5);
        const params = { exact: await canonicalScanCode(q, runQuery) };
        const conds = words.map((w, i) => {
          params[`w${i}`] = `%${w.replace(/[%_[\]]/g, '')}%`;
          return `(${REF_SQL} LIKE @w${i} OR CAST(p.AR_Design AS NVARCHAR(255)) COLLATE French_CI_AI LIKE @w${i})`;
        });
        rows = await runQuery(`
          SELECT TOP 40 ${select}
          WHERE ISNULL(p.AR_Sommeil, 0) = 0 AND (
            ${REF_SQL} = @exact OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @exact
            OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = @exact)
            OR ${enumCodeSql('p', '@exact')}
            OR (${conds.join(' AND ')}))
          ORDER BY CASE WHEN ${REF_SQL} = @exact OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @exact OR ${enumCodeSql('p', '@exact')} THEN 0 ELSE 1 END, p.AR_Design`, params);
      }
      const list = rows || [];
      // Code de coloris scanné : l'article correspondant est signalé (scan) avec son coloris.
      const scanned = !browse ? await findEnumBarcode(q.toUpperCase(), '') : null;
      const coloris = await colorisOf(list.filter((r) => num(r.gamme1) > 0).map((r) => r.ref), dep);
      const scannedLabel = scanned ? (coloris.get(scanned.ref)?.get(scanned.gammeNo)?.label
        || (await gammesOf(scanned.ref, 0, '').catch(() => [])).find((g) => g.no === scanned.gammeNo)?.label || '') : '';
      const stocks = new Map();
      if (list.length && dep.length) {
        const sp = {};
        const srows = await runQuery(`
          SELECT ${STOCK_REF_SQL} AS ref, DE_No, TRY_CONVERT(float, AS_QteSto) AS qty
          FROM ${stockTable} WHERE DE_No IN (${inList(sp, 'd', dep.map((d) => d.no))}) AND ${STOCK_REF_SQL} IN (${inList(sp, 'r', list.map((r) => r.ref))})`, sp);
        for (const s of srows || []) {
          const d = dep.find((x) => x.no === Number(s.DE_No));
          if (!d) continue;
          const m = stocks.get(s.ref) || {};
          m[d.name] = num(s.qty);
          stocks.set(s.ref, m);
        }
      }
      const promos = await activePromos();
      res.json({
        rows: list.map((r) => ({
          ...articleRow(r, dep, stocks, coloris, promos),
          ...(scanned && scanned.ref === r.ref ? { scan: { code: q.toUpperCase(), gammeNo: scanned.gammeNo, gammeLabel: scannedLabel } } : {}),
        })),
      });
    } catch (e) { fail(res, e, 'Recherche impossible'); }
  });

  // Catalogue complet des articles actifs pour l'appareil du vendeur (recherche hors ligne, voir public/inventaire/catalog.js).
  // Même contenu que /articles, plus les autres codes de chaque article (fournisseurs, coloris) et l'ordre de création.
  // ETag : l'appareil ne retélécharge le catalogue que s'il a changé (304 sinon). Réponse compressée (~75 Ko).
  const catalogs = new Map(); // base -> { until, promise }
  const buildCatalog = async () => {
    const dep = await depots();
    const list = await runQuery(`SELECT TRY_CONVERT(bigint, p.cbMarq) AS seq, ${ARTICLE_SELECT} WHERE ISNULL(p.AR_Sommeil, 0) = 0`) || [];
    const stocks = new Map();
    if (dep.length) {
      const sp = {};
      const srows = await runQuery(`
        SELECT ${STOCK_REF_SQL} AS ref, DE_No, TRY_CONVERT(float, AS_QteSto) AS qty
        FROM ${stockTable} WHERE DE_No IN (${inList(sp, 'd', dep.map((d) => d.no))})`, sp);
      for (const s of srows || []) {
        const d = dep.find((x) => x.no === Number(s.DE_No));
        if (!d) continue;
        const m = stocks.get(s.ref) || {};
        m[d.name] = num(s.qty);
        stocks.set(s.ref, m);
      }
    }
    const coloris = await colorisOf(list.filter((r) => num(r.gamme1) > 0).map((r) => r.ref), dep);
    // Autres codes scannables : code-barres fournisseur (0) et codes de coloris (n° de coloris).
    const codes = new Map();
    const addCode = (ref, code, gammeNo) => {
      const c = String(code || '').trim().toUpperCase();
      if (!c) return;
      if (!codes.has(ref)) codes.set(ref, {});
      if (!(c in codes.get(ref)) || gammeNo) codes.get(ref)[c] = gammeNo;
    };
    for (const r of await runQuery(`
      SELECT UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref, LTRIM(RTRIM(CAST(AF_CodeBarre AS NVARCHAR(64)))) AS code
      FROM F_ARTFOURNISS WHERE LTRIM(RTRIM(ISNULL(AF_CodeBarre, ''))) <> ''`).catch(() => []) || []) addCode(r.ref, r.code, 0);
    for (const r of await runQuery(`
      SELECT UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref, TRY_CONVERT(int, AG_No1) AS no,
        LTRIM(RTRIM(CAST(AE_CodeBarre AS NVARCHAR(64)))) AS barcode, LTRIM(RTRIM(CAST(AE_Ref AS NVARCHAR(64)))) AS enumRef
      FROM ${enumRefTable}`).catch(() => []) || []) {
      addCode(r.ref, r.barcode, Number(r.no) || 0);
      addCode(r.ref, r.enumRef, Number(r.no) || 0);
    }
    const promos = await activePromos();
    const rows = list.map((r) => {
      const own = codes.get(r.ref);
      if (own) { delete own[r.ref]; delete own[String(r.barcode || '').toUpperCase()]; }
      return { ...articleRow(r, dep, stocks, coloris, promos), seq: num(r.seq), ...(own && Object.keys(own).length ? { codes: own } : {}) };
    });
    const content = { database: scopedDatabase() || readDatabase() || '', depots: dep.map((d) => d.name), rows };
    const etag = `"${crypto.createHash('sha1').update(JSON.stringify(content)).digest('base64url')}"`;
    const body = Buffer.from(JSON.stringify({ ...content, generatedAt: new Date().toISOString() }));
    return { etag, body, gzip: zlib.gzipSync(body), count: rows.length };
  };
  const catalog = () => {
    const key = scopedDatabase() || readDatabase() || '';
    const hit = catalogs.get(key);
    if (hit && hit.until > Date.now()) return hit.promise;
    const promise = buildCatalog();
    catalogs.set(key, { until: Date.now() + CATALOG_MS, promise });
    promise.catch(() => catalogs.delete(key)); // échec : nouvel essai à la prochaine demande
    return promise;
  };
  router.get('/articles/catalog', async (req, res) => {
    try {
      const out = await catalog();
      res.set({ ETag: out.etag, 'Cache-Control': 'private, no-cache', Vary: 'Accept-Encoding', 'X-Catalog-Count': String(out.count) });
      if (String(req.get('If-None-Match') || '').split(/\s*,\s*/).includes(out.etag)) return res.status(304).end();
      res.type('application/json');
      if (/\bgzip\b/.test(req.get('Accept-Encoding') || '')) return res.set('Content-Encoding', 'gzip').send(out.gzip);
      res.send(out.body);
    } catch (e) { fail(res, e, 'Catalogue des articles indisponible'); }
  });

  // Imprimantes par compte (administrateur) : { printers: [{ id, name, host, port, paper }], assignments: { compte: id } }.
  router.get('/printers', need('admin', 'Réservé à l’administrateur.'), (_req, res) => res.json(printers.get()));
  router.put('/printers', need('admin', 'Réservé à l’administrateur.'), async (req, res) => {
    try {
      const out = await printers.save(req.body || {});
      if (out.errors) return res.status(400).json({ error: out.errors.join(' ') });
      log({ user: userOf(req), action: 'Étiquettes · imprimantes', campaignName: '', detail: `${out.config.printers.length} imprimante(s), ${Object.keys(out.config.assignments).length} compte(s) reliés` });
      res.json(out.config);
    } catch (e) { fail(res, e, 'Enregistrement des imprimantes impossible'); }
  });
  // Planche d'étiquettes (aperçu du téléphone, images intégrées) imprimée par le serveur sur l'imprimante du compte.
  router.post('/labels/print-sheet', need('labels.print', 'Votre compte ne peut pas imprimer d’étiquettes.'), async (req, res) => {
    const printer = printers.forUser(req.invUser.username);
    if (!printer) return res.status(409).json({ error: 'Aucune imprimante n’est reliée à votre compte. Demandez-la à l’administrateur.' });
    if (sheetBusy >= 2) return res.status(429).json({ error: 'Impression en cours, réessayez dans quelques secondes.' });
    const labels = Math.max(0, Math.min(500, Math.round(Number(req.body?.labels) || 0)));
    let html;
    try { html = sanitizeSheetHtml(req.body?.html); } catch (e) { return res.status(400).json({ error: e.message }); }
    sheetBusy += 1;
    try {
      const pdf = await renderPdf(html);
      await printPdf({ host: printer.host, port: printer.port, paper: printer.paper, pdf, user: req.invUser.username, jobName: `Etiquettes ${req.invUser.username}` });
      log({ user: userOf(req), action: 'Étiquettes · impression A4', campaignName: '', detail: `${labels || '?'} étiquette(s) sur ${printer.name} (${printer.host})` });
      res.json({ ok: true, printer: printer.name, labels });
    } catch (e) {
      res.status(502).json({ error: `Impression sur ${printer.name} impossible : ${e.message}` });
    } finally { sheetBusy -= 1; }
  });

  // Étiquettes code-barres 42,5 × 18 imprimées par le serveur sur la Godex réseau (le téléphone n'imprime pas).
  // Corps : { lines: [{ ref, gammeNo?, qty, noPrice?, standard?, campaignId? }], roll: { labelHeightMm, gapMm, offsetXMm, offsetYMm } }. Nom et prix relus dans Sage ;
  // campaignId : prix relus dans la campagne validée (jamais ceux envoyés par le téléphone).
  router.get('/labels/printer', need('labels.print', 'Votre compte ne peut pas imprimer d’étiquettes.'), (_req, res) => {
    res.json({ available: !!labelPrinter?.host, name: labelPrinter?.name || 'Godex G300', host: labelPrinter?.host || '' });
  });
  router.post('/labels/godex', need('labels.print', 'Votre compte ne peut pas imprimer d’étiquettes.'), async (req, res) => {
    if (!labelPrinter?.host) return res.status(503).json({ error: 'Imprimante d’étiquettes non configurée sur le serveur (GODEX_PRINTER_HOST).' });
    const { rows, total, tooMany } = sanitizeLabelLines(req.body?.lines);
    if (!rows.length) return res.status(400).json({ error: 'Aucune étiquette à imprimer : indiquez au moins une quantité.' });
    if (tooMany) return res.status(400).json({ error: 'Trop d’étiquettes en une fois (500 au plus).' });
    try {
      const found = new Map();
      for (const part of chunks(rows.map((r) => r.ref))) {
        const params = {};
        const list = await runQuery(`
          SELECT ${REF_SQL} AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name, TRY_CONVERT(float, p.AR_PrixVen) AS price
          FROM F_ARTICLE p WHERE ${REF_SQL} IN (${inList(params, 'r', part)})`, params);
        for (const a of list || []) found.set(a.ref, a);
      }
      const missing = rows.filter((r) => !found.has(r.ref)).map((r) => r.ref);
      if (missing.length) return res.status(404).json({ error: `Introuvable dans Sage : ${missing.join(', ')}` });
      // Articles à gamme : nom avec le coloris et code-barres du coloris (à défaut, référence de l'article).
      const gammeRows = rows.filter((r) => r.gammeNo);
      const codes = gammeRows.length ? await colorisCodes(gammeRows.map((r) => r.ref)) : new Map();
      const labels = new Map();
      for (const ref of new Set(gammeRows.map((r) => r.ref))) {
        for (const g of await gammesOf(ref, 0, '')) labels.set(`${ref}|${g.no}`, g.label);
      }
      const unknown = gammeRows.filter((r) => !labels.has(`${r.ref}|${r.gammeNo}`)).map((r) => r.ref);
      if (unknown.length) return res.status(404).json({ error: `Coloris introuvable dans Sage : ${[...new Set(unknown)].join(', ')}` });
      const campaigns = new Map();
      for (const id of new Set(rows.map((r) => r.campaignId).filter(Boolean))) campaigns.set(id, await campaignLabelPrices(id));
      const gone = rows.filter((r) => r.campaignId && !campaigns.get(r.campaignId)?.prices.has(r.ref)).map((r) => r.ref);
      if (gone.length) return res.status(409).json({ error: `Campagne modifiée ou terminée : retirez puis rechargez ${[...new Set(gone)].join(', ')}.`.slice(0, 400) });
      const promos = await activePromos();
      const items = rows.map((r) => {
        const article = found.get(r.ref);
        const gk = `${r.ref}|${r.gammeNo}`;
        const a = r.gammeNo ? { ...article, name: colorisName(article.name, labels.get(gk)) } : article;
        const code = (r.gammeNo && codes.get(gk)) || r.ref;
        const remise = r.standard ? 0 : promos.get(r.ref) || 0;
        const deal = r.campaignId ? campaigns.get(r.campaignId).prices.get(r.ref) : null;
        const price = num(deal?.priceTtc) || num(a.price);
        if (r.noPrice) return { ref: code, name: a.name, price, copies: r.qty, showPrice: false };
        // Dégriffé : remise de l'exemplaire sur le prix de base (remplace la promotion Sage).
        if (r.degriffe) return { ref: code, name: a.name, price: degriffePrice(price, r.degriffe), oldPrice: price, copies: r.qty, mention: r.degriffe.expo ? 'Modèle expo' : 'Dégriffé' };
        // Campagne : prix validé, même si la promotion Sage n'a pas commencé.
        if (deal && !r.standard) {
          const promo = num(deal.discountedTtc) > 0 && num(deal.discountedTtc) < price;
          return { ref: code, name: a.name, price: promo ? num(deal.discountedTtc) : price, oldPrice: price, copies: r.qty, mention: promo ? 'Promo' : '' };
        }
        const mention = r.standard ? '' : promos.clearance?.has(r.ref) ? 'Déstockage' : remise ? 'Promo' : '';
        return { ref: code, name: a.name, price: remise ? Math.round(price * (1 - remise / 100)) : price, oldPrice: price, copies: r.qty, mention };
      });
      const roll = req.body?.roll && typeof req.body.roll === 'object' ? req.body.roll : {};
      await sendToPrinter({ host: labelPrinter.host, port: labelPrinter.port || 9100, data: buildGodexJob(items, roll) });
      log({ user: userOf(req), action: 'Étiquettes · impression Godex', campaignName: [...campaigns.values()].map((c) => c.campaign.name).join(', ').slice(0, 200), detail: `${total} étiquette(s) : ${rows.map((r) => `${r.ref}${r.gammeNo ? ` ${labels.get(`${r.ref}|${r.gammeNo}`)}` : ''}×${r.qty}${r.noPrice ? ' sans prix' : ''}`).join(', ')}`.slice(0, 500) });
      res.json({ ok: true, printed: total, printer: labelPrinter.name || 'Godex G300' });
    } catch (e) { fail(res, e, 'Impression impossible'); }
  });

  // Dernières ventes et réceptions d'un article (fiche de contrôle de la direction).
  router.get('/articles/:ref/documents', needManager, async (req, res) => {
    try {
      const ref = normRef(req.params.ref);
      if (!isReportingEnabled()) return res.json({ sales: [], purchases: [] });
      const select = (where) => runReportingQuery(`
        SELECT TOP 25 LTRIM(RTRIM(CAST(DO_Piece AS NVARCHAR(40)))) AS piece, TRY_CONVERT(int, DO_Domaine) AS domain,
          TRY_CONVERT(int, DO_Type) AS type, DO_Date AS date, TRY_CONVERT(float, DL_Qte) AS qty, DE_No AS depotNo,
          LTRIM(RTRIM(CAST(CT_Num AS NVARCHAR(40)))) AS party
        FROM ${salesLinesTable}
        WHERE ${STOCK_REF_SQL} = @ref AND ${where}
        ORDER BY DO_Date DESC`, { ref });
      const [sales, purchases, dep] = await Promise.all([
        select(`(${salesFilterSql})`),
        select('(DO_Domaine = 1 AND DO_Type IN (12, 13, 16, 17))'),
        depots(),
      ]);
      const depotName = (no) => dep.find((d) => d.no === Number(no))?.name || `Dépôt ${no}`;
      const map = (r) => ({ piece: r.piece, type: r.type, domain: r.domain, date: dayOf(r.date), qty: num(r.qty), depot: depotName(r.depotNo), party: r.party });
      res.json({ sales: (sales || []).map(map), purchases: (purchases || []).map(map) });
    } catch (e) { fail(res, e, 'Lecture des documents impossible'); }
  });

  router.use((req,res,next) => canAccessApp(req.invUser,'inventory') ? next() : res.status(403).json({error:'Votre rôle ne donne pas accès aux inventaires.'}));

  // ── Ajouts de quantité (vendeurs → rapport direction → entrée de stock Sage) ──
  // PU HT : prix d'achat de la fiche article, à défaut celui du fournisseur principal.
  // Toutes ces lectures prennent la base de l'ajout (db) : HOUSE ou HOUSE_TEST.
  const pricesOf = async (refs, db) => {
    const out = new Map();
    for (const part of chunks([...new Set(refs)])) {
      if (!part.length) continue;
      const params = {};
      const rows = await runOn(db)(`
        SELECT ${REF_SQL} AS ref, TRY_CONVERT(float, p.AR_PrixAch) AS cost,
          (SELECT TOP 1 TRY_CONVERT(float, af.AF_PrixAch) FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref ORDER BY af.AF_Principal DESC) AS supplierCost
        FROM F_ARTICLE p WHERE ${REF_SQL} IN (${inList(params, 'r', part)})`, params);
      for (const r of rows || []) {
        out.set(r.ref, num(r.cost) > 0 ? { puHt: num(r.cost), source: 'Prix d’achat article' }
          : num(r.supplierCost) > 0 ? { puHt: num(r.supplierCost), source: 'Prix fournisseur principal' } : { puHt: 0, source: '' });
      }
    }
    return out;
  };
  // Coloris (gamme 1) d'un article, avec le stock du dépôt par coloris.
  const gammesOf = async (ref, depotNo, db) => {
    const rows = await runOn(db)(`
      SELECT TRY_CONVERT(int, ag.AG_No) AS no, LTRIM(RTRIM(CAST(ag.EG_Enumere AS NVARCHAR(60)))) AS label,
        (SELECT SUM(TRY_CONVERT(float, gs.GS_QteSto)) FROM ${gamStockTable} gs WHERE gs.AR_Ref = ag.AR_Ref AND gs.AG_No1 = ag.AG_No AND gs.DE_No = @depotNo) AS stock
      FROM ${gammeTable} ag
      WHERE UPPER(LTRIM(RTRIM(CAST(ag.AR_Ref AS NVARCHAR(64))))) = @ref AND ISNULL(ag.AG_Type, 0) = 0 AND LTRIM(RTRIM(ISNULL(ag.EG_Enumere, ''))) <> ''
      ORDER BY ag.EG_Enumere`, { ref, depotNo });
    return (rows || []).map((r) => ({ no: Number(r.no), label: r.label, stock: num(r.stock) }));
  };
  // Code-barres d'un coloris (énuméré de gamme) : article et coloris en un scan.
  const findEnumBarcode = async (rawCode, db) => {
    const code = await canonicalScanCode(rawCode, runOn(db));
    const rows = await runOn(db)(`
      SELECT TOP 1 UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref, TRY_CONVERT(int, AG_No1) AS gammeNo
      FROM ${enumRefTable}
      WHERE UPPER(LTRIM(RTRIM(CAST(AE_CodeBarre AS NVARCHAR(64))))) = @code OR UPPER(LTRIM(RTRIM(CAST(AE_Ref AS NVARCHAR(64))))) = @code
      ORDER BY CASE WHEN UPPER(LTRIM(RTRIM(CAST(AE_CodeBarre AS NVARCHAR(64))))) = @code THEN 0 ELSE 1 END`, { code }).catch(() => []);
    return rows?.[0] || null;
  };
  const stockAllOf = async (refs, db) => {
    const out = new Map();
    for (const part of chunks([...new Set(refs)])) {
      if (!part.length) continue;
      const params = {};
      const rows = await runOn(db)(`SELECT ${STOCK_REF_SQL} AS ref, SUM(TRY_CONVERT(float, AS_QteSto)) AS qty FROM ${stockTable} WHERE ${STOCK_REF_SQL} IN (${inList(params, 'r', part)}) GROUP BY ${STOCK_REF_SQL}`, params);
      for (const r of rows || []) out.set(r.ref, num(r.qty));
    }
    return out;
  };
  const gammeStockOf = async (depotNo, lines, db) => {
    // Coloris sans ligne de stock dans Sage : stock 0.
    const out = new Map(lines.filter((l) => l.gammeNo).map((l) => [l.key, 0]));
    const refs = [...new Set(lines.filter((l) => l.gammeNo).map((l) => l.ref))];
    for (const part of chunks(refs)) {
      const params = { depotNo };
      const rows = await runOn(db)(`
        SELECT ${STOCK_REF_SQL} AS ref, TRY_CONVERT(int, AG_No1) AS gammeNo, SUM(TRY_CONVERT(float, GS_QteSto)) AS qty
        FROM ${gamStockTable} WHERE DE_No = @depotNo AND ${STOCK_REF_SQL} IN (${inList(params, 'r', part)})
        GROUP BY ${STOCK_REF_SQL}, AG_No1`, params);
      for (const r of rows || []) out.set(lineKey(r.ref, r.gammeNo), num(r.qty));
    }
    return out;
  };
  // Achats reçus et ventes, tous dépôts et toutes dates (contrôle achats − ventes), plus les 90 derniers jours.
  const activityAllOf = async (refs, db) => {
    const out = new Map();
    const runReporting = reportingOn(db);
    if (!runReporting || !refs.length) return out;
    const qty = 'ISNULL(TRY_CONVERT(float, DL_Qte), 0)';
    const sale = `(${salesFilterSql})`;
    const buy = '(DO_Domaine = 1 AND DO_Type IN (13, 16, 17))';
    for (const part of chunks([...new Set(refs)])) {
      const params = { from90: dayOf(new Date(Date.now() - 90 * 86400000)) };
      const rows = await runReporting(`
        SELECT ${STOCK_REF_SQL} AS ref,
          SUM(CASE WHEN ${buy} THEN ${qty} ELSE 0 END) AS purchasesAll,
          SUM(CASE WHEN ${sale} THEN ${qty} ELSE 0 END) AS salesAll,
          SUM(CASE WHEN ${buy} AND DO_Date >= @from90 THEN ${qty} ELSE 0 END) AS purchases90,
          SUM(CASE WHEN ${sale} AND DO_Date >= @from90 THEN ${qty} ELSE 0 END) AS sales90,
          MAX(CASE WHEN ${buy} THEN DO_Date END) AS lastPurchase,
          MAX(CASE WHEN ${sale} THEN DO_Date END) AS lastSale
        FROM ${salesLinesTable}
        WHERE ${STOCK_REF_SQL} IN (${inList(params, 'r', part)}) AND (${buy} OR ${sale})
        GROUP BY ${STOCK_REF_SQL}`, params);
      for (const r of rows || []) {
        out.set(r.ref, {
          purchasesAll: num(r.purchasesAll), salesAll: num(r.salesAll), purchases90: num(r.purchases90), sales90: num(r.sales90),
          lastPurchase: dayOf(r.lastPurchase), lastSale: dayOf(r.lastSale),
        });
      }
    }
    return out;
  };
  const additionView = (req, add) => (isManager(req) ? { ...add, statusLabel: ADD_STATUS[add.status] } : { ...additionSellerView(add), statusLabel: ADD_STATUS[add.status] });

  // Article saisi par le vendeur : désignation, coloris à choisir, présence d'un PU HT (sans le montant).
  router.get('/additions/lookup', need('inventory.additions', 'Vous n’avez pas le droit d’ajouter du stock.'), async (req, res) => {
    try {
      const code = String(req.query.code || '').trim().toUpperCase().slice(0, 64);
      if (!code) return res.status(400).json({ error: 'Référence ou code-barres manquant.' });
      const db = pickDatabase(req.query.database, req);
      if (!db) return badDatabase(res, req);
      const depot = await depotByName(req.query.depot, db) || (await depots(db))[0];
      if (!depot) return res.status(400).json({ error: `Aucun dépôt magasin dans ${db}.` });
      let article = await findArticle(code, db);
      let scannedGamme = null;
      if (!article) {
        const en = await findEnumBarcode(code, db);
        if (en) { article = await findArticle(en.ref, db); scannedGamme = en.gammeNo; }
      }
      if (!article) return res.status(404).json({ error: `Article « ${code} » introuvable dans ${db}.` });
      if (!num(article.suiviStock)) return res.status(400).json({ error: `${article.ref} n’est pas suivi en stock dans Sage.` });
      const [prices, stock, gammes] = await Promise.all([
        pricesOf([article.ref], db),
        stockAt(depot.no, [article.ref], db),
        num(article.gamme1) > 0 ? gammesOf(article.ref, depot.no, db) : [],
      ]);
      if (num(article.gamme1) > 0 && !gammes.length) return res.status(400).json({ error: `${article.ref} est un article à gamme sans coloris dans Sage : signalez-le à la direction.` });
      res.json({
        ref: article.ref, name: article.name, family: article.family || '', barcode: article.barcode || '', depot: depot.name,
        stock: stock.get(article.ref)?.qty || 0, gamme: num(article.gamme1) > 0, gammes, gammeNo: scannedGamme,
        hasPuHt: (prices.get(article.ref)?.puHt || 0) > 0,
      });
    } catch (e) { fail(res, e, 'Recherche impossible'); }
  });

  // Recherche par référence, désignation ou code-barres ; un article à gamme est renvoyé avec tous ses coloris.
  router.get('/additions/search', need('inventory.additions', 'Vous n’avez pas le droit d’ajouter du stock.'), async (req, res) => {
    try {
      const q = cleanText(req.query.q, 60);
      if (q.length < 2) return res.json({ rows: [] });
      const db = pickDatabase(req.query.database, req);
      if (!db) return badDatabase(res, req);
      const depot = await depotByName(req.query.depot, db) || (await depots(db))[0];
      if (!depot) return res.status(400).json({ error: `Aucun dépôt magasin dans ${db}.` });
      const words = q.split(/\s+/).filter(Boolean).slice(0, 5);
      const params = { exact: await canonicalScanCode(q, runOn(db)), depotNo: depot.no };
      const conds = words.map((w, i) => {
        params[`w${i}`] = `%${w.replace(/[%_[\]]/g, '')}%`;
        return `(${REF_SQL} LIKE @w${i} OR CAST(p.AR_Design AS NVARCHAR(255)) COLLATE French_CI_AI LIKE @w${i})`;
      });
      const rows = (await runOn(db)(`
        SELECT TOP 25 ${REF_SQL} AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
          LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family, TRY_CONVERT(int, p.AR_Gamme1) AS gamme1,
          (SELECT TRY_CONVERT(float, s.AS_QteSto) FROM ${stockTable} s WHERE s.AR_Ref = p.AR_Ref AND s.DE_No = @depotNo) AS stock
        FROM F_ARTICLE p LEFT JOIN F_FAMILLE fam ON fam.FA_CodeFamille = p.FA_CodeFamille
        WHERE ISNULL(p.AR_Sommeil, 0) = 0 AND ISNULL(p.AR_SuiviStock, 0) <> 0 AND (
          ${REF_SQL} = @exact OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @exact
          OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = @exact)
          OR ${enumCodeSql('p', '@exact')}
          OR (${conds.join(' AND ')}))
        ORDER BY CASE WHEN ${REF_SQL} = @exact OR ${enumCodeSql('p', '@exact')} THEN 0 ELSE 1 END, p.AR_Design`, params)) || [];
      const gammeRefs = rows.filter((r) => num(r.gamme1) > 0).map((r) => r.ref);
      const gammes = new Map();
      if (gammeRefs.length) {
        const gp = { depotNo: depot.no };
        const grows = await runOn(db)(`
          SELECT UPPER(LTRIM(RTRIM(CAST(ag.AR_Ref AS NVARCHAR(64))))) AS ref, TRY_CONVERT(int, ag.AG_No) AS no,
            LTRIM(RTRIM(CAST(ag.EG_Enumere AS NVARCHAR(60)))) AS label,
            (SELECT SUM(TRY_CONVERT(float, gs.GS_QteSto)) FROM ${gamStockTable} gs WHERE gs.AR_Ref = ag.AR_Ref AND gs.AG_No1 = ag.AG_No AND gs.DE_No = @depotNo) AS stock
          FROM ${gammeTable} ag
          WHERE UPPER(LTRIM(RTRIM(CAST(ag.AR_Ref AS NVARCHAR(64))))) IN (${inList(gp, 'r', gammeRefs)})
            AND ISNULL(ag.AG_Type, 0) = 0 AND LTRIM(RTRIM(ISNULL(ag.EG_Enumere, ''))) <> ''
          ORDER BY ag.EG_Enumere`, gp);
        for (const g of grows || []) {
          if (!gammes.has(g.ref)) gammes.set(g.ref, []);
          gammes.get(g.ref).push({ no: Number(g.no), label: g.label, stock: num(g.stock) });
        }
      }
      const prices = await pricesOf(rows.map((r) => r.ref), db);
      res.json({
        depot: depot.name, database: db,
        rows: rows.map((r) => ({
          ref: r.ref, name: r.name, family: r.family || '', stock: num(r.stock), gamme: num(r.gamme1) > 0,
          gammes: gammes.get(r.ref) || [], hasPuHt: (prices.get(r.ref)?.puHt || 0) > 0,
        })),
      });
    } catch (e) { fail(res, e, 'Recherche impossible'); }
  });

  router.post('/additions', need('inventory.additions', 'Vous n’avez pas le droit d’ajouter du stock.'), async (req, res) => {
    try {
      const db = pickDatabase(req.body?.database, req);
      if (!db) return badDatabase(res, req);
      const depot = await depotByName(req.body?.depot, db);
      if (!depot) return res.status(400).json({ error: 'Choisissez un dépôt.' });
      const parsed = sanitizeAdditionLines(req.body?.lines);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      const by = userOf(req);
      const at = new Date().toISOString();
      const resolved = [];
      for (const l of parsed.lines) {
        const article = await findArticle(l.code, db);
        if (!article) return res.status(404).json({ error: `Article « ${l.code} » introuvable dans ${db}.` });
        if (!num(article.suiviStock)) return res.status(400).json({ error: `${article.ref} n’est pas suivi en stock dans Sage.` });
        let gamme = null;
        if (num(article.gamme1) > 0) {
          if (!l.gammeNo) return res.status(400).json({ error: `${article.ref} est un article à gamme : choisissez le coloris.` });
          gamme = (await gammesOf(article.ref, depot.no, db)).find((g) => g.no === l.gammeNo);
          if (!gamme) return res.status(400).json({ error: `${article.ref} : coloris inconnu dans ${db}.` });
        }
        resolved.push({ article, gamme, qty: l.qty, note: l.note });
      }
      const refs = resolved.map((r) => r.article.ref);
      const [prices, stock] = await Promise.all([pricesOf(refs, db), stockAt(depot.no, refs, db)]);
      const lines = [];
      for (const r of resolved) {
        const line = additionLineFromArticle(r.article, { qty: r.qty, note: r.note, gamme: r.gamme, price: prices.get(r.article.ref), stockAtEntry: stock.get(r.article.ref)?.qty || 0, by, at });
        const same = lines.find((x) => x.key === line.key); // même article saisi par sa référence et par son code-barres
        if (same) same.qty += line.qty; else lines.push(line);
      }
      const add = addStore.create({ kind: 'addition', database: db, depot: depot.name, depotNo: depot.no, status: 'submitted', comment: cleanText(req.body?.comment, 500), lines }, by);
      const noPu = lines.filter((l) => !(l.puHt > 0));
      audit(req, 'ajout de quantité envoyé', add, `${db} · ${add.depot} · ${lines.length} ligne(s) · +${lines.reduce((s, l) => s + l.qty, 0)}${noPu.length ? ` · ${noPu.length} sans PU HT : ${noPu.map((l) => l.ref).join(', ')}` : ''}`);
      notifyFrom(req, isDirection, {
        title: `Ajout de quantité à valider · ${add.number}`,
        body: `${by} · ${add.depot}${db === mainDatabase() ? '' : ` (${db})`} · ${lines.length} article(s), +${lines.reduce((s, l) => s + l.qty, 0)}${noPu.length ? ` · ${noPu.length} sans PU HT` : ''}`,
        tag: `addition-${add.id}`,
      });
      mailAddition(add, isDirection, { exclude: req.invUser.username });
      res.json({ ...additionSummary(add), noPuRefs: noPu.map((l) => l.ref) });
    } catch (e) { fail(res, e, 'Envoi impossible'); }
  });

  router.get('/additions', (req, res) => {
    const me = userOf(req);
    const all = addStore.list();
    res.json({ rows: (isManager(req) ? all : all.filter((a) => a.createdBy === me)).slice(0, 300).map(additionSummary) });
  });

  router.get('/additions/:id', (req, res) => {
    const add = addStore.get(req.params.id);
    if (!add || (!isManager(req) && add.createdBy !== userOf(req))) return res.status(404).json({ error: 'Ajout introuvable.' });
    res.json(additionView(req, add));
  });

  // Ajout antérieur au choix de base : base principale.
  const dbOf = (add) => String(add.database || mainDatabase()).toUpperCase();
  const buildAdditionReview = async (add) => {
    const db = dbOf(add);
    const refs = [...new Set(add.lines.map((l) => l.ref))];
    const [stockNow, gammeStock, stockAll, prices, activity] = await Promise.all([
      stockAt(add.depotNo, refs, db),
      gammeStockOf(add.depotNo, add.lines, db).catch(() => new Map()),
      stockAllOf(refs, db),
      pricesOf(refs, db),
      activityAllOf(refs, db).catch(() => new Map()),
    ]);
    return computeAdditionReview(add, { stockNow, gammeStock, stockAll, prices, activity, reportingEnabled: !!reportingOn(db) });
  };
  // Le pont ouvre Sage directement sur la base de l'ajout : disponible pour HOUSE comme pour HOUSE_TEST.
  const additionSageStatus = async (db) => (stockEntry
    ? { ok: true, database: db, mismatch: false, error: '' }
    : { ok: false, database: db, mismatch: false, error: 'Écriture Sage indisponible sur ce serveur.' });

  router.get('/additions/:id/review', needManager, async (req, res) => {
    try {
      const add = addStore.get(req.params.id);
      if (!add) return res.status(404).json({ error: 'Ajout introuvable.' });
      const [review, sage] = await Promise.all([buildAdditionReview(add), additionSageStatus(dbOf(add))]);
      res.json({ addition: { ...additionSummary(add), database: dbOf(add), history: add.history || [], closedReason: add.closedReason || '' }, ...review, sage, reportingEnabled: !!reportingOn(dbOf(add)) });
    } catch (e) { fail(res, e, 'Contrôle impossible'); }
  });

  router.post('/additions/:id/cancel', needClose, (req, res) => {
    const reason = cleanText(req.body?.reason, 300);
    const reject = !!req.body?.reject;
    const by = userOf(req);
    const out = addStore.update(req.params.id, (cur, { addHistory }) => {
      if (cur.status !== 'submitted') return { error: 'Cet ajout ne peut plus être rejeté (déjà traité en partie ?).', status: 409 };
      cur.status = reject ? 'rejected' : 'cancelled';
      cur.closedReason = reason;
      addHistory(by, reject ? 'Rejeté' : 'Annulé', reason);
      return {};
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    audit(req, reject ? 'ajout rejeté' : 'ajout annulé', out.inv, reason);
    res.json(additionSummary(out.inv));
  });

  // Validation : contrôles refaits sur le serveur ; une entrée de stock Sage par article sans gamme,
  // enregistrée après chaque article (une relance ne renvoie jamais un article déjà passé).
  router.post('/additions/:id/validate', need('inventory.validate', 'Seule la direction peut valider un ajout vers Sage.'), async (req, res) => {
    const id = req.params.id;
    if (validating.has(id)) return res.status(409).json({ error: 'Validation déjà en cours pour cet ajout.' });
    validating.add(id);
    try {
      const add = addStore.get(id);
      if (!add) return res.status(404).json({ error: 'Ajout introuvable.' });
      if (!['submitted', 'partial'].includes(add.status)) return res.status(409).json({ error: 'Cet ajout est déjà clos.' });
      const db = dbOf(add);
      const review = await buildAdditionReview(add);
      const plan = planAdditions(review, req.body?.decisions || {});
      if (plan.error) return res.status(400).json({ error: plan.error, undecided: plan.undecided });
      if (plan.apply.length && !stockEntry) return res.status(503).json({ error: 'Écriture Sage indisponible sur ce serveur : aucune modification faite.' });
      const by = userOf(req);
      const results = [];
      const mark = (key, done) => addStore.update(id, (cur) => { const l = cur.lines.find((x) => x.key === key); if (l) l.done = done; return {}; });
      if (plan.apply.length) {
        // Un seul mouvement d'entrée pour toutes les lignes appliquées (tout ou rien) ; le reçu du pont empêche tout doublon.
        const requestId = crypto.randomUUID();
        const input = {
          operation: 'stock-entry', database: db, requestId,
          stockEntry: {
            depotIntitule: add.depot, reference: add.number,
            lines: plan.apply.map((r) => ({ articleRef: r.ref, gammeLabel: r.gammeLabel || '', quantity: r.qty, price: r.puHt })),
          },
        };
        let rc;
        try { rc = await stockEntry(input); } catch (e) { rc = { ok: false, uncertain: !!e.uncertain, error: e.message }; }
        const ok = !!rc?.ok;
        const done = {
          at: new Date().toISOString(), by, how: 'sage', ok, piece: cleanText(rc?.piece, 20), reference: add.number, requestId,
          uncertain: !ok && !!rc?.uncertain, error: ok ? '' : cleanText(rc?.error || 'Réponse Sage invalide.', 300),
        };
        for (const row of plan.apply) { mark(row.key, done); results.push({ key: row.key, ref: row.ref, ...done }); }
      }
      for (const row of plan.manual) mark(row.key, { at: new Date().toISOString(), by, how: 'manual', ok: true });
      for (const row of plan.skip) mark(row.key, { at: new Date().toISOString(), by, how: 'skip', ok: true });
      const out = addStore.update(id, (cur, { addHistory }) => {
        cur.status = statusAfterAdditions(cur.lines);
        cur.validatedAt = new Date().toISOString();
        cur.validatedBy = by;
        addHistory(by, cur.status === 'validated' ? 'Traité' : 'Traité en partie',
          `${results.filter((r) => r.ok).length}/${results.length} entrée(s) Sage · ${plan.manual.length} saisie(s) manuelle(s) · ${plan.skip.length} ignorée(s)`);
        return {};
      });
      audit(req, out.inv.status === 'validated' ? 'ajout traité' : 'ajout traité en partie', out.inv, `${results.filter((r) => r.ok).length}/${results.length} entrée(s) Sage`);
      res.json({ status: out.inv.status, statusLabel: ADD_STATUS[out.inv.status], results, manual: plan.manual.map((r) => r.key), skipped: plan.skip.map((r) => r.key) });
    } catch (e) {
      fail(res, e, 'Validation interrompue');
    } finally {
      validating.delete(id);
    }
  });

  // ── Demandes d'inventaire ──────────────────────────────────────────────────
  const scopeArticles = async ({ depotNo, scope, includeZero }) => {
    const params = { depotNo };
    const whereSql = scopeWhereSql(scope, params);
    return (await runQuery(buildScopeArticlesSql({ whereSql, includeZero, tables: { stock: stockTable }, packField }), params)) || [];
  };

  router.post('/preview', need('inventory.request', 'Réservé à la direction.'), async (req, res) => {
    try {
      const depot = await depotByName(req.body?.depot);
      if (!depot) return res.status(400).json({ error: 'Choisissez un dépôt.' });
      const { scope, error } = sanitizeScope(req.body?.scope);
      if (error) return res.status(400).json({ error });
      const rows = await scopeArticles({ depotNo: depot.no, scope, includeZero: !!req.body?.includeZero });
      const missing = scope.type === 'refs' ? scope.values.filter((r) => !rows.some((a) => a.ref === r)) : [];
      res.json({ count: rows.length, sample: rows.slice(0, 12).map((a) => ({ ref: a.ref, name: a.name, family: a.family, supplier: a.supplierName, stock: num(a.stock) })), missing });
    } catch (e) { fail(res, e, 'Aperçu impossible'); }
  });

  router.post('/', need('inventory.request', 'Vous n’avez pas le droit de demander un inventaire.'), async (req, res) => {
    try {
      const depot = await depotByName(req.body?.depot);
      if (!depot) return res.status(400).json({ error: 'Choisissez un dépôt.' });
      const { scope, error } = sanitizeScope(req.body?.scope);
      if (error) return res.status(400).json({ error });
      if (scope.type === 'free') return res.status(400).json({ error: 'Choisissez une catégorie, un fournisseur ou des références.' });
      const rows = await scopeArticles({ depotNo: depot.no, scope, includeZero: !!req.body?.includeZero });
      if (!rows.length) return res.status(400).json({ error: 'Aucun article à compter dans ce périmètre (stock nul ou articles en sommeil).' });
      const inv = store.create({
        depot: depot.name, depotNo: depot.no, scope, includeZero: !!req.body?.includeZero,
        blind: req.body?.blind !== false,
        note: cleanText(req.body?.note, 500),
        dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.dueDate || '')) ? req.body.dueDate : '',
        lines: rows.map((a) => lineFromArticle(a)),
      }, userOf(req));
      audit(req, 'demande créée', inv, `${inv.depot} · ${SCOPE_TYPES[scope.type]} · ${inv.lines.length} article(s)`);
      notifyFrom(req, isSeller, {
        title: `Nouvelle demande d'inventaire · ${inv.depot}`,
        body: `${inv.number} · ${inv.lines.length} article(s) à compter${inv.dueDate ? ` avant le ${inv.dueDate.split('-').reverse().join('/')}` : ''}${inv.note ? ` · ${inv.note}` : ''}`,
        tag: `inventory-${inv.id}`,
      });
      res.json(summary(inv));
    } catch (e) { fail(res, e, 'Création impossible'); }
  });

  // Comptage libre lancé par un vendeur (articles ajoutés au scan).
  router.post('/free', need('inventory.count', 'Vous n’avez pas le droit de compter.'), async (req, res) => {
    try {
      const depot = await depotByName(req.body?.depot);
      if (!depot) return res.status(400).json({ error: 'Choisissez un dépôt.' });
      const inv = store.create({
        depot: depot.name, depotNo: depot.no, scope: { type: 'free', values: [], labels: [] }, blind: false,
        note: cleanText(req.body?.note, 500), dueDate: '', lines: [],
      }, userOf(req));
      audit(req, 'comptage libre ouvert', inv, inv.depot);
      res.json(summary(inv));
    } catch (e) { fail(res, e, 'Création impossible'); }
  });

  router.get('/', (req, res) => {
    const all = store.list();
    // Vendeur : les inventaires à compter et ceux auxquels il a participé.
    const me = userOf(req);
    const list = isManager(req)
      ? all
      : all.filter((i) => i.status === 'open' || i.createdBy === me || i.submittedBy === me || (i.lines || []).some((l) => l.countedBy === me));
    res.json({ rows: list.slice(0, 300).map(summary) });
  });

  router.get('/:id', (req, res) => {
    const inv = store.get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
    res.json({ ...(isManager(req) ? inv : sellerView(inv)), countOps: undefined, statusLabel: STATUS[inv.status] });
  });

  // Comptage d'un article : { code (réf. ou code-barres), delta } ou { code, set }.
  // Comptages faits hors ligne (public/inventaire/count-queue.js), renvoyés au retour du réseau :
  //  - opId : identifiant du comptage ; déjà appliqué (réponse perdue, renvoi) → ligne actuelle, rien n'est recompté ;
  //  - countedAt : heure du comptage sur l'appareil (gardée si elle date de moins de 7 jours, sinon heure du serveur).
  const lineView = (req, inv, line) => (isManager(req) ? line : sellerView({ blind: inv.blind, lines: [line] }).lines[0]);
  // Onglet masqué : les comptages déjà faits sur un appareil restent acceptés, sinon ils seraient perdus à l'envoi.
  const needCount = (req, res, next) => (allowed(req, 'inventory.count') ? next() : res.status(403).json({ code: 'INVENTORY_FORBIDDEN', error: 'Vous n’avez pas le droit de compter.' }));
  router.post('/:id/count', needCount, async (req, res) => {
    try {
      const inv = store.get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
      const opId = cleanText(req.body?.opId, 64);
      const done = opId && (inv.countOps || []).find((o) => o.id === opId);
      if (done) {
        const line = inv.lines.find((l) => l.ref === done.ref);
        return res.json({ line: line ? lineView(req, inv, line) : null, duplicate: true, counted: inv.lines.filter((l) => l.counted !== null).length, lines: inv.lines.length });
      }
      if (inv.status !== 'open') return res.status(409).json({ error: 'Cet inventaire n’est plus ouvert au comptage.' });
      const code = String(req.body?.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'Référence ou code-barres manquant.' });
      const sentAt = Date.parse(req.body?.countedAt || '');
      const at = Number.isFinite(sentAt) && sentAt <= Date.now() + 60_000 && sentAt >= Date.now() - 7 * 86400_000
        ? new Date(sentAt).toISOString() : new Date().toISOString();
      let line = inv.lines.find((l) => l.ref === code || (l.barcode && l.barcode.toUpperCase() === code));
      let article = null;
      if (!line) {
        article = await findArticle(code);
        if (!article) return res.status(404).json({ error: `Article « ${code} » introuvable dans Sage.` });
        line = inv.lines.find((l) => l.ref === article.ref);
        if (!line && !num(article.suiviStock)) return res.status(400).json({ error: `${article.ref} n’est pas suivi en stock dans Sage.` });
      }
      const ref = line?.ref || article.ref;
      const stockNow = (await stockAt(inv.depotNo, [ref])).get(ref)?.qty || 0;
      const by = userOf(req);
      const out = store.update(inv.id, (cur) => {
        // Même comptage reçu deux fois en même temps : le second ne recompte pas.
        if (opId && (cur.countOps || []).some((o) => o.id === opId)) return { line: cur.lines.find((l) => l.ref === ref) || null, duplicate: true };
        if (cur.status !== 'open') return { error: 'Cet inventaire n’est plus ouvert au comptage.', status: 409 };
        let idx = cur.lines.findIndex((l) => l.ref === ref);
        if (idx < 0) {
          cur.lines.push(lineFromArticle(article, { extra: cur.scope.type !== 'free' }));
          idx = cur.lines.length - 1;
        }
        const r = applyCount(cur.lines[idx], { delta: req.body?.delta, set: req.body?.set }, { stockNow, by, at });
        if (r.error) return { error: r.error, status: 400 };
        cur.lines[idx] = r.line;
        // 500 derniers comptages identifiés : bien au-delà de ce qu'un appareil peut avoir en attente.
        if (opId) cur.countOps = [...(cur.countOps || []), { id: opId, ref }].slice(-500);
        return { line: r.line };
      });
      if (out.error) return res.status(out.status || 400).json({ error: out.error });
      res.json({ line: out.line ? lineView(req, out.inv, out.line) : null, ...(out.duplicate ? { duplicate: true } : {}),
        counted: out.inv.lines.filter((l) => l.counted !== null).length, lines: out.inv.lines.length });
    } catch (e) { fail(res, e, 'Comptage impossible'); }
  });

  // Article scanné : ligne de l'inventaire ou article Sage hors périmètre, avec ses unités par colis (fenêtre de quantité).
  router.get('/:id/lookup', need('inventory.count', 'Vous n’avez pas le droit de compter.'), async (req, res) => {
    try {
      const inv = store.get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
      const code = String(req.query.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'Référence ou code-barres manquant.' });
      const line = inv.lines.find((l) => l.ref === code || (l.barcode && l.barcode.toUpperCase() === code));
      const article = await findArticle(line?.ref || code);
      if (!line && !article) return res.status(404).json({ error: `Article « ${code} » introuvable dans Sage.` });
      const ref = line?.ref || article.ref;
      res.json({
        ref, name: line?.name || article?.name || ref, inScope: !!line, counted: line?.counted ?? null,
        // Valeur lue dans Sage à l'instant (elle a pu être renseignée depuis la création de la demande).
        unitsPerPack: article ? parsePack(article.unitsPerPack) : (line?.unitsPerPack ?? null),
      });
    } catch (e) { fail(res, e, 'Recherche impossible'); }
  });

  // Unités par colis : un vendeur peut la renseigner quand elle est vide dans Sage ;
  // modifier une valeur déjà renseignée est réservé à la direction.
  router.post('/:id/lines/:ref/pack', need('inventory.count', 'Vous n’avez pas le droit de compter.'), async (req, res) => {
    try {
      const scoped = scopedDatabase();
      if (scoped) return res.status(409).json({ error: `Base Sage ${scoped} ouverte en consultation : modification refusée.` });
      const inv = store.get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
      const ref = normRef(req.params.ref);
      const value = parsePack(req.body?.unitsPerPack);
      if (!value || String(req.body?.unitsPerPack).trim() !== String(value)) return res.status(400).json({ error: 'Saisissez un nombre entier d’unités par colis (1 ou plus).' });
      const article = await findArticle(ref);
      if (!article || article.ref !== ref) return res.status(404).json({ error: `Article ${ref} introuvable dans Sage.` });
      const current = parsePack(article.unitsPerPack);
      if (current && current !== value && !isManager(req)) {
        return res.status(403).json({ error: `Unités par colis déjà renseignées dans Sage (${current}) : seule la direction peut les modifier.` });
      }
      if (current !== value) {
        await runQuery(`UPDATE F_ARTICLE SET ${packFieldSql(packField, 'F_ARTICLE')} = @value WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) = @ref`, { value: String(value), ref });
        audit(req, 'unités par colis', inv, `${ref} : ${current ?? 'vide'} → ${value}`);
      }
      store.update(inv.id, (cur) => {
        for (const l of cur.lines) if (l.ref === ref) l.unitsPerPack = value;
        return {};
      });
      res.json({ ref, unitsPerPack: value, previous: current });
    } catch (e) { fail(res, e, 'Enregistrement impossible'); }
  });

  // Retire une ligne ajoutée par erreur pendant le comptage (hors périmètre uniquement).
  router.delete('/:id/lines/:ref', need('inventory.uncount', 'Vous n’avez pas le droit de retirer une ligne comptée.'), (req, res) => {
    const ref = normRef(req.params.ref);
    const out = store.update(req.params.id, (cur) => {
      if (cur.status !== 'open') return { error: 'Cet inventaire n’est plus ouvert au comptage.', status: 409 };
      const line = cur.lines.find((l) => l.ref === ref);
      if (!line) return { error: 'Ligne introuvable.', status: 404 };
      if (!line.extra && cur.scope.type !== 'free') return { error: 'Seuls les articles ajoutés pendant le comptage peuvent être retirés.', status: 400 };
      cur.lines = cur.lines.filter((l) => l.ref !== ref);
      return {};
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    res.json({ ok: true });
  });

  router.post('/:id/submit', need('inventory.count', 'Vous n’avez pas le droit de compter.'), (req, res) => {
    const by = userOf(req);
    const out = store.update(req.params.id, (cur, { addHistory }) => {
      if (cur.status !== 'open') return { error: 'Cet inventaire a déjà été envoyé.', status: 409 };
      const counted = cur.lines.filter((l) => l.counted !== null).length;
      if (!counted) return { error: 'Aucun article compté.', status: 400 };
      cur.status = 'submitted';
      cur.submittedAt = new Date().toISOString();
      cur.submittedBy = by;
      addHistory(by, 'Envoyé à la direction', `${counted}/${cur.lines.length} article(s) compté(s)${req.body?.comment ? ` · ${cleanText(req.body.comment, 300)}` : ''}`);
      return {};
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    audit(req, 'envoyé à la direction', out.inv);
    notifyFrom(req, isDirection, {
      title: `Inventaire à valider · ${out.inv.number}`,
      body: `${by} · ${out.inv.depot} · ${out.inv.lines.filter((l) => l.counted !== null).length} article(s) compté(s)`,
      tag: `inventory-${out.inv.id}`,
    });
    res.json(summary(out.inv));
  });

  // ── Contrôle et validation (direction) ─────────────────────────────────────
  const buildReview = async (inv) => {
    const refs = inv.lines.map((l) => l.ref);
    const counts = inv.lines.map((l) => l.countedAt).filter(Boolean).sort();
    const [stockNow, activity, costs] = await Promise.all([
      stockAt(inv.depotNo, refs),
      activityOf(inv.depotNo, refs, counts[0] || null).catch(() => new Map()),
      purchaseCosts(refs),
    ]);
    return computeReview(inv, { stockNow, activity, costOf: (ref) => costs.get(ref) || 0 });
  };

  router.get('/:id/review', needManager, async (req, res) => {
    try {
      const inv = store.get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
      const review = await buildReview(inv);
      res.json({ inventory: { ...summary(inv), history: inv.history || [], closedReason: inv.closedReason || '' }, ...review, reportingEnabled: isReportingEnabled() });
    } catch (e) { fail(res, e, 'Contrôle impossible'); }
  });

  // Renvoi en recomptage : les références choisies sont remises à zéro et l'inventaire rouvert aux vendeurs.
  router.post('/:id/recount', need('inventory.recount', 'Vous n’avez pas le droit de renvoyer en recomptage.'), (req, res) => {
    const refs = new Set((Array.isArray(req.body?.refs) ? req.body.refs : []).map(normRef).filter(Boolean));
    const by = userOf(req);
    const out = store.update(req.params.id, (cur, { addHistory }) => {
      if (!['submitted', 'partial'].includes(cur.status)) return { error: 'Seul un inventaire envoyé peut être renvoyé en recomptage.', status: 409 };
      if (!refs.size) return { error: 'Choisissez les articles à recompter.', status: 400 };
      let n = 0;
      cur.lines = cur.lines.map((l) => {
        if (!refs.has(l.ref) || l.push?.ok) return l;
        n += 1;
        return { ...l, counted: null, theoAtCount: null, countedAt: null, countedBy: '', recount: true };
      });
      if (!n) return { error: 'Aucun des articles choisis ne peut être recompté (déjà envoyés à Sage ?).', status: 400 };
      cur.status = 'open';
      addHistory(by, 'Renvoyé en recomptage', `${n} article(s)${req.body?.note ? ` · ${cleanText(req.body.note, 300)}` : ''}`);
      if (req.body?.note) cur.note = cleanText(`${cur.note ? `${cur.note}\n` : ''}Recomptage : ${req.body.note}`, 800);
      return { n };
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    audit(req, 'renvoyé en recomptage', out.inv, `${out.n} article(s)`);
    res.json(summary(out.inv));
  });

  router.post('/:id/cancel', needClose, (req, res) => {
    const reason = cleanText(req.body?.reason, 300);
    const reject = !!req.body?.reject;
    const by = userOf(req);
    const out = store.update(req.params.id, (cur, { addHistory }) => {
      if (!['open', 'submitted'].includes(cur.status)) return { error: 'Cet inventaire ne peut plus être annulé.', status: 409 };
      if (cur.lines.some((l) => l.push?.ok)) return { error: 'Des ajustements ont déjà été envoyés à Sage.', status: 409 };
      cur.status = reject ? 'rejected' : 'cancelled';
      cur.closedReason = reason;
      addHistory(by, reject ? 'Rejeté' : 'Annulé', reason);
      return {};
    });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    audit(req, reject ? 'rejeté' : 'annulé', out.inv, reason);
    res.json(summary(out.inv));
  });

  // Validation : contrôles refaits sur le serveur, puis un ajustement Sage par article à corriger.
  // Le résultat est enregistré après chaque article : une relance ne renvoie jamais un article déjà passé.
  router.post('/:id/validate', need('inventory.validate', 'Seule la direction peut valider un inventaire vers Sage.'), async (req, res) => {
    const id = req.params.id;
    if (validating.has(id)) return res.status(409).json({ error: 'Validation déjà en cours pour cet inventaire.' });
    validating.add(id);
    try {
      const scoped = scopedDatabase();
      if (scoped) return res.status(409).json({ error: `Base Sage ${scoped} ouverte en consultation : revenez sur ${readDatabase()} pour valider.` });
      const inv = store.get(id);
      if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
      if (!['submitted', 'partial'].includes(inv.status)) return res.status(409).json({ error: 'Seul un inventaire envoyé par les vendeurs peut être validé.' });
      if (!sageApi) return res.status(503).json({ error: 'Service d’ajustement Sage non configuré (SAGE_STOCK_API_URL) : aucune modification faite.' });
      const status = await sageApi.status().catch((e) => ({ ok: false, error: e.message }));
      if (!status.ok) return res.status(503).json({ error: `Service d’ajustement Sage injoignable : ${status.error || 'erreur inconnue'}. Aucune modification faite.` });
      const read = readDatabase();
      if (read && status.database && status.database.toUpperCase() !== read.toUpperCase()) {
        return res.status(409).json({ error: `Le service d’ajustement écrit dans ${status.database} alors que House Insight lit ${read} : validation bloquée.` });
      }
      const review = await buildReview(inv);
      const plan = planPush(review, req.body?.decisions || {});
      if (plan.error) return res.status(400).json({ error: plan.error, undecided: plan.undecided });
      const by = userOf(req);
      const results = [];
      for (const row of plan.apply) {
        // Stock relu juste avant l'envoi : un mouvement pendant la validation reste pris en compte.
        const fresh = (await stockAt(inv.depotNo, [row.ref])).get(row.ref)?.qty ?? row.stockNow;
        const realQty = Math.max(0, Math.round((fresh + row.gap) * 100) / 100);
        let r;
        try {
          r = await sageApi.push({ depot: inv.depot, ref: row.ref, realQty, user: by });
        } catch (e) { r = { ok: false, error: e.message }; }
        const push = { at: new Date().toISOString(), by, ok: !!r.ok, stockBefore: fresh, gap: row.gap, sentQty: realQty, error: r.ok ? '' : cleanText(r.error, 300) };
        store.update(id, (cur) => {
          const line = cur.lines.find((l) => l.ref === row.ref);
          if (line) line.push = push;
          return {};
        });
        results.push({ ref: row.ref, ...push });
      }
      const skipped = new Set(plan.skip.map((r) => r.ref));
      const appliedRefs = new Set(plan.apply.map((r) => r.ref));
      const out = store.update(id, (cur, { addHistory }) => {
        for (const l of cur.lines) if (skipped.has(l.ref)) l.skipped = { at: new Date().toISOString(), by };
        cur.status = statusAfterPush(cur.lines, appliedRefs);
        cur.validatedAt = new Date().toISOString();
        cur.validatedBy = by;
        const ok = results.filter((r) => r.ok).length;
        addHistory(by, cur.status === 'validated' ? 'Validé vers Sage' : 'Validé en partie', `${ok}/${results.length} ajustement(s) Sage · ${skipped.size} ignoré(s)`);
        return {};
      });
      audit(req, out.inv.status === 'validated' ? 'validé vers Sage' : 'validé en partie', out.inv, `${results.filter((r) => r.ok).length}/${results.length} ajustement(s)`);
      res.json({ status: out.inv.status, statusLabel: STATUS[out.inv.status], results, skipped: [...skipped] });
    } catch (e) {
      fail(res, e, 'Validation interrompue');
    } finally {
      validating.delete(id);
    }
  });

  return router;
}
