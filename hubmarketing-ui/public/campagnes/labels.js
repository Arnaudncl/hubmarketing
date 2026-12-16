// Étiquettes promo et PLV du magasin (onglet « Étiquettes & PLV », équipe de vente).
//  - Étiquette verticale 7 × 20 cm : logo, PROMO, remise, désignation, ancien/nouveau prix, code-barres, QR code.
//  - Étiquette gondole 8 × 4 cm : désignation, référence, remise, ancien/nouveau prix.
// Deux modes : planche A4 à découper (traits de coupe = bordures) ou imprimante d'étiquettes
// (une étiquette par page, au format exact).
import { formatPriceF } from './prompts.js';

export const LABEL_FORMATS = {
  big: {
    id: 'big', label: 'Étiquette 7 × 20 cm', short: '7×20', widthMm: 70, heightMm: 200,
    // A4 paysage : 3 étiquettes côte à côte.
    sheet: { page: 'A4 landscape', margin: '4mm 5mm', cols: 3, rows: 1, colGapMm: 10, rowGapMm: 0 },
  },
  gondole: {
    id: 'gondole', label: 'Étiquette gondole 8 × 4 cm', short: 'gondole 8×4', widthMm: 80, heightMm: 40,
    // A4 portrait : 2 × 7 étiquettes jointives (une seule coupe entre deux étiquettes).
    sheet: { page: 'A4 portrait', margin: '7mm 25mm', cols: 2, rows: 7, colGapMm: 0, rowGapMm: 0 },
  },
};
export const PRINT_MODES = {
  sheet: 'Planche A4 à découper',
  roll: 'Imprimante d’étiquettes (1 par page)',
};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const frDate = (s) => { const [y, m, d] = String(s || '').split('-'); return y && m && d ? `${d}/${m}/${y}` : ''; };
const pctLabel = (v) => `-${String(Math.round(Number(v) || 0))} %`;
const dimLabel = (v) => String(v).replace('.', ',');
// Prix longs (« 1 249 900 F ») : police réduite pour rester dans la largeur de l'étiquette.
const priceSize = (n) => { const len = formatPriceF(n).length; return len > 11 ? ' xlong' : len > 9 ? ' long' : ''; };

export const isPromo = (row) => Number(row?.remisePct) > 0
  && Number.isFinite(row?.discountedTtc) && Number.isFinite(row?.priceTtc) && row.discountedTtc < row.priceTtc;

export function dimensions(row) {
  const parts = [['L', row?.lengthCm], ['P', row?.depthCm], ['H', row?.heightCm]].filter(([, v]) => Number(v) > 0);
  return parts.length ? `${parts.map(([k, v]) => `${k} ${dimLabel(v)}`).join(' × ')} cm` : '';
}

// Une ligne par exemplaire, dans l'ordre de la liste.
export function expandCopies(rows, qtyOf) {
  const out = [];
  for (const row of rows) {
    const n = Math.max(0, Math.min(999, Math.round(Number(qtyOf(row)) || 0)));
    for (let i = 0; i < n; i++) out.push(row);
  }
  return out;
}

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function bigLabel(row, { barcode, logoUrl, campaign }) {
  const promo = isPromo(row);
  const price = promo ? row.discountedTtc : row.priceTtc;
  const dims = dimensions(row);
  return `<article class="lbl big${promo ? '' : ' plain'}">
    <div class="logo">${logoUrl ? `<img src="${esc(logoUrl)}" alt="House">` : '<b>HOUSE.</b>'}</div>
    <div class="band">${promo ? 'PROMO' : 'HOUSE'}</div>
    ${promo ? `<div class="pct">${pctLabel(row.remisePct)}</div>` : '<div class="pct-space"></div>'}
    <div class="name">${esc(row.name)}</div>
    ${row.family ? `<div class="fam">${esc(row.family)}</div>` : ''}
    ${dims ? `<div class="dims">${esc(dims)}</div>` : ''}
    ${row.material ? `<div class="dims">${esc(row.material)}</div>` : ''}
    <div class="spacer"></div>
    ${promo ? `<div class="old">${formatPriceF(row.priceTtc)}</div>` : ''}
    <div class="new${priceSize(price)}">${Number.isFinite(price) ? formatPriceF(price) : ''}</div>
    ${promo ? `<div class="save">ÉCONOMISEZ ${formatPriceF(row.priceTtc - row.discountedTtc)}</div>` : ''}
    ${promo && campaign?.startDate ? `<div class="dates">Offre valable du ${frDate(campaign.startDate)} au ${frDate(campaign.endDate)}</div>` : ''}
    <div class="foot">
      <div class="ref">Réf.<b>${esc(row.ref)}</b><div class="barcode">${barcode(row.ref)}</div></div>
      ${row.qr ? `<div class="qr"><img src="${esc(row.qr)}" alt=""></div>` : ''}
    </div>
  </article>`;
}

