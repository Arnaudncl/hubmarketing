// Outils partagés par les pages Inventaire (vendeurs et direction) : API, connexion, notifications,
// scanner caméra (BarcodeDetector du navigateur) et impression d'étiquettes (formats de la page Campagnes).
import { buildPrintDocument, expandCopies, LABEL_FORMATS, openPrintPreview, singleLabelHtml } from '/campagnes/labels.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ');
export const fmtQty = (n) => (Number.isInteger(Number(n)) ? fmtInt(n) : (Number(n) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 }));
export const fmtF = (n) => `${fmtInt(n)} F`;
export const signed = (n) => (Number(n) > 0 ? `+${fmtQty(n)}` : fmtQty(n));
export const frDate = (iso) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '');
export const frDateTime = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
export const $ = (sel, root = document) => root.querySelector(sel);

export class ApiError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

// timeout (ms) : au-delà, la requête est abandonnée comme sans réseau (Wi-Fi faible en réserve).
// Serveur injoignable : Error avec offline = true (jamais ApiError), message lisible par le vendeur.
export async function api(path, { method = 'GET', body, timeout = 0 } = {}) {
  const ctrl = timeout ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null;
  let res;
  try {
    res = await fetch(`/api/inventaire${path}`, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: ctrl?.signal,
    });
  } catch {
    throw Object.assign(new Error('Serveur injoignable : vérifiez le Wi-Fi du magasin ou connectez le VPN UniFi.'), { offline: true });
  } finally { if (timer) clearTimeout(timer); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json.error || `Erreur ${res.status}`, res.status, json);
  return json;
}

export function toast(message, kind = 'ok') {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const el = document.createElement('div');
  el.className = `toast${kind === 'err' ? ' err' : ''}`;
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  el.innerHTML = `<i class="fa-solid ${kind === 'err' ? 'fa-circle-exclamation' : 'fa-circle-check'}"></i><span>${esc(message)}</span>`;
  box.append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : 2800);
}

// Retour sonore/vibration au scan (le vendeur a souvent les yeux sur le rayon, pas sur l'écran).
let audio;
export function beep(ok = true) {
  try {
    navigator.vibrate?.(ok ? 40 : [80, 60, 80]);
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = ok ? 1150 : 300;
    g.gain.value = 0.08;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + (ok ? 0.08 : 0.25));
  } catch { /* son facultatif */ }
}

// Connexion : comptes House Insight (même session que la page Campagnes).
// Renvoie le profil /me ; affiche le formulaire tant que la session n'est pas valide.
// Hors réseau : dernier profil connu de cet appareil (me.offline = true), pour chercher dans le catalogue local.
// Effacé à la déconnexion et dès que le serveur refuse la session.
const ME_KEY = 'inventaire:me:v1';
const rememberMe = (me) => { try { localStorage.setItem(ME_KEY, JSON.stringify(me)); } catch { /* stockage indisponible */ } return me; };
const forgetMe = () => { try { localStorage.removeItem(ME_KEY); } catch { /* stockage indisponible */ } };
export async function ensureSession({ title = 'Inventaires', subtitle = '' } = {}) {
  try {
    return rememberMe(await api('/me'));
  } catch (e) {
    // Serveur injoignable, ou joignable mais Sage arrêté (/me lit les dépôts Sage) : profil connu de l'appareil.
    if (!(e instanceof ApiError) || e.status >= 500) {
      let known = null;
      try { known = JSON.parse(localStorage.getItem(ME_KEY)); } catch { /* profil illisible */ }
      if (known?.username) return { ...known, offline: true };
      if (e instanceof ApiError) throw e;
      throw new Error('Serveur injoignable : vérifiez que l’appareil est connecté au Wi-Fi du magasin ou au VPN UniFi.');
    }
    if (e.status !== 401 && e.status !== 403) throw e;
    forgetMe();
    return rememberMe(await showLogin({ title, subtitle, forbidden: e.status === 403 ? e.message : '' }));
  }
}

