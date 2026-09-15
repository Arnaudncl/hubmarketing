/**
 * Supplier Images — Router Express
 * Scanne un dossier local (ex: photos fournisseurs OneDrive) organisé en
 * sous-dossiers "{reference}-slug/", fait correspondre chaque sous-dossier
 * à une référence produit, et permet d'associer les images trouvées à un
 * produit PrestaShop (upload direct) ou de les préparer en local si le
 * produit n'existe pas encore sur le site.
 */
import express from 'express';
import fs from 'fs';
import path from 'path';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const IMAGE_MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
const REF_FOLDER_PATTERN = /^([a-z]{1,4}\d{2,7})(?:[-_].*)?$/i;
const SKIP_DIR_PATTERN = /^[.$]|^~\$/;
const MAX_SCAN_DEPTH = 8;

function extractRefFromFolderName(folderName) {
  const match = REF_FOLDER_PATTERN.exec(String(folderName || '').trim());
  if (!match) return null;
  const slug = String(folderName || '').trim().slice(match[1].length).replace(/^[-_]+/, '');
  return { ref: match[1].toUpperCase(), slug };
}

async function scanSupplierImagesTree(root) {
  const rowsByRef = new Map();

  async function walk(dir, depth) {
    if (depth > MAX_SCAN_DEPTH) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const parsed = extractRefFromFolderName(path.basename(dir));
    if (parsed) {
      const { ref, slug } = parsed;
      const images = entries
        .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
        .map((entry) => ({ name: entry.name }));
      if (images.length) {
        const existing = rowsByRef.get(ref);
        if (existing) existing.images.push(...images);
        else rowsByRef.set(ref, { ref, slug, folder: dir, images });
      }
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIR_PATTERN.test(entry.name)) continue;
      await walk(path.join(dir, entry.name), depth + 1);
    }
  }

  await walk(root, 0);
  return [...rowsByRef.values()];
}

export function createSupplierImagesRouter({ offlineCacheDir, defaultRoot = '', port = 4000 }) {
  const router = express.Router();
  const baseDir = path.join(offlineCacheDir, 'supplier-images');
  const configPath = path.join(baseDir, 'config.json');
  const indexPath = path.join(baseDir, 'index.json');
  const pendingPath = path.join(baseDir, 'pending.json');
  const pendingFilesDir = path.join(baseDir, 'pending-files');

  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(pendingFilesDir, { recursive: true });

  const readJson = (p, fallback) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
  };
  const writeJson = (p, data) => fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');

  const getConfig = () => {
    const cfg = readJson(configPath, null);
    if (cfg && cfg.root) return cfg;
    return { root: defaultRoot || '' };
  };
  const getPending = () => readJson(pendingPath, {});

  let cachedIndex = readJson(indexPath, null);

  router.get('/config', (_req, res) => {
    res.json({ ok: true, ...getConfig() });
  });

  router.post('/config', (req, res) => {
    const root = String(req.body?.root || '').trim();
    if (!root) return res.status(400).json({ ok: false, message: 'Dossier racine requis.' });
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      return res.status(400).json({ ok: false, message: 'Dossier introuvable ou inaccessible.' });
    }
    writeJson(configPath, { root });
    cachedIndex = null;
    res.json({ ok: true, root });
  });

  router.get('/index', async (req, res) => {
    try {
      const cfg = getConfig();
      if (!cfg.root) {
        return res.status(400).json({ ok: false, message: 'Aucun dossier images fournisseurs configuré.' });
      }
      const forceRefresh = req.query.refresh === '1';
      if (forceRefresh || !cachedIndex) {
        if (!fs.existsSync(cfg.root)) {
          return res.status(400).json({ ok: false, message: `Dossier introuvable: ${cfg.root}` });
        }
        const rows = await scanSupplierImagesTree(cfg.root);
        cachedIndex = { scannedAt: new Date().toISOString(), root: cfg.root, rows };
        writeJson(indexPath, cachedIndex);
      }
      res.json({
        ok: true,
        scannedAt: cachedIndex.scannedAt,
        root: cachedIndex.root,
        count: cachedIndex.rows.length,
        rows: cachedIndex.rows.map((r) => ({ ref: r.ref, slug: r.slug || '', images: r.images })),
      });
    } catch (error) {
      res.status(500).json({ ok: false, message: error.message });
    }
  });

  router.get('/pending', (_req, res) => {
    res.json({ ok: true, pending: getPending() });
  });

  router.get('/file/:ref/:filename', (req, res) => {
    try {
      const ref = String(req.params.ref || '').trim().toUpperCase();
      const filename = String(req.params.filename || '');
      if (!cachedIndex) return res.status(404).json({ ok: false, message: 'Index non chargé.' });
      const entry = cachedIndex.rows.find((r) => r.ref === ref);
      const match = entry?.images.find((img) => img.name === filename);
      if (!match) return res.status(404).json({ ok: false, message: 'Image introuvable.' });
      const filePath = path.join(entry.folder, match.name);
      if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, message: 'Fichier absent du disque.' });
      res.sendFile(filePath);
    } catch (error) {
      res.status(500).json({ ok: false, message: error.message });
    }
  });

  router.post('/assign', async (req, res) => {
    try {
      const ref = String(req.body?.ref || '').trim().toUpperCase();
      const filenames = Array.isArray(req.body?.files) ? req.body.files : [];
      const productId = Math.max(0, Number(req.body?.productId || 0));
      if (!ref || !filenames.length) {
        return res.status(400).json({ ok: false, message: 'ref et files sont requis.' });
      }
      if (!cachedIndex) {
        return res.status(400).json({ ok: false, message: "Index non chargé, lancez d'abord un scan." });
      }
      const entry = cachedIndex.rows.find((r) => r.ref === ref);
      if (!entry) return res.status(404).json({ ok: false, message: 'Référence introuvable dans le dossier images.' });

      const selected = entry.images.filter((img) => filenames.includes(img.name));
      if (!selected.length) return res.status(404).json({ ok: false, message: 'Aucune image sélectionnée trouvée.' });

      if (productId > 0) {
        const form = new FormData();
        for (const img of selected) {
          const filePath = path.join(entry.folder, img.name);
          const buf = await fs.promises.readFile(filePath);
          const mimeType = IMAGE_MIME_BY_EXT[path.extname(img.name).toLowerCase()] || 'image/jpeg';
          form.append('images', new Blob([buf], { type: mimeType }), img.name);
        }
        const upstream = await fetch(`http://127.0.0.1:${port}/api/prestashop/image/${productId}`, {
          method: 'POST',
          body: form,
        });
        const data = await upstream.json().catch(() => ({}));
        return res.status(upstream.ok ? 200 : 502).json({ ...data, ref, productId, mode: 'uploaded' });
      }

      const destDir = path.join(pendingFilesDir, ref);
      fs.mkdirSync(destDir, { recursive: true });
      const pending = getPending();
      const list = pending[ref] || [];
      for (const img of selected) {
        await fs.promises.copyFile(path.join(entry.folder, img.name), path.join(destDir, img.name));
        if (!list.some((x) => x.name === img.name)) {
          list.push({ name: img.name, preparedAt: new Date().toISOString() });
        }
      }
      pending[ref] = list;
      writeJson(pendingPath, pending);
      res.json({ ok: true, ref, mode: 'prepared', count: selected.length });
    } catch (error) {
      res.status(500).json({ ok: false, message: error.message });
    }
  });

  return router;
}