function gondoleLabel(row, { barcode }) {
  const promo = isPromo(row);
  const price = promo ? row.discountedTtc : row.priceTtc;
  const sub = [row.family, dimensions(row)].filter(Boolean).join(' · ');
  return `<article class="lbl gon${promo ? '' : ' plain'}">
    <div class="l">
      <div class="name">${esc(row.name)}</div>
      ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
      <div class="ref">Réf. <b>${esc(row.ref)}</b></div>
      <div class="barcode">${barcode(row.ref)}</div>
    </div>
    <div class="r">
      ${promo ? `<div class="pct">${pctLabel(row.remisePct)}</div><div class="old">${formatPriceF(row.priceTtc)}</div>` : ''}
      <div class="new${priceSize(price)}">${Number.isFinite(price) ? formatPriceF(price) : ''}</div>
    </div>
  </article>`;
}

const LABEL_CSS = `
  .lbl{box-sizing:border-box;background:#fff;color:#111;font-family:Arial,Helvetica,sans-serif;overflow:hidden;border:.3mm solid #000}
  .lbl.big{width:70mm;height:200mm;display:flex;flex-direction:column}
  .big .logo{padding:6mm 6mm 3mm;text-align:center;height:21mm;box-sizing:border-box}
  .big .logo img{max-height:12mm;max-width:46mm;object-fit:contain}
  .big .logo b{font:700 9mm Georgia,serif}
  .big .band{background:#c1121f;color:#fff;text-align:center;font-weight:900;font-size:13mm;letter-spacing:1.2mm;padding:2mm 0;line-height:1}
  .big.plain .band{background:#111;font-size:9mm}
  .big .pct{text-align:center;font-size:21mm;font-weight:900;color:#c1121f;line-height:1;margin:5mm 0 3mm}
  .big .pct-space{height:6mm}
  .big .name{padding:0 5mm;text-align:center;font-size:5mm;font-weight:700;text-transform:uppercase;line-height:1.15;max-height:23mm;overflow:hidden}
  .big .fam{text-align:center;font-size:3.2mm;color:#666;text-transform:uppercase;margin-top:2mm;letter-spacing:.3mm}
  .big .dims{text-align:center;font-size:3.3mm;margin-top:1.5mm;padding:0 5mm}
  .big .spacer{flex:1}
  .big .old{text-align:center;font-size:7mm;text-decoration:line-through;color:#555}
  .big .new{text-align:center;font-size:12.5mm;font-weight:900;line-height:1.05;white-space:nowrap}
  .big .new.long{font-size:10mm}
  .big .new.xlong{font-size:8.5mm}
  .big .save{margin:2.5mm 6mm 0;background:#111;color:#fff;text-align:center;font-weight:700;font-size:3.6mm;padding:1.6mm}
  .big .dates{text-align:center;font-size:2.9mm;color:#444;margin-top:2mm}
  .big .foot{display:flex;align-items:flex-end;justify-content:space-between;gap:3mm;padding:4mm 5mm 5mm}
  .big .ref{font-size:2.8mm;color:#444;min-width:0}
  .big .ref b{display:block;font-size:3.6mm;color:#111}
  .big .barcode svg{display:block;width:34mm;height:9mm;margin-top:1mm}
  .big .qr img{display:block;width:20mm;height:20mm;image-rendering:pixelated}
  .lbl.gon{width:80mm;height:40mm;display:grid;grid-template-columns:1fr 31mm}
  .gon .l{padding:2.5mm 3mm;display:flex;flex-direction:column;min-width:0}
  .gon .name{font-size:3.4mm;font-weight:700;text-transform:uppercase;line-height:1.15;max-height:15.6mm;overflow:hidden}
  .gon .sub{font-size:2.5mm;color:#555;margin-top:1mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gon .ref{margin-top:auto;font-size:2.6mm}
  .gon .barcode svg{display:block;width:30mm;height:5mm;margin-top:.6mm}
  .gon .r{background:#c1121f;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:1.5mm}
  .gon.plain .r{background:#111}
  .gon .pct{font-size:8mm;font-weight:900;line-height:1}
  .gon .old{font-size:3.3mm;text-decoration:line-through;opacity:.85;margin-top:1.2mm}
  .gon .new{font-size:5.6mm;font-weight:900;line-height:1.05;margin-top:.6mm;white-space:nowrap}
  .gon .new.long{font-size:4.6mm}
  .gon .new.xlong{font-size:3.9mm}
`;

