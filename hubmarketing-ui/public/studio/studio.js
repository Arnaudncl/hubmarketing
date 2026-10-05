// Studio Canva — volet produits. Ouvert par House Insight à gauche de Canva (fenêtre partagée) :
// glisser une photo dans Canva, copier désignation / prix / texte promo / image en un clic.
// Dans un simple navigateur, la page fonctionne aussi (copie de texte, glisser natif de l'image).
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const NBSP = new RegExp(`[${String.fromCharCode(0x202f)}${String.fromCharCode(0x00a0)}]`, 'g');
const priceF = (n) => (Number.isFinite(n) ? `${Math.round(n).toLocaleString('fr-FR').replace(NBSP, ' ')} F` : '');
const shell = window.studioShell || null; // pont House Insight (absent dans un navigateur)
const KEY = 'hi-studio-campaign';
const local = {
  get() { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } },
  set(v) { try { localStorage.setItem(KEY, v); } catch { /* stockage indisponible */ } },
};
const state = { campaigns: [], campaignId: '', products: [], missing: new Set(), loading: false };

class AuthError extends Error {}
async function api(path) {
  const r = await fetch(path, { credentials: 'same-origin' });
  const json = await r.json().catch(() => ({}));
  if (r.status === 401) throw new AuthError(json.error || 'Connexion requise.');
  if (!r.ok) throw new Error(json.error || `Erreur ${r.status}`);
  return json;
}

let toastTimer = null;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 1800);
}
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* repli ci-dessous */ }
  const ta = Object.assign(document.createElement('textarea'), { value: text });
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

const isPromo = (p) => p.remisePct > 0 && Number.isFinite(p.discountedTtc) && p.discountedTtc < p.priceTtc;
const promoText = (p) => (isPromo(p)
  ? `${p.name}\n${priceF(p.discountedTtc)} au lieu de ${priceF(p.priceTtc)} (-${p.remisePct} %)`
  : `${p.name}\n${priceF(p.priceTtc)}`);
const fileNameOf = (p) => p.name || p.ref;

function render() {
  const q = fold($('#search').value.trim());
  const onlyPromo = $('#onlyPromo').checked;
  const shown = state.products.filter((p) => (!onlyPromo || isPromo(p))
    && (!q || fold(`${p.name} ${p.ref} ${p.family}`).includes(q)));
  $('#count').textContent = state.products.length
    ? `${shown.length} produit(s)${shown.length < state.products.length ? ` sur ${state.products.length}` : ''}` : '';
  if (state.loading) { $('#list').innerHTML = '<div class="empty"><span class="spin" style="display:inline-block"></span><p>Chargement des produits…</p></div>'; return; }
  if (!state.campaignId) { $('#list').innerHTML = '<div class="empty">Aucune campagne avec des produits.</div>'; return; }
  if (!shown.length) { $('#list').innerHTML = `<div class="empty">${state.products.length ? 'Aucun produit ne correspond.' : 'Cette campagne n’a pas encore de produits.'}</div>`; return; }
  $('#list').innerHTML = shown.map((p) => {
    const i = state.products.indexOf(p);
    const pic = state.missing.has(p.ref)
      ? '<i class="fa-regular fa-image" title="Pas de photo sur le site"></i>'
      : `<img src="${esc(p.image)}" alt="${esc(p.name)}" draggable="true" data-drag="${i}" loading="lazy"><span class="drag-tip">Glisser dans Canva</span>`;
    const prices = isPromo(p)
      ? `<span class="new">${priceF(p.discountedTtc)}</span><span class="old">${priceF(p.priceTtc)}</span><span class="pct">-${p.remisePct} %</span>`
      : `<span class="new plain">${priceF(p.priceTtc) || 'Prix inconnu'}</span>`;
    return `<article class="card">
      <div class="pic" data-pic="${esc(p.ref)}">${pic}</div>
      <div class="info">
        <div class="name">${esc(p.name)}</div>
        <div class="ref">${esc(p.ref)}${p.family ? ` · ${esc(p.family)}` : ''}</div>
        <div class="prices">${prices}</div>
        <div class="acts">
          <button class="btn" data-copy="name" data-i="${i}" title="Copier la désignation"><i class="fa-regular fa-copy"></i> Nom</button>
          <button class="btn" data-copy="price" data-i="${i}" title="Copier le prix affiché"><i class="fa-regular fa-copy"></i> Prix</button>
          ${isPromo(p) ? `<button class="btn" data-copy="old" data-i="${i}" title="Copier l’ancien prix"><i class="fa-regular fa-copy"></i> Ancien prix</button>` : ''}
          <button class="btn" data-copy="promo" data-i="${i}" title="Copier nom + prix"><i class="fa-regular fa-copy"></i> Texte promo</button>
          ${shell && !state.missing.has(p.ref) ? `<button class="btn" data-copy="image" data-i="${i}" title="Copier l’image puis Ctrl+V dans Canva"><i class="fa-regular fa-image"></i> Image</button>` : ''}
        </div>
      </div>
    </article>`;
  }).join('');
  // Photo absente : icône à la place (sans recharger la liste).
  $('#list').querySelectorAll('img[data-drag]').forEach((img) => {
    img.addEventListener('error', () => {
      const p = state.products[Number(img.dataset.drag)];
      state.missing.add(p.ref);
      img.closest('.pic').innerHTML = '<i class="fa-regular fa-image" title="Pas de photo sur le site"></i>';
    }, { once: true });
  });
}

