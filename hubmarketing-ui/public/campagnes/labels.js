// Étiquettes promo et PLV du magasin (onglet « Étiquettes & PLV », équipe de vente).
//  - Étiquette verticale 7 × 20 cm : logo, PROMO, remise, désignation, ancien/nouveau prix, code-barres, QR code.
//  - Étiquette gondole 8 × 4 cm : désignation, référence, remise, ancien/nouveau prix.
//  - Étiquette réglette 9 × 3 cm (bord d'étagère) : logo, désignation, prix encadré, code-barres + réf.
// Deux modes : planche A4 à découper (traits de coupe = bordures) ou imprimante d'étiquettes
// (une étiquette par page, au format exact).
import { formatPriceF } from './prompts.js';

export const LABEL_FORMATS = {
  big: {
    id: 'big', label: 'Étiquette 7 × 20 cm', short: '7×20', widthMm: 70, heightMm: 200,
    // A4 portrait : 2 étiquettes côte à côte (le paysage est souvent ignoré par les téléphones).
    sheet: { page: 'A4 portrait', margin: '10mm', cols: 2, rows: 1, colGapMm: 10, rowGapMm: 0 },
  },
  gondole: {
    id: 'gondole', label: 'Étiquette gondole 8 × 4 cm', short: 'gondole 8×4', widthMm: 80, heightMm: 40,
    // A4 portrait : 2 × 7 étiquettes jointives (une seule coupe entre deux étiquettes).
    sheet: { page: 'A4 portrait', margin: '7mm 25mm', cols: 2, rows: 7, colGapMm: 0, rowGapMm: 0 },
  },
  // Réglette d'étagère 9 × 3 cm : A4 portrait, 2 × 9 étiquettes jointives (18 par page).
  shelf: {
    id: 'shelf', label: 'Étiquette réglette 9 × 3 cm', short: 'réglette 9×3', widthMm: 90, heightMm: 30,
    sheet: { page: 'A4 portrait', margin: '13.5mm 15mm', cols: 2, rows: 9, colGapMm: 0, rowGapMm: 0 },
  },
  // Petite étiquette code-barres (rouleau Godex G300, 203 dpi) : nom, code-barres + réf., prix, logo.
  barcode: {
    id: 'barcode', label: 'Étiquette code-barres 42,5 × 18 mm', short: 'code-barres 42,5×18', widthMm: 42.5, heightMm: 18,
    sheet: { page: 'A4 portrait', margin: '10mm 20mm', cols: 4, rows: 14, colGapMm: 0, rowGapMm: 0 },
  },
};
// Rouleau code-barres : page plus haute que l'étiquette (pas du rouleau) et décalages, réglables.
export const BARCODE_ROLL_DEFAULTS = { pageHeightMm: 23, offsetXMm: 0, offsetYMm: 0 };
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

// Article à gamme : row.gammeLabel = coloris, row.code = code-barres du coloris (à défaut, référence de l'article).
export const codeOf = (row) => row?.code || row?.ref;
const hasColoris = (row) => !!row?.gammeLabel && !String(row.name || '').toUpperCase().includes(String(row.gammeLabel).toUpperCase());
export const nameOf = (row) => (hasColoris(row) ? `${row.name || ''} ${row.gammeLabel}` : row?.name || '');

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

// Étiquette 7 × 20 cm, d'après la maquette « House_etiquettes_7x20.html » :
// standard (bandeau noir, famille), promotion (magenta) et déstockage (jaune : promotion Sage sans date de fin).
// Ligne d'une caractéristique : « Garantie 5 ans », ou la valeur seule si elle reprend déjà le nom.
export function featureText({ name, value }) {
  // « Hauteur [cm] » → « Hauteur » (l'unité est déjà dans la valeur).
  const n = String(name || '').replace(/\s*\[[^\]]*\]\s*/g, ' ').trim();
  const v = String(value || '').trim();
  if (!n) return v;
  if (v.toLowerCase().includes(n.toLowerCase())) return v;
  if (/^(oui|yes)$/i.test(v)) return n;
  // « Soutien » + « Ferme » → « Soutien ferme ».
  const lower = /^[A-ZÀ-Ý][a-zà-ÿ]/.test(v) ? v.charAt(0).toLowerCase() + v.slice(1) : v;
  return `${n} ${lower}`;
}
// Dimensions sous la désignation : « 180 × 200 cm », la hauteur seule annoncée (« × H 74 cm »).
export function shortDimensions(row) {
  const parts = [[row?.lengthCm, ''], [row?.depthCm, ''], [row?.heightCm, 'H ']].filter(([v]) => Number(v) > 0);
  return parts.length ? `${parts.map(([v, k]) => `${k}${dimLabel(v)}`).join(' × ')} cm` : '';
}
// Déstockage : marqué par le serveur (promotion Sage commencée, sans date de fin).
export const isClearance = (row) => row?.clearance === true;
// Dégriffé : remise propre à un exemplaire (abîmé, exposition…), en % ou en F, sur le prix de base.
// row.degriffe = { mode: 'pct' | 'amount', value, expo? } ; remplace la promotion Sage et le déstockage.
// expo : l'exemplaire est un modèle d'expo (même remise, autre mention et affiche 7 × 20 dédiée).
export const degriffeOf = (row) => {
  const d = row?.degriffe;
  const value = Number(d?.value);
  if (!d || !['pct', 'amount'].includes(d.mode) || !(value > 0) || (d.mode === 'pct' && value >= 100)) return null;
  return { mode: d.mode, value, ...(d.expo === true ? { expo: true } : {}) };
};
export const isDegriffe = (row) => !!degriffeOf(row) && Number(row?.priceTtc) > 0;
export const isExpo = (row) => isDegriffe(row) && degriffeOf(row).expo === true;
export function applyDegriffe(row) {
  const d = degriffeOf(row);
  const base = Number(row?.priceTtc);
  if (!d || !(base > 0)) return row;
  const final = Math.max(0, Math.round(d.mode === 'pct' ? base * (1 - d.value / 100) : base - d.value));
  return { ...row, discountedTtc: final, remisePct: Math.round((1 - final / base) * 10000) / 100, clearance: false };
}
// Remise exacte (« -14,84 % »), sans décimales inutiles.
const pctExact = (v) => `-${(Math.round((Number(v) || 0) * 100) / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`;
const MAX_FEATURES = 5;
// Désignation sur deux lignes au plus : police réduite pour les noms longs.
const bigNameSize = (text) => { const n = String(text || '').length; return n > 34 ? ' xlong' : n > 22 ? ' long' : ''; };

