// Étiquettes code-barres 42,5 × 18 imprimées par le serveur sur la Godex G300 réseau (203 dpi, port RAW 9100).
// Le téléphone n'imprime rien : il envoie la liste (réf. + quantité), le serveur relit nom et prix dans Sage
// et envoie à l'imprimante des commandes EZPL (langage Godex) ; l'imprimante dessine texte et code-barres.
import net from 'node:net';

const DOTS_PER_MM = 8; // 203 dpi
const LABEL_WIDTH_MM = 42.5;
const MAX_COPIES = 500;
const MAX_PER_REF = 99;

const dots = (mm) => Math.round(mm * DOTS_PER_MM);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
// Texte d'une commande EZPL : une seule ligne, sans caractère de contrôle.
const ezText = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

// Largeur estimée d'un texte en police TrueType interne (majuscules, chiffres) : ~0,62 × hauteur par caractère.
const CHAR_RATIO = 0.62;
const textWidth = (text, h) => Math.round(String(text).length * h * CHAR_RATIO);

export const formatPriceF = (value) => {
  const n = Math.round(num(value));
  return n > 0 ? n.toLocaleString('fr-FR').replace(/ | /g, ' ') : '—';
};

// Nombre de modules Code 128 (subset C pour un nombre pair de chiffres, sinon B) : sert à choisir l'épaisseur des barres.
export const code128Modules = (data) => {
  const s = String(data || '');
  const symbols = /^\d+$/.test(s) && s.length % 2 === 0 ? s.length / 2 : s.length;
  return 11 * (symbols + 2) + 13; // start + données + clé + stop
};

// Nom de l'article : une ligne aussi grande que possible, deux lignes si le nom est long.
export const titleLayout = (name, widthDots) => {
  const text = ezText(name).toUpperCase() || 'ARTICLE';
  const one = Math.floor(widthDots / (text.length * CHAR_RATIO));
  if (one >= 24) return { lines: [text], h: Math.min(44, one) };
  const words = text.split(' ');
  let best = [text, ''];
  let bestMax = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const m = Math.max(a.length, b.length);
    if (m < bestMax) { bestMax = m; best = [a, b]; }
  }
  if (!best[1]) { const mid = Math.ceil(text.length / 2); best = [text.slice(0, mid), text.slice(mid)]; bestMax = mid; }
  return { lines: best, h: clamp(Math.floor(widthDots / (bestMax * CHAR_RATIO)), 14, 24) };
};

