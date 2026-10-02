// Dossier de campagne (une fois les remises validées, téléchargé par l'administrateur) : un ZIP contenant
//   <Campagne>/Images/<désignation>.<ext>   photos produits (PrestaShop), nommées par la désignation
//   <Campagne>/Produits - <Campagne>.xlsx    désignation, prix public TTC, remise, prix remisé
// Prix : instantané du dernier enregistrement du tableau des remises ; à défaut (produits tout juste
// sélectionnés), prix public TTC actuel de Sage fourni par fetchPrice.
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { Buffer } from 'node:buffer';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const IMAGE_CONCURRENCY = 4;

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

export function exportRows(campaign, currentPrices = {}) {
  return (campaign?.items || []).map((i) => {
    const s = i.snapshot || {};
    const fallback = Number(currentPrices[i.ref]);
    const price = Number.isFinite(s.priceTtc) ? s.priceTtc : (fallback > 0 ? fallback : null);
    const remise = Number(i.remisePct) || 0;
    const discounted = Number.isFinite(s.discountedTtc) ? s.discountedTtc : (price !== null ? Math.round(price * (1 - remise / 100)) : null);
    return { ref: i.ref, name: i.name || i.ref, priceTtc: price, remisePct: remise, discountedTtc: discounted };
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
export async function buildCampaignZip(campaign, { fetchImage, fetchPrice = async () => null }) {
  const missing = (campaign?.items || []).filter((i) => !Number.isFinite(i.snapshot?.priceTtc)).map((i) => i.ref);
  const prices = {};
  await mapLimit(missing, IMAGE_CONCURRENCY, async (ref) => { try { prices[ref] = await fetchPrice(ref); } catch { prices[ref] = null; } });
  const rows = exportRows(campaign, prices);
  const folder = safeFileName(`Campagne ${campaign.name}`);
  const zip = new JSZip();
  const root = zip.folder(folder);
  const images = root.folder('Images');
  const used = new Set();
  const imageNames = await mapLimit(rows, IMAGE_CONCURRENCY, async (row) => {
    let img = null;
    try { img = await fetchImage(row.ref); } catch { img = null; }
    const ext = img && EXT[String(img.contentType || '').split(';')[0].trim()];
    if (!img?.buffer?.length || !ext) return '';
    const file = `${safeFileName(row.name, used)}.${ext}`;
    images.file(file, img.buffer);
    return file;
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
    image: imageNames[i] ? `Images/${imageNames[i]}` : 'pas de photo sur le site',
  }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  ws.autoFilter = { from: 'A1', to: 'F1' };
  const xlsx = Buffer.from(await wb.xlsx.writeBuffer());
  root.file(`${safeFileName(`Produits - ${campaign.name}`)}.xlsx`, xlsx);

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return { buffer, fileName: `${folder}.zip`, products: rows.length, images: imageNames.filter(Boolean).length };
}