// Document HTML complet de la fenêtre d'impression.
// barcode(ref) -> balisage SVG (vide si le générateur n'est pas disponible).
export function buildPrintDocument({ formatId, mode, rows, campaign, logoUrl = '', barcode = () => '' }) {
  const format = LABEL_FORMATS[formatId] || LABEL_FORMATS.big;
  const sheet = mode !== 'roll';
  const perPage = sheet ? format.sheet.cols * format.sheet.rows : 1;
  const render = format.id === 'gondole' ? gondoleLabel : bigLabel;
  const pages = chunk(rows, perPage);
  const pageCss = sheet
    ? `@page{size:${format.sheet.page};margin:${format.sheet.margin}}
       .page{display:grid;grid-template-columns:repeat(${format.sheet.cols},${format.widthMm}mm);grid-auto-rows:${format.heightMm}mm;column-gap:${format.sheet.colGapMm}mm;row-gap:${format.sheet.rowGapMm}mm;justify-content:center;align-content:start}`
    : `@page{size:${format.widthMm}mm ${format.heightMm}mm;margin:0}
       .page{width:${format.widthMm}mm;height:${format.heightMm}mm}
       .page .lbl{border:0}`;
  const title = `${format.label} · ${campaign?.name || ''}`;
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title>
<style>
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{margin:0;background:#e2e8f0}
  #bar{position:sticky;top:0;z-index:9;background:#111827;color:#fff;display:flex;align-items:center;gap:14px;padding:10px 18px;font:14px Arial,sans-serif}
  #bar .grow{flex:1}
  #bar small{opacity:.7}
  #bar{flex-wrap:wrap;padding-top:max(10px,env(safe-area-inset-top))}
  #bar button{background:#c1121f;color:#fff;border:0;border-radius:8px;padding:9px 20px;font-weight:700;font-size:14px;cursor:pointer}
  #bar #closeBtn{background:transparent;border:1px solid #fff6;padding:9px 16px}
  .page{background:#fff;margin:16px auto;box-shadow:0 2px 10px #0003;break-after:page;page-break-after:always}
  .page:last-child{break-after:auto;page-break-after:auto}
  ${pageCss}
  @media screen{.page{padding:${sheet ? '8mm' : '0'};width:max-content}}
  @media print{body{background:#fff}#bar{display:none}.page{margin:0;box-shadow:none;padding:0}}
  ${LABEL_CSS}
</style></head>
<body>
  <div id="bar"><div class="grow"><b>${esc(format.label)}</b> · ${esc(campaign?.name || '')}<br><small>${rows.length} étiquette(s) · ${pages.length} page(s) · ${esc(PRINT_MODES[sheet ? 'sheet' : 'roll'])}${sheet ? ' · imprimer à 100 % (taille réelle)' : ''}</small></div>
  <button id="printBtn" type="button">Imprimer</button>
  <button id="closeBtn" type="button" aria-label="Fermer l’aperçu">✕ Fermer</button></div>
  ${pages.map((p) => `<section class="page">${p.map((row) => render(row, { barcode, logoUrl, campaign })).join('')}</section>`).join('\n')}
</body></html>`;
}

// Affiche l'aperçu d'impression avec ses boutons « Imprimer » et « Fermer ».
// Sur ordinateur : nouvelle fenêtre. Sur mobile (iPhone surtout, où l'onglet
// ouvert n'a souvent ni barre ni bouton de retour) : calque plein écran dans la
// page, que le bouton « Fermer » retire.
export function openPrintPreview(html) {
  const touch = window.matchMedia?.('(pointer: coarse)').matches || window.navigator.standalone;
  if (!touch) {
    const w = window.open('', '_blank');
    if (w) {
      w.document.open();
      w.document.write(html);
      w.document.close();
      w.document.getElementById('printBtn')?.addEventListener('click', () => w.print());
      w.document.getElementById('closeBtn')?.addEventListener('click', () => w.close());
      return;
    }
  }
  document.getElementById('labelsPrintFrame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'labelsPrintFrame';
  frame.title = 'Aperçu des étiquettes';
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:#e2e8f0';
  document.body.appendChild(frame);
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  const close = () => {
    frame.remove();
    document.body.style.overflow = prevOverflow;
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(html);
  doc.close();
  doc.addEventListener('keydown', onKey);
  doc.getElementById('printBtn')?.addEventListener('click', () => frame.contentWindow.print());
  doc.getElementById('closeBtn')?.addEventListener('click', close);
}
