import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import nodemailer from 'nodemailer';
import { config, isSmtpConfigured } from './config.js';
import { sage } from './sage.js';
import { store } from './store.js';
import { auth } from './auth.js';
import { createHouseAccess, createHouseLogin } from './houseAccess.js';
const checkHouseAccess=createHouseAccess({baseUrl:process.env.HI_SSO_URL || 'http://127.0.0.1:4000'});
const houseLogin=createHouseLogin({baseUrl:process.env.HI_SSO_URL || 'http://127.0.0.1:4000'});
import { sageStockApi } from './sageStockApi.js';
import { database } from './database.js';
import { buildInvoicePdf } from './invoicePdf.js';
import { printBuffer, testConnection } from './printer.js';

export const router = express.Router();

// Bons de retrait : archives/ pour la base historique, archives/<base>/ pour les autres
// (meme logique que le suivi des commandes, voir store.js).
function archiveDir() {
  const root = path.resolve(config.archiveDir);
  return database.isLegacy() ? root : path.join(root, database.active());
}
function ensureArchiveDir() {
  fs.mkdirSync(archiveDir(), { recursive: true });
}

const SESSION_COOKIE = 'hflow_session';
const COOKIE_OPTIONS = { httpOnly: true, sameSite: 'lax', maxAge: 12 * 60 * 60 * 1000 };

function requireRole(...roles) {
  return async (req, res, next) => {
    let session = req.session || auth.getSession(req.cookies?.[SESSION_COOKIE]);
    if (session && !req.houseAccessChecked) {
      try { session = await checkHouseAccess(session); req.houseAccessChecked=true; }
      catch { return res.status(503).json({error:'Contrôle des accès House Insight indisponible.'}); }
      if (!session) {auth.destroySession(req.cookies?.[SESSION_COOKIE]);res.clearCookie(SESSION_COOKIE);return res.status(403).json({error:'Accès H-Flow retiré par l’administrateur.'});}
    }
    if (!session || !roles.includes(session.role)) {
      return res.status(401).json({ error: 'Authentification requise' });
    }
    req.session = session;
    next();
  };
}

// Un compte admin a acces a tout (back-office, quai, vendeur). Un code quai ne donne acces qu'au
// quai (pas de deplacement sur le tableau). Un vendeur deplace les commandes sur le tableau ET peut
// aussi preparer et remettre au quai.
const requireAnyUser = requireRole('dock', 'admin', 'vendeur');
const requireDock = requireRole('dock', 'admin');
const requireDockWork = requireRole('dock', 'admin', 'vendeur');
const requireBoardMove = requireRole('vendeur', 'admin');
const requireAdmin = requireRole('admin');

const BOARD_COLUMNS = ['imm', 'dif', 'liv'];
const DOC_TYPE_LABELS = {
  ...Object.fromEntries(config.sage.invoiceTypes.map((t) => [t, 'FA'])),
  [config.sage.orderType]: 'PL',
  [config.sage.purchaseOrderType]: 'BC',
};
const isInvoice = (header) => config.sage.invoiceTypes.includes(Number(header.docType));

// Date locale du serveur (magasin) en 'YYYY-MM-DD', comparable aux dates texte renvoyees par sage.js.
function localDay(date = new Date()) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Prochain jour d'ouverture apres aujourd'hui (DOCK_CLOSED_DAYS, dimanche par defaut).
function nextOpenDay(fromDay = localDay()) {
  const d = new Date(`${fromDay}T12:00:00`);
  do d.setDate(d.getDate() + 1); while (config.board.closedDays.includes(d.getDay()) && config.board.closedDays.length < 7);
  return localDay(d);
}

// Ce que voit un compte Quai : le jour meme et la preparation de la veille, pas les retraits
// differes sans date. Restent visibles :
// - Retrait immediat (date du jour ou passee, facture du jour, ou deplacee la par un vendeur) ;
// - retrait ou livraison date au plus tard le prochain jour ouvre ;
// - commande deja en preparation ou prete (le travail commence ne disparait pas) ;
// - commande avec un message d'hier ou d'aujourd'hui (question d'un vendeur a traiter).
function inDockScope(view) {
  const b = view.board;
  const yesterday = localDay(new Date(Date.now() - 86400000));
  return b.column === 'imm'
    || (b.dateLivr && b.dateLivr <= nextOpenDay())
    || view.status === 'en_preparation' || view.status === 'prete'
    || view.messages.some((m) => localDay(m.at) >= yesterday);
}

function daysBetween(fromDay, toDay) {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000);
}

