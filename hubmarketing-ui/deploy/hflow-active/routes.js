import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import { isMailConfigured, sendCustomerMail } from './mailer.js';
import { sage } from './sage.js';
import { store } from './store.js';
import { auth } from './auth.js';
import { createHouseAccess } from './houseAccess.js';
const HI_SSO_URL=String(process.env.HI_SSO_URL || 'http://127.0.0.1:4000').replace(/\/+$/,'');
const checkHouseAccess=createHouseAccess({baseUrl:HI_SSO_URL});
import { sageStockApi } from './sageStockApi.js';
import { getSageBase, setSageBase, connectionStringFor, sageStockApiUrlFor } from './sageBase.js';
import { buildInvoicePdf } from './invoicePdf.js';
import { buildPickupPdf } from './pickupPdf.js';
import { printBuffer, testConnection } from './printer.js';

export const router = express.Router();

const ARCHIVE_DIR = path.resolve(config.archiveDir);
function ensureArchiveDir() {
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
}

const SESSION_COOKIE = 'hflow_session';
const COOKIE_OPTIONS = { httpOnly: true, sameSite: 'lax', maxAge: 12 * 60 * 60 * 1000 };

function requireRole(...roles) {
  return async (req, res, next) => {
    let session=req.session || auth.getSession(req.cookies?.[SESSION_COOKIE]);
    if(session && !req.houseAccessChecked){
      try{session=await checkHouseAccess(session);req.houseAccessChecked=true;}catch{return res.status(503).json({error:'Contrôle House Insight indisponible.'});}
      if(!session){auth.destroySession(req.cookies?.[SESSION_COOKIE]);res.clearCookie(SESSION_COOKIE);return res.status(403).json({error:'Accès H-Flow retiré.'});}
    }
    if (!session || !roles.includes(session.role)) {
      return res.status(401).json({ error: 'Authentification requise' });
    }
    req.session = session;
    next();
  };
}

// Un compte admin a acces au dock ; le code partage ne donne acces qu'au dock.
const requireDock = requireRole('dock', 'admin');
const requireAdmin = requireRole('admin');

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

    return {
      lineNo,
      ref,
      designation: line.designation || ref,
      qtyOrdered,
      nbColisPerUnit: missingColisInfo ? null : nbColisPerUnit,
      preparedColis: Math.min(localLine.preparedColis || 0, totalColis),
      totalColis,
      missingColisInfo,
      // false pour les articles sans suivi de stock (frais de livraison...) : pas de controle.
      // (valeur absente = article inconnu ou colonne absente : on le considere comme suivi)
      stockTracked: line.suiviStock == null ? true : Number(line.suiviStock) !== 0,
      // Depot ou se trouve l'article (peut differer du magasin de la commande).
      depotCode: line.depotCode ?? null,
      depotLabel: line.depotLabel ? String(line.depotLabel).trim() : '',
    };
  });
}

// Nom affiche pour l'auteur d'une action (session du docker ou de l'admin connecte).
const SHARED_CODE_ACTOR = 'Quai (code partage)';
function actorOf(req) {
  return req.session?.username || SHARED_CODE_ACTOR;
}

// Resume du journal pour les cartes : qui a prepare / termine / remis / facture.
function summarizeActors(history = []) {
  const last = (action) => [...history].reverse().find((h) => h.action === action)?.by || null;
  const preparation = [];
  for (const h of history) {
    const prep = h.action === 'colis-override' || (h.action === 'colis' && Number(h.detail?.delta) > 0);
    if (prep && !preparation.includes(h.by)) preparation.push(h.by);
  }
  return {
    preparation,
    finPreparation: last('fin-preparation'),
    remise: last('remise'),
    facturation: last('facturation'),
  };
}

// "retrait" (mode d'expedition "Sur place" ou non renseigne) ou "livraison" (prestataire).
function deliveryTypeOf(expeditionLabel) {
  const label = String(expeditionLabel || '').trim().toLowerCase();
  if (!label) return 'retrait';
  return config.sage.pickupExpeditionLabels.some((l) => l.trim().toLowerCase() === label) ? 'retrait' : 'livraison';
}