function showLogin({ title, subtitle, forbidden }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'overlay solid';
    wrap.innerHTML = `<div class="modal login" role="dialog" aria-modal="true" aria-labelledby="lgTitle"><div class="modal-body">
      <div class="logo">H</div>
      <h2 id="lgTitle" style="margin:0">${esc(title)}</h2>
      <p class="muted small" style="margin:4px 0 16px">${esc(subtitle || 'Connectez-vous avec votre compte House Insight.')}</p>
      ${forbidden ? `<div class="card warn small" style="text-align:left;margin-bottom:12px">${esc(forbidden)}</div>` : ''}
      <form novalidate class="stack">
        <div><label class="lbl" for="lgUser">Identifiant</label><input id="lgUser" class="field" autocomplete="username" autocapitalize="none" placeholder="prenom.nom" required></div>
        <div><label class="lbl" for="lgPass">Mot de passe</label><input id="lgPass" class="field" type="password" autocomplete="current-password" required></div>
        <div class="error" role="alert"></div>
        <button class="btn primary block" type="submit"><i class="fa-solid fa-right-from-bracket"></i> Ouvrir ma session</button>
      </form></div></div>`;
    document.body.append(wrap);
    const form = wrap.querySelector('form');
    const err = wrap.querySelector('.error');
    wrap.querySelector('#lgUser').focus();
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        const res = await fetch('/api/campaigns/auth/login', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: wrap.querySelector('#lgUser').value, password: wrap.querySelector('#lgPass').value }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Connexion refusée.');
        const me = await api('/me');
        wrap.remove();
        resolve(me);
      } catch (e2) {
        err.textContent = e2.message;
      } finally { btn.disabled = false; }
    });
  });
}

export async function logout() {
  forgetMe();
  // Deux sessions possibles : portail / campagnes et House Insight (hi_auth).
  await Promise.all(['/api/campaigns/auth/logout', '/api/system/auth/logout'].map((u) =>
    fetch(u, { method: 'POST', credentials: 'same-origin' }).catch(() => {})));
  window.location.reload();
}

// Fenêtre modale simple : renvoie { el, close }.
export function modal({ title, body, foot = '', wide = false, onClose }) {
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  wrap.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-head"><h3>${title}</h3><button class="icon-btn" data-close aria-label="Fermer"><i class="fa-solid fa-xmark"></i></button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(wrap);
  return { el: wrap, close };
}

export function confirmBox({ title, html, okLabel = 'Confirmer', okClass = 'primary' }) {
  return new Promise((resolve) => {
    let answered = false;
    const m = modal({
      title,
      body: html,
      foot: `<button class="btn soft" data-close>Annuler</button><button class="btn ${okClass}" data-ok>${okLabel}</button>`,
      onClose: () => { if (!answered) resolve(false); },
    });
    m.el.querySelector('[data-ok]').addEventListener('click', () => { answered = true; m.close(); resolve(true); });
  });
}

// ── Scanner caméra ───────────────────────────────────────────────────────────
// Chrome / Edge Android : BarcodeDetector natif. iPhone / Safari / Firefox : polyfill ZXing (WebAssembly)
// servi par notre serveur (/inventaire/vendor/barcode-detector/, généré par `npm run vendor:barcode`).
// La caméra exige une page en HTTPS (adresse https://…:4443).
const BARCODE_FORMATS = ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code', 'itf'];
let barcodePolyfill = null;
export function ensureBarcodeDetector() {
  if ('BarcodeDetector' in window) return Promise.resolve(true);
  barcodePolyfill ||= import('/inventaire/vendor/barcode-detector/polyfill.js')
    .then(() => 'BarcodeDetector' in window)
    .catch(() => { barcodePolyfill = null; return false; });
  return barcodePolyfill;
}
// Préchargé dès l'ouverture de la page : le scanner s'ouvre sans attente au premier clic.
if (!('BarcodeDetector' in window) && navigator.mediaDevices?.getUserMedia) ensureBarcodeDetector();
export const cameraScanSupported = () => 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;

