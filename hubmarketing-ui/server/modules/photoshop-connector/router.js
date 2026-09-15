import express from 'express';
import { createPhotoshopConnectorService, PHOTOSHOP_TEMPLATE_EXAMPLE } from './service.js';

function parseIdList(value) {
  if (Array.isArray(value)) {
    return value
      .map((v) => String(v ?? '').trim())
      .filter(Boolean);
  }
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
}

export function createPhotoshopConnectorRouter({ baseDir }) {
  const router = express.Router();
  const service = createPhotoshopConnectorService({ baseDir });

  router.get('/health', (_req, res) => {
    const templates = service.listTemplates();
    res.json({
      ok: true,
      service: 'photoshop-connector',
      templatesCount: templates.length,
      rootDir: service.rootDir,
      templatesDir: service.templatesDir,
      runsDir: service.runsDir,
    });
  });

  router.get('/template-format', (_req, res) => {
    res.json({
      ok: true,
      example: PHOTOSHOP_TEMPLATE_EXAMPLE,
      notes: [
        'layers[].layer doit correspondre au nom de variable Photoshop (Define Variables).',
        'type=image attend un chemin local, une URL HTTP(S), ou une data URL.',
        'type=visibility exporte trueValue/falseValue (par défaut true/false).',
      ],
    });
  });

  router.get('/templates', (_req, res) => {
    try {
      const rows = service.listTemplates();
      res.json({ ok: true, count: rows.length, rows });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Erreur lecture templates' });
    }
  });

  router.get('/templates/:id', (req, res) => {
    try {
      const template = service.getTemplateById(req.params.id);
      if (!template) {
        return res.status(404).json({ ok: false, message: 'Template introuvable' });
      }
      return res.json({ ok: true, template });
    } catch (error) {
      return res.status(500).json({ ok: false, message: error?.message || 'Erreur lecture template' });
    }
  });

  router.post('/templates', (req, res) => {
    try {
      const payload = req.body?.template && typeof req.body.template === 'object'
        ? req.body.template
        : req.body;
      const saved = service.saveTemplate(payload);
      res.json({ ok: true, ...saved });
    } catch (error) {
      res.status(400).json({ ok: false, message: error?.message || 'Template invalide' });
    }
  });

  router.delete('/templates/:id', (req, res) => {
    try {
      const out = service.deleteTemplate(req.params.id);
      if (!out.deleted) return res.status(404).json({ ok: false, message: 'Template introuvable' });
      return res.json({ ok: true, ...out });
    } catch (error) {
      return res.status(500).json({ ok: false, message: error?.message || 'Suppression impossible' });
    }
  });

  router.post('/generate', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const templateId = String(body?.templateId || '').trim();
      let template = body?.template && typeof body.template === 'object' ? body.template : null;
      if (!template && templateId) template = service.getTemplateById(templateId);
      if (!template) {
        return res.status(400).json({ ok: false, message: 'Template manquant (templateId ou template requis).' });
      }

      const products = Array.isArray(body?.products) ? body.products : [];
      if (!products.length) {
        return res.status(400).json({ ok: false, message: 'products[] est requis (données produits déjà sélectionnées).' });
      }

      const selectedProductIds = parseIdList(body?.selectedProductIds || body?.selectedIds || []);
      const runLabel = String(body?.runLabel || '').trim();
      const result = await service.generate({
        templateInput: template,
        products,
        selectedProductIds,
        runLabel,
      });
      return res.json({ ok: true, ...result });
    } catch (error) {
      return res.status(500).json({ ok: false, message: error?.message || 'Erreur génération Photoshop connector' });
    }
  });

  return router;
}

