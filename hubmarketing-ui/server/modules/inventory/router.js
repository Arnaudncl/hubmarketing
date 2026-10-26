// API des inventaires magasin (/api/inventaire), pages /inventaire (vendeurs) et /inventaire/direction.
//  - Droits (comptes House Insight, voir campaigns/access.js) :
//      inventory.count    : compter et envoyer à la direction (aucune écriture dans Sage)
//      inventory.request  : demander un inventaire (famille, fournisseur, références), consulter les comptages
//      inventory.validate : contrôler les écarts et ajuster le stock Sage
//  - Stock et articles lus dans la base Sage (HOUSE) ; ventes et achats dans HOUSE_REPORTING.
//  - Ajustement Sage : service SageStockApi (Objets Métiers), un mouvement d'entrée ou de sortie par article.
import express from 'express';
import { canAccessApp, effectiveApplications } from '../campaigns/applications.js';
import { createSalesRouter } from '../sales/router.js';
import {
  DEFAULT_DEPOTS, SCOPE_TYPES, STATUS, THRESHOLDS, normRef, cleanText, sanitizeScope, scopeWhereSql, buildScopeArticlesSql,
  lineFromArticle, applyCount, computeReview, DEFAULT_PACK_FIELD, packFieldSql, parsePack, planPush, statusAfterPush, sellerView, summary,
} from './logic.js';
import { createInventoryStore } from './store.js';
import { SAGE_PROMOS_SQL, groupSagePromos, localYmd } from '../campaigns/sage-promos.js';