export async function openScanner({ title = 'Scanner un article', onCode, continuous = false }) {
  await ensureBarcodeDetector();
  if (!cameraScanSupported()) {
    toast(window.isSecureContext
      ? 'Scanner caméra indisponible sur ce navigateur : utilisez Chrome, une douchette ou la saisie.'
      : 'Scanner caméra : ouvrez la page en https (adresse sécurisée), ou utilisez une douchette.', 'err');
    return;
  }
  let stream = null;
  let stopped = false;
  let last = { code: '', at: 0 };
  const m = modal({
    title: `<i class="fa-solid fa-barcode"></i> ${esc(title)}`,
    body: `<div class="scanner"><div class="frame"><video playsinline muted></video></div>
      <p class="muted small" style="text-align:center;margin:10px 0 0">Visez le code-barres ou le QR code de l'article.${continuous ? ' Le scanner reste ouvert pour enchaîner.' : ''}</p></div>`,
    onClose: () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); },
  });
  const video = m.el.querySelector('video');
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream;
      await video.play();
      const detector = new window.BarcodeDetector({ formats: BARCODE_FORMATS });
      const tick = async () => {
        if (stopped) return;
        try {
          const codes = await detector.detect(video);
          const code = String(codes?.[0]?.rawValue || '').trim();
          // Même code relu dans la seconde et demie : ignoré (évite les doubles comptages).
          if (code && !(code === last.code && Date.now() - last.at < 1500)) {
            last = { code, at: Date.now() };
            if (!continuous) m.close();
            await onCode(code);
          }
        } catch { /* image suivante */ }
        setTimeout(tick, 180);
      };
      tick();
    } catch (e) {
      m.close();
      toast(`Caméra inaccessible : ${e.message}`, 'err');
    }
  })();
}

// ── Étiquettes ───────────────────────────────────────────────────────────────
const barcodeCache = new Map();
// Étiquette code-barres 42,5 × 18 (Godex G300, 203 dpi) : chaque barre élémentaire fait un nombre
// entier de points imprimante, sur 21 mm au plus, pour une lecture fiable à la douchette.
const GODEX_DOT_MM = 25.4 / 203;
const MINI_BARCODE_MAX_MM = 21;
// wide : étiquette sans prix, code-barres sur toute la largeur (marges blanches de 10 modules de chaque côté).
function miniBarcodeSvg(ref, wide = false) {
  const key = `mini${wide ? '-wide' : ''}:${ref}`;
  if (barcodeCache.has(key)) return barcodeCache.get(key);
  let out = '';
  if (typeof window.JsBarcode === 'function') {
    try {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      window.JsBarcode(svg, ref, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 1 });
      const modules = parseFloat(svg.getAttribute('width')) || 0;
      if (modules) {
        const fitMm = wide ? 42.5 / (modules + 20) : MINI_BARCODE_MAX_MM / modules;
        const dots = Math.min(3, Math.floor(fitMm / GODEX_DOT_MM));
        const moduleMm = dots >= 1 ? dots * GODEX_DOT_MM : fitMm;
        svg.setAttribute('viewBox', `0 0 ${modules} 40`);
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('style', `width:${(modules * moduleMm).toFixed(3)}mm`);
        svg.removeAttribute('width');
        svg.removeAttribute('height');
        out = svg.outerHTML;
      }
    } catch { out = ''; }
  }
  barcodeCache.set(key, out);
  return out;
}
function barcodeSvg(ref, opts = {}) {
  if (opts.mini) return miniBarcodeSvg(ref, opts.wide);
  if (barcodeCache.has(ref)) return barcodeCache.get(ref);
  let out = '';
  if (typeof window.JsBarcode === 'function') {
    try {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      window.JsBarcode(svg, ref, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 1.4 });
      const w = parseFloat(svg.getAttribute('width')) || 0;
      const h = parseFloat(svg.getAttribute('height')) || 0;
      if (w && h) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      out = svg.outerHTML;
    } catch { out = ''; }
  }
  barcodeCache.set(ref, out);
  return out;
}