function buildOrderView(header, articles, localOrder) {
  const totalColis = articles.reduce((acc, a) => acc + a.totalColis, 0);
  const preparedColis = articles.reduce((acc, a) => acc + a.preparedColis, 0);
  const hasMissingColisInfo = articles.some((a) => a.missingColisInfo);
  // Depots de stockage concernes par la commande (lignes sans depot ignorees).
  const depots = [...new Set(articles.map((a) => a.depotLabel).filter(Boolean))];

  return {
    id: header.orderId,
    client: header.customerName || header.customerCode || '',
    customerCode: header.customerCode || '',
    phone: header.customerPhone || '',
    email: header.customerEmail || '',
    store: header.depotLabel || header.depotCode || '',
    vendeur: header.vendeur || '',
    date: header.orderDate,
    comment: header.comment || '',
    // "PL" (preparation de livraison) ou "BC" (bon de commande, facture directement).
    docKind: Number(header.docType) === config.sage.bonCommande.type ? 'BC' : 'PL',
    expeditionLabel: header.expeditionLabel ? String(header.expeditionLabel).trim() : '',
    deliveryType: deliveryTypeOf(header.expeditionLabel),
    status: localOrder.status,
    totalColis,
    preparedColis,
    hasMissingColisInfo,
    depots,
    multiDepot: depots.length > 1,
    articles,
    pickup: localOrder.pickup,
    partial: localOrder.partial || null,
    actors: summarizeActors(localOrder.history),
    updatedAt: localOrder.updatedAt,
  };
}

async function loadOrderView(orderId, sageHeader = null) {
  let header = sageHeader;
  if (!header) {
    const allOrders = await sage.getOrders();
    header = allOrders.find((o) => String(o.orderId) === String(orderId));
    if (!header) return null;
  }
  // Les lignes dependent du type de document (PL ou bon de commande).
  const lines = await sage.getOrderLines(orderId, header.docType);
  const localOrder = store.getOrder(orderId);
  // Frais de livraison & co (articles sans suivi de stock : LIV, PLIV...) : rien a preparer au
  // quai, ils sont retires de la preparation (ils restent bien sur la facture SAGE).
  const articles = computeArticles(lines, localOrder).filter((a) => a.stockTracked);
  // Commande ouverte seule (ecran de preparation) : on ajoute le stock par depot de chaque
  // article. Pas pour la liste (appelee avec l'entete deja lu) afin de rester rapide.
  let stockLoaded = false;
  if (!sageHeader) {
    const stock = await sage.getStockByDepot(articles.map((a) => a.ref)).catch(() => null);
    stockLoaded = Boolean(stock);
    articles.forEach((a) => { a.stockByDepot = stock?.[a.ref] || []; });
  }
  const view = buildOrderView(header, articles, localOrder);
  if (stockLoaded && view.docKind === 'BC') view.stockIssues = bcStockIssues(view);
  return view;
}

// Bon de commande : la marchandise n'est que RESERVEE (un autre vendeur peut la vendre), alors
// qu'une preparation de livraison la BLOQUE. Avant de facturer un BC, on verifie donc que chaque
// article est encore disponible dans son depot : stock - quantites deja bloquees par des PL.
// Retourne la liste des articles insuffisants (vide si tout est disponible).
function bcStockIssues(view) {
  const needs = new Map();
  for (const a of view.articles) {
    if (!a.stockTracked) continue; // frais de livraison & co : pas de stock a verifier
    const depot = a.depotLabel || view.store;
    const key = `${a.ref}|${depot}`;
    const need = needs.get(key) || { ref: a.ref, designation: a.designation, depot, qty: 0, stock: a.stockByDepot };
    need.qty += Number(a.qtyOrdered) || 0;
    needs.set(key, need);
  }
  const issues = [];
  for (const n of needs.values()) {
    const s = (n.stock || []).find((x) => x.depot === n.depot);
    const available = (s?.qteStock || 0) - (s?.qtePrepa || 0);
    if (available < n.qty) {
      issues.push({ ref: n.ref, designation: n.designation, depot: n.depot, qty: n.qty, available: Math.max(available, 0) });
    }
  }
  return issues;
}

const describeStockIssues = (issues) => issues
  .map((i) => `${i.ref} ${i.designation} : commande ${i.qty}, disponible ${i.available} a ${i.depot}`)
  .join(' ; ');

router.get('/health', (req, res) => res.json({ ok: true }));

// --- Authentification ---

// Connexion quai par code seul : le PIN identifie le docker (aucune liste de noms affichee) ;
// le code quai partage reste accepte en secours.
router.post('/auth/dock-login', (req, res) => {
  const { pin, code } = req.body || {};
  const check = auth.checkDockPin(pin ?? code, req.ip);
  if (!check.ok) return res.status(401).json({ error: check.error });
  const token = auth.createSession('dock', check.user?.username || null, check.user?.id || null);
  res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
  res.json({ ok: true, role: 'dock', username: check.user?.username || null });
});