async function loadCampaigns() {
  const { campaigns } = await api('/api/campaigns');
  const today = new Date().toISOString().slice(0, 10);
  state.campaigns = (campaigns || []).filter((c) => (c.items || []).length)
    .sort((a, b) => (a.endDate < today) - (b.endDate < today) || String(a.startDate).localeCompare(String(b.startDate)));
  const wanted = new URLSearchParams(location.search).get('campaign') || local.get();
  state.campaignId = state.campaigns.some((c) => c.id === wanted) ? wanted : (state.campaigns[0]?.id || '');
  const fr = (s) => (s ? s.split('-').reverse().join('/') : '');
  $('#campaign').innerHTML = state.campaigns.length
    ? state.campaigns.map((c) => `<option value="${esc(c.id)}" ${c.id === state.campaignId ? 'selected' : ''}>${esc(c.name)} · ${fr(c.startDate)} → ${fr(c.endDate)} (${c.items.length})</option>`).join('')
    : '<option value="">Aucune campagne avec des produits</option>';
}

async function loadProducts() {
  state.products = [];
  state.missing = new Set();
  if (!state.campaignId) { render(); return; }
  local.set(state.campaignId);
  $('#zipLink').href = `/api/campaigns/${encodeURIComponent(state.campaignId)}/export.zip`;
  state.loading = true;
  render();
  try {
    const { products } = await api(`/api/campaigns/${encodeURIComponent(state.campaignId)}/studio`);
    state.products = products || [];
  } catch (e) {
    if (e instanceof AuthError) { showLogin(); return; }
    state.loading = false;
    $('#list').innerHTML = `<div class="empty error">${esc(e.message)}</div>`;
    return;
  }
  state.loading = false;
  render();
  // House Insight télécharge les photos à l'avance : le glisser vers Canva est alors instantané.
  if (shell) {
    shell.prefetch(state.products.map((p) => ({ url: p.image, name: fileNameOf(p) })))
      .then((r) => { (r?.missing || []).forEach((url) => { const p = state.products.find((x) => x.image === url); if (p) state.missing.add(p.ref); }); })
      .catch(() => {});
  }
}

// ── Événements ───────────────────────────────────────────────────────────────
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-copy]');
  if (!b) return;
  const p = state.products[Number(b.dataset.i)];
  const kind = b.dataset.copy;
  if (kind === 'image') {
    const r = await shell.copyImage(p.image, fileNameOf(p)).catch(() => null);
    toast(r?.ok ? 'Image copiée : collez-la dans Canva (Ctrl+V).' : 'Copie de l’image impossible.');
    return;
  }
  const text = kind === 'name' ? p.name
    : kind === 'price' ? priceF(isPromo(p) ? p.discountedTtc : p.priceTtc)
      : kind === 'old' ? priceF(p.priceTtc) : promoText(p);
  toast((await copyText(text)) ? 'Copié : collez-le dans Canva (Ctrl+V).' : 'Copie impossible.');
});
// Glisser la photo : dans House Insight, le système dépose un vrai fichier (nommé par la désignation).
document.addEventListener('dragstart', (ev) => {
  const img = ev.target.closest?.('img[data-drag]');
  if (!img || !shell) return;
  ev.preventDefault();
  const p = state.products[Number(img.dataset.drag)];
  shell.startDrag(p.image);
});
$('#campaign').addEventListener('change', (ev) => { state.campaignId = ev.target.value; loadProducts(); });
$('#search').addEventListener('input', render);
$('#onlyPromo').addEventListener('change', render);

function showLogin() {
  $('#app').hidden = true;
  $('#login').hidden = false;
}
$('#loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#lgError').textContent = '';
  try {
    const post = (url) => fetch(url, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('#lgUser').value, password: $('#lgPass').value }),
    }).then(async (r) => ({ r, json: await r.json().catch(() => ({})) }));
    // Compte House Insight d'abord ; compte Windows (ex. administrateur) : connexion Windows.
    let { r, json } = await post('/api/campaigns/auth/login');
    if (r.status === 404 && json?.code === 'NOT_LOCAL_ACCOUNT') ({ r, json } = await post('/api/system/auth/login'));
    if (!r.ok || json?.ok === false) throw new Error(json.error || json.message || 'Connexion refusée.');
    $('#lgPass').value = '';
    await start();
  } catch (e) { $('#lgError').textContent = e.message; }
});

async function start() {
  try {
    await loadCampaigns();
  } catch (e) {
    if (e instanceof AuthError) { showLogin(); return; }
    document.body.innerHTML = `<p class="error" style="padding:16px">${esc(e.message)}</p>`;
    return;
  }
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#hint').textContent = shell
    ? 'Glissez une photo dans Canva, ou copiez nom / prix / image puis Ctrl+V.'
    : 'Ouvrez Canva dans une autre fenêtre : glissez les photos ou copiez les textes.';
  await loadProducts();
}
start();