// Type d'étiquette, par priorité : modèle d'expo (bleu canard), dégriffé (violet), déstockage (jaune), promotion (magenta), standard.
const KIND_TAG = { expo: 'MODÈLE EXPO', deg: 'DÉGRIFFÉ', clearance: 'DÉSTOCKAGE', promo: 'PROMO' };
export const labelKind = (row) => (isExpo(row) ? 'expo' : isDegriffe(row) ? 'deg' : isClearance(row) ? 'clearance' : isPromo(row) ? 'promo' : '');

function bigLabel(row, { barcode, logoUrl, campaign, image, photo: withPhoto = true, price: withPrice = true }) {
  const promo = isPromo(row);
  const deg = isDegriffe(row);
  const clearance = !deg && isClearance(row);
  const expo = isExpo(row);
  const type = expo ? 'expo' : deg ? 'degriffe' : clearance ? 'clearance' : promo ? 'promotion' : 'standard';
  const price = promo ? row.discountedTtc : row.priceTtc;
  const dims = [hasColoris(row) ? row.gammeLabel : '', shortDimensions(row)].filter(Boolean).join(' · ');
  const photo = withPhoto ? image(row) : '';
  const family = String(row.family || '').trim();
  // Caractéristiques de la fiche boutique (House Insight) ; à défaut, la matière Sage.
  const shop = (Array.isArray(row.features) ? row.features : []).filter((f) => f?.name && f?.value);
  const features = (shop.length ? shop.map(featureText) : [row.material].filter(Boolean)).slice(0, MAX_FEATURES);
  const band = deg ? 'DÉGRIFFÉ' : clearance ? 'DÉSTOCKAGE' : promo ? 'PROMOTION' : (family || 'HOUSE');
  return `<article class="lbl big ${type}${withPrice ? '' : ' np'}">
    ${expo ? '<div class="hero"><small>MODÈLE</small><strong>D’EXPO</strong></div>' : ''}
    <div class="logo">${logoUrl ? `<img src="${esc(logoUrl)}" alt="House.">` : '<b>House.</b>'}</div>
    ${expo ? '' : `<div class="category">${esc(band)}</div>`}
    ${withPhoto ? `<div class="photo">${photo ? `<img src="${esc(photo)}" alt="" onerror="this.remove()">` : ''}</div>` : ''}
    <div class="name${bigNameSize(row.name)}">${esc(row.name)}</div>
    ${dims ? `<div class="dims">${esc(dims)}</div>` : ''}
    ${expo ? '<div class="pills"><span>Exemplaire unique</span><span>Vendu en l’état</span></div>' : features.length ? `<div class="features">${features.map((t) => `<div>${esc(t)}</div>`).join('')}</div>` : ''}
    ${withPrice ? `<div class="pricing">
      ${promo ? `<div class="discount-row"><span class="old-price">${formatPriceF(row.priceTtc)}</span><span class="discount">${pctExact(row.remisePct)}</span></div>` : ''}
      <div class="final-price${priceSize(price)}">${Number.isFinite(price) ? formatPriceF(price) : ''}</div>
    </div>` : ''}
    <div class="foot">
      <div class="ref">Réf. ${esc(row.ref)}<div class="barcode">${barcode(codeOf(row))}</div></div>
      ${row.qr ? `<div class="qr"><img src="${esc(row.qr)}" alt=""><span>Voir sur le site</span></div>` : ''}
    </div>
  </article>`;
}

