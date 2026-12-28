// API de la caisse (/api/encaissement) : mêmes comptes et droits que Magasin (accès « store » + sales.create).
// Sans CHECKOUT_SAGE_API_URL et CHECKOUT_DATABASE, la page reste en démo et aucune écriture n'est possible.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { canAccessApp } from '../campaigns/applications.js';
import { buildConnectorRequest, normalizeResult } from './logic.js';

export function createCheckoutRouter({ identify, log = () => {}, runQueryOn, connector, dataDir, database, depot, clientCodes = [], taxRate = 11, till = 'C1', articleLimit = 5000 }) {
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  const db = String(database || '').trim().toUpperCase();
  const configured = !!(connector && db && depot);
  const sending = new Set();

  const journal = path.join(dataDir, 'encaissement', 'documents.jsonl');
  const audit = (entry) => {
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    fs.appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  };
  const query = (sql, params) => runQueryOn(db, sql, params);

  async function connectorState() {
    try {
      const s = await connector.status();
      if (!s.ok) return { ok: false, error: s.error || 'Connecteur Sage indisponible.' };
      // À chaque contrôle : un connecteur sur une autre base ne reçoit aucune écriture.
      if (String(s.database).toUpperCase() !== db) return { ok: false, error: `Le connecteur utilise la base ${s.database}, la caisse attend ${db}.` };
      return { ok: true, database: db };
    } catch (e) { return { ok: false, error: 'Connecteur Sage indisponible : ' + e.message }; }
  }

  router.get('/session', (req, res) => {
    if (!configured) return res.json({ configured: false });
    const { who, status, code, error } = identify(req);
    if (status) return res.status(status).json({ configured: true, code, error });
    if (!canAccessApp(who, 'store') || !who.permissions?.has('sales.checkout')) {
      return res.status(403).json({ configured: true, error: 'Votre compte ne peut pas encaisser. Demandez l’accès à l’administrateur.' });
    }
    res.json({ configured: true, username: who.username, displayName: who.displayName || who.username, database: db, depot, till });
  });

  router.use((req, res, next) => {
    if (!configured) return res.status(404).json({ error: 'Caisse non configurée.' });
    const { who, status, code, error } = identify(req);
    if (status) return res.status(status).json({ code, error });
    if (!canAccessApp(who, 'store') || !who.permissions?.has('sales.checkout')) return res.status(403).json({ error: 'Votre compte ne peut pas encaisser.' });
    req.checkoutUser = who;
    next();
  });

  router.get('/status', async (_req, res) => res.json(await connectorState()));

  // Copie locale pour travailler sans réseau : articles en stock du dépôt de la caisse, comptes comptants, vendeurs.
  router.get('/bootstrap', async (_req, res) => {
    try {
      const [dep] = await query('SELECT TOP 1 DE_No AS no, LTRIM(RTRIM(DE_Intitule)) AS name FROM F_DEPOT WHERE LTRIM(RTRIM(DE_Code)) = @code', { code: depot });
      if (!dep) return res.status(500).json({ error: 'Dépôt de caisse introuvable dans Sage : ' + depot });
      const params = { depotNo: dep.no };
      // Les articles à gamme ne sont pas pris en charge par la création de pièce : Sage les refuserait.
      const articles = await query(`
        SELECT TOP ${Math.max(1, Math.trunc(articleLimit))}
          UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) AS ref, LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name,
          NULLIF(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64)))), '') AS barcode,
          LTRIM(RTRIM(CAST(fam.FA_Intitule AS NVARCHAR(255)))) AS family,
          TRY_CONVERT(float, p.AR_PrixVen) AS price, TRY_CONVERT(int, p.AR_PrixTTC) AS priceIsTtc, TRY_CONVERT(float, s.AS_QteSto) AS stock
        FROM F_ARTICLE p
        JOIN F_ARTSTOCK s ON s.AR_Ref = p.AR_Ref AND s.DE_No = @depotNo
        LEFT JOIN F_FAMILLE fam ON fam.FA_CodeFamille = p.FA_CodeFamille
        WHERE ISNULL(p.AR_Sommeil, 0) = 0 AND ISNULL(p.AR_Gamme1, 0) = 0 AND s.AS_QteSto > 0
        ORDER BY p.AR_Design`, params);
      const sellers = await query("SELECT LTRIM(RTRIM(ISNULL(CO_Nom, '') + ' ' + ISNULL(CO_Prenom, ''))) AS code FROM F_COLLABORATEUR WHERE ISNULL(CO_Sommeil, 0) = 0 ORDER BY CO_Nom, CO_Prenom");
      const clientParams = {};
      const list = clientCodes.map((code, i) => { clientParams['c' + i] = code; return '@c' + i; }).join(',');
      const clients = list ? await query(`SELECT LTRIM(RTRIM(CT_Num)) AS code, LTRIM(RTRIM(CT_Intitule)) AS name FROM F_COMPTET WHERE CT_Type = 0 AND ISNULL(CT_Sommeil, 0) = 0 AND CT_Num IN (${list}) ORDER BY CT_Num`, clientParams) : [];
      res.json({
        generatedAt: new Date().toISOString(), database: db, depot: { code: depot, name: dep.name }, till,
        articles: (articles || []).map((a) => {
          const price = Number(a.price) || 0;
          const unitTtc = Math.round(Number(a.priceIsTtc) === 1 ? price : price * (1 + taxRate / 100));
          return { ref: a.ref, name: a.name, barcode: a.barcode || '', family: a.family || 'Autres', unitTtc, rate: taxRate, stock: Number(a.stock) || 0 };
        }),
        sellers: (sellers || []).map((s) => s.code).filter(Boolean),
        clients: clients || [],
      });
    } catch (e) { res.status(500).json({ error: 'Lecture Sage impossible : ' + e.message }); }
  });

  router.get('/clients', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim().slice(0, 60);
      if (q.length < 2) return res.json({ rows: [] });
      const rows = await query("SELECT TOP 30 LTRIM(RTRIM(CT_Num)) AS code, LTRIM(RTRIM(CT_Intitule)) AS name FROM F_COMPTET WHERE CT_Type = 0 AND ISNULL(CT_Sommeil, 0) = 0 AND (CT_Num LIKE @q OR CT_Intitule COLLATE French_CI_AI LIKE @q) ORDER BY CT_Intitule", { q: '%' + q.replace(/[%_[\]]/g, '') + '%' });
      res.json({ rows: rows || [] });
    } catch (e) { res.status(500).json({ error: 'Recherche impossible : ' + e.message }); }
  });

  router.post('/documents', async (req, res) => {
    let request;
    try { request = buildConnectorRequest(req.body, { database: db, depot }); }
    catch (e) { return res.status(422).json({ refused: true, reason: 'invalid', error: e.message }); }
    const { requestId } = request.body;
    if (sending.has(requestId)) return res.status(503).json({ notSent: true, error: 'Envoi déjà en cours pour cette demande.' });
    const state = await connectorState();
    if (!state.ok) return res.status(503).json({ notSent: true, error: state.error });
    sending.add(requestId);
    const trace = { id: requestId, ticket: request.body.note, kind: request.kind, username: req.checkoutUser.username };
    try {
      const result = normalizeResult(await connector.send(request.kind, request.body), requestId);
      if (!result.piece) {
        audit({ ...trace, status: 'uncertain', error: 'Réponse sans numéro de pièce' });
        return res.status(409).json({ uncertain: true, error: 'Réponse Sage incomplète : aucun succès confirmé.' });
      }
      audit({ ...trace, status: result.needsReview ? 'review' : 'sent', piece: result.piece });
      log({ user: req.checkoutUser.username, action: 'Caisse · pièce créée dans Sage', detail: result.piece + ' · ' + requestId });
      res.json(result);
    } catch (e) {
      const uncertain = e.uncertain !== false;
      audit({ ...trace, status: uncertain ? 'uncertain' : 'refused', error: e.message });
      if (uncertain) return res.status(409).json({ uncertain: true, error: e.message });
      res.status(422).json({ refused: true, reason: e.reason || 'refus', error: e.message });
    } finally { sending.delete(requestId); }
  });

  return router;
}