const CACHE_MS = 30 * 60 * 1000;
const SQL_CHUNK = 500; // SQL Server : 2100 paramètres au plus par requête
const chunks = (list, size = SQL_CHUNK) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const dayOf = (v) => { if (!v) return null; const d = v instanceof Date ? v : new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); };
const REF_SQL = 'UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64)))))';
const STOCK_REF_SQL = 'UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))))';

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
}) {
  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));
  const store = createInventoryStore({ dataDir });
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
  const can = (req, perm) => req.invUser.permissions.has(perm) && (!perm.startsWith('inventory.') || canAccessApp(req.invUser, 'inventory'));
  const needStore = (req,res,next) => canAccessApp(req.invUser,'store') ? next() : res.status(403).json({error:'Votre rôle ne donne pas accès à Magasin.'});
  const need = (perm, message) => (req, res, next) => (can(req, perm) ? next() : res.status(403).json({ code: 'INVENTORY_FORBIDDEN', error: message }));
  const userOf = (req) => req.invUser.displayName || req.invUser.username;
  const isManager = (req) => can(req, 'inventory.request') || can(req, 'inventory.validate');
  const needManager = (req, res, next) => (isManager(req) ? next() : res.status(403).json({ code: 'INVENTORY_FORBIDDEN', error: 'Réservé à la direction.' }));
  const audit = (req, action, inv, detail = '') => log({ user: userOf(req), action: `Inventaire · ${action}`, campaignName: inv?.number || '', detail });
  const fail = (res, e, what) => res.status(500).json({ error: `${what} : ${e.message}` });

  // ── Référentiels Sage ──────────────────────────────────────────────────────
  const depots = () => cached(`depots:${readDatabase()}:${scopedDatabase()}`, async () => {
    const rows = await runQuery('SELECT DE_No, LTRIM(RTRIM(CAST(DE_Intitule AS NVARCHAR(80)))) AS name FROM F_DEPOT');
    const byName = new Map((rows || []).map((r) => [String(r.name || '').toUpperCase(), Number(r.DE_No)]));
    return depotNames.map((name) => ({ name, no: byName.get(name.toUpperCase()) ?? null })).filter((d) => d.no !== null);
  });
  const depotByName = async (name) => (await depots()).find((d) => d.name === String(name || '').trim().toUpperCase()) || null;
  const inList = (params, prefix, values) => values.map((v, i) => { params[`${prefix}${i}`] = v; return `@${prefix}${i}`; }).join(',');

  // Stock au dépôt : Map ref -> { qty, value }.
  const stockAt = async (depotNo, refs) => {
    const out = new Map();
    for (const part of chunks([...new Set(refs)])) {
      if (!part.length) continue;
      const params = { depotNo };
      const rows = await runQuery(`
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
  const activePromos = () => cached(`promos:${localYmd(new Date())}:${scopedDatabase()}`, async () => {
    const map = new Map();
    if (!isReportingEnabled()) return map;
    const promos = groupSagePromos(await runReportingQuery(SAGE_PROMOS_SQL), localYmd(new Date()));
    for (const p of promos) {
      if (p.status !== 'en_cours' || !(num(p.remise) > 0)) continue;
      for (const ref of p.refs) map.set(ref, Math.max(map.get(ref) || 0, num(p.remise)));
    }
    return map;
  }).catch(() => new Map());

  // Article par référence ou code-barres exact (scan).
  const findArticle = async (code) => {
    const exact = String(code || '').trim().toUpperCase().slice(0, 64);
    if (!exact) return null;
    const rows = await runQuery(`
      SELECT TOP 1 ${REF_SQL} AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
        NULLIF(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64)))), '') AS barcode,
        LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family, TRY_CONVERT(int, p.AR_Gamme1) AS gamme1,
        TRY_CONVERT(int, p.AR_SuiviStock) AS suiviStock, CAST(${packFieldSql(packField)} AS NVARCHAR(40)) AS unitsPerPack
      FROM F_ARTICLE p LEFT JOIN F_FAMILLE fam ON fam.FA_CodeFamille = p.FA_CodeFamille
      WHERE ${REF_SQL} = @code OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @code
        OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = @code)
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
        applications: effectiveApplications(u),
        permissions: [...u.permissions].filter((p) => can(req, p)).filter((p) => p.startsWith('inventory.') || p === 'sales.create' || p === 'admin' || p === 'labels.print'),
        depots: (await depots()).map((d) => d.name), scopeTypes: SCOPE_TYPES, statuses: STATUS, thresholds: THRESHOLDS,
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
      const select = `
        ${REF_SQL} AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
          NULLIF(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64)))), '') AS barcode,
          LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family,
          TRY_CONVERT(float, p.AR_PrixVen) AS price, TRY_CONVERT(int, p.AR_PrixTTC) AS priceIsTtc
        FROM F_ARTICLE p LEFT JOIN F_FAMILLE fam ON fam.FA_CodeFamille = p.FA_CodeFamille`;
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
        const params = { exact: q.toUpperCase() };
        const conds = words.map((w, i) => {
          params[`w${i}`] = `%${w.replace(/[%_[\]]/g, '')}%`;
          return `(${REF_SQL} LIKE @w${i} OR CAST(p.AR_Design AS NVARCHAR(255)) COLLATE French_CI_AI LIKE @w${i})`;
        });
        rows = await runQuery(`
          SELECT TOP 40 ${select}
          WHERE ISNULL(p.AR_Sommeil, 0) = 0 AND (
            ${REF_SQL} = @exact OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @exact
            OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = @exact)
            OR (${conds.join(' AND ')}))
          ORDER BY CASE WHEN ${REF_SQL} = @exact OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @exact THEN 0 ELSE 1 END, p.AR_Design`, params);
      }
      const list = rows || [];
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
        rows: list.map((r) => {
          const priceTtc = num(r.price);
          const remisePct = promos.get(r.ref) || 0;
          return {
            ref: r.ref, name: r.name, barcode: r.barcode || '', family: r.family || '', priceTtc, priceIsTtc: Number(r.priceIsTtc) === 1,
            remisePct, discountedTtc: remisePct ? Math.round(priceTtc * (1 - remisePct / 100)) : priceTtc,
            stocks: Object.fromEntries(dep.map((d) => [d.name, stocks.get(r.ref)?.[d.name] ?? 0])),
          };
        }),
      });
    } catch (e) { fail(res, e, 'Recherche impossible'); }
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
    res.json(isManager(req) ? { ...inv, statusLabel: STATUS[inv.status] } : { ...sellerView(inv), statusLabel: STATUS[inv.status] });
  });

  // Comptage d'un article : { code (réf. ou code-barres), delta } ou { code, set }.
  router.post('/:id/count', need('inventory.count', 'Vous n’avez pas le droit de compter.'), async (req, res) => {
    try {
      const inv = store.get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Inventaire introuvable.' });
      if (inv.status !== 'open') return res.status(409).json({ error: 'Cet inventaire n’est plus ouvert au comptage.' });
      const code = String(req.body?.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'Référence ou code-barres manquant.' });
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
        if (cur.status !== 'open') return { error: 'Cet inventaire n’est plus ouvert au comptage.', status: 409 };
        let idx = cur.lines.findIndex((l) => l.ref === ref);
        if (idx < 0) {
          cur.lines.push(lineFromArticle(article, { extra: cur.scope.type !== 'free' }));
          idx = cur.lines.length - 1;
        }
        const r = applyCount(cur.lines[idx], { delta: req.body?.delta, set: req.body?.set }, { stockNow, by });
        if (r.error) return { error: r.error, status: 400 };
        cur.lines[idx] = r.line;
        return { line: r.line };
      });
      if (out.error) return res.status(out.status || 400).json({ error: out.error });
      const view = isManager(req) ? out.line : sellerView({ blind: out.inv.blind, lines: [out.line] }).lines[0];
      res.json({ line: view, counted: out.inv.lines.filter((l) => l.counted !== null).length, lines: out.inv.lines.length });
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
  router.delete('/:id/lines/:ref', need('inventory.count', 'Vous n’avez pas le droit de compter.'), (req, res) => {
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
  router.post('/:id/recount', needManager, (req, res) => {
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

  router.post('/:id/cancel', need('inventory.request', 'Réservé à la direction.'), (req, res) => {
    const reason = cleanText(req.body?.reason, 300);
    const reject = !!req.body?.reject;
    if (reject && !can(req, 'inventory.validate')) return res.status(403).json({ error: 'Seule la direction peut rejeter un inventaire.' });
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