function gondoleLabel(row, { barcode, price: withPrice = true }) {
  const promo = isPromo(row);
  const price = promo ? row.discountedTtc : row.priceTtc;
  const sub = [row.family, dimensions(row)].filter(Boolean).join(' · ');
  const kind = labelKind(row);
  return `<article class="lbl gon${kind ? ` k-${kind}` : ' plain'}${withPrice ? '' : ' np'}">
    <div class="l">
      <div class="name">${esc(nameOf(row))}</div>
      ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
      <div class="ref">Réf. <b>${esc(row.ref)}</b></div>
      <div class="barcode">${barcode(codeOf(row))}</div>
    </div>
    ${withPrice ? `<div class="r">
      ${kind ? `<div class="tag">${KIND_TAG[kind]}</div>` : ''}
      ${promo ? `<div class="pct">${pctLabel(row.remisePct)}</div><div class="old">${formatPriceF(row.priceTtc)}</div>` : ''}
      <div class="new${priceSize(price)}">${Number.isFinite(price) ? formatPriceF(price) : ''}</div>
    </div>` : ''}
  </article>`;
}

// Réglette 9 × 3 : logo et désignation à gauche, prix encadré et code-barres à droite (comme en rayon).
function shelfLabel(row, { barcode, logoUrl, price: withPrice = true }) {
  const promo = isPromo(row);
  const price = promo ? row.discountedTtc : row.priceTtc;
  const kind = labelKind(row);
  return `<article class="lbl sh${kind ? ` k-${kind}` : ''}${withPrice ? '' : ' np'}">
    <div class="l">
      <div class="top">${logoUrl ? `<img class="logo" src="${esc(logoUrl)}" alt="House.">` : '<b class="logo-txt">House.</b>'}${kind ? `<span class="tag">${KIND_TAG[kind]}</span>` : ''}</div>
      <div class="name">${esc(nameOf(row).toUpperCase())}</div>
    </div>
    <div class="r">
      ${promo ? `<div class="was"><s>${formatPriceF(row.priceTtc)}</s><b>${pctLabel(row.remisePct)}</b></div>` : ''}
      ${withPrice ? `<div class="price${priceSize(price)}">${Number.isFinite(price) ? formatPriceF(price) : ''}</div>` : ''}
      <div class="barcode">${barcode(codeOf(row))}</div>
      <div class="ref">${esc(codeOf(row))}</div>
    </div>
  </article>`;
}

// Nom : une ligne tant que la police reste lisible, sinon deux lignes (largeur utile ~39 mm).
function miniTitleSize(text) {
  const len = Math.max(1, String(text || '').length);
  const oneLine = 38 / (len * 0.7);
  if (oneLine >= 3) return Math.min(5, oneLine);
  return Math.max(2.1, Math.min(2.6, (38 * 2) / (len * 0.7)));
}
const miniPrice = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ') : '—');

function barcodeMiniLabel(row, { barcode, logoUrl, price: withPrice = true }) {
  if (!withPrice) {
    const title = nameOf(row).toUpperCase() || 'ARTICLE';
    return `<article class="lbl bc np">
    <div class="name" style="font-size:${miniTitleSize(title).toFixed(2)}mm">${esc(title)}</div>
    <div class="barcode">${barcode(codeOf(row), { mini: true, wide: true })}</div>
    <div class="line"><b>${esc(codeOf(row))}</b><div class="brand">${logoUrl ? `<img src="${esc(logoUrl)}" alt="House.">` : '<b>House.</b>'}</div></div>
  </article>`;
  }
  const price = isPromo(row) ? row.discountedTtc : row.priceTtc;
  const name = nameOf(row).toUpperCase() || 'ARTICLE';
  const p = miniPrice(price);
  const priceMm = Math.min(4.6, 15 / (p.length * 0.56));
  const kind = labelKind(row);
  // Promotion, déstockage, dégriffé : bandeau et prix en noir, comme l'imprime la Godex (une seule couleur).
  if (kind) {
    const tag = KIND_TAG[kind];
    const band = isPromo(row) ? `${tag} -${Math.max(1, Math.round((1 - price / row.priceTtc) * 100))}%` : tag;
    return `<article class="lbl bc special k-${kind}">
    <div class="band" style="font-size:${Math.min(3.7, 40 / (band.length * 0.72)).toFixed(2)}mm">${esc(band)}</div>
    <div class="name" style="font-size:${Math.max(1.1, Math.min(2.8, 38 / (name.length * 0.72))).toFixed(2)}mm">${esc(name)}</div>
    <div class="bot">
      <div class="code"><div class="barcode">${barcode(codeOf(row), { mini: true })}</div><b>${esc(codeOf(row))}</b></div>
      <div class="r"><div class="now" style="font-size:${Math.min(4.4, 13 / (p.length * 0.56)).toFixed(2)}mm"><span>${esc(p)}</span><sup>F</sup></div>
        <div class="brand">${logoUrl ? `<img src="${esc(logoUrl)}" alt="House.">` : '<b>House.</b>'}</div></div>
    </div>
  </article>`;
  }
  return `<article class="lbl bc">
    <div class="name" style="font-size:${miniTitleSize(name).toFixed(2)}mm">${esc(name)}</div>
    <div class="bot">
      <div class="code"><div class="barcode">${barcode(codeOf(row), { mini: true })}</div><b>${esc(codeOf(row))}</b></div>
      <div class="r">
        <div class="price" style="font-size:${priceMm}mm"><span>${esc(p)}</span><sup>F</sup></div>
        <div class="brand">${logoUrl ? `<img src="${esc(logoUrl)}" alt="House.">` : '<b>House.</b>'}</div>
      </div>
    </div>
  </article>`;
}

