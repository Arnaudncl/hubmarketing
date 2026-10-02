// API des campagnes marketing (/api/campaigns).
//  - CRUD des campagnes (fichier partagé sur le serveur central, voir store.js)
//  - /data/sales-window : quantités vendues par référence sur N jours, lues dans HOUSE_REPORTING
//    (base de reporting en lecture seule ; jamais de repli sur la base de production HOUSE)
//  - /outlook/* : synchronisation avec le calendrier Outlook (voir outlook-sync.js)
import express from 'express';
import { createCampaignStore, sanitizeCampaignInput } from './store.js';
import { readOutlookConfig, createGraphClient, createOutlookSync } from './outlook-sync.js';
import { buildPromotionPlan, mergePromotionResults } from './promotions.js';

const SALES_CACHE_TTL_MS = 5 * 60 * 1000;

export function createCampaignsRouter({
  dataDir,
  resolveSessionUser = () => '',
  runReportingQuery,
  isReportingEnabled,
  salesLinesTable,
  salesDateColumn,
  salesFilterSql,
  createPromotionsBatch = null,
}) {
  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));
  // Auteur : la session web fait foi ; en local (poste serveur, sans session) on prend le nom saisi dans la page.
  const userFrom = (req) =>
    String(resolveSessionUser(req) || req.get('x-hub-user') || '').trim().slice(0, 80) || 'Inconnu';
  const store = createCampaignStore({ dataDir });

  const outlookCfg = readOutlookConfig();
  const outlook = outlookCfg.enabled
    ? createOutlookSync({ store, cfg: outlookCfg, graph: createGraphClient(outlookCfg) })
    : null;
  outlook?.start();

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
  router.get('/outlook/status', (_req, res) => {
    res.json({
      configured: !!outlook,
      calendarName: outlookCfg.calendarName,
      mailbox: outlook ? outlookCfg.user : '',
      intervalMin: outlookCfg.intervalMin,
      ...(outlook ? outlook.status() : {}),
    });
  });
  router.post('/outlook/sync', async (_req, res) => {
    if (!outlook) return res.status(503).json({ error: 'La synchronisation Outlook n’est pas encore configurée sur le serveur.' });
    const result = await outlook.run();
    res.status(result.ok ? 200 : 502).json(result);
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

  router.post('/', (req, res) => {
    try {
      const { campaign: input, error } = sanitizeCampaignInput(req.body);
      if (error) return res.status(400).json({ error });
      const campaign = store.create(input, userFrom(req));
      outlook?.pushOne(campaign.id);
      res.status(201).json({ campaign });
    } catch (e) { res.status(500).json({ error: `Création impossible : ${e.message}` }); }
  });

  router.put('/:id', (req, res) => {
    try {
      const { campaign: patch, error } = sanitizeCampaignInput(req.body, { partial: true });
      if (error) return res.status(400).json({ error });
      const result = store.update(req.params.id, patch, userFrom(req), String(req.body?.baseUpdatedAt || ''));
      if (result.notFound) return res.status(404).json({ error: 'Campagne introuvable.' });
      if (result.conflict) {
        return res.status(409).json({
          error: `${result.campaign.updatedBy || 'Quelqu’un'} a modifié cette campagne entre-temps. Rechargez-la avant d’enregistrer.`,
          campaign: result.campaign,
        });
      }
      if (result.error) return res.status(400).json({ error: result.error });
      outlook?.pushOne(result.campaign.id);
      res.json({ campaign: result.campaign });
    } catch (e) { res.status(500).json({ error: `Enregistrement impossible : ${e.message}` }); }
  });

  // ── Ajout de produits depuis le catalogue House Insight (sans remise, sans écraser l'existant) ──
  router.post('/:id/items/add', (req, res) => {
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
      if (added > 0) outlook?.pushOne(campaign.id);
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
  router.post('/:id/promotions/apply', async (req, res) => {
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
        return res.status(502).json({ error: json?.message || `Création des promotions impossible (HTTP ${status}).` });
      }
      const promotions = mergePromotionResults(campaign.promotions, toCreate, results);
      const allCreated = promotions.every((p) => p.created);
      const patch = { promotions };
      if (allCreated && campaign.status === 'draft') patch.status = 'validated';
      const saved = store.update(campaign.id, patch, userFrom(req));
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

  router.delete('/:id', (req, res) => {
    try {
      const campaign = store.get(req.params.id);
      if (!campaign) return res.status(404).json({ error: 'Campagne introuvable.' });
      store.remove(campaign.id);
      outlook?.deleteOne(campaign);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: `Suppression impossible : ${e.message}` }); }
  });

  return router;
}
