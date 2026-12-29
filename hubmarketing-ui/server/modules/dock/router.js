// API DOCK (/api/dock) : bons de transfert entre dépôts, préparation puis réception par scan,
// et création du « Mouvement de transfert » Sage quand tout correspond (voir logic.js).
//  - Accès : comptes ayant l'application Magasin (House Store). Chaque geste (créer, scanner,
//    expédier, valider, annuler, rouvrir, forcer un écart) a son droit dock.* (campaigns/access.js).
//  - Bons stockés dans <dataDir>/inventaire/dock.json (numéros DK-AAAA-NNNN).
//  - Sage : client SageStockApi réel seulement si le serveur l'a configuré (DOCK_SAGE_WRITE=1), sinon démo.
import crypto from 'node:crypto';
import express from 'express';
import { canAccessApp } from '../campaigns/applications.js';
import { tabHidden } from '../campaigns/access.js';
import { canonicalScanCode } from '../barcode.js';
import { createInventoryStore } from '../inventory/store.js';
import { DOCK_STATUS, applyScan, compareLines, planTransfer, allowedActions, summary, normRef, cleanText, isClosed, exportRows, toCsv } from './logic.js';

const ARTICLE_SQL = (param) => `(
  UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) = ${param}
  OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = ${param}
  OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = ${param})
)`;