router.post('/auth/admin-login', (req, res) => {
  const { username, password } = req.body || {};
  const user = auth.findUserByUsername(username || '');
  if (!user || !auth.verifyPassword(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Identifiants invalides' });
  }
  const token = auth.createSession('admin', user.username, user.id);
  res.cookie(SESSION_COOKIE, token, COOKIE_OPTIONS);
  res.json({ ok: true, role: 'admin', username: user.username });
});

router.get('/auth/hi-sso',async(req,res)=>{
 const ticket=String(req.query.t||'');if(!/^[A-Za-z0-9_-]{20,100}$/.test(ticket))return res.status(401).send('Lien invalide.');
 try{const response=await fetch(HI_SSO_URL+'/api/portal/hflow-ticket/'+ticket,{signal:AbortSignal.timeout(5000)});
 if(!response.ok)return res.status(401).send('Lien expiré. Rouvrez H-Flow depuis le portail.');
 const who=await response.json();const role=who.isAdmin?'admin':who.role;
 if(!who.username || !['admin','dock','vendeur'].includes(role))return res.status(403).send('Compte non autorisé.');
 const token=auth.createSession(role,who.username,null,{houseManaged:true});res.cookie(SESSION_COOKIE,token,COOKIE_OPTIONS);res.redirect(302,'/');
 }catch{return res.status(503).send('House Insight indisponible.');}
});
router.post('/auth/logout', (req, res) => {
  auth.destroySession(req.cookies?.[SESSION_COOKIE]);
  res.clearCookie(SESSION_COOKIE);
  res.json({ ok: true });
});

router.get('/auth/me', async (req, res) => {
  let session=auth.getSession(req.cookies?.[SESSION_COOKIE]);
  if(session){try{session=await checkHouseAccess(session);}catch{return res.status(503).json({error:'Contrôle House Insight indisponible.'});}
    if(!session){auth.destroySession(req.cookies?.[SESSION_COOKIE]);res.clearCookie(SESSION_COOKIE);}}

  if (!session) return res.json({ authenticated: false });
  res.json({ authenticated: true, role: session.role, username: session.username || null });
});

// Tout ce qui suit necessite une session valide (dock ou admin selon la route).
router.use(requireRole('dock','admin','vendeur'));
router.use((req,res,next)=>req.session.role==='vendeur' && !['GET','HEAD'].includes(req.method) ? res.status(403).json({error:'Compte vendeur : consultation uniquement.'}) : next());

// Depots SAGE : choix du depot de travail du docker sur la tablette.
router.get('/depots', async (req, res) => {
  try {
    res.json({ depots: await sage.listDepots() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/sage/ping', async (req, res) => {
  const result = await sage.ping();
  res.json({ ...result, base: getSageBase() });
});

router.get('/sage/columns/:table', async (req, res) => {
  try {
    const columns = await sage.listColumns(req.params.table);
    res.json({ table: req.params.table, columns });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/orders', async (req, res) => {
  try {
    const headers = await sage.getOrders();
    const views = (await Promise.all(headers.map((h) => loadOrderView(h.orderId, h)))).filter(Boolean);

    // Une commande facturee sort de la file SAGE : on garde celles facturees aujourd'hui dans
    // "Commandes terminees" pour pouvoir encore imprimer / consulter la facture depuis le quai.
    const shownIds = new Set(views.map((v) => String(v.id)));
    const today = new Date().toDateString();

    // Rattrapage : commande remise recemment, sortie de la file SAGE sans facture enregistree
    // localement (facture creee alors que SageStockApi a signale une erreur) -> on la retrouve.
    const recent = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const o of store.listAllOrders()) {
      const p = o.pickup;
      if (shownIds.has(o.id) || o.status !== 'terminee' || !p || p.invoicePiece) continue;
      if (!p.confirmedAt || new Date(p.confirmedAt).getTime() < recent) continue;
      const found = await sage.findInvoicesForPrepaLivraison(o.id).catch(() => []);
      if (!found.length) continue;
      store.setInvoiced(o.id, true, found.join(', '), await snapshotFromInvoice(found[0], o));
      console.log(`[H-Flow] ${o.id} : facture ${found.join(', ')} retrouvee dans SAGE et enregistree.`);
    }

    for (const o of store.listAllOrders()) {
      const p = o.pickup;
      if (shownIds.has(o.id) || o.status !== 'terminee' || !p?.invoicePiece || !p.snapshot) continue;
      if (!p.invoicedAt || new Date(p.invoicedAt).toDateString() !== today) continue;
      views.push({
        id: o.id,
        ...p.snapshot,
        email: '',
        vendeur: '',
        date: null,
        comment: '',
        status: o.status,
        hasMissingColisInfo: false,
        articles: [],
        pickup: p,
        partial: o.partial || null,
        actors: summarizeActors(o.history),
        deliveryType: p.deliveryType || p.snapshot.deliveryType || 'retrait',
        expeditionLabel: p.expeditionLabel || p.snapshot.expeditionLabel || '',
        updatedAt: o.updatedAt,
      });
    }
    res.json({ orders: views });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/orders/:id', async (req, res) => {
  try {
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    res.json({ order: view });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/colis', async (req, res) => {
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
      return res.status(409).json({ error: 'Conditionnement manquant : nombre de cartons par article non renseigne' });
    }
    store.updateColis(req.params.id, lineNo, delta, article.totalColis);
    store.logAction(req.params.id, actorOf(req), 'colis', {
      lineNo, delta, ref: article.ref, designation: article.designation, depot: article.depotLabel || null,
    });
    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/colis-override', async (req, res) => {
  try {
    const { lineNo, nbColis, rememberAsDefault } = req.body || {};
    if (lineNo === undefined || lineNo === null || !Number.isFinite(nbColis) || nbColis < 1) {
      return res.status(400).json({ error: 'lineNo et nbColis (>=1) requis' });
    }
    store.setColisOverride(req.params.id, lineNo, nbColis);
    store.logAction(req.params.id, actorOf(req), 'colis-override', { lineNo, nbColis });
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

router.post('/orders/:id/finish-prep', async (req, res) => {
  try {
    const { partial, comment } = req.body || {};
    const view = await loadOrderView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Commande introuvable' });
    // Commande sans aucun article a preparer (que des frais de livraison) : prete d'office.
    const allReady = !view.hasMissingColisInfo
      && (view.totalColis > 0 || view.articles.length === 0)
      && view.preparedColis === view.totalColis;

    if (!allReady) {
      if (!partial || !String(comment || '').trim()) {
        return res.status(409).json({
          error: 'Tous les colis doivent etre valides avant de terminer la preparation, ou validez partiellement avec un commentaire (ex: produits manquants)',
        });
      }
      store.finishPreparation(req.params.id, { partial: true, comment });
    } else {
      store.finishPreparation(req.params.id, { partial: false });
    }
    store.logAction(req.params.id, actorOf(req), 'fin-preparation', { partial: !allReady });

    const updated = await loadOrderView(req.params.id);
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders/:id/pickup', async (req, res) => {
  try {
    const {
      recipientType, recipientName, recipientEmail, clientObservation, signaturePng, pdfBase64, pdfFilename,
    } = req.body || {};

    // E-mail facultatif : sans adresse, la remise et la facturation se font quand meme, seuls les
    // envois par e-mail sont sautes (la tablette a deja averti le docker).

    // Bon de retrait genere cote serveur, a la charte de l'entreprise (logo, coordonnees). Le PDF
    // envoye par la tablette ne sert plus que de secours si la commande n'est plus lisible dans SAGE.
    const safeName = path.basename(pdfFilename || `${req.params.id}_${new Date().toISOString().slice(0, 10)}.pdf`);
    let pdfBuffer = null;
    const view = await loadOrderView(req.params.id).catch(() => null);
    const deliveryType = view?.deliveryType || 'retrait';
    const expeditionLabel = view?.expeditionLabel || null;
    if (view) {
      pdfBuffer = await buildPickupPdf({
        order: view,
        pickup: { recipientType, recipientName, recipientEmail, clientObservation, deliveryType, expeditionLabel },
        signaturePng,
        by: actorOf(req),
      }).catch((err) => {
        console.warn(`[H-Flow] ${req.params.id} : bon de retrait serveur impossible (${err.message}), PDF tablette utilise.`);
        return null;
      });
    }
    if (!pdfBuffer && pdfBase64) pdfBuffer = Buffer.from(pdfBase64, 'base64');
    let archivePath = null;
    if (pdfBuffer) {
      ensureArchiveDir();
      archivePath = path.join(ARCHIVE_DIR, safeName);
      fs.writeFileSync(archivePath, pdfBuffer);
    }

    store.savePickup(
      req.params.id,
      {
        recipientType, recipientName, recipientEmail, clientObservation, pdfFilename: archivePath ? safeName : null, deliveryType, expeditionLabel,
        docKind: view?.docKind || 'PL',
      },
      signaturePng
    );
    store.logAction(req.params.id, actorOf(req), 'remise', { recipientType, recipientName, deliveryType });

    let emailSent = false;
    let emailError = null;
    let invoice = null;
    // Facturation automatique des la remise signee et validee (retrait comme enlevement). La
    // facture part ensuite au client : retrait = facture + bon de retrait dans un seul e-mail,
    // livraison = facture seule (e-mail "en chemin"), rien au prestataire.
    if (config.sage.autoInvoiceOnPickup) {
      const { status, body } = await invoiceOrder(req.params.id, actorOf(req));
      invoice = status === 200
        ? { ok: true, invoicePiece: body.result?.invoicePiece || null, email: body.email || null }
        : { ok: false, error: body.error, code: body.code || null };
      if (invoice.email) { emailSent = invoice.email.sent; emailError = invoice.email.error || null; }
    }
    // Facture non creee (stock insuffisant sur un BC, SAGE indisponible...) ou facturation
    // manuelle : le client recoit au moins son bon de retrait signe.
    if (!invoice?.ok && deliveryType !== 'livraison' && isMailConfigured() && archivePath && config.mail.sendPickupSlip && recipientEmail) {
      const mail = await sendOrderDocuments(req.params.id, { by: actorOf(req) });
      emailSent = mail.sent;
      emailError = mail.error || null;
    }
    if (!recipientEmail) {
      emailSent = false;
      emailError = 'aucune adresse e-mail renseignee';
    }

    const updated = await loadOrderView(req.params.id).catch(() => null);
    res.json({ order: updated, deliveryType, invoice, emailSent, emailError, smtpConfigured: isMailConfigured() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Consultation a posteriori du bon de retrait signe (accessible dock + admin).
router.get('/orders/:id/justificatif', (req, res) => {
  const orderState = store.getOrder(req.params.id);
  const filename = orderState?.pickup?.pdfFilename;
  if (!filename) return res.status(404).json({ error: 'Aucun justificatif pour cette commande' });
  const filePath = path.join(ARCHIVE_DIR, path.basename(filename));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Fichier introuvable sur le serveur' });
  res.sendFile(filePath);
});

// --- Back-office (admin uniquement) ---

router.get('/admin/users', requireAdmin, (req, res) => {
  res.json({ users: auth.listUsersSafe() });
});

router.post('/admin/users', requireAdmin, (req, res) => {
  try {
    // role "dock" : docker (password = code PIN 4-6 chiffres) ; sinon admin (mot de passe).
    const { username, password, role } = req.body || {};
    const user = auth.createUser(username, password, role);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/admin/users/:id/password', requireAdmin, (req, res) => {
  try {
    auth.updateUserPassword(req.params.id, req.body?.password);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Renommer un compte : les actions deja enregistrees gardent l'ancien nom (journal historique).
router.put('/admin/users/:id/name', requireAdmin, (req, res) => {
  try {
    res.json({ user: auth.renameUser(req.params.id, req.body?.username) });
  } catch (err) {
    res.status(400).json({ error: err.message });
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

// Historique "qui a fait quoi" : toutes les actions enregistrees (colis valides, fin de
// preparation, remise, facturation, impression, e-mail), filtrables, avec un recap par personne.
// Filtres : from / to (AAAA-MM-JJ, date locale du serveur), user, action, q (commande/client/article).
router.get('/admin/history', requireAdmin, async (req, res) => {
  try {
    const { from, to, user, action, q } = req.query;
    const dayStart = from ? new Date(`${from}T00:00:00`) : null;
    const dayEnd = to ? new Date(`${to}T23:59:59.999`) : null;
    const needle = String(q || '').trim().toLowerCase();

    // Noms clients : SAGE pour les commandes encore dans la file, sinon la photo prise a la facturation.
    let sageById = new Map();
    try {
      sageById = new Map((await sage.getOrders()).map((h) => [String(h.orderId), h]));
    } catch {
      // SAGE indisponible : historique quand meme, avec les infos locales.
    }

    const entries = [];
    for (const o of store.listAllOrders()) {
      const h = sageById.get(o.id);
      const client = h?.customerName || o.pickup?.snapshot?.client || o.pickup?.recipientName || '';
      for (const e of o.history || []) {
        const at = new Date(e.at);
        if (dayStart && at < dayStart) continue;
        if (dayEnd && at > dayEnd) continue;
        if (user && e.by !== user) continue;
        if (action && e.action !== action) continue;
        if (needle) {
          const hay = `${o.id} ${client} ${e.detail?.ref || ''} ${e.detail?.designation || ''}`.toLowerCase();
          if (!hay.includes(needle)) continue;
        }
        entries.push({ at: e.at, by: e.by, action: e.action, detail: e.detail || null, orderId: o.id, client });
      }
    }
    entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));

    // Recap par personne sur la periode filtree.
    const stats = new Map();
    for (const e of entries) {
      const s = stats.get(e.by) || { by: e.by, colis: 0, commandesPreparees: new Set(), preparationsTerminees: 0, remises: 0, facturations: 0 };
      if (e.action === 'colis') { s.colis += Number(e.detail?.delta) || 0; s.commandesPreparees.add(e.orderId); }
      if (e.action === 'colis-override') s.commandesPreparees.add(e.orderId);
      if (e.action === 'fin-preparation') s.preparationsTerminees += 1;
      if (e.action === 'remise') s.remises += 1;
      if (e.action === 'facturation') s.facturations += 1;
      stats.set(e.by, s);
    }
    const summary = [...stats.values()]
      .map((s) => ({ ...s, commandesPreparees: s.commandesPreparees.size }))
      .sort((a, b) => b.colis - a.colis || a.by.localeCompare(b.by, 'fr'));

    // Liste des personnes pour le filtre : comptes existants + auteurs deja presents dans le journal.
    const people = new Set(auth.listUsersSafe().map((u) => u.username));
    for (const o of store.listAllOrders()) for (const e of o.history || []) people.add(e.by);

    res.json({
      entries: entries.slice(0, 2000),
      truncated: entries.length > 2000,
      total: entries.length,
      summary,
      people: [...people].sort((a, b) => a.localeCompare(b, 'fr')),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/dashboard', requireAdmin, async (req, res) => {
  try {
    const headers = await sage.getOrders();
    const views = await Promise.all(headers.map((h) => loadOrderView(h.orderId, h)));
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
    const files = fs.readdirSync(ARCHIVE_DIR)
      .filter((f) => f.toLowerCase().endsWith('.pdf'))
      .map((f) => {
        const stat = fs.statSync(path.join(ARCHIVE_DIR, f));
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
  const filePath = path.join(ARCHIVE_DIR, safeName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Fichier introuvable' });
  res.sendFile(filePath);
});

router.get('/admin/sage-status', requireAdmin, async (req, res) => {
  const ping = await sage.ping();
  const base = getSageBase();
  res.json({
    ping,
    base,
    databases: config.sage.databases,
    sageStockApiUrl: sageStockApiUrlFor(base),
    connectionString: connectionStringFor(base),
    orderDomain: config.sage.orderDomain,
    orderType: config.sage.orderType,
    orderStatusColumn: config.sage.orderStatusColumn,
    orderStatusValue: config.sage.orderStatusValue,
    orderLookbackDays: config.sage.orderLookbackDays,
  });
});

// Bascule HOUSE <-> HOUSE_TEST (effet immediat pour toutes les tablettes).
router.post('/admin/sage-base', requireAdmin, (req, res) => {
  try {
    const base = setSageBase(req.body?.base);
    console.log(`[H-Flow] Base SAGE active : ${base} (par ${req.session.username || 'admin'})`);
    res.json({ ok: true, base });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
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
        clientObservation: o.pickup.clientObservation || null,
        partial: o.partial || null,
        pdfFilename: o.pickup.pdfFilename,
        invoiced: Boolean(o.pickup.invoiced),
        invoicedAt: o.pickup.invoicedAt,
        invoicePiece: o.pickup.invoicePiece || null,
        recipientEmail: o.pickup.recipientEmail || '',
        invoiceEmail: o.pickup.invoiceEmail || null,
        actors: summarizeActors(o.history),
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
  // Plusieurs factures possibles pour un meme PL ("A, B") : on imprime la premiere.
  return order?.pickup?.invoicePiece?.split(',')[0].trim() || null;
}

// Handlers partages entre le back-office (/admin/invoicing/...) et le quai (/orders/...) :
// le code quai peut lui aussi facturer et imprimer depuis "Commandes terminees".
async function sendFacturePdf(req, res) {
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
}

async function printFacture(req, res) {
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
    store.logAction(req.params.id, actorOf(req), 'impression-facture', { invoicePiece, printer: printer.name });
    res.json({ ok: true, invoicePiece, printer: printer.name });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}

router.get('/admin/invoicing/:id/facture.pdf', requireAdmin, sendFacturePdf);
router.post('/admin/invoicing/:id/print-facture', requireAdmin, printFacture);
router.get('/orders/:id/facture.pdf', requireDock, sendFacturePdf);
router.post('/orders/:id/print-facture', requireDock, printFacture);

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
// Commandes en cours de transformation : evite une double facture si deux tablettes (ou la
// tablette et le back-office) cliquent en meme temps.
const transformInProgress = new Set();

// Envoie au client les documents de la commande : facture SAGE (si elle existe) + bon de retrait
// signe (si archive). Adresse : celle saisie/verifiee a la remise, ou adresse forcee.
async function sendOrderDocuments(orderId, { to: toOverride = null, by = SHARED_CODE_ACTOR } = {}) {
  const order = store.getOrder(orderId);
  if (!order.pickup) return { sent: false, error: 'Commande pas encore remise' };
  const to = String(toOverride || order.pickup.recipientEmail || '').trim();

  const attachments = [];
  const invoicePiece = order.pickup.invoicePiece?.split(',')[0].trim() || null;
  if (invoicePiece) {
    const invoice = await sage.getInvoice(invoicePiece).catch(() => null);
    if (!invoice) return { sent: false, to, error: `Facture ${invoicePiece} introuvable dans SAGE` };
    attachments.push({ filename: `Facture_${invoicePiece}.pdf`, content: await buildInvoicePdf(invoice) });
  }
  // Livraison : le bon d'enlevement (signe par le prestataire) reste interne, le client ne recoit
  // que sa facture avec le message "commande en chemin".
  const isDelivery = order.pickup.deliveryType === 'livraison';
  const slipPath = order.pickup.pdfFilename ? path.join(ARCHIVE_DIR, path.basename(order.pickup.pdfFilename)) : null;
  if (!isDelivery && slipPath && fs.existsSync(slipPath)) {
    attachments.push({ filename: `Bon_de_retrait_${orderId}.pdf`, content: fs.readFileSync(slipPath) });
  }
  if (!attachments.length) {
    return { sent: false, to, error: isDelivery ? 'Livraison pas encore facturee' : 'Aucun document a envoyer (ni facture, ni bon de retrait)' };
  }

  let subject;
  let text;
  if (isDelivery) {
    // Texte fourni par House (accents conserves : les e-mails sont en UTF-8).
    subject = `Votre commande House est en route - facture ${invoicePiece}`;
    text = 'Bonjour,\n\n'
      + 'Votre commande a officiellement déserté nos entrepôts pour rejoindre les mains de notre prestataire. Elle est donc en chemin !\n\n'
      + "Pour accompagner tout ça sur le plan administratif (parce qu'on aime la paperasse autant que vous), votre facture est jointe à cet e-mail.\n\n"
      + "Bien cordialement,\nL'équipe House";
  } else {
    const hasSlip = attachments.length === 2 || !invoicePiece;
    subject = invoicePiece
      ? `Votre facture House ${invoicePiece}${hasSlip ? ' et votre bon de retrait' : ''}`
      : `Votre bon de retrait House - ${orderId}`;
    const docsText = invoicePiece
      ? `votre facture ${invoicePiece}${hasSlip ? ' ainsi que votre bon de retrait signe' : ''}`
      : 'votre bon de retrait signe';
    text = `Bonjour,\n\nVeuillez trouver ci-joint ${docsText}.\n\nMerci de votre confiance,\nHouse`;
  }
  const result = await sendCustomerMail({ to, subject, text, attachments });

  // Le statut d'envoi affiche sur la carte ne concerne que la facture.
  if (invoicePiece) {
    store.setInvoiceEmail(orderId, { sent: result.sent, to: result.to || to, redirected: Boolean(result.redirected), error: result.error || null, by });
  }
  store.logAction(orderId, by, invoicePiece ? 'email-facture' : 'email-bon-retrait', { sent: result.sent, to: result.to || to });
  return result;
}

const emailInvoice = (orderId, to = null, by = SHARED_CODE_ACTOR) => sendOrderDocuments(orderId, { to, by });

// Envoi automatique juste apres la facturation (une seule fois, jamais bloquant).
async function autoEmailInvoice(orderId, by) {
  if (!config.mail.autoSendInvoice || !isMailConfigured()) return null;
  if (store.getOrder(orderId).pickup?.invoiceEmail?.sent) return null;
  return emailInvoice(orderId, null, by).catch((err) => ({ sent: false, error: err.message }));
}

async function emailInvoiceRoute(req, res) {
  try {
    const result = await emailInvoice(req.params.id, req.body?.to, actorOf(req));
    if (!result.sent) return res.status(502).json({ error: `E-mail non envoye : ${result.error}` });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

router.post('/orders/:id/email-facture', requireDock, emailInvoiceRoute);
router.post('/admin/invoicing/:id/email-facture', requireAdmin, emailInvoiceRoute);

// Carte "Commandes terminees" reconstruite depuis la facture quand le PL n'existe plus dans SAGE.
async function snapshotFromInvoice(invoicePiece, order) {
  const invoice = await sage.getInvoice(invoicePiece).catch(() => null);
  const colis = Object.values(order.lines || {}).reduce((acc, l) => acc + (Number(l.preparedColis) || 0), 0);
  return {
    client: invoice?.header?.customerName || order.pickup?.recipientName || '',
    customerCode: invoice?.header?.customerCode || '',
    phone: '',
    store: invoice?.header?.depotLabel || invoice?.header?.depotCode || '',
    totalColis: colis,
    preparedColis: colis,
  };
}

// Facture une commande remise dans SAGE (PL -> Facture) puis envoie automatiquement la facture
// au client. Utilise par le bouton "Facturer dans SAGE" et, pour une livraison, directement a
// l'enlevement par le prestataire. Retourne { status, body } (reponse HTTP a renvoyer).
async function invoiceOrder(piecePL, by, { force = false } = {}) {
  const lockKey = `${getSageBase()}:${piecePL}`;
  if (transformInProgress.has(lockKey)) {
    return { status: 409, body: { error: 'Facturation deja en cours pour cette commande.' } };
  }
  transformInProgress.add(lockKey);
  try {
    const order = store.getOrder(piecePL);
    if (!order.pickup) {
      return { status: 400, body: { error: 'Cette commande n\'a pas encore ete remise (pas de bon de retrait enregistre).' } };
    }
    if (order.pickup.invoicePiece) {
      return { status: 409, body: { error: `Commande deja facturee dans SAGE (facture ${order.pickup.invoicePiece}).` } };
    }

    // Photo de la carte "Commandes terminees" tant que le PL existe encore dans SAGE.
    const view = await loadOrderView(piecePL).catch(() => null);
    let snapshot = view && {
      client: view.client,
      customerCode: view.customerCode,
      phone: view.phone,
      store: view.store,
      totalColis: view.totalColis,
      preparedColis: view.preparedColis,
      deliveryType: view.deliveryType,
      expeditionLabel: view.expeditionLabel,
      depots: view.depots,
      docKind: view.docKind,
    };

    // Deja facturee dans SAGE (ex: tentative precedente signalee en erreur a tort) : on
    // enregistre la facture existante au lieu d'en creer une seconde.
    const existing = await sage.findInvoicesForPrepaLivraison(piecePL);
    if (existing.length) {
      snapshot = snapshot || await snapshotFromInvoice(existing[0], order);
      store.setInvoiced(piecePL, true, existing.join(', '), snapshot);
      store.logAction(piecePL, by, 'facturation', { invoicePiece: existing.join(', ') });
      const email = await autoEmailInvoice(piecePL, by);
      return { status: 200, body: { ok: true, result: { invoicePiece: existing.join(', '), alreadyInvoiced: true }, email } };
    }
    if (order.pickup.invoiced) {
      return { status: 409, body: { error: 'Commande deja marquee comme facturee (facture creee a la main dans SAGE).' } };
    }

    // BC : stock seulement reserve, il a pu etre vendu entre-temps. On previent avant d'ecrire
    // dans SAGE ; l'utilisateur peut confirmer ("force") s'il sait que la marchandise est partie.
    if (view?.stockIssues?.length && !force) {
      return {
        status: 409,
        body: {
          code: 'STOCK_INSUFFISANT',
          issues: view.stockIssues,
          error: `Stock insuffisant pour facturer ${piecePL} : ${describeStockIssues(view.stockIssues)}.`,
        },
      };
    }

    let result;
    try {
      result = (view?.docKind || order.pickup?.docKind) === 'BC'
        ? await sageStockApi.transformBonCommandeToInvoice(piecePL)
        : await sageStockApi.transformPrepaLivraisonToInvoice(piecePL);
    } catch (err) {
      // SageStockApi peut lever "Acces refuse" APRES avoir cree la facture (relecture du PL
      // deja transforme) : on verifie dans SAGE avant de conclure a un echec.
      const created = await sage.findInvoicesForPrepaLivraison(piecePL).catch(() => []);
      if (!created.length) throw err;
      console.warn(`[H-Flow] ${piecePL} : SageStockApi a signale "${err.message}" mais la facture ${created.join(', ')} existe dans SAGE.`);
      result = { invoicePiece: created.join(', ') };
    }
    if (!result?.invoicePiece) {
      const created = await sage.findInvoicesForPrepaLivraison(piecePL).catch(() => []);
      if (created.length) result = { ...result, invoicePiece: created.join(', ') };
    }
    snapshot = snapshot || (result?.invoicePiece ? await snapshotFromInvoice(result.invoicePiece.split(',')[0].trim(), order) : null);
    store.setInvoiced(piecePL, true, result?.invoicePiece, snapshot);
    store.logAction(piecePL, by, 'facturation', {
      invoicePiece: result?.invoicePiece || null,
      // Facture malgre un stock insuffisant (confirme par l'utilisateur) : trace dans l'historique.
      stockForce: force && view?.stockIssues?.length ? describeStockIssues(view.stockIssues) : undefined,
    });
    const email = await autoEmailInvoice(piecePL, by);
    return { status: 200, body: { ok: true, result, email } };
  } catch (err) {
    return { status: 502, body: { error: err.message } };
  } finally {
    transformInProgress.delete(lockKey);
  }
}

async function transformToSage(req, res) {
  const { status, body } = await invoiceOrder(req.params.id, actorOf(req), { force: req.body?.force === true });
  res.status(status).json(body);
}

router.post('/admin/invoicing/:id/transform-sage', requireAdmin, transformToSage);
router.post('/orders/:id/transform-sage', requireDock, transformToSage);