// Une étiquette en EZPL. roll : { labelHeightMm, gapMm, offsetXMm, offsetYMm, darkness }.
export function buildGodexLabel({ ref, name, price, copies = 1 }, roll = {}) {
  const labelH = clamp(num(roll.labelHeightMm, 20), 15, 60);
  const gap = clamp(num(roll.gapMm, 3), 0, 10);
  const offX = clamp(dots(num(roll.offsetXMm)), 0, 399);
  const offY = clamp(dots(num(roll.offsetYMm)), -100, 100);
  const darkness = clamp(Math.round(num(roll.darkness, 10)), 0, 19);
  const code = ezText(ref).toUpperCase();
  const W = dots(LABEL_WIDTH_MM); // 340
  const M = 12; // marge gauche / droite 1,5 mm
  const out = [
    `^Q${labelH},${gap}`, `^W${Math.ceil(LABEL_WIDTH_MM)}`, `^H${darkness}`, `^P${clamp(Math.round(num(copies, 1)), 1, MAX_PER_REF)}`,
    '^S3', '^AD', '^C1', `^R${offX}`, `~Q${offY >= 0 ? '+' : ''}${offY}`, '^O0', '^D0', '^L',
  ];

  // Nom (zone haute 6,5 mm), aligné à gauche, police TrueType interne en UTF-8 (accents).
  const t = titleLayout(name, W - 2 * M);
  const zoneH = 50;
  const blockH = t.lines.length * t.h + (t.lines.length - 1) * 2;
  let y = 4 + Math.max(0, Math.round((zoneH - blockH) / 2));
  for (const line of t.lines) {
    out.push(`AT,${M},${y},${t.h},${t.h},0,0,E,0,${line}`);
    y += t.h + 2;
  }

  // Code-barres Code 128 (21 mm au plus), réf. lisible en gras dessous.
  const BAR_MAX = dots(21);
  const modules = code128Modules(code);
  const narrow = clamp(Math.floor(BAR_MAX / modules), 1, 3);
  const barW = modules * narrow;
  const barY = 58;
  const barH = 54;
  out.push(`BQ,${M},${barY},${narrow},${narrow},${barH},0,0,${code}`);
  const refH = 24;
  const refX = M + Math.max(0, Math.round((barW - textWidth(code, refH)) / 2));
  out.push(`AT,${refX},${barY + barH + 4},${refH},${refH},0,0B,E,0,${code}`);

  // Prix TTC dans un cadre, « F » en exposant ; logo texte House. dessous.
  const boxX = M + BAR_MAX + 12;
  const boxX1 = W - M;
  const boxY = 56;
  const boxY1 = 108;
  out.push(`R${boxX},${boxY},${boxX1},${boxY1},3,3`);
  const priceText = formatPriceF(price);
  const inner = boxX1 - boxX - 8 - 14; // place du « F »
  const ph = clamp(Math.floor(inner / (priceText.length * CHAR_RATIO)), 20, 40);
  const pw = textWidth(priceText, ph);
  const px = boxX + 4 + Math.max(0, Math.round((inner - pw) / 2));
  out.push(`AT,${px},${boxY + Math.round((boxY1 - boxY - ph) / 2)},${ph},${ph},0,0,E,0,${priceText}`);
  out.push(`AT,${Math.min(boxX1 - 14, px + pw + 2)},${boxY + 6},14,14,0,0,E,0,F`);
  const center = (text, h) => boxX + Math.max(0, Math.round((boxX1 - boxX - textWidth(text, h)) / 2));
  out.push(`AT,${center('HOUSE.', 20)},${boxY1 + 3},20,20,0,0B,E,0,House.`);
  out.push(`AT,${center('BIEN CHEZ NOUS, BIEN CHEZ VOUS !', 10) + 6},${boxY1 + 24},10,10,0,0,E,0,Bien chez nous, bien chez vous !`);

  out.push('E');
  return out.join('\r\n');
}

// Lot d'étiquettes : items [{ ref, name, price, copies }].
export function buildGodexJob(items, roll = {}) {
  return `${items.map((it) => buildGodexLabel(it, roll)).join('\r\n')}\r\n`;
}

export const sanitizeLabelLines = (lines) => {
  const out = new Map();
  for (const l of Array.isArray(lines) ? lines : []) {
    const ref = ezText(l?.ref).toUpperCase().slice(0, 40);
    const qty = clamp(Math.round(num(l?.qty)), 0, MAX_PER_REF);
    if (!ref || !qty) continue;
    out.set(ref, clamp((out.get(ref) || 0) + qty, 0, MAX_PER_REF));
  }
  const rows = [...out].map(([ref, qty]) => ({ ref, qty }));
  const total = rows.reduce((s, r) => s + r.qty, 0);
  return { rows, total, tooMany: total > MAX_COPIES };
};

// Envoi brut sur le port 9100 de l'imprimante.
export function sendRaw({ host, port = 9100, data, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (err) => { if (done) return; done = true; socket.destroy(); if (err) reject(err); else resolve(); };
    socket.setTimeout(timeoutMs, () => finish(new Error(`Imprimante ${host}:${port} injoignable (délai dépassé)`)));
    socket.on('error', (e) => finish(new Error(`Imprimante ${host}:${port} injoignable (${e.code || e.message})`)));
    socket.on('connect', () => socket.end(Buffer.from(data, 'utf8'), () => setTimeout(() => finish(), 200)));
  });
}