export function createDockRouter({
  dataDir,
  identify, // req -> { who } | { status, code, error }
  log = () => {},
  runQuery, // (sql, params) -> lignes, base Sage lue par House Insight
  depotNames = ['NORMANDIE', 'MAGENTA', 'EXPO MA'],
  database = () => 'HOUSE', // base Sage où écrire le MT
  sage, // createSageTransferClient(...) ou createDemoTransferClient()
  notify = () => {},
}) {
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  const store = createInventoryStore({ dataDir, fileName: 'dock.json', prefix: 'DK', createdLabel: 'Bon de transfert créé' });
  const depots = depotNames.map((d) => String(d).trim().toUpperCase()).filter(Boolean);

  router.use((req, res, next) => {
    const { who, status, code, error } = identify(req);
    if (status) return res.status(status).json({ code, error });
    if (!who?.permissions || !canAccessApp(who, 'store')) return res.status(403).json({ code: 'DOCK_FORBIDDEN', error: 'Votre compte n’a pas accès aux transferts.' });
    if (tabHidden(who, 'dock')) return res.status(403).json({ code: 'DOCK_FORBIDDEN', error: 'L’onglet Transfert n’est pas ouvert pour votre rôle. Demandez l’accès à l’administrateur.' });
    req.dockUser = who;
    next();
  });
  const userOf = (req) => req.dockUser.displayName || req.dockUser.username;
  const can = (req) => (right) => req.dockUser.permissions.has('admin') || req.dockUser.permissions.has(right);
  const need = (right) => (req, res, next) => (can(req)(right) ? next()
    : res.status(403).json({ code: 'RIGHT_FORBIDDEN', error: 'Votre rôle ne permet pas cette action sur les transferts. Demandez le droit à l’administrateur.' }));
  const audit = (req, action, t, detail = '') => log({ user: userOf(req), action: `Transfert · ${action}`, campaignName: t?.number || '', detail });
  const view = (req, t) => ({ transfer: { ...t, statusLabel: DOCK_STATUS[t.status] || t.status }, compare: compareLines(t.lines, { closed: isClosed(t) }), actions: allowedActions(t, can(req)) });
  const notifyStore = (req, payload) => { try { notify((who) => canAccessApp(who, 'store') && !tabHidden(who, 'dock'), { url: '/inventaire/?tab=dock', tag: 'dock', ...payload }, { exclude: req.dockUser.username }); } catch { /* jamais bloquant */ } };
  const reply = (res, out, req) => (out?.error ? res.status(out.status || 400).json({ error: out.error }) : res.json(view(req, out.inv)));

  router.get('/me', async (req, res) => {
    let sageStatus = null;
    try { sageStatus = await sage.status(); } catch (e) { sageStatus = { ok: false, error: e.message }; }
    res.json({ user: userOf(req), canCreate: can(req)('dock.create'), depots, mode: sage.mode, database: sage.mode === 'demo' ? 'DÉMO' : database(), sage: sageStatus, statuses: DOCK_STATUS });
  });

  // Journal des transferts (administrateurs) : CSV Excel, une ligne par article et par bon, filtré sur la date de création.
  router.get('/export', (req, res) => {
    if (!req.dockUser.permissions.has('admin')) return res.status(403).json({ error: 'Export réservé aux administrateurs.' });
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
    const from = day(req.query.from); const to = day(req.query.to);
    const status = String(req.query.status || '').trim();
    const rows = exportRows(store.list().filter((t) => {
      const d = String(t.createdAt || '').slice(0, 10);
      return (!from || d >= from) && (!to || d <= to) && (!status || t.status === status);
    }));
    audit(req, 'Export du journal', null, `${rows.length - 1} ligne(s)${from || to ? ` · ${from || '…'} → ${to || '…'}` : ''}`);
    const name = `journal-dock-${from || 'debut'}-${to || new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(toCsv(rows));
  });

  router.get('/transfers', (req, res) => {
    const all = req.query.all === '1';
    const recent = (t) => Date.now() - Date.parse(t.updatedAt || t.createdAt) < 3 * 86400000;
    const list = store.list().filter((t) => all || !['done', 'cancelled'].includes(t.status) || recent(t));
    res.json({ transfers: list.slice(0, all ? 300 : 100).map(summary) });
  });

  router.get('/transfers/:id', (req, res) => {
    const t = store.get(req.params.id);
    return t ? res.json(view(req, t)) : res.status(404).json({ error: 'Bon introuvable.' });
  });

  // Article scanné ou saisi : référence Sage, désignation, stock dans les dépôts du DOCK.
  router.get('/article', async (req, res) => {
    const raw = cleanText(req.query.code, 64).toUpperCase();
    if (!raw) return res.status(400).json({ error: 'Code manquant.' });
    try {
      const code = await canonicalScanCode(raw, runQuery);
      const rows = await runQuery(`SELECT TOP 1 LTRIM(RTRIM(p.AR_Ref)) AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(120)))) AS name,
          TRY_CONVERT(int, p.AR_Gamme1) AS gamme, TRY_CONVERT(int, p.AR_Sommeil) AS sommeil
        FROM F_ARTICLE p WHERE ${ARTICLE_SQL('@code')}`, { code });
      const a = rows?.[0];
      if (!a) return res.status(404).json({ error: `Aucun article Sage pour « ${raw} ».` });
      const stock = await runQuery(`SELECT UPPER(LTRIM(RTRIM(CAST(d.DE_Intitule AS NVARCHAR(80))))) AS depot, TRY_CONVERT(float, s.AS_QteSto) AS qty
        FROM F_ARTSTOCK s JOIN F_DEPOT d ON d.DE_No = s.DE_No WHERE s.AR_Ref = @ref`, { ref: a.ref });
      const byDepot = Object.fromEntries(depots.map((d) => [d, 0]));
      for (const s of stock || []) if (s.depot in byDepot) byDepot[s.depot] = Number(s.qty) || 0;
      res.json({ ref: normRef(a.ref), name: a.name, stock: byDepot,
        blocked: a.sommeil ? 'Article en sommeil dans Sage.' : a.gamme ? 'Article à gamme (coloris) : pas encore géré par les transferts.' : '' });
    } catch (e) {
      res.status(500).json({ error: `Recherche impossible : ${e.message}` });
    }
  });

  router.post('/transfers', need('dock.create'), (req, res) => {
    const from = String(req.body?.from || '').trim().toUpperCase();
    const to = String(req.body?.to || '').trim().toUpperCase();
    if (!depots.includes(from) || !depots.includes(to)) return res.status(400).json({ error: `Dépôts possibles : ${depots.join(', ')}.` });
    if (from === to) return res.status(400).json({ error: 'Choisissez deux dépôts différents.' });
    const t = store.create({ from, to, reference: cleanText(req.body?.reference, 17), lines: [], status: 'preparing' }, userOf(req));
    audit(req, 'Bon créé', t, `${from} → ${to}`);
    res.json(view(req, t));
  });

  // Scan : côté 'sent' en préparation, côté 'received' en réception.
  router.post('/transfers/:id/scan', need('dock.scan'), (req, res) => {
    const { ref, name, delta = 1, set = false } = req.body || {};
    const out = store.update(req.params.id, (t, { addHistory }) => {
      const side = t.status === 'preparing' ? 'sent' : ['in_transit', 'receiving'].includes(t.status) ? 'received' : null;
      if (!side) return { error: `Bon ${DOCK_STATUS[t.status] || t.status} : plus de scan possible.`, status: 409 };
      const r = applyScan(t.lines, { ref, name, delta: Number(delta), set: Boolean(set) }, side);
      if (r.error) return r;
      t.lines = r.lines;
      if (side === 'received' && t.status === 'in_transit') {
        t.status = 'receiving';
        t.receivedBy = userOf(req);
        addHistory(userOf(req), 'Réception commencée');
      }
      return {};
    });
    reply(res, out, req);
  });

  router.post('/transfers/:id/ship', need('dock.ship'), (req, res) => {
    const out = store.update(req.params.id, (t, { addHistory }) => {
      if (!allowedActions(t).ship) return { error: 'Ce bon ne peut pas être expédié.', status: 409 };
      t.status = 'in_transit';
      t.shippedAt = new Date().toISOString();
      t.shippedBy = userOf(req);
      addHistory(userOf(req), 'Expédié', `${t.lines.length} article(s), ${compareLines(t.lines).totalSent} unité(s)`);
      return {};
    });
    if (!out.error) {
      audit(req, 'Expédié', out.inv);
      notifyStore(req, { title: `Transfert · ${out.inv.number} en route`, body: `${out.inv.from} → ${out.inv.to} : ${out.inv.lines.length} article(s) à réceptionner.` });
    }
    reply(res, out, req);
  });

  router.post('/transfers/:id/reopen', need('dock.reopen'), (req, res) => {
    const out = store.update(req.params.id, (t, { addHistory }) => {
      if (!allowedActions(t).reopen) return { error: 'Ce bon ne peut pas être rouvert.', status: 409 };
      t.status = 'preparing';
      t.lines = t.lines.filter((l) => l.sent > 0).map((l) => ({ ...l, received: 0 }));
      addHistory(userOf(req), 'Rouvert en préparation', 'quantités reçues remises à zéro');
      return {};
    });
    reply(res, out, req);
  });

  router.post('/transfers/:id/cancel', (req, res) => {
    const out = store.update(req.params.id, (t, { addHistory }) => {
      if (allowedActions(t).cancel && !allowedActions(t, can(req)).cancel) return { error: 'Votre rôle ne permet pas d’annuler ce bon.', status: 403 };
      if (!allowedActions(t).cancel) return { error: 'Annulation impossible pour ce bon.', status: 409 };
      t.status = 'cancelled';
      addHistory(userOf(req), 'Annulé', cleanText(req.body?.reason, 200));
      return {};
    });
    if (!out.error) audit(req, 'Annulé', out.inv);
    reply(res, out, req);
  });

  // Validation : création du MT. La demande garde le même identifiant pour toute relance (le connecteur
  // rend la pièce déjà créée au lieu d'en créer une deuxième).
  router.post('/transfers/:id/validate', async (req, res) => {
    const force = Boolean(req.body?.force);
    if (force && !can(req)('dock.force')) return res.status(403).json({ code: 'RIGHT_FORBIDDEN', error: 'Votre rôle ne permet pas de valider avec un écart.' });
    let request;
    const claimed = store.update(req.params.id, (t, { addHistory }) => {
      // Relance : résultat incertain, ou envoi resté sans réponse (serveur redémarré) depuis plus de 5 minutes.
      const retry = t.status === 'uncertain' || (t.status === 'sending' && Date.now() - Date.parse(t.updatedAt) > 5 * 60000);
      if (t.status === 'sending' && !retry) return { error: 'Envoi à Sage déjà en cours.', status: 409 };
      if (retry && !can(req)('dock.force')) return { error: 'Votre rôle ne permet pas de relancer Sage.', status: 403 };
      if (!retry && !force && !can(req)('dock.validate')) return { error: 'Votre rôle ne permet pas de valider un transfert.', status: 403 };
      if (!retry) {
        const a = allowedActions(t);
        if (!(force ? a.force : a.validate)) return { error: force ? 'Rien à forcer sur ce bon.' : 'Les quantités ne correspondent pas encore.', status: 409 };
        const plan = planTransfer(t, { force });
        if (plan.error) return plan;
        t.sageRequest = {
          requestId: crypto.randomUUID(), database: sage.mode === 'demo' ? 'DEMO' : database(),
          fromDepot: t.from, toDepot: t.to, reference: t.reference || t.number, checkOnly: false, lines: plan.lines,
        };
        t.forced = plan.forced;
        t.statusBeforeSend = t.status;
        addHistory(userOf(req), plan.forced ? 'Validation forcée (quantités reçues)' : 'Validation', `${plan.lines.length} article(s)`);
      } else addHistory(userOf(req), 'Relance de la vérification Sage');
      if (!t.sageRequest) return { error: 'Demande Sage introuvable.', status: 409 };
      t.status = 'sending';
      request = t.sageRequest;
      return {};
    });
    if (claimed.error) return res.status(claimed.status || 400).json({ error: claimed.error });

    let outcome;
    try {
      const result = await sage.send(request);
      outcome = store.update(req.params.id, (t, { addHistory }) => {
        t.status = 'done';
        t.piece = String(result.piece || '');
        t.sageResult = result;
        t.sageError = '';
        addHistory(userOf(req), 'Mouvement de transfert créé', t.piece);
        return {};
      });
      audit(req, 'MT créé', outcome.inv, outcome.inv.piece);
      notifyStore(req, { title: `Transfert · ${outcome.inv.number} transféré`, body: `${outcome.inv.from} → ${outcome.inv.to} : pièce ${outcome.inv.piece}.` });
    } catch (e) {
      outcome = store.update(req.params.id, (t, { addHistory }) => {
        t.sageError = e.message;
        if (e.uncertain) {
          t.status = 'uncertain';
          if (e.piece) t.piece = e.piece;
          addHistory(userOf(req), 'Résultat Sage incertain', e.message);
        } else {
          t.status = t.statusBeforeSend || 'receiving';
          delete t.sageRequest; // refus net : une nouvelle validation repartira d'une demande neuve
          addHistory(userOf(req), 'Refusé par Sage', e.message);
        }
        return {};
      });
      audit(req, e.uncertain ? 'Sage incertain' : 'Refus Sage', outcome.inv, e.message);
      return res.status(e.uncertain ? 409 : 400).json({ error: e.message, uncertain: Boolean(e.uncertain), ...view(req, outcome.inv) });
    }
    res.json(view(req, outcome.inv));
  });

  return router;
}