// Colonne du tableau du quai :
// - Expedition differente de "Sur place" -> En livraison ;
// - "Sur place" + date de livraison prevue <= aujourd'hui -> Retrait immediat (date passee = en retard) ;
// - "Sur place" + date ulterieure ou vide -> Retrait differe ;
// - facture "Sur place" sans date : Retrait immediat (payee, le client est en general au magasin).
// Un deplacement manuel l'emporte tant que la date de livraison Sage n'a pas change depuis.
function boardPlacement(header, localOrder) {
  const today = localDay();
  const dateLivr = header.dateLivr || null;
  const surPlace = header.expeditCode === null || header.expeditCode === undefined
    || Number(header.expeditCode) === config.sage.expeditSurPlace;
  let auto = 'dif';
  if (!surPlace) auto = 'liv';
  else if (dateLivr ? dateLivr <= today : isInvoice(header)) auto = 'imm';

  const board = localOrder.board;
  const manualValid = board && BOARD_COLUMNS.includes(board.column) && (board.dateLivr || null) === dateLivr;
  const column = manualValid ? board.column : auto;

  const activityDays = [header.sageUpdatedAt, localOrder.updatedAt && localDay(localOrder.updatedAt)].filter(Boolean).sort();
  const lastActivity = activityDays[activityDays.length - 1] || null;
  const idleDays = lastActivity ? daysBetween(lastActivity, today) : null;

  return {
    column,
    autoColumn: auto,
    manual: manualValid && board.column !== auto ? { by: board.by, at: board.at } : null,
    dateLivr,
    expedit: header.expeditLabel || (surPlace ? 'Sur place' : ''),
    lateDays: column === 'imm' && dateLivr && dateLivr < today ? daysBetween(dateLivr, today) : 0,
    idleDays,
    stale: column === 'dif' && idleDays !== null && idleDays >= config.board.staleDays,
  };
}

function computeArticles(lines, localOrder) {
  return lines.map((line) => {
    const lineNo = line.lineNumber;
    const ref = String(line.articleRef ?? '').trim();
    // Indexe par ligne (DL_No), pas par reference : une meme reference article peut apparaitre
    // sur plusieurs lignes distinctes d'une commande (constate sur des donnees reelles) et
    // doit garder un avancement de colis independant par ligne.
    const localLine = localOrder.lines[lineNo] || { preparedColis: 0, nbColisOverride: null };
    const sageNbColis = Number(line.nbColisPerUnit) || 0;
    const rememberedDefault = store.getArticleDefault(ref);
    const nbColisPerUnit = localLine.nbColisOverride
      ?? (sageNbColis > 0 ? sageNbColis : rememberedDefault);

    const qtyOrdered = Number(line.qtyOrdered) || 0;
    const missingColisInfo = nbColisPerUnit === null || nbColisPerUnit === undefined;
    const totalColis = missingColisInfo ? 0 : nbColisPerUnit * qtyOrdered;

    const lineDepot = Number(line.lineDepot);
    return {
      lineNo,
      ref,
      // Depot Sage de la ligne (null si absent) : prioritaire sur celui de l'entete pour le stock.
      depotNo: Number.isFinite(lineDepot) && lineDepot > 0 ? lineDepot : null,
      designation: line.designation || ref,
      qtyOrdered,
      nbColisPerUnit: missingColisInfo ? null : nbColisPerUnit,
      preparedColis: Math.min(localLine.preparedColis || 0, totalColis),
      totalColis,
      missingColisInfo,
    };
  });
}

function buildOrderView(header, articles, localOrder) {
  const totalColis = articles.reduce((acc, a) => acc + a.totalColis, 0);
  const preparedColis = articles.reduce((acc, a) => acc + a.preparedColis, 0);
  const hasMissingColisInfo = articles.some((a) => a.missingColisInfo);

  return {
    id: header.orderId,
    client: header.customerName || header.customerCode || '',
    customerCode: header.customerCode || '',
    phone: header.customerPhone || '',
    email: header.customerEmail || '',
    store: header.depotLabel || header.depotCode || '',
    depotNo: header.depotCode === null || header.depotCode === undefined ? null : Number(header.depotCode),
    vendeur: header.vendeur || '',
    date: header.orderDate,
    comment: header.comment || '',
    status: localOrder.status,
    totalColis,
    preparedColis,
    hasMissingColisInfo,
    articles,
    pickup: localOrder.pickup,
    takenAway: localOrder.takenAway || null,
    messages: localOrder.messages || [],
    reads: localOrder.reads || {},
    partial: localOrder.partial || null,
    preparedBy: localOrder.preparedBy || null,
    updatedAt: localOrder.updatedAt,
    docType: DOC_TYPE_LABELS[header.docType] || '',
    board: boardPlacement(header, localOrder),
  };
}

async function loadOrderView(orderId, sageHeader = null, sageLines = null) {
  let header = sageHeader;
  if (!header) {
    [header] = await sage.getOrders({ orderId });
    if (!header) return null;
  }
  const localOrder = store.getOrder(orderId);
  const lines = sageLines ?? await sage.getOrderLines(orderId, header.docType ?? config.sage.orderType);
  const articles = computeArticles(lines, localOrder);
  return buildOrderView(header, articles, localOrder);
}

// Toutes les commandes de la file, lignes chargees en une seule passe (voir sage.getLinesByOrder).
async function loadAllOrderViews() {
  // Facture issue d'un BC deja remis au client dans H-Flow : deja servie, on ne la repropose pas.
  const headers = (await sage.getOrders()).filter((h) => !(isInvoice(h) && h.originBC
    && store.getOrder(String(h.originBC).trim()).status === 'terminee'));
  const linesByOrder = await sage.getLinesByOrder(headers);
  return Promise.all(headers.map((h) => loadOrderView(h.orderId, h, linesByOrder.get(String(h.orderId)) || [])));
}