// Miniatures du choix de format : vraie étiquette d'un article d'exemple, réduite pour tenir dans le cadre.
// Shadow DOM : les styles d'impression ne touchent pas la page (ni l'inverse).
const THUMB_W = 124;
const THUMB_H = 92;
const PX_PER_MM = 96 / 25.4;
const SAMPLE_PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><g fill="#8a9a8b"><rect x="22" y="18" width="76" height="32" rx="8"/><rect x="10" y="32" width="18" height="32" rx="7"/><rect x="92" y="32" width="18" height="32" rx="7"/></g><rect x="26" y="44" width="68" height="18" rx="5" fill="#a9b8aa"/><path d="M20 64v8M100 64v8" stroke="#6b4f3a" stroke-width="4"/></svg>')}`;
const SAMPLE_ROW = {
  ref: 'CAN00123', name: 'Canapé Oslo', family: 'Canapés', priceTtc: 89900,
  lengthCm: 180, depthCm: 85, heightCm: 78, material: 'Tissu', image: SAMPLE_PHOTO,
};
export function mountLabelThumbs(root, { photo = true } = {}) {
  root.querySelectorAll('[data-label-thumb]').forEach((host) => {
    const f = LABEL_FORMATS[host.dataset.labelThumb];
    if (!f || host.shadowRoot) return;
    const w = f.widthMm * PX_PER_MM;
    const h = f.heightMm * PX_PER_MM;
    const k = Math.min(THUMB_W / w, THUMB_H / h);
    host.style.width = `${(w * k).toFixed(1)}px`;
    host.style.height = `${(h * k).toFixed(1)}px`;
    host.attachShadow({ mode: 'open' }).innerHTML = `${singleLabelHtml(f.id, SAMPLE_ROW, {
      barcode: barcodeSvg, logoUrl: '/campagnes/logo-house-noir.png', image: (r) => r.image, photo,
    })}<style>:host{display:block;overflow:hidden;text-align:left}.lbl{border:0 !important;transform:scale(${k.toFixed(4)});transform-origin:0 0}</style>`;
  });
}

// Étiquette 7 × 20 : photo, caractéristiques, QR code et déstockage depuis House Insight (fiche boutique).
// En cas d'échec, l'étiquette sort avec les seules données de la liste (nom, famille, prix).
async function withLabelExtras(rows) {
  const refs = [...new Set(rows.map((r) => r.ref))];
  if (!refs.length) return rows;
  try {
    // Le serveur répond pour 60 articles au plus à la fois (une campagne peut en compter davantage).
    const items = {};
    for (let i = 0; i < refs.length; i += 40) {
      const res = await fetch(`/api/campaigns/labels/extras?refs=${encodeURIComponent(refs.slice(i, i + 40).join(','))}`, { credentials: 'same-origin' });
      if (res.ok) Object.assign(items, (await res.json()).items);
    }
    return rows.map((r) => {
      const x = items[String(r.ref).toUpperCase()];
      if (!x) return r;
      return { ...x, ...r, image: x.image ? new URL(x.image, window.location.origin).href : '' };
    });
  } catch { return rows; }
}