const LABEL_CSS = `
  .lbl.bc{width:42.5mm;height:18mm;padding:.6mm 1.5mm 0;border:.2mm dashed #bbb;position:relative}
  .bc .name{height:5.6mm;display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.02;letter-spacing:-.01em;overflow:hidden;word-break:break-word}
  .bc .bot{display:grid;grid-template-columns:21mm 1fr;column-gap:1.3mm;margin-top:.4mm;align-items:start}
  .bc .code{display:flex;flex-direction:column;align-items:center;min-width:0}
  .bc .barcode svg{display:block;width:21mm;height:6.8mm;shape-rendering:crispEdges}
  .bc .code b{font-size:2.8mm;line-height:1;margin-top:.4mm;letter-spacing:.1mm}
  .bc .r{display:flex;flex-direction:column;min-width:0}
  .bc .price{border:.35mm solid #000;border-radius:1.6mm;height:6mm;display:flex;align-items:center;justify-content:center;white-space:nowrap;line-height:1;padding:0 .6mm;overflow:hidden}
  .bc .price sup{font-size:1.8mm;margin-left:.3mm;align-self:flex-start;margin-top:.7mm}
  .bc .brand{display:flex;align-items:center;justify-content:center;height:3.7mm;margin-top:.4mm;line-height:1}
  .bc .brand img{display:block;max-width:100%;max-height:3.1mm;width:auto;height:auto;object-fit:contain}
  .bc .brand b{font:900 2.7mm Georgia,'Times New Roman',serif;letter-spacing:-.03em;display:block}
  .lbl.bc.special{padding:0}
  .bc.special .band{background:#000;color:#fff;font-weight:900;font-size:3.7mm;line-height:4.4mm;height:4.4mm;text-align:center;white-space:nowrap}
  .bc.special .name{height:3.1mm;margin:0 1.5mm;white-space:nowrap}
  .bc.special .bot{padding:0 1.5mm;margin-top:.1mm}
  .bc.special .barcode svg{height:6mm}
  .bc.special .now{background:#000;color:#fff;font-weight:900;height:6mm;display:flex;align-items:center;justify-content:center;white-space:nowrap;line-height:1;overflow:hidden}
  .bc.special .now sup{font-size:1.9mm;margin:.6mm 0 0 .4mm;align-self:flex-start}
  /* Sans prix : le code-barres prend la place libérée. */
  .bc.np .barcode svg{height:6.8mm;margin:.4mm auto 0}
  .bc.np .line{display:flex;align-items:center;justify-content:space-between;height:3.7mm;margin-top:.5mm}
  .bc.np .line>b{font-size:2.8mm;line-height:1;letter-spacing:.1mm}
  .bc.np .brand{margin-top:0}
  .lbl{box-sizing:border-box;background:#fff;color:#111;font-family:Arial,Helvetica,sans-serif;overflow:hidden;border:.3mm solid #000}
  .lbl.big{width:70mm;height:200mm;padding:3mm;display:flex;flex-direction:column;color:#191617;font-family:Arial,Helvetica,sans-serif;border:.2mm solid #ddd;--accent:#252525;--ink:#fff}
  .big.promotion{--accent:#C30063}
  .big.clearance{--accent:#FFD500;--ink:#191617}
  .big.degriffe{--accent:#6859A3}
  /* Modèle d'expo : grand bandeau en haut, mentions à la place des caractéristiques. */
  .big.expo{--accent:#007A8A}
  .big.expo .hero{flex:none;background:var(--accent);color:#fff;margin:-3mm -3mm 0;padding:4.5mm 2mm 4mm;text-align:center;line-height:.95;font-weight:900}
  .big.expo .hero small{display:block;font-size:22pt;letter-spacing:.5mm}
  .big.expo .hero strong{display:block;font-size:43pt;font-weight:900;white-space:nowrap}
  .big.expo .logo{height:13mm;border:0;margin:0}
  .big.expo .logo img{width:34mm;max-height:10mm}
  .big.expo .photo{margin-top:0;height:42mm}
  .big.expo .pills{display:flex;flex-direction:column;gap:1.5mm;align-items:center;margin-top:1.5mm}
  .big.expo .pills span{border:.4mm solid var(--accent);color:var(--accent);border-radius:9mm;padding:1mm 4mm;font-size:10.5pt;font-weight:700}
  .big.expo .pricing{border-color:var(--accent)}
  .big.expo .old-price{text-decoration-color:var(--accent)}
  /* Promotion (magenta), déstockage (jaune, texte noir), dégriffé (violet) : mêmes couleurs que l'affiche 7 × 20. */
  .gon.k-promo .r{background:#C30063}
  .gon.k-clearance .r{background:#FFD500;color:#191617}
  .gon.k-deg .r{background:#6859A3}
  .gon.k-expo .r{background:#007A8A}
  .gon .tag{font-size:3mm;font-weight:900;letter-spacing:.2mm;margin-bottom:1mm}
  .sh .top{display:flex;align-items:center;justify-content:space-between;gap:1.5mm;min-width:0}
  .sh .tag{flex:none;font-size:2.5mm;font-weight:900;letter-spacing:.15mm;line-height:1;padding:.7mm 1.4mm;border-radius:1mm;background:#C30063;color:#fff}
  .sh.k-clearance .tag{background:#FFD500;color:#191617}
  .sh.k-deg .tag{background:#6859A3}
  .sh.k-expo .tag{background:#007A8A}
  .sh.k-promo .price{border-color:#C30063;color:#C30063}
  .sh.k-promo .was{color:#C30063}
  .sh.k-clearance .price{background:#FFD500;border-color:#191617;color:#191617}
  .sh.k-clearance .was{color:#191617}
  .sh.k-deg .price{border-color:#6859A3;color:#6859A3}
  .sh.k-deg .was{color:#6859A3}
  .sh.k-expo .price{border-color:#007A8A;color:#007A8A}
  .sh.k-expo .was{color:#007A8A}
  .big .logo{height:19mm;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-bottom:.8mm solid #C30063;margin-bottom:2mm}
  .big .logo img{width:48mm;height:auto;max-height:15mm;object-fit:contain}
  .big .logo b{font:900 10mm Rockwell,Georgia,serif}
  .big .category{background:var(--accent);color:var(--ink);font-size:13pt;font-weight:900;text-align:center;padding:2mm 1mm;border-radius:1mm;text-transform:uppercase;white-space:nowrap;overflow:hidden}
  .big .photo{height:44mm;flex-shrink:0;margin:2mm 0;display:grid;place-items:center;background:#fafafa;overflow:hidden}
  .big .photo img{width:100%;height:100%;object-fit:contain}
  .big .name{font-size:15pt;font-weight:900;text-align:center;line-height:1.1;text-transform:uppercase;max-height:2.2em;overflow:hidden}
  .big .name.long{font-size:13pt}
  .big .name.xlong{font-size:11pt}
  .big .dims{font-size:12pt;text-align:center;margin:1.5mm 0}
  .big .features{font-size:9pt;line-height:1.5;padding:2mm;overflow:hidden}
  .big .pricing{margin-top:auto;border-top:.6mm solid #C30063;padding-top:2mm}
  .big .discount-row{display:flex;align-items:center;justify-content:space-between;gap:2mm;margin-bottom:1.5mm;white-space:nowrap;overflow:hidden;font-size:15pt}
  .big .old-price{font-size:1em;font-weight:bold;text-decoration:line-through;text-decoration-color:#C30063}
  .big .discount{padding:1mm 2mm;border-radius:1mm;background:var(--accent);color:var(--ink);font-size:.87em;font-weight:900}
  .big .final-price{font-size:30pt;font-weight:900;text-align:center;white-space:nowrap;padding:1.5mm 1mm;border-radius:1.5mm;background:var(--accent);color:var(--ink);overflow:hidden}
  .big.standard .final-price{color:#191617;background:#fff}
  .big .final-price.long{font-size:25pt}
  .big .final-price.xlong{font-size:21pt}
  .big .foot{display:flex;align-items:flex-end;justify-content:space-between;gap:2mm;padding-top:2mm;font-size:9pt}
  .big .ref{min-width:0;flex:1}
  .big .barcode svg{display:block;width:100%;max-width:44mm;height:10mm;margin-top:1mm;shape-rendering:crispEdges}
  .big .qr{flex:none;display:flex;flex-direction:column;align-items:center}
  .big .qr img{display:block;width:16mm;height:16mm;image-rendering:pixelated}
  .big .qr span{font-size:5.5pt;margin-top:.4mm;white-space:nowrap}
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
  .lbl.sh{width:90mm;height:30mm;display:grid;grid-template-columns:1fr 31mm;column-gap:2mm;padding:2mm 2.5mm 1.5mm 3mm}
  .sh .l{display:flex;flex-direction:column;min-width:0}
  .sh .logo{display:block;height:4.2mm;width:auto;max-width:22mm;object-fit:contain;object-position:left}
  .sh .logo-txt{font:900 4mm Georgia,'Times New Roman',serif;letter-spacing:-.03em;line-height:1}
  .sh .name{flex:1;min-height:0;margin-top:1.4mm;font-size:3.9mm;font-weight:400;line-height:1.18;text-transform:uppercase;overflow:hidden;word-break:break-word}
  .sh .r{display:flex;flex-direction:column;align-items:stretch;justify-content:center;min-width:0}
  .sh .was{display:flex;justify-content:space-between;align-items:baseline;font-size:2.7mm;line-height:1;margin-bottom:.8mm;color:#c1121f}
  .sh .was s{color:#555}
  .sh .was b{font-weight:900}
  .sh .price{border:.4mm solid #000;border-radius:2mm;height:9.5mm;display:flex;align-items:center;justify-content:center;font-size:5.4mm;font-weight:900;white-space:nowrap;line-height:1;padding:0 1mm;overflow:hidden}
  .sh .price.long{font-size:4.6mm}
  .sh .price.xlong{font-size:3.9mm}
  .sh .barcode svg{display:block;width:27mm;height:5mm;margin:1.2mm auto 0;shape-rendering:crispEdges}
  .big.np .foot{margin-top:auto;border-top:.6mm solid #C30063}
  .big.np .barcode svg{height:16mm}
  .lbl.gon.np{grid-template-columns:1fr}
  .gon.np .name{font-size:4.4mm;max-height:15.3mm}
  .gon.np .sub{font-size:2.9mm}
  .gon.np .ref{font-size:3.2mm}
  .gon.np .barcode svg{width:60mm;height:10mm}
  .sh.np .barcode svg{height:13mm;margin-top:0}
  .sh.np .ref{font-size:3.2mm;margin-top:1mm}
  .sh .ref{text-align:center;font-size:2.3mm;line-height:1;margin-top:.4mm;letter-spacing:.1mm}
`;

