/**
 * Sélection arrivages — Router Express
 * Liste le catalogue actif (avec date de création, dernière réception achat et stock) et la
 * galerie PrestaShop de chaque produit,
 * rédige un texte de présentation avec l'IA de l'app (comme les descriptions PrestaShop) et
 * exporte la sélection en ZIP
 * (photos + Excel + CSV + JSON).
 */
import express from 'express';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';

const LIST_TTL_MS = 5 * 60 * 1000;
const PRESTA_TTL_MS = 10 * 60 * 1000;

const clean = (v) => String(v ?? '').trim();
const toNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const isoDate = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) || d.getFullYear() < 1950 ? '' : d.toISOString().slice(0, 10);
};
const safeName = (v) => clean(v).normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'selection';
const extFromType = (type = '') => (type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : '.jpg');

// Petit cache mémoire borné (galeries et photos PrestaShop).
const makeCache = (max) => {
  const map = new Map();
  return async (key, loader, { force = false } = {}) => {
    const hit = map.get(key);
    if (!force && hit && Date.now() - hit.at < PRESTA_TTL_MS) return hit.value;
    let value = null;
    try { value = await loader(); } catch { value = null; }
    map.set(key, { at: Date.now(), value });
    if (map.size > max) map.delete(map.keys().next().value);
    return value;
  };
};