// Image de la planche intégrée à la page (data:) pour l'impression par le serveur ; grande photo réduite.
async function inlineImage(src) {
  const blob = await (await fetch(src, { credentials: 'same-origin' })).blob();
  if (blob.size > 250000 && /^image\/(jpe?g|png|webp)/.test(blob.type) && window.createImageBitmap) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.86);
  }
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
}
// Planche telle qu'affichée (version promo/standard choisie, tailles ajustées) envoyée à l'imprimante du compte.
async function sendSheet(doc, labels) {
  // Seule la version choisie de chaque étiquette part à l'imprimante (photos envoyées une seule fois).
  doc.querySelectorAll('.slot').forEach((s) => {
    const keep = s.dataset.p === '0' ? 'v-np' : s.dataset.v === 'std' ? 'v-std' : 'v-special';
    [...s.children].forEach((c) => { if (!c.classList.contains(keep)) c.remove(); });
  });
  const imgs = [...doc.querySelectorAll('img[src]')].filter((i) => !i.getAttribute('src').startsWith('data:'));
  const cache = new Map();
  await Promise.all(imgs.map(async (img) => {
    const src = new URL(img.getAttribute('src'), window.location.origin).href;
    try {
      if (!cache.has(src)) cache.set(src, inlineImage(src));
      img.setAttribute('src', await cache.get(src));
    } catch { img.removeAttribute('src'); }
  }));
  const html = `<!doctype html>\n${doc.documentElement.outerHTML}`;
  const res = await fetch('/api/inventaire/labels/print-sheet', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ html, labels }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Impression impossible (${res.status}).`);
  return out;
}

// Données des affiches seulement pour les articles imprimés en 7 × 20.
async function withBigExtras(rows, isBig) {
  const bigRows = rows.filter(isBig);
  if (!bigRows.length) return rows;
  // Ligne par ligne (même ordre) : deux lignes d'un même article (normale et dégriffée) gardent chacune leurs prix.
  const done = await withLabelExtras(bigRows);
  const extra = new Map(bigRows.map((r, i) => [r, done[i]]));
  return rows.map((r) => (extra.has(r) ? extra.get(r) : r));
}
// rows : [{ ref, name, family, priceTtc, remisePct, discountedTtc, qty, labelFormat? }]
// refresh(rows) : relit prix et promotions en cours juste avant l'impression (la liste peut dater de plusieurs jours).
// printer : { name, paper } imprimante reliée au compte (réglage administrateur) ; l'aperçu l'envoie alors au
// serveur, qui imprime en A4 sans passer par la fenêtre d'impression du téléphone.
// godex : { name, onChoice(choix), print() } pour l'aperçu des code-barres. Les choix de l'aperçu (un par
// exemplaire : '' prix en cours, 'std' standard, 'np' sans prix) sont suivis par l'impression sur la Godex.
const slotChoices = (doc) => [...doc.querySelectorAll('.slot')].map((s) => (s.dataset.p === '0' ? 'np' : s.dataset.v === 'std' ? 'std' : ''));
export async function printLabels({ rows, formatId, mode, roll, photo = true, priceChoice = true, title = 'Étiquettes magasin', refresh, printer = null, godex = null }) {
  if (!expandCopies(rows, (r) => r.qty).length) { toast('Aucune étiquette à imprimer : indiquez au moins une quantité.', 'err'); return; }
  // Affiches 7 × 20 (format du haut ou choisi pour l'article) : photo, caractéristiques et QR code à charger.
  const isBig = (r) => (r.labelFormat || formatId) === 'big';
  const big = rows.some(isBig);
  const direct = printer && mode === 'sheet' ? printer : null;
  // Aperçu ouvert tout de suite (geste de l'utilisateur), rempli une fois les données reçues.
  const w = openPrintPreview('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="font:16px Arial,sans-serif;padding:24px"><p>Préparation des étiquettes…</p><button id="closeBtn" type="button" style="font:inherit;padding:9px 16px">✕ Fermer</button>');
  if (refresh) { try { rows = await refresh(rows); } catch { /* prix de la liste */ } }
  const copies = expandCopies(rows, (r) => r.qty);
  const list = big ? await withBigExtras(copies, isBig) : copies;
  const html = buildPrintDocument({
    formatId, mode, roll, rows: list, campaign: { name: title }, barcode: barcodeSvg,
    logoUrl: `${window.location.origin}/campagnes/logo-house-noir.png`,
    image: (r) => r.image || '', photo, priceChoice,
  });
  // Aperçu fermé pendant l'envoi : l'erreur s'affiche dans la page.
  const fail = (e) => { if (w.closed) toast(e.message, 'err'); else w.window.alert(e.message); };
  const sent = (out) => toast(`${out.labels || copies.length} étiquette(s) envoyée(s) à ${out.printer}.`);
  if (w.closed) return; // fermé pendant la préparation
  w.show(html);
  const btn = w.document.getElementById('printBtn');
  if (godex) {
    w.document.addEventListener('click', (e) => { if (e.target.closest('.seg, .slot-toggle')) godex.onChoice(slotChoices(w.document), copies); });
    btn.textContent = `Imprimer sur la ${godex.name}`;
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = 'Envoi à l’imprimante…';
      try {
        await godex.print();
        btn.textContent = 'Envoyé ✓';
        setTimeout(() => { try { w.close(); } catch { /* fenêtre déjà fermée */ } }, 1200);
      } catch (e) {
        btn.disabled = false;
        btn.textContent = 'Réessayer';
        fail(e);
      }
    });
    return;
  }
  if (!direct) { btn?.addEventListener('click', () => w.window.print()); return; }
  btn.textContent = `Imprimer sur ${direct.name}`;
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Envoi à l’imprimante…';
    try {
      // Copie de la page : l'aperçu reste intact si l'envoi échoue.
      const copy = w.document.implementation.createHTMLDocument('');
      copy.documentElement.replaceWith(copy.importNode(w.document.documentElement, true));
      const out = await sendSheet(copy, copies.length);
      btn.textContent = `Envoyé à ${out.printer} ✓`;
      sent(out);
      setTimeout(() => { try { w.close(); } catch { /* fenêtre déjà fermée */ } }, 1500);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = `Réessayer sur ${direct.name}`;
      fail(e);
    }
  });
}
