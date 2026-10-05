// Dossier de campagne (une fois les remises validées, téléchargé par l'administrateur) : un ZIP contenant
//   <Campagne>/Images/<désignation>.<ext>   photos produits (PrestaShop), nommées par la désignation
//   <Campagne>/Produits - <Campagne>.xlsx    désignation, prix public TTC, remise, prix remisé (+ feuille « Canva »)
//   <Campagne>/Canva - <Campagne>.csv        données pour la « Création groupée » de Canva (un visuel par ligne)
// Prix : instantané du dernier enregistrement du tableau des remises ; à défaut (produits tout juste
// sélectionnés), prix public TTC actuel de Sage fourni par fetchPrice.
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { Buffer } from 'node:buffer';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const IMAGE_CONCURRENCY = 4;

// 143920 -> « 143 920 F » (même présentation que sur les visuels).
export const formatPriceF = (n) => (Number.isFinite(n) ? `${Math.round(n).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} F` : '');
const sentenceCase = (v) => { const t = String(v || '').trim().toLowerCase(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; };
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

// Ligne de données Canva (colonnes en majuscules, sans accent : faciles à relier aux champs du modèle).
export function canvaRow(row, image) {
  const promo = row.remisePct > 0 && Number.isFinite(row.discountedTtc) && row.discountedTtc < row.priceTtc;
  return {
    NOM: row.name,
    SOUS_TITRE: sentenceCase(row.family),
    PRIX: formatPriceF(promo ? row.discountedTtc : row.priceTtc),
    ANCIEN_PRIX: promo ? formatPriceF(row.priceTtc) : '',
    REMISE: promo ? `-${String(row.remisePct).replace('.', ',')} %` : '',
    REFERENCE: row.ref,
    IMAGE: image?.file || '', // nom de fichier attendu : y déposer l'image d'ambiance générée
  };
}
export function canvaCsv(rows) {
  const header = ['NOM', 'SOUS_TITRE', 'PRIX', 'ANCIEN_PRIX', 'REMISE', 'REFERENCE', 'IMAGE'];
  return [header.join(','), ...rows.map((r) => header.map((h) => csvCell(r[h])).join(','))].join('\r\n');
}

// Nom de fichier Windows valide et lisible, sans doublon.
export function safeFileName(name, used = new Set(), max = 100) {
  const base = String(name || 'produit')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, max) || 'produit';
  let candidate = base;
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${base} (${i})`;
  used.add(candidate.toLowerCase());
  return candidate;
}

export function exportRows(campaign, currentPrices = {}, families = {}) {
  return (campaign?.items || []).map((i) => {
    const s = i.snapshot || {};
    const fallback = Number(currentPrices[i.ref]);
    const price = Number.isFinite(s.priceTtc) ? s.priceTtc : (fallback > 0 ? fallback : null);
    const remise = Number(i.remisePct) || 0;
    const discounted = Number.isFinite(s.discountedTtc) ? s.discountedTtc : (price !== null ? Math.round(price * (1 - remise / 100)) : null);
    return { ref: i.ref, name: i.name || i.ref, family: families[i.ref] || '', priceTtc: price, remisePct: remise, discountedTtc: discounted };
  });
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => { while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

// fetchImage(ref) -> { buffer, contentType } | null
// fetchInfo(ref) -> { price, family } | null : prix Sage actuel (si non enregistré) et famille (sous-titre Canva).
// Lignes produits de la campagne avec prix et famille Sage actuels (dossier ZIP et Studio Canva).
export async function campaignRows(campaign, fetchInfo = async () => null) {
  const prices = {};
  const families = {};
  await mapLimit((campaign?.items || []).map((i) => i.ref), IMAGE_CONCURRENCY, async (ref) => {
    let info = null;
    try { info = await fetchInfo(ref); } catch { info = null; }
    prices[ref] = info?.price ?? null;
    families[ref] = info?.family || '';
  });
  return exportRows(campaign, prices, families);
}

export async function buildCampaignZip(campaign, { fetchImage, fetchInfo = async () => null }) {
  const rows = await campaignRows(campaign, fetchInfo);
  const folder = safeFileName(`Campagne ${campaign.name}`);
  const zip = new JSZip();
  const root = zip.folder(folder);
  const images = root.folder('Images');
  const used = new Set();
  const imageNames = await mapLimit(rows, IMAGE_CONCURRENCY, async (row) => {
    let img = null;
    try { img = await fetchImage(row.ref); } catch { img = null; }
    const ext = img && EXT[String(img.contentType || '').split(';')[0].trim()];
    if (!img?.buffer?.length || !ext) return { file: '' };
    const file = `${safeFileName(row.name, used)}.${ext}`;
    images.file(file, img.buffer);
    return { file };
  });

  const wb = new ExcelJS.Workbook();
  wb.creator = 'House Insight';
  const ws = wb.addWorksheet('Produits', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'Référence', key: 'ref', width: 14 },
    { header: 'Désignation', key: 'name', width: 44 },
    { header: 'Prix public TTC', key: 'priceTtc', width: 17, style: { numFmt: '#,##0 "F"' } },
    { header: 'Remise', key: 'remise', width: 10, style: { numFmt: '0%' } },
    { header: 'Prix remisé TTC', key: 'discountedTtc', width: 17, style: { numFmt: '#,##0 "F"' } },
    { header: 'Image', key: 'image', width: 44 },
  ];
  rows.forEach((r, i) => ws.addRow({
    ref: r.ref,
    name: r.name,
    priceTtc: r.priceTtc,
    remise: r.remisePct / 100,
    discountedTtc: r.discountedTtc,
    image: imageNames[i].file ? `Images/${imageNames[i].file}` : 'pas de photo sur le site',
  }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  ws.autoFilter = { from: 'A1', to: 'F1' };
  // Feuille « Canva » = même contenu que le CSV, pour relire/corriger avant l'import.
  const canva = rows.map((r, i) => canvaRow(r, imageNames[i]));
  const wc = wb.addWorksheet('Canva', { views: [{ state: 'frozen', ySplit: 1 }] });
  wc.columns = Object.keys(canvaRow({})).map((k) => ({ header: k, key: k, width: k === 'NOM' || k === 'IMAGE' ? 40 : 18 }));
  canva.forEach((r) => wc.addRow(r));
  wc.getRow(1).font = { bold: true };
  const xlsxFinal = Buffer.from(await wb.xlsx.writeBuffer());
  root.file(`${safeFileName(`Produits - ${campaign.name}`)}.xlsx`, xlsxFinal);
  root.file(`${safeFileName(`Canva - ${campaign.name}`)}.csv`, canvaCsv(canva));

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return { buffer, fileName: `${folder}.zip`, products: rows.length, images: imageNames.filter((x) => x.file).length };
}
