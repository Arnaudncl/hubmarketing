// Outils partagés par les pages Inventaire (vendeurs et direction) : API, connexion, notifications,
// scanner caméra (BarcodeDetector du navigateur) et impression d'étiquettes (formats de la page Campagnes).
import { buildPrintDocument, expandCopies } from '/campagnes/labels.js';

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

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/inventaire${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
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
export async function ensureSession({ title = 'Inventaires', subtitle = '' } = {}) {
  try {
    return await api('/me');
  } catch (e) {
    if (e.status !== 401 && e.status !== 403) throw e;
    return showLogin({ title, subtitle, forbidden: e.status === 403 ? e.message : '' });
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
  await fetch('/api/campaigns/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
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
function miniBarcodeSvg(ref) {
  const key = `mini:${ref}`;
  if (barcodeCache.has(key)) return barcodeCache.get(key);
  let out = '';
  if (typeof window.JsBarcode === 'function') {
    try {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      window.JsBarcode(svg, ref, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 1 });
      const modules = parseFloat(svg.getAttribute('width')) || 0;
      if (modules) {
        const dots = Math.min(3, Math.floor(MINI_BARCODE_MAX_MM / modules / GODEX_DOT_MM));
        const moduleMm = dots >= 1 ? dots * GODEX_DOT_MM : MINI_BARCODE_MAX_MM / modules;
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
  if (opts.mini) return miniBarcodeSvg(ref);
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

// rows : [{ ref, name, family, priceTtc, remisePct, discountedTtc, qty }]
export function printLabels({ rows, formatId, mode, roll, title = 'Étiquettes magasin' }) {
  const copies = expandCopies(rows, (r) => r.qty);
  if (!copies.length) { toast('Aucune étiquette à imprimer : indiquez au moins une quantité.', 'err'); return; }
  const html = buildPrintDocument({
    formatId, mode, roll, rows: copies, campaign: { name: title }, logoUrl: `${window.location.origin}/campagnes/logo-house.png`, barcode: barcodeSvg,
  });
  const w = window.open('', '_blank');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.document.getElementById('printBtn')?.addEventListener('click', () => w.print());
    return;
  }
  // Fenêtres bloquées (fréquent sur mobile) : impression depuis un cadre invisible.
  document.getElementById('labelsPrintFrame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'labelsPrintFrame';
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.append(frame);
  frame.contentDocument.open();
  frame.contentDocument.write(html);
  frame.contentDocument.close();
  setTimeout(() => frame.contentWindow.print(), 400);
}