export function createArrivalsSelectionRouter({
  internalApiBase,
  runReportingQuery,
  runQuery,
  isReportingEnabled,
  tables,
  receiptDocTypes,
}) {
  const router = express.Router();
  let listCache = null; // { key, at, payload }

  // Catalogue actif (articles non mis en sommeil) avec fournisseur principal, famille, stock total,
  // date de création et dernière réception achat (BL / facture) sur 24 mois.
  const catalogueQuery = (docTypesSql) => `
    SELECT
      UPPER(LTRIM(RTRIM(CAST(a.AR_Ref AS NVARCHAR(64))))) AS ref,
      NULLIF(LTRIM(RTRIM(CAST(a.AR_Design AS NVARCHAR(255)))), '') AS designation,
      TRY_CONVERT(float, a.AR_PrixVen) AS price,
      TRY_CONVERT(int, a.AR_PrixTTC) AS priceIsTtc,
      TRY_CONVERT(datetime, a.cbCreation) AS createdAt,
      NULLIF(LTRIM(RTRIM(CAST(a.FA_CodeFamille AS NVARCHAR(64)))), '') AS familyCode,
      NULLIF(LTRIM(RTRIM(CAST(f.FA_Intitule AS NVARCHAR(255)))), '') AS familyLabel,
      NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS supplierName,
      NULLIF(UPPER(LTRIM(RTRIM(CAST(af.AF_RefFourniss AS NVARCHAR(64))))), '') AS supplierRef,
      st.stockQty,
      rc.lastReceiptDate
    FROM ${tables.products} a
    LEFT JOIN ${tables.families} f ON f.FA_CodeFamille = a.FA_CodeFamille
    LEFT JOIN (
      SELECT AR_Ref, CT_Num, AF_RefFourniss,
        ROW_NUMBER() OVER (PARTITION BY AR_Ref ORDER BY AF_Principal DESC, CT_Num ASC) AS rn
      FROM ${tables.artSuppliers}
    ) af ON af.AR_Ref = a.AR_Ref AND af.rn = 1
    LEFT JOIN ${tables.suppliers} ct ON ct.CT_Num = af.CT_Num
    LEFT JOIN (
      SELECT AR_Ref, SUM(TRY_CONVERT(float, AS_QteSto)) AS stockQty
      FROM ${tables.stock}
      GROUP BY AR_Ref
    ) st ON st.AR_Ref = a.AR_Ref
    LEFT JOIN (
      SELECT AR_Ref, MAX(TRY_CONVERT(datetime, DO_Date)) AS lastReceiptDate
      FROM ${tables.lines}
      WHERE TRY_CONVERT(int, DO_Domaine) = 1
        AND TRY_CONVERT(int, DO_Type) IN (${docTypesSql})
        AND TRY_CONVERT(date, DO_Date) >= DATEADD(month, -24, GETDATE())
        AND TRY_CONVERT(float, DL_Qte) > 0
      GROUP BY AR_Ref
    ) rc ON rc.AR_Ref = a.AR_Ref
    WHERE ISNULL(TRY_CONVERT(int, a.AR_Sommeil), 0) = 0
  `;

  // Tout le catalogue actif ; les filtres (nouveautés, stock, fournisseur…) se font dans la vue.
  router.get('/products', async (req, res) => {
    try {
      if (req.query.refresh !== '1' && listCache && Date.now() - listCache.at < LIST_TTL_MS) {
        return res.json(listCache.payload);
      }
      const query = catalogueQuery(receiptDocTypes.join(','));
      let rows = null;
      let source = 'reporting';
      if (isReportingEnabled()) {
        try { rows = await runReportingQuery(query); } catch { rows = null; }
      }
      if (!rows) {
        source = 'sage';
        rows = await runQuery(query);
      }
      const products = (rows || []).map((r) => {
        const createdAt = isoDate(r.createdAt);
        const lastReceiptDate = isoDate(r.lastReceiptDate);
        return {
          ref: clean(r.ref).toUpperCase(),
          designation: clean(r.designation) || clean(r.ref),
          price: Math.round(toNum(r.price)),
          priceIsTtc: toNum(r.priceIsTtc) !== 0,
          family: clean(r.familyLabel) || clean(r.familyCode),
          supplier: clean(r.supplierName),
          supplierRef: clean(r.supplierRef).toUpperCase(),
          stock: Math.round(toNum(r.stockQty)),
          createdAt,
          lastReceiptDate,
          // Date « nouveauté » : la plus récente entre création de la fiche et dernière réception.
          newSince: [createdAt, lastReceiptDate].filter(Boolean).sort().pop() || '',
        };
      }).sort((a, b) => b.newSince.localeCompare(a.newSince) || b.ref.localeCompare(a.ref));
      const payload = { ok: true, source, count: products.length, products };
      listCache = { at: Date.now(), payload };
      res.json(payload);
    } catch (error) {
      res.status(500).json({ ok: false, message: `Lecture du catalogue impossible : ${error.message}` });
    }
  });

  // ── Photos PrestaShop ─────────────────────────────────────────────────────
  const productIdCache = makeCache(1000);
  const galleryCache = makeCache(500);
  const imageCache = makeCache(200);
  const shortTextCache = makeCache(500);

  const prestaProductId = (ref) => productIdCache(ref, async () => {
    const r = await fetch(`${internalApiBase}/api/prestashop/url-by-reference?ref=${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return 0;
    return Number((await r.json().catch(() => ({})))?.productId || 0);
  });
  // force : relecture du site sans aucun cache (photo ajoutée sur la fiche après l'ajout à la sélection).
  const prestaGallery = (productId, force = false) => galleryCache(productId, async () => {
    const r = await fetch(`${internalApiBase}/api/prestashop/product-gallery/${productId}${force ? '?nocache=1' : ''}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) return [];
    return ((await r.json().catch(() => ({})))?.rows || []).map((row) => Number(row.id)).filter((id) => id > 0);
  }, { force });
  const prestaImage = (productId, imageId) => imageCache(`${productId}/${imageId}`, async () => {
    const r = await fetch(`${internalApiBase}/api/prestashop/image/${productId}/${imageId}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) return null;
    return { buffer: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') || 'image/jpeg' };
  });

  // Description courte de la fiche PrestaShop, en texte brut (les fiches auto-créées depuis Sage
  // portent un texte de substitution « Fiche issue de Sage… », traité comme une absence de texte).
  const prestaShortText = (productId, force = false) => shortTextCache(productId, async () => {
    const r = await fetch(`${internalApiBase}/api/prestashop/product-text?productId=${productId}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return '';
    const html = String((await r.json().catch(() => ({})))?.descriptionShort || '');
    const text = html
      .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;/g, '’').replace(/&quot;/g, '"')
      .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
    return /^fiche issue de sage/i.test(text) ? '' : text;
  }, { force });

  // Galerie d'un produit : id PrestaShop, ids d'images (la première est la couverture) et description courte.
  router.get('/gallery/:ref', async (req, res) => {
    const ref = clean(req.params.ref).toUpperCase();
    const productId = await prestaProductId(ref);
    if (!productId) return res.json({ ok: true, ref, productId: 0, images: [], shortText: '' });
    const force = req.query.refresh === '1';
    const [images, shortText] = await Promise.all([prestaGallery(productId, force), prestaShortText(productId, force)]);
    res.json({ ok: true, ref, productId, images: images || [], shortText: shortText || '' });
  });

  // Vignette de la bibliothèque : couverture PrestaShop trouvée par référence.
  router.get('/cover/:ref', async (req, res) => {
    const ref = clean(req.params.ref).toUpperCase();
    const productId = await prestaProductId(ref);
    const first = productId ? ((await prestaGallery(productId)) || [])[0] : 0;
    const img = first ? await prestaImage(productId, first) : null;
    if (!img) return res.status(404).json({ ok: false, message: 'Pas de photo sur le site.' });
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(img.buffer);
  });

  // Texte de présentation rédigé par l'IA déjà configurée pour les descriptions PrestaShop
  // (route /api/assistant/chat : fournisseur et clé réglés dans Services API), à partir de la
  // désignation, de la famille et de la description courte du site quand elle existe.
  router.post('/describe', async (req, res) => {
    const p = req.body || {};
    const ref = clean(p.ref).toUpperCase();
    if (!ref) return res.status(400).json({ ok: false, message: 'Référence requise.' });
    try {
      const productId = Number(p.productId || 0);
      const siteText = productId ? await prestaShortText(productId) : '';
      const prompt = [
        'Tu rédiges des textes de présentation produit en français pour House Store, enseigne de décoration et mobilier à Nouméa,',
        "pour une sélection de produits (nouveaux arrivages, mise en avant). Ton : chaleureux, élégant, concret.",
        '2 à 3 phrases, 35 à 60 mots, sans titre, sans emoji, sans liste.',
        "N'indique jamais de prix ni de promotion, ni le nom du fournisseur. N'invente ni dimensions, ni matières, ni coloris",
        'qui ne figurent pas dans les informations ci-dessous. Réponds uniquement par le texte, sans guillemets.',
        '',
        `Désignation : ${clean(p.designation) || ref}`,
        p.family ? `Famille : ${clean(p.family)}` : '',
        siteText ? `Description actuelle du site : ${siteText}` : '',
      ].filter((line) => line !== '').join('\n');
      const r = await fetch(`${internalApiBase}/api/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: prompt }),
        signal: AbortSignal.timeout(90_000),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.ok) {
        return res.status(r.status >= 400 ? r.status : 502).json({ ok: false, message: json.message || `IA indisponible (${r.status}).` });
      }
      const text = String(json.text || '').trim().replace(/^["«\s]+|["»\s]+$/g, '');
      if (!text) return res.status(502).json({ ok: false, message: 'Réponse IA vide.' });
      res.json({ ok: true, ref, text, provider: json.provider || '' });
    } catch (error) {
      res.status(502).json({ ok: false, message: `Rédaction impossible : ${error.message}` });
    }
  });

  // Export ZIP : photos par produit + selection.xlsx + selection.csv + selection.json.
  router.post('/export', async (req, res) => {
    try {
      const title = clean(req.body?.title) || 'Sélection arrivages';
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      if (!items.length) return res.status(400).json({ ok: false, message: 'La sélection est vide.' });
      const stamp = new Date().toISOString().slice(0, 10);
      const rootName = `${safeName(title)}-${stamp}`;
      const zip = new JSZip();
      const root = zip.folder(rootName);
      const records = [];

      for (const [index, item] of items.entries()) {
        const ref = clean(item.ref).toUpperCase();
        if (!ref) continue;
        const folderName = `${String(index + 1).padStart(2, '0')}-${safeName(`${ref}-${item.designation || ''}`)}`;
        const photos = root.folder('photos').folder(folderName);
        const files = [];
        const productId = Number(item.productId || 0);
        const ids = (Array.isArray(item.images) ? item.images : []).map(Number).filter((id) => id > 0);
        // La photo principale passe en tête et devient "<REF>-01-principale.ext".
        const main = Number(item.mainImage || 0) || ids[0] || 0;
        const ordered = main ? [main, ...ids.filter((id) => id !== main)] : ids;
        for (const [i, imageId] of ordered.entries()) {
          const img = productId ? await prestaImage(productId, imageId) : null;
          if (!img) continue;
          const outName = `${ref}-${String(i + 1).padStart(2, '0')}${i === 0 ? '-principale' : ''}${extFromType(img.contentType)}`;
          photos.file(outName, img.buffer);
          files.push(`photos/${folderName}/${outName}`);
        }
        records.push({
          position: index + 1,
          reference: ref,
          designation: clean(item.designation),
          prixTTC: Math.round(toNum(item.price)),
          famille: clean(item.family),
          fournisseur: clean(item.supplier),
          refFournisseur: clean(item.supplierRef),
          dateArrivage: clean(item.lastReceiptDate),
          texte: clean(item.text),
          photoPrincipale: files[0] || '',
          photos: files,
        });
      }

      root.file('selection.json', JSON.stringify({ title, exportedAt: new Date().toISOString(), currency: 'XPF', products: records }, null, 2));

      const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csvHead = ['Position', 'Référence', 'Désignation', 'Prix TTC (XPF)', 'Famille', 'Fournisseur', 'Réf. fournisseur', 'Date arrivage', 'Texte de présentation', 'Photo principale', 'Photos'];
      const csvRows = records.map((r) => [r.position, r.reference, r.designation, r.prixTTC, r.famille, r.fournisseur, r.refFournisseur, r.dateArrivage, r.texte, r.photoPrincipale, r.photos.join(' | ')]);
      root.file('selection.csv', `﻿${[csvHead, ...csvRows].map((row) => row.map(csvCell).join(';')).join('\r\n')}`);

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sélection');
      ws.columns = [
        { header: '#', key: 'position', width: 5 },
        { header: 'Référence', key: 'reference', width: 14 },
        { header: 'Désignation', key: 'designation', width: 40 },
        { header: 'Prix TTC (XPF)', key: 'prixTTC', width: 15, style: { numFmt: '#,##0' } },
        { header: 'Famille', key: 'famille', width: 20 },
        { header: 'Fournisseur', key: 'fournisseur', width: 22 },
        { header: 'Réf. fournisseur', key: 'refFournisseur', width: 16 },
        { header: 'Date arrivage', key: 'dateArrivage', width: 13 },
        { header: 'Texte de présentation', key: 'texte', width: 70, style: { alignment: { wrapText: true, vertical: 'top' } } },
        { header: 'Photo principale', key: 'photoPrincipale', width: 45 },
        { header: 'Nb photos', key: 'nbPhotos', width: 10 },
      ];
      ws.getRow(1).font = { bold: true };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      records.forEach((r) => ws.addRow({ ...r, nbPhotos: r.photos.length }));
      root.file('selection.xlsx', await wb.xlsx.writeBuffer());

      const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${rootName}.zip"; filename*=UTF-8''${encodeURIComponent(`${rootName}.zip`)}`);
      res.send(buffer);
    } catch (error) {
      res.status(500).json({ ok: false, message: `Export impossible : ${error.message}` });
    }
  });

  return router;
}