const LABEL_RENDER = { big: bigLabel, gondole: gondoleLabel, shelf: shelfLabel, barcode: barcodeMiniLabel };
// Une étiquette seule avec ses styles (miniatures du choix de format) : même rendu qu'à l'impression.
export function singleLabelHtml(formatId, row, { barcode = () => '', logoUrl = '', image = () => '', photo = true } = {}) {
  return `<style>${LABEL_CSS}</style>${LABEL_RENDER[formatId](row, { barcode, logoUrl, image, photo })}`;
}

// Document HTML complet de la fenêtre d'impression.
// barcode(ref) -> balisage SVG (vide si le générateur n'est pas disponible).
// photo : false pour imprimer l'étiquette 7 × 20 sans photo (zone supprimée).
// image(row) -> adresse absolue de la photo produit (étiquette 7 × 20), vide si aucune.
// roll : { pageHeightMm, offsetXMm, offsetYMm } (format code-barres en rouleau uniquement).
// Étiquette 7 × 20 d'un produit en promotion ou en déstockage : les deux versions sont préparées et
// l'aperçu demande laquelle imprimer (promo/déstockage ou standard, au prix payé en caisse).
export const isSpecial = (row) => !isDegriffe(row) && (isPromo(row) || isClearance(row));
export function standardVersion(row) {
  // Version standard : prix de base (hors promotion / déstockage).
  return { ...row, discountedTtc: row.priceTtc, remisePct: 0, clearance: false };
}
// Étiquette sans prix : ni prix, ni remise, ni mention promo / déstockage / dégriffé (modèle standard).
const withoutPrice = (row) => ({ ...standardVersion({ ...row, degriffe: null }), noPrice: true });
// row.noPrice : étiquette préparée sans prix (code-barres agrandi).
// row.standard : promotion / déstockage ouvert d'abord en version standard.
// priceChoice : l'aperçu propose « Avec prix / Sans prix », pour toutes les étiquettes ou une par une.
// Format par article : row.labelFormat (sinon formatId). Une suite de pages par format, chacune à sa taille
// (pages nommées CSS @page f-<format>), dans le même document.
export function buildPrintDocument({ formatId, mode, rows, campaign, logoUrl = '', barcode = () => '', image = () => '', photo = true, priceChoice = false, roll = {} }) {
  const sheet = mode !== 'roll';
  const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
  rows = rows.map((row) => (row?.noPrice && !priceChoice ? withoutPrice(row) : applyDegriffe(row)));
  const fmtOf = (row) => LABEL_FORMATS[row?.labelFormat] || LABEL_FORMATS[formatId] || LABEL_FORMATS.big;
  const groups = [];
  for (const row of rows) {
    const f = fmtOf(row);
    let g = groups.find((x) => x.format.id === f.id);
    if (!g) { g = { format: f, rows: [] }; groups.push(g); }
    g.rows.push(row);
  }
  if (!groups.length) groups.push({ format: LABEL_FORMATS[formatId] || LABEL_FORMATS.big, rows: [] });
  const format = groups[0].format;
  const renderOf = (f) => LABEL_RENDER[f.id];
  const geometry = (f) => (f.id === 'barcode' ? {
    h: num(roll.pageHeightMm, BARCODE_ROLL_DEFAULTS.pageHeightMm, f.heightMm, 60),
    x: num(roll.offsetXMm, 0, -10, 10),
    y: num(roll.offsetYMm, 0, -10, 10),
  } : { h: f.heightMm, x: 0, y: 0 });
  const pageRule = (f, name = '') => {
    const r = geometry(f);
    return sheet ? `@page ${name}{size:${f.sheet.page};margin:${f.sheet.margin}}` : `@page ${name}{size:${f.widthMm}mm ${r.h}mm;margin:0}`;
  };
  const sectionCss = (f) => {
    const r = geometry(f);
    const sel = `.page.f-${f.id}`;
    return sheet
      ? `${sel}{page:f-${f.id};display:grid;grid-template-columns:repeat(${f.sheet.cols},${f.widthMm}mm);grid-auto-rows:${f.heightMm}mm;column-gap:${f.sheet.colGapMm}mm;row-gap:${f.sheet.rowGapMm}mm;justify-content:center;align-content:start}`
      : `${sel}{page:f-${f.id};width:${f.widthMm}mm;height:${r.h}mm;overflow:hidden}
       ${sel} .lbl{border:0 !important;transform:translate(${r.x}mm,${r.y}mm)}`;
  };
  // Règle sans nom (premier format) gardée pour les navigateurs sans pages nommées.
  const pageCss = [pageRule(format), ...groups.map((g) => `${pageRule(g.format, `f-${g.format.id}`)}\n       ${sectionCss(g.format)}`)].join('\n       ');
  const pages = groups.flatMap((g) => chunk(g.rows, sheet ? g.format.sheet.cols * g.format.sheet.rows : 1).map((p) => ({ format: g.format, rows: p })));
  const formatLabel = groups.length > 1 ? `Étiquettes · ${groups.map((g) => g.format.short).join(' + ')}` : format.label;
  const noPrice = rows.filter((r) => r.noPrice).length;
  const priceNote = !noPrice ? '' : noPrice === rows.length ? ' · sans prix' : ` · dont ${noPrice} sans prix`;
  const title = `${formatLabel}${priceNote} · ${campaign?.name || ''}`;
  const specials = rows.filter(isSpecial).length;
  const opts = { barcode, logoUrl, campaign, image, photo };
  const slot = (f) => (row) => {
    const render = renderOf(f);
    const special = isSpecial(row);
    if (!special && !priceChoice) return render(row, { ...opts, price: !row.noPrice });
    const kind = isClearance(row) ? 'Déstockage' : 'Promo';
    return `<div class="slot" data-v="${special && row.standard ? 'std' : 'special'}" data-p="${row.noPrice ? '0' : '1'}"><div class="slot-tools">${special ? `<button type="button" class="slot-toggle" data-toggle="v" aria-label="Changer de version pour ${esc(row.ref)}">${kind} ⇄ Standard</button>` : ''}${priceChoice ? `<button type="button" class="slot-toggle" data-toggle="p" aria-label="Avec ou sans prix pour ${esc(row.ref)}">Avec ⇄ Sans prix</button>` : ''}</div><div class="v-special">${render(row, opts)}</div>${special ? `<div class="v-std">${render(standardVersion(row), opts)}</div>` : ''}${priceChoice ? `<div class="v-np">${render(withoutPrice(row), { ...opts, price: false })}</div>` : ''}</div>`;
  };
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<!-- Sans viewport, les téléphones mettent la page en largeur bureau puis la réduisent à l'impression. -->
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{margin:0;background:#e2e8f0}
  #bar{position:sticky;top:0;z-index:9;background:#111827;color:#fff;display:flex;align-items:center;gap:14px;padding:10px 18px;font:14px Arial,sans-serif}
  #bar .grow{flex:1}
  #bar small{opacity:.7}
  #bar button{background:#c1121f;color:#fff;border:0;border-radius:8px;padding:9px 20px;font-weight:700;font-size:14px;cursor:pointer}
  #bar{flex-wrap:wrap}
  #bar .actions{display:flex;gap:8px;flex-wrap:wrap}
  #bar #closeBtn{background:transparent;box-shadow:inset 0 0 0 1px #ffffff80;padding:9px 16px}
  :is(#versions,#prices){display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;border-top:1px solid #ffffff2e;padding-top:8px}
  :is(#versions,#prices) span{flex:1 1 200px}
  :is(#versions,#prices) .seg{display:inline-flex;background:#ffffff1f;border-radius:9px;padding:3px;gap:2px}
  #bar :is(#versions,#prices) .seg button{background:none;color:#e5e7eb;padding:7px 12px;font-weight:600;font-size:13px}
  #bar :is(#versions,#prices) .seg button.on{background:#fff;color:#111827}
  .slot{position:relative}
  .slot[data-v=special] .v-std,.slot[data-v=std] .v-special,.slot[data-p="1"] .v-np,.slot[data-p="0"] .v-special,.slot[data-p="0"] .v-std,.slot[data-p="0"] [data-toggle=v]{display:none}
  .slot-tools{position:absolute;z-index:2;top:1.5mm;left:0;right:0;display:flex;justify-content:center;gap:4px}
  .slot-toggle{white-space:nowrap;border:0;border-radius:99px;background:#111827;color:#fff;font:600 11px Arial,sans-serif;padding:4px 9px;cursor:pointer}
  .page:not(.f-big) .slot-tools{top:.5mm;left:.5mm;right:auto}
  .page:not(.f-big) .slot-toggle{font-size:9px;padding:2px 7px}
  @media print{.slot-tools{display:none}}
  /* Rouleau code-barres : pastilles sous l'étiquette (trop petite pour les porter). */
  ${sheet ? '' : '@media screen{body .page.f-barcode{height:auto;overflow:visible;padding-bottom:6px}.page.f-barcode .slot{display:flex;flex-direction:column}.page.f-barcode .slot-tools{order:2;position:static;flex-wrap:wrap;padding-top:6px}}'}
  .page{background:#fff;margin:16px auto;box-shadow:0 2px 10px #0003;break-after:page;page-break-after:always}
  .page:last-child{break-after:auto;page-break-after:auto}
  ${pageCss}
  @media screen{.page{padding:${sheet ? '8mm' : '0'};width:max-content}}
  @media print{body{background:#fff}#bar{display:none}.page{margin:0;box-shadow:none;padding:0}}
  ${LABEL_CSS}
</style></head>
<body>
  <div id="bar"><div class="grow"><b>${esc(formatLabel)}${priceNote}</b> · ${esc(campaign?.name || '')}<br><small>${rows.length} étiquette(s) · ${pages.length} page(s) · ${esc(PRINT_MODES[sheet ? 'sheet' : 'roll'])}${sheet ? ' · imprimer à 100 % (taille réelle)' : ''}</small></div>
  <div class="actions"><button id="printBtn" type="button">Imprimer</button><button id="closeBtn" type="button">✕ Fermer</button></div>
  ${specials ? `<div id="versions"><span>${specials} étiquette${specials > 1 ? 's' : ''} en promotion ou en déstockage : quelle version imprimer ?</span>
    <div class="seg" role="group" aria-label="Version à imprimer"><button type="button" class="on" data-all="special">Promo / déstockage</button><button type="button" data-all="std">Standard</button></div></div>` : ''}
  ${priceChoice && rows.length ? `<div id="prices"><span>Prix sur ${rows.length > 1 ? `les ${rows.length} étiquettes` : 'l’étiquette'} ?</span>
    <div class="seg" role="group" aria-label="Prix sur les étiquettes"><button type="button" data-price="1">Avec prix</button><button type="button" data-price="0">Sans prix</button></div></div>` : ''}</div>
  ${pages.map((p) => `<section class="page f-${p.format.id}">${p.rows.map(slot(p.format)).join('')}</section>`).join('\n')}
  ${priceChoice || specials || groups.some((g) => g.format.id !== 'gondole') ? `<script>
    // Réduit le nom et le prix jusqu'à ce qu'ils tiennent dans leur cadre (étiquettes visibles).
    function fit() {
      document.querySelectorAll('.lbl.bc .name, .lbl.bc .price, .lbl.bc .now, .lbl.big .final-price, .lbl.big .discount-row, .lbl.sh .name, .lbl.sh .price').forEach(function (el) {
        if (!el.offsetParent) return;
        var fs = parseFloat(el.style.fontSize) || parseFloat(getComputedStyle(el).fontSize) / (96 / 25.4) || 4;
        while (fs > 1.6 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) { fs -= 0.1; el.style.fontSize = fs.toFixed(2) + 'mm'; }
      });
    }
    fit();
    // Version promo/déstockage ou standard : pour toutes les étiquettes, ou une par une (bouton au-dessus).
    // Même principe pour « avec / sans prix ».
    function slots() { return [].slice.call(document.querySelectorAll('.slot')); }
    function hasStd(s) { return !!s.querySelector('.v-std'); }
    function mark(attr, list, key) {
      document.querySelectorAll('[' + attr + ']').forEach(function (b) {
        b.classList.toggle('on', list.length > 0 && list.every(function (s) { return s.dataset[key] === b.getAttribute(attr); }));
      });
    }
    function syncAll() { mark('data-all', slots().filter(hasStd), 'v'); mark('data-price', slots(), 'p'); }
    syncAll();
    document.addEventListener('click', function (e) {
      var all = e.target.closest('[data-all]');
      var price = e.target.closest('[data-price]');
      var one = e.target.closest('[data-toggle]');
      if (all) slots().filter(hasStd).forEach(function (s) { s.dataset.v = all.dataset.all; });
      else if (price) slots().forEach(function (s) { s.dataset.p = price.dataset.price; });
      else if (one) {
        var s = one.closest('.slot');
        if (one.dataset.toggle === 'p') s.dataset.p = s.dataset.p === '0' ? '1' : '0';
        else s.dataset.v = s.dataset.v === 'std' ? 'special' : 'std';
      } else return;
      syncAll(); fit();
    });
  <\/script>` : ''}
</body></html>`;
}

// Ouvre l'aperçu d'impression et branche son bouton « ✕ Fermer » (#closeBtn).
// Ordinateur : nouvelle fenêtre. Mobile (sur iPhone, l'onglet ouvert n'a souvent aucun moyen de revenir) ou
// fenêtres bloquées : calque plein écran dans la page, retiré par « Fermer » ou Échap.
// À appeler dans le geste de l'utilisateur ; show(html) remplace ensuite le contenu (et ses écouteurs).
export function openPrintPreview(html) {
  const touch = window.matchMedia?.('(pointer: coarse)').matches || window.navigator.standalone;
  const popup = touch ? null : window.open('', '_blank');
  let win = popup;
  let closed = false;
  let close = () => popup.close();
  let onKey = null;
  if (!popup) {
    document.getElementById('labelsPrintFrame')?.remove();
    const layer = document.createElement('div');
    layer.id = 'labelsPrintFrame';
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483647;box-sizing:border-box;display:flex;background:#111827;padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left)';
    const frame = document.createElement('iframe');
    frame.title = 'Aperçu des étiquettes';
    frame.style.cssText = 'flex:1;width:100%;height:100%;border:0;background:#e2e8f0';
    layer.append(frame);
    document.body.append(layer);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    win = frame.contentWindow;
    close = () => {
      if (closed) return;
      closed = true;
      layer.remove();
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKey, true);
    };
    // Échap ne ferme que l'aperçu, pas une fenêtre de la page restée dessous.
    onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
  }
  const preview = {
    window: win,
    get document() { return win.document; },
    get closed() { return popup ? popup.closed : closed; },
    close: () => close(),
    show(content) {
      const doc = win.document;
      doc.open();
      doc.write(content);
      doc.close();
      doc.getElementById('closeBtn')?.addEventListener('click', () => close());
      if (onKey) { doc.addEventListener('keydown', onKey); win.focus(); }
    },
  };
  preview.show(html);
  return preview;
}