router.get('/health', (req, res) => res.json({ ok: true }));

// --- Authentification ---

// Connexion magasinier au code personnel seul : le code identifie le compte (unique par compte dock).
router.post('/auth/dock-login', async (req, res) => {
  const { code } = req.body || {};
  // Comptes House Insight d'abord (code PIN 4 ou 6 chiffres) ; anciens comptes H-Flow ensuite.
  const hi = await houseLogin({ code: String(code ?? '') });
  if (hi.ok) {
    const token = auth.createSession(hi.user.role, hi.user.username, { houseManaged: true });
    res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
    return res.json({ ok: true, role: hi.user.role, username: hi.user.displayName || hi.user.username });
  }
  if (!hi.fallback) return res.status(hi.status).json({ error: hi.error });
  const user = auth.findUserByCode(code);
  if (!user) {
    return res.status(401).json({ error: 'Code invalide' });
  }
  // Code d'un compte admin ou vendeur : la session garde son role (un code quai reste "dock").
  const role = ['admin', 'vendeur'].includes(user.role) ? user.role : 'dock';
  const token = auth.createSession(role, user.username);
  res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
  res.json({ ok: true, role, username: user.username });
});

router.post('/auth/admin-login', async (req, res) => {
  const { username, password } = req.body || {};
  const hi = await houseLogin({ username: String(username || ''), password: String(password || '') });
  if (hi.ok) {
    if (hi.user.role !== 'admin') return res.status(403).json({ error: 'Back-office reserve aux administrateurs' });
    const token = auth.createSession('admin', hi.user.username, { houseManaged: true });
    res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
    return res.json({ ok: true, role: 'admin', username: hi.user.username });
  }
  if (!hi.fallback) return res.status(hi.status).json({ error: hi.error });
  const user = auth.findUserByUsername(username || '');
  if (!user || !auth.verifyPassword(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Identifiants invalides' });
  }
  if (user.role !== 'admin') {
    return res.status(403).json({ error: 'Back-office reserve aux administrateurs' });
  }
  const token = auth.createSession('admin', user.username);
  res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
  res.json({ ok: true, role: 'admin', username: user.username });
});

// Connexion nominative depuis l'app du quai (vendeur ou admin) : la session prend le role du compte.
router.post('/auth/user-login', async (req, res) => {
  const { username, password } = req.body || {};
  const hi = await houseLogin({ username: String(username || ''), password: String(password || '') });
  if (hi.ok) {
    const token = auth.createSession(hi.user.role, hi.user.username, { houseManaged: true });
    res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
    return res.json({ ok: true, role: hi.user.role, username: hi.user.username });
  }
  if (!hi.fallback) return res.status(hi.status).json({ error: hi.error });
  const user = auth.findUserByUsername(username || '');
  if (!user || !auth.verifyPassword(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Identifiants invalides' });
  }
  const token = auth.createSession(user.role, user.username);
  res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
  res.json({ ok: true, role: user.role, username: user.username });
});

// Connexion depuis le portail House Insight (http://house) : le portail ouvre
// /api/auth/hi-sso?t=<ticket>. Le ticket (usage unique, 60 s) est verifie aupres de House Insight sur
// la meme machine ; le compte House Insight suffit, sans compte H-Flow : administrateur -> admin,
// sinon vendeur. Les magasiniers gardent leur code dock.
const HI_SSO_URL = String(process.env.HI_SSO_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
router.get('/auth/hi-sso', async (req, res) => {
  const ticket = String(req.query.t || '');
  const fail = (message) => res.status(401).type('text/html; charset=utf-8')
    .send(`<p style="font-family:sans-serif">${message} <a href="/">Se connecter a H-Flow</a></p>`);
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(ticket)) return fail('Lien de connexion invalide.');
  let who;
  try {
    const response = await fetch(`${HI_SSO_URL}/api/portal/hflow-ticket/${ticket}`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return fail('Lien de connexion expire : rouvrez H-Flow depuis le portail House.');
    who = await response.json();
  } catch {
    return fail('House Insight ne repond pas.');
  }
  if (!who?.username) return fail('Compte House Insight inconnu.');
  const role = who.isAdmin ? 'admin' : (['vendeur','dock','admin'].includes(who.role) ? who.role : 'vendeur');
  const token = auth.createSession(role, who.username, {houseManaged:true});
  res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
  res.redirect(302, role === 'vendeur' ? '/vendeur' : '/');
});

router.post('/auth/logout', (req, res) => {
  auth.destroySession(req.cookies?.[SESSION_COOKIE]);
  res.clearCookie(SESSION_COOKIE);
  res.json({ ok: true });
});

router.get('/auth/me', async (req, res) => {
  let session = auth.getSession(req.cookies?.[SESSION_COOKIE]);
  if(session) {
    try {session=await checkHouseAccess(session);} catch {return res.status(503).json({error:'Contrôle des accès House Insight indisponible.'});}
    if(!session){auth.destroySession(req.cookies?.[SESSION_COOKIE]);res.clearCookie(SESSION_COOKIE);}
  }
  if (!session) return res.json({ authenticated: false });
  res.json({ authenticated: true, role: session.role, username: session.username || null });
});

// Tout ce qui suit necessite une session valide (role precise route par route si besoin).
router.use(requireAnyUser);

router.get('/sage/ping', async (req, res) => {
  const result = await sage.ping();
  res.json({ ...result, database: database.active() });
});

router.get('/sage/columns/:table', requireDock, async (req, res) => {
  try {
    const columns = await sage.listColumns(req.params.table);
    res.json({ table: req.params.table, columns });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/orders', async (req, res) => {
  try {
    const views = await loadAllOrderViews();
    // Commande dont toutes les lignes sont deja emportees (PDS) : plus rien a preparer au dock.
    // Une facture reste dans Sage apres la remise : on ne la garde que le jour meme ("terminees").
    const visible = (v) => v && v.articles.length > 0
      && !(v.docType === 'FA' && v.status === 'terminee' && !store.isConfirmedToday(v.id))
      && (req.session.role !== 'dock' || inDockScope(v));
    res.json({ orders: views.filter(visible) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Liste des depots Sage, peu changeante : gardee 10 min en memoire.
let depotsCache = { at: 0, list: [] };
async function getDepotsCached() {
  if (Date.now() - depotsCache.at > 10 * 60 * 1000) {
    depotsCache = { at: Date.now(), list: await sage.getDepots() };
  }
  return depotsCache.list;
}

// Ajoute a chaque article de la fiche son stock par depot : depot du magasinier connecte en
// premier, puis depot de la ligne Sage (a defaut celui de l'entete), puis les autres depots qui
// ont du stock. Une piece peut melanger les depots : chaque ligne a le sien dans Sage.
async function attachStock(view, username) {
  const userDepot = auth.findUserByUsername(username || '')?.depot ?? null;
  const orderDepot = view.depotNo ?? null;
  const [stockByRef, depots] = await Promise.all([
    sage.getStockByArticle(view.articles.map((a) => a.ref)),
    getDepotsCached(),
  ]);
  const labelOf = new Map(depots.map((d) => [d.depot, d.label]));

  view.articles.forEach((art) => {
    const lineDepot = art.depotNo ?? orderDepot;
    const rank = (s) => (s.depot === userDepot ? 0 : s.depot === lineDepot ? 1 : 2);
    // Copie : une meme reference sur deux lignes ne doit pas partager (ni modifier) le meme tableau.
    const rows = [...(stockByRef[art.ref] || [])];
    // Depots prioritaires toujours affiches (meme a 0) ; les autres seulement s'ils ont du stock.
    [userDepot, lineDepot].forEach((d) => {
      if (d !== null && !rows.some((r) => r.depot === d)) rows.push({ depot: d, reel: 0, dispo: 0 });
    });
    art.stock = rows
      .filter((s) => rank(s) < 2 || s.reel > 0)
      .map((s) => ({
        ...s,
        label: labelOf.get(s.depot) || `Depot ${s.depot}`,
        isUserDepot: s.depot === userDepot,
        isOrderDepot: s.depot === lineDepot,
      }))
      .sort((a, b) => rank(a) - rank(b) || b.dispo - a.dispo);
  });
  view.userDepot = userDepot;
}

router.get('/orders/:id', async (req, res) => {
  try {
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    try {
      await attachStock(view, req.session.username);
    } catch (err) {
      // Le stock est une aide : son echec ne doit pas bloquer la preparation.
      view.stockError = err.message;
    }
    try {
      // Codes-barres pour le scan des colis : une aide aussi, un echec n'empeche rien (le scan
      // de la reference article reste possible).
      const codes = await sage.getBarcodesByArticle(view.articles.map((a) => a.ref));
      view.articles.forEach((a) => { a.barcodes = codes[a.ref] || []; });
    } catch (err) {
      view.barcodeError = err.message;
    }
    res.json({ order: view });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Deplacement manuel d'une commande sur le tableau du quai ; column "auto" = annuler.
router.post('/orders/:id/board', requireBoardMove, async (req, res) => {
  try {
    const { column } = req.body || {};
    if (column !== 'auto' && !BOARD_COLUMNS.includes(column)) {
      return res.status(400).json({ error: 'Colonne inconnue' });
    }
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    if (column === 'auto' || column === view.board.autoColumn) {
      store.setBoardColumn(req.params.id, null);
    } else {
      store.setBoardColumn(req.params.id, column, { dateLivr: view.board.dateLivr, by: req.session.username });
    }
    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/colis', requireDockWork, async (req, res) => {
  try {
    const { lineNo, delta } = req.body || {};
    if (lineNo === undefined || lineNo === null || !Number.isFinite(delta)) {
      return res.status(400).json({ error: 'lineNo et delta requis' });
    }
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    const article = view.articles.find((a) => String(a.lineNo) === String(lineNo));
    if (!article) return res.status(404).json({ error: 'Ligne introuvable sur cette commande' });
    if (article.missingColisInfo) {
      return res.status(409).json({ error: 'Nombre de colis non renseigne pour cet article' });
    }
    store.updateColis(req.params.id, lineNo, delta, article.totalColis);
    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/colis-override', requireDockWork, async (req, res) => {
  try {
    const { lineNo, nbColis, rememberAsDefault } = req.body || {};
    if (lineNo === undefined || lineNo === null || !Number.isFinite(nbColis) || nbColis < 1) {
      return res.status(400).json({ error: 'lineNo et nbColis (>=1) requis' });
    }
    store.setColisOverride(req.params.id, lineNo, nbColis);
    if (rememberAsDefault) {
      const view = await loadOrderView(req.params.id);
      const article = view.articles.find((a) => String(a.lineNo) === String(lineNo));
      if (article?.ref) store.setArticleDefault(article.ref, nbColis);
    }
    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/finish-prep', requireDockWork, async (req, res) => {
  try {
    const { partial, comment } = req.body || {};
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    const allReady = !view.hasMissingColisInfo
      && view.totalColis > 0
      && view.preparedColis === view.totalColis;

    if (!allReady) {
      if (!partial || !String(comment || '').trim()) {
        return res.status(409).json({
          error: 'Tous les colis doivent etre valides avant de terminer la preparation, ou validez partiellement avec un commentaire (ex: produits manquants)',
        });
      }
      store.finishPreparation(req.params.id, { partial: true, comment, by: req.session.username });
    } else {
      store.finishPreparation(req.params.id, { partial: false, by: req.session.username });
    }

    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/pickup', requireDockWork, async (req, res) => {
  try {
    const {
      recipientType, recipientName, recipientEmail, clientObservation, signaturePng, pdfBase64, pdfFilename,
    } = req.body || {};

    if (!recipientEmail) {
      return res.status(400).json({ error: "L'adresse e-mail du recuperant est requise" });
    }

    let archivePath = null;
    if (pdfBase64 && pdfFilename) {
      ensureArchiveDir();
      const safeName = path.basename(pdfFilename);
      archivePath = path.join(archiveDir(), safeName);
      fs.writeFileSync(archivePath, Buffer.from(pdfBase64, 'base64'));
    }

    store.savePickup(
      req.params.id,
      { recipientType, recipientName, recipientEmail, clientObservation, pdfFilename, handedOverBy: req.session.username },
      signaturePng
    );
    // Facture remise : deja facturee dans Sage, rien a ajouter a la checklist de facturation.
    if (/FA\d+$/i.test(req.params.id) && config.sage.includeInvoices) {
      store.setInvoiced(req.params.id, true, req.params.id);
    }

    let emailSent = false;
    let emailError = null;
    if (isSmtpConfigured() && archivePath) {
      try {
        const transporter = nodemailer.createTransport({
          host: config.smtp.host,
          port: config.smtp.port,
          secure: config.smtp.secure,
          auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
        });
        await transporter.sendMail({
          from: config.smtp.from,
          to: recipientEmail,
          subject: `Bon de retrait H-Flow - ${req.params.id}`,
          text: 'Veuillez trouver ci-joint votre bon de retrait signe.',
          attachments: [{ filename: path.basename(archivePath), path: archivePath }],
        });
        emailSent = true;
      } catch (err) {
        emailError = err.message;
      }
    }

    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated, emailSent, emailError, smtpConfigured: isSmtpConfigured() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Fil de messages d'une commande (vendeurs <-> quai). Ouvert a tous les roles connectes ; la
// commande doit etre dans la file Sage, pour ne pas ecrire sur un numero de piece invente.
router.post('/orders/:id/messages', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Message vide' });
    if (text.length > 1000) return res.status(400).json({ error: 'Message trop long (1000 caracteres max)' });
    const [header] = await sage.getOrders({ orderId: req.params.id });
    if (!header) return res.status(404).json({ error: 'Commande introuvable' });
    const order = store.addMessage(req.params.id, { by: req.session.username || req.session.role, role: req.session.role, text });
    res.json({ messages: order.messages, reads: order.reads });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/messages/read', (req, res) => {
  try {
    const order = store.markMessagesRead(req.params.id, req.session.username || req.session.role);
    res.json({ reads: order.reads });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Facture dont le client a deja emporte le reste (ex: chaise prise en caisse) : sort du tableau
// sans remise signee. Reserve aux factures : un BC/PL quitte la file via Sage ou la remise.
router.post('/orders/:id/taken-away', async (req, res) => {
  try {
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    if (view.docType !== 'FA') {
      return res.status(400).json({ error: 'Reserve aux factures : un BC ou une PL se remet au quai.' });
    }
    store.markTakenAway(req.params.id, req.session.username);
    res.json({ order: await loadOrderView(req.params.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Consultation a posteriori du bon de retrait signe (accessible dock + admin).
router.get('/orders/:id/justificatif', (req, res) => {
  const orderState = store.getOrder(req.params.id);
  const filename = orderState?.pickup?.pdfFilename;
  if (!filename) return res.status(404).json({ error: 'Aucun justificatif pour cette commande' });
  const filePath = path.join(archiveDir(), path.basename(filename));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Fichier introuvable sur le serveur' });
  res.sendFile(filePath);
});

// --- Back-office (admin uniquement) ---

router.get('/admin/users', requireAdmin, (req, res) => {
  res.json({ users: auth.listUsersSafe() });
});

router.post('/admin/users', requireAdmin, (req, res) => {
  try {
    const { username, password, role, depot } = req.body || {};
    // Compte dock : code personnel numerique (4 chiffres), verifie dans auth.createUser.
    if (!username || !password || (role !== 'dock' && String(password).length < 6)) {
      return res.status(400).json({ error: "Nom d'utilisateur et mot de passe (6 caracteres min) requis" });
    }
    const user = auth.createUser(username, password, role || 'admin', depot ?? null);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/admin/users/:id/password', requireAdmin, (req, res) => {
  try {
    const { password } = req.body || {};
    const target = auth.listUsersSafe().find((u) => u.id === req.params.id);
    // Compte dock : le format du code (4 chiffres) est verifie dans auth.updateUserPassword.
    if (!password || (target?.role !== 'dock' && String(password).length < 6)) {
      return res.status(400).json({ error: 'Mot de passe (6 caracteres min) requis' });
    }
    auth.updateUserPassword(req.params.id, password);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Code personnel (4 chiffres) d'un compte admin ou vendeur, pour le pave de l'ecran du quai.
router.put('/admin/users/:id/code', requireAdmin, (req, res) => {
  try {
    res.json(auth.setUserCode(req.params.id, req.body?.code ?? ''));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/admin/users/:id/depot', requireAdmin, (req, res) => {
  try {
    res.json({ user: auth.setUserDepot(req.params.id, req.body?.depot ?? null) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/admin/depots', requireAdmin, async (req, res) => {
  try {
    res.json({ depots: await getDepotsCached() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Petits articles des factures directes (familles / articles consideres emportes) ---

const familyMatches = (code, patterns) => {
  const c = String(code || '').trim().toUpperCase();
  return patterns.some((p) => (p.endsWith('*') ? c.startsWith(p.slice(0, -1)) : c === p));
};

async function smallItemsView() {
  const settings = store.getSmallItems();
  const [families, articles, exceptions, headers] = await Promise.all([
    sage.getFamiliesWithUsage(),
    sage.getArticlesByRef(settings.articles),
    sage.getArticlesByRef(settings.exceptions),
    sage.getOrders(),
  ]);
  // Un article supprime de Sage reste affiche (par sa reference) pour pouvoir le retirer.
  const withMissing = (refs, found) => refs.map((ref) => found.find((a) => a.ref.toUpperCase() === ref)
    || { ref, designation: '(introuvable dans Sage)', family: null, familyLabel: null });
  return {
    fromDefaults: settings.fromDefaults,
    updatedBy: settings.updatedBy,
    updatedAt: settings.updatedAt,
    families: families.map((f) => ({
      code: String(f.code).trim(),
      label: String(f.label || '').replace(/-{3,}/g, '').trim(),
      isGroup: Number(f.type) === 1,
      lines90d: Number(f.lines90d) || 0,
      selected: Number(f.type) === 0 && familyMatches(f.code, settings.families),
    })),
    articles: withMissing(settings.articles, articles),
    exceptions: withMissing(settings.exceptions, exceptions),
    invoicesShown: headers.filter((h) => isInvoice(h)).length,
  };
}

router.get('/admin/small-items', requireAdmin, async (req, res) => {
  try {
    res.json(await smallItemsView());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/small-items', requireAdmin, async (req, res) => {
  try {
    const { families, articles, exceptions } = req.body || {};
    if (![families, articles, exceptions].every((l) => l === undefined || Array.isArray(l))) {
      return res.status(400).json({ error: 'families, articles et exceptions doivent etre des listes' });
    }
    const norm = (l) => (l || []).map((r) => String(r).trim().toUpperCase());
    const overlap = norm(articles).filter((r) => norm(exceptions).includes(r));
    if (overlap.length) {
      return res.status(400).json({ error: `Article a la fois "petit article" et "toujours a retirer" : ${overlap.join(', ')}` });
    }
    store.setSmallItems({ families, articles, exceptions }, req.session.username);
    res.json(await smallItemsView());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/articles', requireAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ articles: [] });
    res.json({ articles: await sage.searchArticles(q) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/users/:id', requireAdmin, (req, res) => {
  try {
    auth.deleteUser(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/admin/dashboard', requireAdmin, async (req, res) => {
  try {
    const views = await loadAllOrderViews();
    res.json({
      sageOrders: views.filter(Boolean),
      localHistory: store.listAllOrders(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/justificatifs', requireAdmin, (req, res) => {
  try {
    ensureArchiveDir();
    const q = String(req.query.q || '').toLowerCase();
    const files = fs.readdirSync(archiveDir())
      .filter((f) => f.toLowerCase().endsWith('.pdf'))
      .map((f) => {
        const stat = fs.statSync(path.join(archiveDir(), f));
        return { filename: f, size: stat.size, createdAt: stat.mtime.toISOString() };
      })
      .filter((f) => !q || f.filename.toLowerCase().includes(q))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/justificatifs/:filename', requireAdmin, (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(archiveDir(), safeName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Fichier introuvable' });
  res.sendFile(filePath);
});

// Base active vue par H-Flow et par SageStockApi (qui ecrit les factures) : les deux doivent
// pointer sur la meme base, sinon une facture partirait dans la mauvaise.
async function databaseStatus() {
  let api = null;
  let apiError = null;
  try {
    api = await sageStockApi.getDatabase();
  } catch (err) {
    apiError = err.message;
  }
  const active = database.active();
  const available = api?.availableDatabases?.length ? api.availableDatabases : [active];
  return {
    active,
    available: available.includes(active) ? available : [active, ...available],
    sageStockApi: api
      ? { active: api.activeDatabaseName, aligned: api.activeDatabaseName.toUpperCase() === active.toUpperCase() }
      : { active: null, aligned: false, error: apiError },
  };
}

router.get('/admin/database', requireAdmin, async (req, res) => {
  res.json(await databaseStatus());
});

router.post('/admin/database', requireAdmin, async (req, res) => {
  const name = String(req.body?.database || '').trim();
  try {
    const status = await databaseStatus();
    const match = status.available.find((db) => db.toUpperCase() === name.toUpperCase());
    if (!match || !database.isValidName(match)) {
      return res.status(400).json({ error: `Base non proposee : ${name}` });
    }
    // SageStockApi d'abord : s'il refuse, H-Flow reste sur l'ancienne base (pas de demi-bascule).
    let apiWarning = null;
    try {
      await sageStockApi.setDatabase(match);
    } catch (err) {
      apiWarning = `SageStockApi n'a pas pu basculer (${err.message}) : la facturation SAGE sera bloquee tant qu'il n'est pas sur ${match}.`;
    }
    database.setActive(match);
    await sage.reset();
    const ping = await sage.ping();
    res.json({ ...(await databaseStatus()), ping, apiWarning });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/sage-status', requireAdmin, async (req, res) => {
  const ping = await sage.ping();
  res.json({
    ping,
    connectionString: database.connectionString(),
    orderDomain: config.sage.orderDomain,
    orderType: config.sage.orderType,
    orderStatusColumn: config.sage.orderStatusColumn,
    orderStatusValue: config.sage.orderStatusValue,
    orderLookbackDays: config.sage.orderLookbackDays,
  });
});

// TEMPORAIRE (debug dev) : trouver des pieces PL candidates pour tester le prototype de
// transformation en facture. A retirer.
router.get('/debug/pl-candidates', requireAdmin, async (req, res) => {
  try {
    const rows = await sage.runQuery(`
      SELECT TOP 10 DO_Piece, DO_Type, DO_Tiers, DO_Statut, DO_TotalTTC, cbCreation
      FROM F_DOCENTETE
      WHERE DO_Domaine = 0 AND DO_Tiers = '1035504'
      ORDER BY cbCreation DESC
    `);
    res.json({ rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Liste des commandes remises mais pas encore transformees en facture dans SAGE (transformation
// manuelle pour l'instant : voir README, section facturation). Sert de checklist back-office.
router.get('/admin/invoicing', requireAdmin, async (req, res) => {
  try {
    const showInvoiced = req.query.all === '1';
    const localOrders = store.listAllOrders().filter((o) => o.status === 'terminee' && o.pickup);
    const relevant = localOrders.filter((o) => showInvoiced || !o.pickup.invoiced);

    let sageById = new Map();
    try {
      const headers = await sage.getOrders();
      sageById = new Map(headers.map((h) => [String(h.orderId), h]));
    } catch {
      // SAGE indisponible : on affiche quand meme la liste avec les infos locales seulement.
    }

    const rows = relevant.map((o) => {
      const sageHeader = sageById.get(o.id);
      return {
        id: o.id,
        client: sageHeader?.customerName || o.pickup.recipientName || '(inconnu)',
        store: sageHeader?.depotLabel || sageHeader?.depotCode || '',
        confirmedAt: o.pickup.confirmedAt,
        recipientName: o.pickup.recipientName,
        recipientType: o.pickup.recipientType,
        preparedBy: o.preparedBy || null,
        handedOverBy: o.pickup.handedOverBy || null,
        clientObservation: o.pickup.clientObservation || null,
        partial: o.partial || null,
        pdfFilename: o.pickup.pdfFilename,
        invoiced: Boolean(o.pickup.invoiced),
        invoicedAt: o.pickup.invoicedAt,
        invoicePiece: o.pickup.invoicePiece || null,
      };
    }).sort((a, b) => String(b.confirmedAt || '').localeCompare(String(a.confirmedAt || '')));

    res.json({ rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Recupere le numero de facture SAGE associe a une commande H-Flow : soit deja enregistre
// localement (transformation faite via le bouton "Facturer dans SAGE"), soit force explicitement
// (pratique pour imprimer une facture existante sans etre passe par ce bouton).
function resolveInvoicePiece(orderId, override) {
  if (override) return String(override).trim();
  const order = store.getOrder(orderId);
  return order?.pickup?.invoicePiece || null;
}

router.get('/admin/invoicing/:id/facture.pdf', requireAdmin, async (req, res) => {
  try {
    const invoicePiece = resolveInvoicePiece(req.params.id, req.query.invoicePiece);
    if (!invoicePiece) {
      return res.status(400).json({ error: 'Aucune facture SAGE associee a cette commande (transformez-la d\'abord, ou precisez ?invoicePiece=...)' });
    }
    const invoice = await sage.getInvoice(invoicePiece);
    if (!invoice) return res.status(404).json({ error: `Facture ${invoicePiece} introuvable dans SAGE` });
    const pdfBuffer = await buildInvoicePdf(invoice);
    res.set('Content-Type', 'application/pdf');
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/invoicing/:id/print-facture', requireAdmin, async (req, res) => {
  try {
    const invoicePiece = resolveInvoicePiece(req.params.id, req.body?.invoicePiece);
    if (!invoicePiece) {
      return res.status(400).json({ error: 'Aucune facture SAGE associee a cette commande (transformez-la d\'abord, ou precisez invoicePiece)' });
    }
    const printer = req.body?.printerId
      ? store.listPrinters().find((p) => p.id === req.body.printerId)
      : store.getDefaultPrinter();
    if (!printer) {
      return res.status(400).json({ error: 'Aucune imprimante configuree. Ajoutez-en une dans Parametres > Imprimantes.' });
    }
    const invoice = await sage.getInvoice(invoicePiece);
    if (!invoice) return res.status(404).json({ error: `Facture ${invoicePiece} introuvable dans SAGE` });
    const pdfBuffer = await buildInvoicePdf(invoice);
    await printBuffer(pdfBuffer, printer);
    res.json({ ok: true, invoicePiece, printer: printer.name });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// --- Gestion des imprimantes (back-office) ---

router.get('/admin/printers', requireAdmin, (req, res) => {
  res.json({ printers: store.listPrinters() });
});

router.post('/admin/printers', requireAdmin, (req, res) => {
  try {
    const { name, host, port } = req.body || {};
    if (!name || !host) return res.status(400).json({ error: 'Nom et adresse IP requis' });
    const printer = store.addPrinter({ name, host, port });
    res.json({ printer });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/admin/printers/:id', requireAdmin, (req, res) => {
  try {
    const printer = store.updatePrinter(req.params.id, req.body || {});
    res.json({ printer });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/admin/printers/:id', requireAdmin, (req, res) => {
  try {
    store.deletePrinter(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/admin/printers/:id/default', requireAdmin, (req, res) => {
  try {
    store.setDefaultPrinter(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Ouvre puis ferme immediatement une connexion (aucune donnee envoyee) : verifie la joignabilite
// sans imprimer/gaspiller de papier.
router.post('/admin/printers/:id/test', requireAdmin, async (req, res) => {
  try {
    const printer = store.listPrinters().find((p) => p.id === req.params.id);
    if (!printer) return res.status(404).json({ error: 'Imprimante introuvable' });
    await testConnection(printer);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

router.post('/admin/invoicing/:id/mark', requireAdmin, (req, res) => {
  try {
    const { invoiced } = req.body || {};
    const order = store.setInvoiced(req.params.id, invoiced !== false);
    res.json({ order });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Transformation reelle dans SAGE (mode manuel, declenche depuis le back-office) : passe la
// preparation de livraison en "A livrer" puis la transforme en facture via le moteur natif SAGE
// (SageStockApi). Le numero de piece SAGE est l'id de commande H-Flow (ex: MAPL002277).
router.post('/admin/invoicing/:id/transform-sage', requireAdmin, async (req, res) => {
  const piecePL = req.params.id;
  try {
    // La transformation native ne gere que les preparations de livraison (<depot>PL######) :
    // un bon de commande remis se facture encore manuellement dans Sage.
    if (!/PL\d+$/i.test(piecePL)) {
      return res.status(400).json({ error: 'Transformation automatique disponible uniquement pour les preparations de livraison (PL). Facturez ce bon de commande dans Sage.' });
    }
    const order = store.getOrder(piecePL);
    if (!order.pickup) {
      return res.status(400).json({ error: 'Cette commande n\'a pas encore ete remise (pas de bon de retrait enregistre).' });
    }

    const { sageStockApi: api, active } = await databaseStatus();
    if (!api.aligned) {
      return res.status(409).json({
        error: api.error
          ? `SageStockApi injoignable : ${api.error}`
          : `SageStockApi est sur ${api.active} alors que H-Flow est sur ${active}. Reselectionnez la base dans l'onglet SAGE avant de facturer.`,
      });
    }

    const result = await sageStockApi.transformPrepaLivraisonToInvoice(piecePL);
    store.setInvoiced(piecePL, true, result?.invoicePiece);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});
