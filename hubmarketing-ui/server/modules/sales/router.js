import express from 'express';
import { sanitizeSale } from './logic.js';
import { createSalesStore } from './store.js';

// Collaborateurs Sage masqués dans la liste « Vendeur de la transaction » de l'application
// (ils restent actifs dans Sage). Comparaison sans accents, casse ni ordre nom/prénom.
const sellerKey = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');
const HIDDEN_SELLERS = new Set(['Denise Lau', 'Lisa Jiako', 'Ingrid Saiman', 'Shop nc', 'Site Web', 'Tugi Taofifenua'].map(sellerKey));

export function createSalesRouter({ dataDir, runQuery, readDatabase, scopedDatabase, sageSalesApi, log = () => {} }) {
  const router = express.Router();
  const store = createSalesStore(dataDir);
  const sending = new Set();
  const visible = (req, d) => d && (d.username === req.invUser.username || req.invUser.permissions.has('admin'));
  const fail = (res, e) => res.status(400).json({ error: e.message });
  const checkScope = (res) => {
    if (!scopedDatabase()) return true;
    res.status(409).json({ error: 'Base Sage ouverte en consultation : revenez sur la base habituelle pour créer ou envoyer un document.' }); return false;
  };
  const getStatus = async () => {
    if (!sageSalesApi) return { ok: false, error: 'Connecteur de vente Sage non configuré.' };
    try {
      const s = await sageSalesApi.status();
      if (!s.ok || s.salesVersion !== 1) return { ok: false, error: s.error || 'Le connecteur Sage doit être mis à jour pour créer les ventes.' };
      if (String(s.database).toUpperCase() !== String(readDatabase()).toUpperCase()) return { ok: false, error: 'Le connecteur et Magasin utilisent des bases Sage différentes.' };
      return s;
    } catch (e) { return { ok: false, error: 'Connecteur de vente indisponible : ' + e.message }; }
  };
  router.get('/status', async (_req, res) => res.json(await getStatus()));
  router.get('/sellers', async (_req, res) => {
    try {
      const rows = await runQuery("SELECT CO_No AS id, LTRIM(RTRIM(ISNULL(CO_Nom, '') + ' ' + ISNULL(CO_Prenom, ''))) AS code FROM F_COLLABORATEUR WHERE ISNULL(CO_Sommeil, 0) = 0 ORDER BY CO_Nom, CO_Prenom");
      res.json({ rows: (rows || []).filter((r) => r.code && !HIDDEN_SELLERS.has(sellerKey(r.code))) });
    } catch (e) { fail(res, e); }
  });
  router.get('/clients', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim().slice(0, 60);
      if (q.length < 2) return res.json({ rows: [] });
      const rows = await runQuery("SELECT TOP 30 LTRIM(RTRIM(CT_Num)) AS code, LTRIM(RTRIM(CT_Intitule)) AS name, LTRIM(RTRIM(ISNULL(CT_Ville, ''))) AS city FROM F_COMPTET WHERE CT_Type = 0 AND ISNULL(CT_Sommeil, 0) = 0 AND (CT_Num LIKE @q OR CT_Intitule COLLATE French_CI_AI LIKE @q) ORDER BY CT_Intitule",
        { q: '%' + q.replace(/[%_[\]]/g, '') + '%' });
      res.json({ rows: rows || [] });
    } catch (e) { fail(res, e); }
  });
  router.get('/documents', (req, res) => {
    res.json({ rows: store.list().filter((d) => visible(req, d)).slice(0, 100).map((d) => ({
      id: d.id, type: d.type, clientCode: d.clientCode, sellerCode: d.sellerCode, status: d.status,
      createdAt: d.createdAt, result: d.result, error: d.error, lines: d.lines.length,
    })) });
  });
  router.get('/documents/:id', (req, res) => {
    const d = store.get(req.params.id);
    if (!visible(req, d)) return res.status(404).json({ error: 'Document introuvable.' });
    res.json(d);
  });
  router.post('/documents', (req, res) => {
    if (!checkScope(res)) return;
    try {
      const sale = sanitizeSale(req.body);
      const doc = store.create({ ...sale, database: readDatabase() }, req.invUser.username);
      log({ user: req.invUser.username, action: 'Magasin · brouillon ' + doc.type, detail: doc.id });
      res.status(201).json(doc);
    } catch (e) { fail(res, e); }
  });
  router.post('/documents/:id/send', async (req, res) => {
    if (!req.invUser.permissions.has('sales.send')) return res.status(403).json({ error: 'Votre compte ne peut pas transmettre de document à Sage.' });
    if (!checkScope(res)) return;
    const id = req.params.id;
    const doc = store.get(id);
    if (!visible(req, doc)) return res.status(404).json({ error: 'Document introuvable.' });
    if (doc.status === 'sent') return res.json(doc);
    if (sending.has(id)) return res.status(409).json({ error: 'Envoi déjà en cours.' });
    // Après redémarrage, une demande restée sending conserve le même identifiant d'idempotence.
    sending.add(id);
    try {
      if (doc.database !== readDatabase()) return res.status(409).json({ error: 'Le brouillon appartient à une autre base Sage.' });
      const status = await getStatus();
      if (!status.ok) return res.status(503).json(status);
      store.patch(id, { status: 'sending', error: '' });
      const { type, clientCode, sellerCode, note, lines, database } = doc;
      let result;
      try { result = await sageSalesApi.send({ requestId: id, database, type, clientCode, sellerCode, note, lines }); }
      catch (e) {
        const uncertain = e.uncertain !== false;
        store.patch(id, { status: uncertain ? 'uncertain' : 'failed', error: e.message });
        return res.status(uncertain ? 409 : 400).json({ error: e.message, uncertain });
      }
      if (!result?.piece || result.requestId?.toLowerCase() !== id.toLowerCase() || result.database?.toUpperCase() !== doc.database.toUpperCase()) {
        store.patch(id, { status: 'uncertain', error: 'Réponse Sage incomplète : vérifier la demande avant de recommencer.' });
        return res.status(409).json({ error: 'Réponse Sage incomplète : aucun succès confirmé.', uncertain: true });
      }
      const saved = store.patch(id, { status: 'sent', result, error: '' });
      log({ user: req.invUser.username, action: 'Magasin · document créé dans Sage', detail: result.piece + ' · ' + id });
      res.json(saved);
    } catch (e) { res.status(500).json({ error: e.message }); }
    finally { sending.delete(id); }
  });
  return router;
}
