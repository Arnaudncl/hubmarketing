// Page vendeurs (/inventaire), pensée pour le téléphone :
//  - Stock : recherche par référence, désignation ou code-barres (scan caméra ou douchette), stock par dépôt.
//  - Inventaire : comptage des demandes de la direction (ou comptage libre), puis envoi à la direction.
//    Aucune validation ici : seul le back office (/inventaire/direction) ajuste le stock Sage.
//  - Étiquettes : panier d'articles imprimé aux formats magasin (gondole 8 × 4, 7 × 20 ou code-barres 42,5 × 18, planche ou rouleau).
import { createSalesTab } from './sales.js';
import { createDirectionTab } from './direction-mobile.js';
import { createDockTab } from './dock.js';
import { icon } from './vendor/icons.js';
import { animateView } from './reference-ui.js';
import {
  api, esc, fmtF, fmtQty, frDate, frDateTime, toast, beep, ensureSession, logout, modal, confirmBox, openScanner, printLabels, mountLabelThumbs, $,
} from './common.js';
import { applyDegriffe, isDegriffe } from '/campagnes/labels.js';
import { findArticles, startCatalog, catalogInfo, onCatalogChange, searchCatalog, catalogArticle } from './catalog.js';
import { ApiError } from './common.js';
import { listCampaigns, readCampaign, logCampaignPrint, mergeCampaign, withCampaignPrice, isUpcoming, isOver } from './campaign-labels.js';
import {
  newOpId, applyLocal, rebase, createQueue, flushOps, saveInventory, loadInventory, dropInventory, saveList, loadList,
} from './count-queue.js';

const LABELS_KEY = 'inventaire:labels:v1';
const LABELS_OPT_KEY = 'inventaire:labels-opt:v1';
const ADDITION_KEY = 'inventaire:addition:v1'; // brouillon d'ajout de quantité (non envoyé)
const MAX_LINES_SHOWN = 200;
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } };

const state = {
  me: null,
  tab: 'stock',
  stockDepot: 'ALL',
  stockFamily: 'ALL',
  // « En stock » : masque les articles sans stock dans le dépôt actif (tous les dépôts : aucun stock nulle part).
  stockOnly: (() => { try { return localStorage.getItem('inv.stockOnly') === '1'; } catch { return false; } })(),
  search: { q: '', rows: [], loading: false, error: '', offlineAt: 0 }, // offlineAt : résultats lus dans le catalogue de l'appareil
  list: { rows: [], loading: false, error: '' },
  current: null, // inventaire ouvert au comptage
  filter: 'todo',
  lineQuery: '',
  adding: null, // écran « Ajout de quantité » ouvert (brouillon : { depot, comment, lines })
  additions: [], // ajouts envoyés par le vendeur (suivi)
  labels: load(LABELS_KEY, []),
  labelOpt: { formatId: 'gondole', mode: 'sheet', ...load(LABELS_OPT_KEY, {}) },
};
const view = $('#view');
// Comptages faits sans réseau, envoyés dans l'ordre au retour du réseau (count-queue.js).
const countQueue = createQueue();
const COUNT_TIMEOUT_MS = 8000;
// Erreur qui ne vient pas d'un refus du serveur : réseau coupé, délai dépassé, serveur ou Sage arrêté.
const isOffline = (e) => !(e instanceof ApiError) || e.status >= 500;
const myPending = (invId) => (state.me ? countQueue.pending({ invId, user: state.me.username }) : []);
let salesTab;
let directionTab;
let dockTab;
const scopeLabel = (inv) => {
  const t = state.me?.scopeTypes?.[inv.scope?.type] || '';
  const vals = (inv.scope?.labels?.length ? inv.scope.labels : inv.scope?.values || []).slice(0, 3).join(', ');
  const more = (inv.scope?.values?.length || 0) > 3 ? ` +${inv.scope.values.length - 3}` : '';
  return inv.scope?.type === 'free' ? t : `${t} · ${vals}${more}`;
};

// ── Navigation ───────────────────────────────────────────────────────────────
// Onglets masqués par l'administrateur pour ce rôle (écran des rôles, « House Store »).
const TAB_NAMES = { stock: 'stock', suivi: 'docs', etiquettes: 'labels', inventaires: 'inventory', dock: 'dock' };
const tabShown = (tab) => !state.me?.hiddenTabs?.includes(TAB_NAMES[tab]);
function setTab(tab) {
  if (!tabShown(tab)) { if (state.tab !== tab) render(); return; } // onglet masqué : l'écran en cours est redessiné
  if (state.me?.applications?.store === false && ['stock','vente','etiquettes','dock'].includes(tab)) return;
  if (state.me?.applications?.inventory === false && tab === 'inventaires') return;
  state.tab = tab;
  document.querySelectorAll('.bottomnav button[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  syncMore();
  if (tab !== 'direction') directionTab?.close();
  if (tab !== 'dock') dockTab?.close();
  if (tab === 'vente') salesTab?.open();
  else if (tab === 'direction') { salesTab?.close(); directionTab?.open(); }
  else if (tab === 'dock') { salesTab?.close(); dockTab?.open(); }
  else { salesTab?.close(); render(); }
  animateView(view);
  if (tab === 'inventaires' || tab === 'suivi') refreshList();
}
// Barre du bas sur téléphone : 5 places au plus. Au-delà, les 4 premiers onglets restent et les autres
// passent dans « Plus » (sur PC, la barre latérale les montre tous).
const phoneNav = matchMedia('(max-width: 1023px)');
const navTabs = () => [...document.querySelectorAll('.bottomnav button[data-tab]')].filter((b) => !b.hidden);
const moreSheet = $('#moreSheet');
function layoutNav() {
  const tabs = navTabs();
  const overflow = phoneNav.matches && tabs.length > 5;
  tabs.forEach((b, i) => b.classList.toggle('in-more', overflow && i >= 4));
  $('#navMore').hidden = !overflow;
  if (!overflow) setMore(false);
  syncMore();
}
function syncMore() {
  const extra = navTabs().filter((b) => b.classList.contains('in-more'));
  $('#navMore').classList.toggle('on', extra.some((b) => b.dataset.tab === state.tab));
  const n = extra.reduce((s, b) => { const d = b.querySelector('.badge-dot'); return s + (d && !d.hidden ? Number(d.textContent) || 0 : 0); }, 0);
  $('#moreBadge').hidden = !n;
  $('#moreBadge').textContent = n > 99 ? '99+' : n;
  if (!moreSheet.hidden) renderMore();
}
function renderMore() {
  moreSheet.innerHTML = navTabs().filter((b) => b.classList.contains('in-more')).map((b) => {
    const d = b.querySelector('.badge-dot');
    return `<button role="menuitem" data-more="${b.dataset.tab}" class="${b.dataset.tab === state.tab ? 'on' : ''}"${b.dataset.tab === state.tab ? ' aria-current="page"' : ''}>${b.querySelector('i, .reference-glyph')?.outerHTML || ''}<span>${esc(b.querySelector('span').textContent)}</span>${d && !d.hidden ? `<span class="count">${esc(d.textContent)}</span>` : ''}</button>`;
  }).join('');
}
function setMore(open) {
  moreSheet.hidden = !open;
  $('#navMore').setAttribute('aria-expanded', String(open));
  if (open) { renderMore(); moreSheet.querySelector('button')?.focus(); }
}
$('#navMore').addEventListener('click', (e) => { e.stopPropagation(); setMore(moreSheet.hidden); });
moreSheet.addEventListener('click', (e) => { const b = e.target.closest('[data-more]'); if (!b) return; e.stopPropagation(); setMore(false); setTab(b.dataset.more); });
document.addEventListener('click', (e) => { if (!moreSheet.hidden && !e.target.closest('#moreSheet')) setMore(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !moreSheet.hidden) { setMore(false); $('#navMore').focus(); } });
phoneNav.addEventListener('change', layoutNav);
document.querySelector('.bottomnav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) { if (b.dataset.tab === 'inventaires' && state.tab === 'inventaires') { state.current = null; state.adding = null; } setTab(b.dataset.tab); }
});
$('#btnLogout').addEventListener('click', logout);
// Panier d'impression (barre du haut) : liste des articles à étiqueter, retrait à l'unité ou de tout.
const tray = $('#labelsTray');
function renderTray() {
  if (tray.hidden) return;
  const items = state.labels;
  const total = items.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  tray.innerHTML = `<header class="tray-head"><h2>Panier d’impression</h2><span class="muted small">${total} étiquette${total > 1 ? 's' : ''}</span>
      <button class="icon-btn tray-close" data-tray="close" aria-label="Fermer le panier"><i class="fa-solid fa-xmark"></i></button></header>
    ${items.length ? `<ul class="tray-list">${items.map((l, i) => `<li>
        <div class="grow"><span class="tag">${esc(l.ref)}</span>${l.gammeLabel ? `<span class="chip blue" style="margin-left:6px">${esc(l.gammeLabel)}</span>` : ''}<p>${esc(l.name || l.ref)}</p></div>
        <span class="tray-qty" aria-label="${Number(l.qty) || 0} étiquette(s)">× ${Number(l.qty) || 0}</span>
        <button class="icon-btn tray-del" data-tray="del" data-i="${i}" aria-label="Retirer ${esc(l.ref)} du panier"><i class="fa-solid fa-trash"></i></button>
      </li>`).join('')}</ul>
      <footer class="tray-foot">
        <button class="btn soft sm" data-tray="clear"><i class="fa-solid fa-trash"></i> Tout effacer</button>
        <button class="btn primary sm" data-tray="open"><i class="fa-solid fa-print"></i> Imprimer</button>
      </footer>`
    : '<p class="tray-empty"><i class="fa-solid fa-tags"></i> Aucun article. Ajoutez-en depuis Stock (bouton étiquette) ou en scannant dans Étiquettes.</p>'}`;
}
function setTray(open) {
  tray.hidden = !open;
  $('#btnLabels').setAttribute('aria-expanded', String(open));
  if (open) { renderTray(); tray.querySelector('.tray-close')?.focus(); }
}
$('#btnLabels').addEventListener('click', (e) => { e.stopPropagation(); setTray(tray.hidden); });
tray.addEventListener('click', (e) => {
  e.stopPropagation();
  const b = e.target.closest('[data-tray]');
  if (!b) return;
  const act = b.dataset.tray;
  if (act === 'close') setTray(false);
  else if (act === 'open') { setTray(false); setTab('etiquettes'); }
  else if (act === 'del') { state.labels.splice(Number(b.dataset.i), 1); saveLabels(); if (state.tab === 'etiquettes') renderLabels(); }
  else if (act === 'clear') {
    const n = state.labels.length;
    confirmBox({ title: 'Vider le panier d’impression', html: `<p style="margin-top:0">Retirer ${n > 1 ? `les ${n} articles` : 'l’article'} du panier ? Aucune étiquette ne sera imprimée.</p>`, okLabel: '<i class="fa-solid fa-trash"></i> Tout effacer', okClass: 'danger' })
      .then((ok) => { if (!ok) return; state.labels = []; saveLabels(); if (state.tab === 'etiquettes') renderLabels(); toast('Panier d’impression vidé.'); });
  }
});
document.addEventListener('click', (e) => { if (!tray.hidden && !e.target.closest('#labelsTray, .modal, .confirm, [role="dialog"]')) setTray(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !tray.hidden) { setTray(false); $('#btnLabels').focus(); } });
$('#btnInventory').addEventListener('click', () => setTab('inventaires'));
$('#btnSale').addEventListener('click', () => setTab('vente'));
$('#btnSeller').addEventListener('click', () => { setTab('vente'); view.querySelector('[data-sale-field="sellerCode"]')?.focus(); });

function render() {
  if (state.tab === 'stock') renderStock();
  else if (state.tab === 'vente') salesTab?.render();
  else if (state.tab === 'inventaires') (state.adding ? renderAddition() : state.current ? renderCount() : renderInventories());
  else if (state.tab === 'etiquettes') renderLabels();
  else if (state.tab === 'direction') directionTab?.render();
  else if (state.tab === 'dock') dockTab?.render();
  else renderHistory();
  updateBadges();
}
function updateBadges() {
  const open = state.list.rows.filter((r) => r.status === 'open').length;
  $('#openBadge').hidden = !open;
  $('#openBadge').textContent = open;
  $('#inventoryAlertBadge').hidden = !open;
  $('#inventoryAlertBadge').textContent = open;
  $('#btnInventory').classList.toggle('has-alert', open > 0);
  const isDirection = state.me?.permissions.some((p) => ['inventory.request', 'inventory.validate', 'inventory.recount', 'inventory.cancel', 'inventory.reject'].includes(p));
  const toValidate = state.list.rows.filter((r) => ['submitted', 'partial'].includes(r.status)).length
    + (isDirection ? state.additions.filter((r) => ['submitted', 'partial'].includes(r.status)).length : 0);
  $('#directionBadge').hidden = !toValidate;
  $('#directionBadge').textContent = toValidate;
  const n = state.labels.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  for (const id of ['#labelsBadge', '#navLabelsBadge']) { $(id).hidden = !n; $(id).textContent = n > 99 ? '99+' : n; }
  renderTray();
  syncMore();
}

// ── Stock ────────────────────────────────────────────────────────────────────
let searchTimer;
function renderStock() {
  view.innerHTML = '<section class="stack"><div class="row between"><h2 class="title">' + icon('boxes',20) + 'Stock magasin</h2><div class="row"><button class="btn soft sm" data-act="logout" aria-label="Se déconnecter" title="Se déconnecter">' + icon('log-in',14) + '</button>' + (tabShown('etiquettes') ? '<button class="btn soft sm" data-act="open-labels">' + icon('file-text',14) + 'Étiquettes</button>' : '') + '</div></div>' +
    '<div class="row"><div class="search">' + icon('search',19) + '<input id="q" class="field" type="search" inputmode="search" enterkeyhint="search" placeholder="Réf, désignation, code barre…" value="' + esc(state.search.q) + '" autocomplete="off" aria-label="Rechercher un article"></div><button class="btn primary square" data-act="scan-stock" aria-label="Scanner un code-barres">' + icon('qr-code',24) + '</button></div>' +
    '<div id="stockFamilies" class="stock-filters"></div><div class="stock-tools"><label class="row" for="stockDepot">' + icon('warehouse',16) + '<span>Dépôt actif :</span><select id="stockDepot"><option value="ALL">Tous les dépôts</option>' +
    state.me.depots.map(d => '<option value="' + esc(d) + '"' + (state.stockDepot === d ? ' selected' : '') + '>' + esc(d) + '</option>').join('') + '</select></label><label class="stock-only"><input type="checkbox" id="stockOnly"' + (state.stockOnly ? ' checked' : '') + '><span>En stock</span></label><span id="product-count" style="white-space:nowrap">0 article</span></div><p id="catalogState" class="catalog-state" aria-live="polite"></p><div id="results" class="stock-results"></div></section>';
  renderCatalogState();
  const input = $('#q');
  input.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(input.value), 300); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(input.value); } });
  if (!state.search.q && !state.search.rows.length && !state.search.loading) runSearch('');
  else renderResults();
  if (!state.search.q && !matchMedia('(pointer:coarse)').matches) input.focus();
}

// État du catalogue gardé sur l'appareil (recherche hors ligne), sous les filtres de l'onglet Stock.
function renderCatalogState() {
  const box = $('#catalogState');
  if (!box) return;
  const c = catalogInfo();
  const at = c.fetchedAt ? new Date(c.fetchedAt) : null;
  const when = !at ? '' : at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : frDateTime(at.toISOString());
  box.classList.toggle('warn', !!c.error && !c.count);
  box.textContent = c.count
    ? `Disponible hors ligne : ${c.count.toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} articles · à jour ${when.includes('/') ? 'le' : 'à'} ${when}${c.refreshing ? ' · mise à jour…' : ''}`
    : c.refreshing ? 'Téléchargement du catalogue pour le hors ligne…'
      : c.error ? `Catalogue hors ligne non téléchargé (${c.error}).` : '';
}

async function runSearch(q) {
  state.search.q = q.trim();
  // Sans recherche : derniers articles en stock dans les dépôts magasin (comme la maquette).
  const browse = state.search.q.length < 2;
  state.search.loading = true;
  renderResults();
  try {
    const asked = state.search.q;
    const out = await findArticles(asked, { browse });
    if (asked !== state.search.q) return; // une recherche plus récente a été lancée
    state.search.rows = out.rows;
    state.search.offlineAt = out.offline ? out.at : 0;
    state.search.error = '';
  } catch (e) { state.search.error = e.message; }
  state.search.loading = false;
  renderResults();
}
function priceHtml(a) {
  if (!(a.priceTtc > 0)) return '<span class="muted small">Prix non renseigné</span>';
  return a.remisePct > 0
    ? `<s>${fmtF(a.priceTtc)}</s><span style="color:var(--red)">${fmtF(a.discountedTtc)}</span><span class="chip red" style="margin-top:2px">-${fmtQty(a.remisePct)} %</span>`
    : fmtF(a.priceTtc);
}
// Stock par coloris (articles à gamme) : un tableau coloris × dépôt, le coloris scanné en tête et mis en avant.
function colorisHtml(a) {
  if (!a.gammes?.length) return '';
  const depots = Object.keys(a.stocks);
  const list = [...a.gammes].sort((x, y) => (y.no === a.scan?.gammeNo) - (x.no === a.scan?.gammeNo));
  const cols = 'grid-template-columns:minmax(0,1.6fr) repeat(' + depots.length + ',minmax(0,1fr))';
  return '<details class="coloris"' + (a.scan ? ' open' : '') + '><summary>' + icon('boxes', 14) + a.gammes.length + ' coloris · stock par coloris' +
    (a.scan?.gammeLabel ? ' <span class="chip green">Scanné : ' + esc(a.scan.gammeLabel) + '</span>' : '') + '</summary>' +
    '<div class="coloris-row head" style="' + cols + '"><span>Coloris</span>' + depots.map(d => '<span>' + esc(d) + '</span>').join('') + '</div>' +
    list.map(g => '<div class="coloris-row' + (g.no === a.scan?.gammeNo ? ' on' : '') + '" style="' + cols + '"><span>' + esc(g.label) + '</span>' +
      depots.map(d => '<b class="' + (Number(g.stocks?.[d]) > 0 ? '' : 'zero') + '">' + fmtQty(g.stocks?.[d] ?? 0) + '</b>').join('') + '</div>').join('') +
    '</details>';
}

function renderResults() {
  const box = $('#results');
  if (!box) return;
  const s = state.search;
  const families = [...new Set(s.rows.map(a => a.family).filter(Boolean))];
  if (state.stockFamily !== 'ALL' && !families.includes(state.stockFamily)) state.stockFamily = 'ALL';
  const filters = $('#stockFamilies');
  if (filters) filters.innerHTML = [['ALL','Tous'], ...families.map(f => [f,f])].map(([value,label]) =>
    '<button data-act="stock-family" data-v="' + esc(value) + '" class="' + (state.stockFamily === value ? 'on' : '') + '">' + esc(label) + '</button>').join('');
  if (s.loading) { box.innerHTML = '<div class="empty"><i class="fa-solid fa-spinner fa-spin"></i>Recherche dans Sage…</div>'; return; }
  if (s.error) { box.innerHTML = '<div class="empty">' + icon('alert-triangle',26) + '<p>' + esc(s.error) + '</p></div>'; return; }
  const inStock = (a) => (state.stockDepot !== 'ALL' ? [state.stockDepot] : Object.keys(a.stocks || {})).some((d) => Number(a.stocks?.[d]) > 0);
  const rows = s.rows.filter(a => (state.stockFamily === 'ALL' || a.family === state.stockFamily) && (!state.stockOnly || inStock(a)));
  const count = $('#product-count'); if (count) count.textContent = rows.length + ' article(s)';
  const offline = s.offlineAt ? '<div class="card warn small offline-note" role="status">' + icon('alert-triangle', 16) +
    '<span>Hors ligne : stock enregistré sur l’appareil le ' + esc(frDateTime(new Date(s.offlineAt).toISOString())) + '. Vérifiez en rayon avant de vendre.</span></div>' : '';
  if (!rows.length) { box.innerHTML = offline + '<div class="empty">' + icon('boxes',32) + '<p style="margin-top:10px">' + (state.stockOnly && s.rows.length ? 'Aucun article en stock (décochez « En stock » pour tout voir).' : 'Aucun article trouvé.') + '</p></div>'; return; }
  box.innerHTML = offline + rows.map(a => {
    // Dépôt non filtré : Magenta par défaut (il donne aussi la numérotation des devis et bons de commande).
    const selectedDepot = state.stockDepot !== 'ALL' ? state.stockDepot : (state.me.depots.find(d => /MAGENTA/i.test(d)) || state.me.depots.find(d => Number(a.stocks[d]) > 0) || state.me.depots[0]);
    return '<article class="item"><div class="row between" style="align-items:flex-start"><div class="grow"><div class="row wrap" style="gap:5px"><span class="tag">' + esc(a.ref) + '</span>' + (a.family ? '<span class="chip green">' + esc(a.family) + '</span>' : '') + '</div><h3>' + esc(a.name) + '</h3></div><div class="price">' + priceHtml(a) + '<span class="muted small" style="display:block;font-weight:400;font-size:12px">' + (a.priceIsTtc ? 'TTC' : 'HT') + '</span></div></div>' +
      '<div class="stocks">' + Object.entries(a.stocks).map(([depot,qty]) => '<div><span>' + esc(depot) + '</span><b class="' + (qty > 0 ? '' : 'zero') + '">' + fmtQty(qty) + '</b></div>').join('') + '</div>' + colorisHtml(a) + '<div class="stock-actions">' +
      '<select id="sale-depot-' + esc(a.ref) + '" aria-label="Dépôt pour ' + esc(a.ref) + '">' + state.me.depots.map(d => '<option value="' + esc(d) + '"' + (d === selectedDepot ? ' selected' : '') + '>' + esc(d) + ' (' + fmtQty(a.stocks[d]) + ')</option>').join('') + '</select>' +
      (tabShown('etiquettes') ? '<button class="btn soft sm" data-act="add-label" data-ref="' + esc(a.ref) + '" aria-label="Créer une étiquette">' + icon('file-text',15) + '</button>' : '') + '</div>' +
      (state.me.permissions.includes('sales.create') ? '<div class="stock-add"><div class="add-qty" role="group" aria-label="Quantité à ajouter pour ' + esc(a.ref) + '"><button data-act="add-qty" data-step="-1" data-ref="' + esc(a.ref) + '" aria-label="Moins">−</button>' +
        '<input id="sale-qty-' + esc(a.ref) + '" type="number" inputmode="numeric" min="1" step="1" value="1" aria-label="Quantité"><button data-act="add-qty" data-step="1" data-ref="' + esc(a.ref) + '" aria-label="Plus">+</button></div>' +
        '<button class="btn primary sm" data-act="add-sale" data-ref="' + esc(a.ref) + '">' + icon('shopping-bag',15) + 'Ajouter</button></div>' : '') + '</article>';
  }).join('');
}

// ── Inventaires à compter ────────────────────────────────────────────────────
async function refreshList() {
  if (state.me?.applications?.inventory === false) return;
  state.list.loading = true;
  try {
    const [{ rows }, additions] = await Promise.all([api('/', { timeout: COUNT_TIMEOUT_MS }), api('/additions').catch(() => ({ rows: state.additions }))]);
    state.list.rows = rows;
    state.list.offlineAt = 0;
    state.additions = additions.rows;
    state.list.error = '';
    saveList(rows);
    keepOpenInventories(rows);
  } catch (e) {
    // Sans réseau : dernière liste connue de l'appareil (les demandes ouvertes restent comptables).
    const kept = isOffline(e) ? await loadList() : null;
    if (kept?.rows) { state.list.rows = kept.rows; state.list.offlineAt = kept.savedAt; state.list.error = ''; }
    else state.list.error = e.message;
  }
  state.list.loading = false;
  if ((state.tab === 'inventaires' && !state.current && !state.adding) || state.tab === 'suivi') render();
  else updateBadges();
}
// Copie sur l'appareil de chaque demande ouverte (relue seulement si elle a changé), pour pouvoir la compter
// sans réseau même sans l'avoir ouverte avant. Copies des demandes closes effacées.
async function keepOpenInventories(rows) {
  if (!state.me?.permissions.includes('inventory.count')) return;
  for (const r of rows) {
    if (r.status !== 'open') { if (!myPending(r.id).length) dropInventory(r.id); continue; }
    if (state.current?.id === r.id) continue;
    const kept = await loadInventory(r.id);
    if (kept && kept.serverUpdatedAt === r.updatedAt) continue;
    try {
      const inv = await api(`/${r.id}`, { timeout: COUNT_TIMEOUT_MS });
      await saveInventory({ ...rebase(inv, myPending(r.id)), serverUpdatedAt: inv.updatedAt });
    } catch { return; } // réseau perdu : nouvel essai au prochain rafraîchissement
  }
}
// Comptage en cours enregistré sur l'appareil (après chaque comptage, en ligne ou non).
const keepCurrent = () => { if (state.current) saveInventory(state.current); };

// En-tête « Saisie d'Inventaire » de la maquette (badge : la direction valide avant Sage).
const inventoryHeader = () => `<div class="row between"><h2 class="title">${icon('clipboard-check', 20)}Saisie d'Inventaire</h2><span class="req-badge">Validation Direction requise</span></div>`;
function renderInventories() {
  const open = state.list.rows.filter((r) => r.status === 'open');
  const today = new Date().toISOString().slice(0, 10);
  const waiting = state.me ? countQueue.pending({ user: state.me.username }).length : 0;
  view.innerHTML = `<section class="stack">
    ${inventoryHeader()}
    ${state.list.offlineAt ? `<div class="card warn small offline-note" role="status">${icon('alert-triangle', 16)}<span>Hors ligne : demandes connues le ${esc(frDateTime(new Date(state.list.offlineAt).toISOString()))}. Le comptage reste possible, il sera envoyé au retour du réseau.</span></div>` : ''}
    ${waiting ? `<div class="card small offline-note pending-note" role="status">${icon('clock', 16)}<span><b>${waiting} comptage(s) en attente d’envoi</b> : envoyés automatiquement dès que le serveur répond.</span></div>` : ''}
    ${state.list.error ? `<div class="empty">${icon('alert-triangle', 26)}<p>${esc(state.list.error)}</p></div>` : ''}
    ${!state.list.error && !open.length ? `<div class="empty">${icon('check-circle-2', 30)}<p>${state.list.loading ? 'Chargement…' : 'Aucune demande d’inventaire de la direction pour le moment.'}</p></div>` : ''}
    ${open.map((inv) => {
      const pct = inv.lines ? Math.round((inv.counted / inv.lines) * 100) : 0;
      const late = inv.dueDate && inv.dueDate < today;
      return `<div class="inv-alert request">${icon('alert-triangle', 20)}<div class="grow">
        <b>${inv.scope?.type === 'free' ? 'Comptage libre' : 'Demande d’inventaire Direction'} · ${esc(inv.number)}</b>
        <p>Dépôt ${esc(inv.depot)} · ${esc(scopeLabel(inv))}${inv.note ? `<br>${esc(inv.note)}` : ''}</p>
        <p class="meta">Par ${esc(inv.createdBy)} le ${frDate(inv.createdAt)}${inv.dueDate ? ` · <b class="${late ? 'late' : ''}">pour le ${frDate(inv.dueDate)}</b>` : ''}${inv.recount ? ` · <b>${inv.recount} à recompter</b>` : ''}</p>
        <div class="row" style="margin-top:8px"><div class="progress grow"><span style="width:${pct}%"></span></div><span class="small mono">${inv.counted}/${inv.lines}</span></div>
        ${state.me.permissions.includes('inventory.count') ? `<button class="btn amber block" style="margin-top:10px" data-act="open-inv" data-id="${esc(inv.id)}">${icon('qr-code', 16)} ${inv.counted ? 'Reprendre le comptage' : 'Commencer le comptage'}</button>` : ''}
      </div></div>`;
    }).join('')}
    ${state.me.permissions.includes('inventory.count') ? `<button class="btn soft block" data-act="free">${icon('file-plus-2', 15)} Comptage libre d’un rayon</button>` : ''}
    ${state.me.permissions.includes('inventory.additions') ? `<button class="btn soft block" data-act="add-open">${icon('boxes', 15)} Ajout de quantité sur une référence${load(ADDITION_KEY, null)?.lines?.length ? ' (brouillon en cours)' : ''}</button>` : ''}
  </section>`;
}

// ── Ajout de quantité (rapport à la direction, aucune écriture Sage ici) ─────
// Le vendeur saisit la référence ou scanne, choisit le coloris d'un article à gamme et la quantité.
// Article sans PU HT : alerte immédiate, la ligne part quand même à la direction, qui la traite.
function openAddition() {
  const draft = load(ADDITION_KEY, null);
  const bases = state.me.addDatabases || [];
  state.adding = { database: bases[0] || '', depot: state.me.depots[0] || '', comment: '', lines: [], ...draft };
  if (!state.me.depots.includes(state.adding.depot)) state.adding.depot = state.me.depots[0] || '';
  if (bases.length && !bases.includes(state.adding.database)) state.adding.database = bases[0];
  state.current = null;
  if (state.tab !== 'inventaires') setTab('inventaires'); else render();
}
const saveAddition = () => save(ADDITION_KEY, state.adding);
function renderAddition() {
  const a = state.adding;
  const qty = a.lines.reduce((s, l) => s + l.qty, 0);
  const noPu = a.lines.filter((l) => l.noPu).length;
  view.innerHTML = `<section class="stack">
    <button class="btn soft sm" data-act="add-back" style="align-self:flex-start">← Inventaire</button>
    <div class="row between"><h2 class="title">${icon('boxes', 20)}Ajout de quantité</h2><span class="req-badge">Validation Direction requise</span></div>
    ${(state.me.addDatabases || []).length > 1 ? `<div class="row between wrap" style="gap:8px">
      <span class="lbl" style="margin:0">Base Sage</span>
      <div class="seg" role="group" aria-label="Base Sage de l'ajout">${state.me.addDatabases.map((d) => `<button data-act="add-db" data-v="${esc(d)}" class="${d === a.database ? 'on' : ''}" aria-pressed="${d === a.database}">${esc(d)}</button>`).join('')}</div>
    </div>
    ${/TEST/.test(a.database) ? '<div class="card warn small" style="padding:8px 12px"><b>Base de test</b> : cet ajout ne touche pas au stock réel du magasin.</div>' : ''}` : ''}
    <div class="inv-alert request">${icon('alert-triangle', 20)}<div class="grow">
      <b>Rapport à la direction</b>
      <p>Saisissez ou scannez la référence, choisissez le coloris pour un article à gamme, puis la quantité trouvée en plus. La direction contrôle les achats et les ventes avant de modifier le stock Sage.</p>
    </div></div>
    <div class="depot-card"><label for="addDepot">Dépôt :</label><select id="addDepot">${state.me.depots.map((d) => `<option ${d === a.depot ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div>
    <div class="row">
      <div class="search">${icon('search', 19)}<input id="addCode" class="field" placeholder="Réf, désignation ou code-barres" value="${esc(addSearch.q)}" autocomplete="off" enterkeyhint="search" aria-label="Rechercher un article par référence, désignation ou code-barres"></div>
      <button class="btn amber square" data-act="add-scan" aria-label="Scanner avec la caméra">${icon('qr-code', 22)}</button>
    </div>
    <div id="addResults" class="stack"></div>
    ${a.lines.length ? a.lines.map((l, i) => `<article class="item${l.noPu ? ' recount' : ''}">
      <div class="row between" style="align-items:flex-start;gap:8px">
        <div class="grow">
          <div class="row wrap" style="gap:5px"><span class="tag">${esc(l.ref)}</span>${l.gammeLabel ? `<span class="chip blue">Coloris ${esc(l.gammeLabel)}</span>` : ''}${l.noPu ? '<span class="chip red">Sans PU HT · alerte direction</span>' : ''}</div>
          <h3>${esc(l.name)}</h3>
        </div>
        <span class="gap-badge pos">+${fmtQty(l.qty)}</span>
      </div>
      <div class="row between" style="margin-top:8px">
        <button class="icon-mini" data-act="add-del" data-i="${i}" aria-label="Retirer ${esc(l.ref)}">${icon('trash-2', 14)}</button>
        <div class="qty"><button data-act="add-step" data-i="${i}" data-step="-1" aria-label="Moins">−</button><input type="number" inputmode="numeric" min="1" step="1" value="${l.qty}" data-act="add-set" data-i="${i}" aria-label="Quantité ajoutée pour ${esc(l.ref)}"><button data-act="add-step" data-i="${i}" data-step="1" aria-label="Plus">+</button></div>
      </div>
    </article>`).join('') : `<div class="empty">${icon('boxes', 28)}<p>Aucun article. Saisissez une référence puis Entrée, ou scannez.</p></div>`}
    <div class="dark-footer">
      <div class="row between small"><span>Articles / quantité ajoutée :</span><b class="mono">${a.lines.length} / +${fmtQty(qty)}</b></div>
      ${noPu ? `<div class="row between small" style="color:#fcd34d"><span>Sans PU HT (alerte direction)</span><b class="mono">${noPu}</b></div>` : ''}
      <input id="addComment" class="field" placeholder="Commentaire (ex. carton retrouvé en réserve)" value="${esc(a.comment)}" aria-label="Commentaire pour la direction">
      <button class="btn amber block" data-act="add-submit" ${a.lines.length ? '' : 'disabled'}>${icon('send', 16)} Envoyer le rapport à la Direction</button>
    </div>
  </section>`;
  const input = $('#addCode');
  // Frappe : recherche par référence ou désignation ; Entrée (douchette) : article exact, sinon résultats de recherche.
  input.addEventListener('input', () => { clearTimeout(addSearchTimer); addSearchTimer = setTimeout(() => runAddSearch(input.value), 300); });
  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(addSearchTimer);
    const code = input.value.trim();
    if (!code) return;
    if (!(await askAddition(code, { quiet: true }))) runAddSearch(code);
  });
  renderAddResults();
  $('#addDepot').addEventListener('change', (e) => { a.depot = e.target.value; saveAddition(); if (addSearch.q.length >= 2) runAddSearch(addSearch.q); });
  $('#addComment').addEventListener('input', (e) => { a.comment = e.target.value; saveAddition(); });
  if (!matchMedia('(pointer:coarse)').matches) input.focus();
}
// Résultats de recherche : un article sans gamme = une ligne ; un article à gamme = un bouton par coloris (stock du dépôt).
const addSearch = { q: '', rows: [], loading: false, error: '' };
let addSearchTimer;
async function runAddSearch(q) {
  addSearch.q = q.trim();
  if (addSearch.q.length < 2) { addSearch.rows = []; addSearch.error = ''; renderAddResults(); return; }
  addSearch.loading = true;
  renderAddResults();
  const asked = addSearch.q;
  try {
    const out = await api(`/additions/search?q=${encodeURIComponent(asked)}&depot=${encodeURIComponent(state.adding.depot)}&database=${encodeURIComponent(state.adding.database)}`);
    if (asked !== addSearch.q) return;
    addSearch.rows = out.rows;
    addSearch.error = '';
  } catch (e) { addSearch.error = e.message; }
  addSearch.loading = false;
  renderAddResults();
}
function renderAddResults() {
  const box = $('#addResults');
  if (!box) return;
  if (addSearch.q.length < 2) { box.innerHTML = ''; return; }
  if (addSearch.loading && !addSearch.rows.length) { box.innerHTML = '<p class="muted small" style="margin:0">Recherche dans Sage…</p>'; return; }
  if (addSearch.error) { box.innerHTML = `<p class="small" style="margin:0;color:var(--red)">${esc(addSearch.error)}</p>`; return; }
  if (!addSearch.rows.length) { box.innerHTML = '<p class="muted small" style="margin:0">Aucun article suivi en stock ne correspond.</p>'; return; }
  box.innerHTML = `<div class="row between"><span class="lbl" style="margin:0">${addSearch.rows.length} résultat(s)</span><button class="link-btn" data-act="add-clear">Effacer</button></div>` + addSearch.rows.map((r) => `<article class="item">
    <div class="row between" style="align-items:flex-start;gap:8px">
      <div class="grow">
        <div class="row wrap" style="gap:5px"><span class="tag">${esc(r.ref)}</span>${r.family ? `<span class="chip green">${esc(r.family)}</span>` : ''}${r.hasPuHt ? '' : '<span class="chip red">Sans PU HT</span>'}${r.gamme ? `<span class="chip blue">${r.gammes.length} coloris</span>` : ''}</div>
        <h3>${esc(r.name)}</h3>
        <p class="muted small" style="margin:2px 0 0">Stock ${esc(state.adding.depot)} : <b>${fmtQty(r.stock)}</b></p>
      </div>
      ${r.gamme ? '' : `<button class="btn primary sm" data-act="add-pick" data-ref="${esc(r.ref)}">${icon('file-plus-2', 14)}Ajouter</button>`}
    </div>
    ${r.gamme ? `<div class="row wrap" style="gap:6px;margin-top:8px">${r.gammes.map((g) => `<button class="btn soft sm" data-act="add-pick" data-ref="${esc(r.ref)}" data-g="${g.no}" aria-label="Ajouter ${esc(r.ref)} coloris ${esc(g.label)}">${esc(g.label)} <span class="muted">· ${fmtQty(g.stock)}</span></button>`).join('')}</div>` : ''}
  </article>`).join('');
}

// Fenêtre de saisie : article lu dans Sage, coloris obligatoire pour un article à gamme, quantité.
// Renvoie true si l'article a été trouvé (quiet : pas de message si introuvable, la page bascule sur la recherche).
async function askAddition(code, { fromCamera = false, gammeNo = null, quiet = false } = {}) {
  const a = state.adding;
  let info;
  try { info = await api(`/additions/lookup?code=${encodeURIComponent(code)}&depot=${encodeURIComponent(a.depot)}&database=${encodeURIComponent(a.database)}`); } catch (e) {
    if (!(quiet && e.status === 404)) { beep(false); toast(e.message, 'err'); }
    return e.status !== 404;
  }
  beep(true);
  // Article choisi : la recherche disparaît, il ne reste derrière la fenêtre que la liste à ajouter.
  clearTimeout(addSearchTimer);
  Object.assign(addSearch, { q: '', rows: [], loading: false, error: '' });
  const codeInput = $('#addCode');
  if (codeInput) codeInput.value = '';
  renderAddResults();
  const st = { qty: 1, gammeNo: gammeNo || info.gammeNo || (info.gammes.length === 1 ? info.gammes[0].no : null) };
  const m = modal({
    title: `<span class="mono">${esc(info.ref)}</span> · quantité ajoutée`,
    body: `<p style="margin:0 0 4px;font-weight:700">${esc(info.name)}</p>
      <p class="muted small" style="margin:0 0 12px">${esc(info.family)}${info.family ? ' · ' : ''}Stock ${esc(info.depot)} : <b>${fmtQty(info.stock)}</b></p>
      ${info.hasPuHt ? '' : `<div class="inv-alert" style="margin-bottom:12px;border-color:#fecdd3;background:#fff1f2;color:#9f1239">${icon('alert-triangle', 18)}<div><b>Pas de PU HT dans Sage</b><p>Vous pouvez l'ajouter : la ligne est envoyée en alerte à la direction, qui renseignera le prix avant toute modification du stock.</p></div></div>`}
      ${info.gamme ? `<label class="lbl" for="addGamme">Coloris <span style="color:var(--red)">*</span></label>
        <select id="addGamme" class="field"><option value="">Choisir le coloris…</option>${info.gammes.map((g) => `<option value="${g.no}" ${g.no === st.gammeNo ? 'selected' : ''}>${esc(g.label)} · stock ${fmtQty(g.stock)}</option>`).join('')}</select>` : ''}
      <label class="lbl" for="addQty" style="margin-top:12px">Quantité à ajouter</label>
      <div class="qty big-qty" style="margin:6px 0 4px">
        <button type="button" data-step="-1" aria-label="Moins">−</button>
        <input id="addQty" type="number" inputmode="numeric" min="1" step="1" value="1" aria-label="Quantité">
        <button type="button" data-step="1" aria-label="Plus">+</button>
      </div>`,
    foot: '<button class="btn soft" data-close>Annuler</button><button class="btn primary" data-ok>Ajouter à la liste</button>',
  });
  const qtyInput = m.el.querySelector('#addQty');
  const gammeSel = m.el.querySelector('#addGamme');
  qtyInput.addEventListener('input', () => { st.qty = Math.max(1, Math.round(Number(qtyInput.value) || 1)); });
  gammeSel?.addEventListener('change', () => { st.gammeNo = Number(gammeSel.value) || null; });
  m.el.addEventListener('click', (e) => {
    const step = e.target.closest('[data-step]');
    if (step) { st.qty = Math.max(1, st.qty + Number(step.dataset.step)); qtyInput.value = st.qty; }
  });
  const submit = () => {
    if (info.gamme && !st.gammeNo) { toast('Choisissez le coloris.', 'err'); gammeSel?.focus(); return; }
    const gamme = info.gammes.find((g) => g.no === st.gammeNo);
    const same = a.lines.find((l) => l.ref === info.ref && (l.gammeNo || null) === (st.gammeNo || null));
    if (same) same.qty += st.qty;
    else a.lines.push({ code: info.ref, ref: info.ref, name: info.name, gammeNo: st.gammeNo || null, gammeLabel: gamme?.label || '', qty: st.qty, noPu: !info.hasPuHt });
    saveAddition();
    m.close();
    toast(info.hasPuHt ? `${info.ref}${gamme ? ` ${gamme.label}` : ''} : +${st.qty}` : `${info.ref} sans PU HT : la direction sera alertée.`, info.hasPuHt ? 'ok' : 'err');
    renderAddition();
    if (fromCamera) document.querySelector('[data-act="add-scan"]')?.click();
  };
  qtyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  m.el.querySelector('[data-ok]').addEventListener('click', submit);
  setTimeout(() => { if (info.gamme && !st.gammeNo) gammeSel.focus(); else { qtyInput.focus(); qtyInput.select(); } }, 30);
  return true;
}
// Changer de base vide la liste : les articles et coloris ont été lus dans l'autre base.
async function switchAdditionDatabase(db) {
  const a = state.adding;
  if (!a || db === a.database) return;
  if (a.lines.length && !(await confirmBox({ title: `Passer sur ${esc(db)}`, html: `<p style="margin-top:0">Les ${a.lines.length} article(s) saisi(s) dans ${esc(a.database)} seront retirés de la liste.</p>`, okLabel: 'Changer de base', okClass: 'amber' }))) return;
  a.database = db;
  a.lines = [];
  saveAddition();
  renderAddition();
  if (addSearch.q.length >= 2) runAddSearch(addSearch.q);
}
async function submitAddition() {
  const a = state.adding;
  const qty = a.lines.reduce((s, l) => s + l.qty, 0);
  const noPu = a.lines.filter((l) => l.noPu);
  const ok = await confirmBox({
    title: 'Envoyer le rapport à la direction',
    html: `<p style="margin-top:0">Base <b>${esc(a.database)}</b> · dépôt <b>${esc(a.depot)}</b> · ${a.lines.length} article(s) · <b>+${fmtQty(qty)}</b> unité(s).</p>
      ${noPu.length ? `<div class="card warn small"><b>${noPu.length} article(s) sans PU HT</b> (${esc(noPu.map((l) => l.ref).join(', '))}) : signalés en alerte à la direction.</div>` : ''}
      <p class="small muted">Le stock Sage n'est modifié qu'après le contrôle et la validation de la direction.</p>`,
    okLabel: `${icon('send', 15)} Envoyer`,
    okClass: 'amber',
  });
  if (!ok) return;
  try {
    const out = await api('/additions', { method: 'POST', body: { database: a.database, depot: a.depot, comment: a.comment, lines: a.lines.map((l) => ({ code: l.code, gammeNo: l.gammeNo, qty: l.qty })) } });
    save(ADDITION_KEY, null);
    state.adding = null;
    toast(out.noPuRefs?.length ? `${out.number} envoyé · ${out.noPuRefs.length} article(s) sans PU HT signalé(s) à la direction.` : `${out.number} envoyé à la direction.`);
    await refreshList();
    setTab('suivi');
  } catch (e) { toast(e.message, 'err'); }
}
async function openInventory(id) {
  try {
    await flushCounts();
    try {
      const inv = await api(`/${id}`, { timeout: COUNT_TIMEOUT_MS });
      // Comptages pas encore partis (serveur coupé pendant l'envoi) : réappliqués à la lecture du serveur.
      state.current = { ...rebase(inv, myPending(id)), serverUpdatedAt: inv.updatedAt };
      keepCurrent();
    } catch (e) {
      if (!isOffline(e)) throw e;
      const kept = await loadInventory(id);
      if (!kept) throw new Error('Hors ligne : cette demande n’est pas encore enregistrée sur l’appareil. Ouvrez-la une fois avec le réseau.');
      state.current = kept;
      toast('Hors ligne : comptez normalement, les quantités seront envoyées au retour du réseau.');
    }
    state.filter = state.current.lines.some((l) => l.counted === null) ? 'todo' : 'all';
    state.lineQuery = '';
    Object.assign(invSearch, { q: '', rows: [], loading: false, error: '' });
    if (state.tab !== 'inventaires') setTab('inventaires');
    else render();
  } catch (e) { toast(e.message, 'err'); }
}
function startFree() {
  const depots = state.me.depots || [];
  const m = modal({
    title: 'Comptage libre',
    body: `<p class="small muted" style="margin-top:0">Pour compter un rayon sans demande de la direction : les articles s'ajoutent au fur et à mesure du scan.</p>
      <label class="lbl" for="freeDepot">Dépôt</label><select id="freeDepot" class="field">${depots.map((d) => `<option>${esc(d)}</option>`).join('')}</select>
      <label class="lbl" for="freeNote" style="margin-top:12px">Zone / commentaire</label><input id="freeNote" class="field" placeholder="ex. Rayon luminaires, allée 3">`,
    foot: '<button class="btn soft" data-close>Annuler</button><button class="btn primary" data-ok>Ouvrir</button>',
  });
  m.el.querySelector('[data-ok]').addEventListener('click', async () => {
    try {
      const inv = await api('/free', { method: 'POST', body: { depot: m.el.querySelector('#freeDepot').value, note: m.el.querySelector('#freeNote').value } });
      m.close();
      await refreshList();
      openInventory(inv.id);
    } catch (e) { toast(e.message, 'err'); }
  });
}

// ── Écran de comptage (« Saisie d'Inventaire » de la maquette) ───────────────
// Stock théorique affiché seulement hors comptage à l'aveugle : figé au premier comptage,
// sinon stock Sage à la création de la demande.
const theoOf = (l) => (l.theoAtCount ?? l.stockAtRequest ?? null);
function gapBadge(l) {
  const theo = theoOf(l);
  if (l.counted === null || theo === null) return '';
  const gap = Math.round((l.counted - theo) * 100) / 100;
  if (!gap) return '<span class="gap-badge zero">Écart : 0</span>';
  return `<span class="gap-badge ${gap > 0 ? 'pos' : 'neg'}">${gap > 0 ? '+' : ''}${fmtQty(gap)}</span>`;
}
function renderCount() {
  const inv = state.current;
  const editable = inv.status === 'open';
  view.innerHTML = `<section class="stack">
    <button class="btn soft sm" data-act="back" style="align-self:flex-start">← Demandes d’inventaire</button>
    ${inventoryHeader()}
    <div class="inv-alert request">${icon('alert-triangle', 20)}<div class="grow">
      <b>${inv.scope?.type === 'free' ? 'Comptage libre' : 'Demande d’inventaire Direction'} · ${esc(inv.number)}</b>
      <p>${esc(scopeLabel(inv))}${inv.note ? `<br>${esc(inv.note)}` : ''}</p>
      ${inv.blind ? '<p class="meta">Comptage à l’aveugle : comptez ce que vous voyez, sans regarder le stock.</p>' : ''}
    </div></div>
    ${editable ? `<div class="row">
      <div class="search">${icon('search', 19)}<input id="scan" class="field" placeholder="Filtrer l'inventaire (réf, nom...) ou scanner" value="${esc(state.lineQuery)}" autocomplete="off" autocapitalize="characters" enterkeyhint="done" aria-label="Filtrer ou scanner une référence"></div>
      <button class="btn amber square" data-act="scan-count" aria-label="Scanner avec la caméra">${icon('qr-code', 22)}</button>
    </div>
    <div id="invResults" class="stack" style="gap:8px"></div>` : '<div class="inv-alert">Inventaire envoyé à la direction : il n’est plus modifiable.</div>'}
    <div class="depot-card"><span>Dépôt à inventorier :</span><b>${esc(inv.depot)}</b></div>
    <div id="pendingCount" role="status" aria-live="polite"></div>
    <div class="stock-filters">${[['todo', 'À compter'], ['done', 'Comptés'], ['all', 'Tous']].map(([k, l]) => `<button data-act="filter" data-f="${k}" class="${state.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div id="lines"></div>
    ${editable ? `<div class="dark-footer">
      <div class="row between small"><span>Total articles contrôlés :</span><b class="mono" id="sumTxt"></b></div>
      <div class="progress" style="background:#334155"><span id="prog" style="width:0"></span></div>
      <button class="btn amber block" data-act="submit">${icon('shield-alert', 16)} Envoyer à la Direction pour Validation</button>
    </div>` : ''}
  </section>`;
  const scan = $('#scan');
  if (scan) {
    // Saisie libre = filtre des lignes + recherche Sage par référence ou désignation ;
    // Entrée (douchette) = référence ou code-barres exact, sinon résultats de recherche.
    scan.addEventListener('input', () => {
      state.lineQuery = scan.value;
      renderLines();
      clearTimeout(invSearchTimer);
      invSearchTimer = setTimeout(() => runInvSearch(scan.value), 300);
    });
    scan.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(invSearchTimer);
      const code = scan.value.trim();
      if (!code) { renderLines(); return; }
      if (!(await askQuantity(code, { quiet: true }))) runInvSearch(code);
    });
    if (!matchMedia('(pointer:coarse)').matches) scan.focus();
  }
  renderLines();
  renderInvResults();
}
// Recherche Sage depuis la saisie d'inventaire (même recherche que l'ajout de quantité, dépôt de l'inventaire).
// L'inventaire compte par référence : un bouton « Compter » par article, coloris confondus.
const invSearch = { q: '', rows: [], loading: false, error: '' };
let invSearchTimer;
async function runInvSearch(q) {
  invSearch.q = q.trim();
  if (invSearch.q.length < 2) { Object.assign(invSearch, { rows: [], error: '' }); renderInvResults(); return; }
  invSearch.loading = true;
  renderInvResults();
  const asked = invSearch.q;
  try {
    let rows;
    try {
      rows = (await api(`/additions/search?q=${encodeURIComponent(asked)}&depot=${encodeURIComponent(state.current.depot)}`, { timeout: COUNT_TIMEOUT_MS })).rows;
    } catch (e) {
      // Sans réseau : catalogue de l'appareil.
      rows = isOffline(e) ? await searchCatalog(asked) : null;
      if (!rows) throw e;
    }
    if (asked !== invSearch.q) return;
    invSearch.rows = rows;
    invSearch.error = '';
  } catch (e) { invSearch.error = e.message; }
  invSearch.loading = false;
  renderInvResults();
}
function clearInvSearch() {
  clearTimeout(invSearchTimer);
  Object.assign(invSearch, { q: '', rows: [], loading: false, error: '' });
  state.lineQuery = '';
  const scan = $('#scan');
  if (scan) scan.value = '';
  renderInvResults();
  renderLines();
}
function renderInvResults() {
  const box = $('#invResults');
  if (!box) return;
  if (invSearch.q.length < 2) { box.innerHTML = ''; return; }
  if (invSearch.loading && !invSearch.rows.length) { box.innerHTML = '<p class="muted small" style="margin:0">Recherche dans Sage…</p>'; return; }
  if (invSearch.error) { box.innerHTML = `<p class="small" style="margin:0;color:var(--red)">${esc(invSearch.error)}</p>`; return; }
  if (!invSearch.rows.length) { box.innerHTML = '<p class="muted small" style="margin:0">Aucun article Sage ne correspond.</p>'; return; }
  const inScope = new Set(state.current.lines.map((l) => l.ref));
  box.innerHTML = `<div class="row between"><span class="lbl" style="margin:0">${invSearch.rows.length} article(s) dans Sage</span><button class="link-btn" data-act="inv-search-clear">Effacer</button></div>` + invSearch.rows.map((r) => `<article class="item">
    <div class="row between" style="align-items:center;gap:8px">
      <div class="grow">
        <div class="row wrap" style="gap:5px"><span class="tag">${esc(r.ref)}</span>${r.family ? `<span class="chip green">${esc(r.family)}</span>` : ''}${r.gamme ? `<span class="chip blue">${r.gammes.length} coloris</span>` : ''}${inScope.has(r.ref) ? '<span class="chip">Dans l’inventaire</span>' : ''}</div>
        <h3>${esc(r.name)}</h3>
      </div>
      <button class="btn primary sm" data-act="inv-pick" data-ref="${esc(r.ref)}">${icon('plus', 14)}Compter</button>
    </div>
  </article>`).join('');
}
// Comptages de cet inventaire pas encore reçus par le serveur.
function renderPendingCount() {
  const box = $('#pendingCount');
  if (!box || !state.current) return;
  const n = myPending(state.current.id).length;
  box.innerHTML = n ? `<div class="card warn small offline-note">${icon('clock', 16)}<span><b>${n} comptage(s) en attente d’envoi</b> : enregistrés sur l’appareil, envoyés automatiquement dès que le serveur répond.</span></div>` : '';
}
function renderLines() {
  const inv = state.current;
  const box = $('#lines');
  if (!box || !inv) return;
  renderPendingCount();
  const q = state.lineQuery.trim().toUpperCase();
  const counted = inv.lines.filter((l) => l.counted !== null).length;
  const pct = inv.lines.length ? Math.round((counted / inv.lines.length) * 100) : 0;
  if ($('#prog')) $('#prog').style.width = `${pct}%`;
  if ($('#sumTxt')) $('#sumTxt').textContent = `${counted} / ${inv.lines.length}`;
  let lines = inv.lines.filter((l) => (state.filter === 'todo' ? l.counted === null : state.filter === 'done' ? l.counted !== null : true));
  if (q) lines = lines.filter((l) => `${l.ref} ${l.name} ${l.barcode} ${l.family}`.toUpperCase().includes(q));
  // Recomptages demandés par la direction en premier.
  lines.sort((a, b) => Number(b.recount) - Number(a.recount));
  if (!lines.length) {
    const msg = state.filter === 'todo' && !q && inv.lines.length ? 'Tout est compté. Vérifiez puis envoyez à la direction.'
      : !inv.lines.length ? 'Scannez le premier article du rayon.' : 'Aucun article ne correspond à la recherche.';
    box.innerHTML = `<div class="empty">${icon('check-circle-2', 26)}<p>${msg}</p></div>`;
    return;
  }
  const editable = inv.status === 'open';
  box.innerHTML = lines.slice(0, MAX_LINES_SHOWN).map((l) => {
    const theo = theoOf(l);
    return `<article class="item count-line${l.counted !== null ? ' done' : ''}${l.recount ? ' recount' : ''}" data-ref="${esc(l.ref)}">
      <div class="row between" style="align-items:flex-start;gap:8px">
        <div class="grow">
          <div class="row wrap" style="gap:5px"><span class="tag">${esc(l.ref)}</span>${l.recount ? '<span class="chip amber">À recompter</span>' : ''}${l.extra ? '<span class="chip blue">Ajouté</span>' : ''}${l.pending ? '<span class="chip amber">En attente d’envoi</span>' : ''}</div>
          <h3>${esc(l.name)}</h3>
        </div>
        ${inv.blind ? '' : gapBadge(l)}
      </div>
      <div class="count-row">
        <span class="small muted">${inv.blind ? (l.countedBy ? `Compté par ${esc(l.countedBy)}` : 'À compter') : `Stock Théorique Sage : <b class="mono">${theo === null ? '—' : fmtQty(theo)}</b>`}
          <br>${l.unitsPerPack ? `Carton de ${l.unitsPerPack}` : 'Carton : non renseigné'}</span>
        <div class="row" style="gap:6px">
          ${editable ? `<button class="icon-mini pack-btn" data-act="qty-dialog" data-ref="${esc(l.ref)}" aria-label="Saisir en unités ou cartons pour ${esc(l.ref)}" title="Unités / cartons">${icon('boxes', 15)}</button>` : ''}
          ${editable && (l.localOnly || state.me.permissions.includes('inventory.uncount')) && (l.extra || inv.scope.type === 'free') ? `<button class="icon-mini" data-act="remove" data-ref="${esc(l.ref)}" aria-label="Retirer ${esc(l.ref)}">${icon('trash-2', 14)}</button>` : ''}
          <div class="qty">
            <button data-act="minus" data-ref="${esc(l.ref)}" ${editable ? '' : 'disabled'} aria-label="Moins un">−</button>
            <input type="number" inputmode="numeric" min="0" step="1" value="${l.counted ?? ''}" placeholder="—" data-act="set" data-ref="${esc(l.ref)}" ${editable ? '' : 'disabled'} aria-label="Quantité comptée pour ${esc(l.ref)}">
            <button data-act="plus" data-ref="${esc(l.ref)}" ${editable ? '' : 'disabled'} aria-label="Plus un">+</button>
          </div>
        </div>
      </div>
    </article>`;
  }).join('') + (lines.length > MAX_LINES_SHOWN ? `<p class="muted small" style="text-align:center">${lines.length - MAX_LINES_SHOWN} autres lignes : filtrez ou scannez.</p>` : '');
}
// Comptage envoyé au serveur ; sans réseau (ou si des comptages attendent déjà, pour garder l'ordre),
// appliqué sur l'appareil et mis en file d'attente avec le même identifiant : jamais compté deux fois.
async function countCode(code, change) {
  const inv = state.current;
  if (!inv || inv.status !== 'open') return;
  const opId = newOpId();
  const countedAt = new Date().toISOString();
  let line;
  try {
    if (myPending(inv.id).length || navigator.onLine === false) throw Object.assign(new Error('file'), { offline: true });
    const out = await api(`/${inv.id}/count`, { method: 'POST', body: { code, ...change, opId, countedAt }, timeout: COUNT_TIMEOUT_MS });
    line = out.line;
    const idx = inv.lines.findIndex((l) => l.ref === line.ref);
    if (idx >= 0) inv.lines[idx] = line;
    else inv.lines.push(line);
  } catch (e) {
    if (!isOffline(e)) { beep(false); toast(e.message, 'err'); renderLines(); return; }
    line = await countOffline(inv, code, change, { opId, countedAt });
    if (!line) { renderLines(); return; }
  }
  keepCurrent();
  beep(true);
  if (change.delta > 0 && state.filter === 'todo') {
    // Le scan affiche la ligne comptée même si le filtre « À compter » la masquerait.
    state.filter = 'all';
    document.querySelectorAll('[data-act="filter"]').forEach((b) => b.classList.toggle('on', b.dataset.f === state.filter));
  }
  renderLines();
  const el = document.querySelector(`#lines [data-ref="${CSS.escape(line.ref)}"]`);
  if (el) { el.classList.add('flash'); if (change.delta > 0) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  if (change.delta > 0) toast(`${line.ref} · ${fmtQty(line.counted)} compté(s)${line.pending ? ' · en attente d’envoi' : ''}`);
}
// Comptage sur l'appareil : article de l'inventaire, sinon article du catalogue local (ajouté à l'inventaire).
async function countOffline(inv, code, change, { opId, countedAt }) {
  const c = String(code || '').trim().toUpperCase();
  const known = inv.lines.some((l) => l.ref === c || (l.barcode && l.barcode.toUpperCase() === c));
  const found = known ? null : await catalogArticle(c);
  const article = found ? { ref: found.ref, name: found.name, barcode: found.barcode || '', family: found.family || '' } : null;
  const by = state.me.displayName || state.me.username;
  const r = applyLocal(inv, c, change, { article, by, at: countedAt });
  if (r.error) { beep(false); toast(r.error, 'err'); return null; }
  countQueue.push({ opId, invId: inv.id, user: state.me.username, by, code: r.line.ref, ...change, countedAt, ...(r.line.localOnly ? { article } : {}) });
  scheduleFlush();
  return r.line;
}

// ── Envoi des comptages en attente ──────────────────────────────────────────
// Au démarrage, au retour du réseau, toutes les 20 s tant qu'il en reste, et à l'ouverture d'un inventaire.
let flushing = null;
let flushTimer = null;
function scheduleFlush(ms = 1500) { clearTimeout(flushTimer); flushTimer = setTimeout(() => flushCounts(), ms); }
function flushCounts() {
  if (flushing) return flushing;
  if (!state.me || !countQueue.pending({ user: state.me.username }).length) return Promise.resolve();
  flushing = (async () => {
    const touched = new Set();
    const out = await flushOps(countQueue, {
      user: state.me.username,
      send: (op) => api(`/${op.invId}/count`, { method: 'POST', timeout: COUNT_TIMEOUT_MS,
        body: { code: op.code, delta: op.delta, set: op.set, opId: op.opId, countedAt: op.countedAt } }),
      onApplied: (op, res) => {
        touched.add(op.invId);
        // Ligne du serveur (stock théorique relevé, etc.) dès qu'il ne reste plus de comptage en attente pour elle.
        const inv = state.current;
        if (inv?.id !== op.invId || !res?.line || myPending(op.invId).some((o) => o.code === op.code)) return;
        const idx = inv.lines.findIndex((l) => l.ref === res.line.ref);
        if (idx >= 0) inv.lines[idx] = res.line; else inv.lines.push(res.line);
      },
    });
    if (out.sent) toast(`${out.sent} comptage(s) hors ligne envoyé(s) au serveur.`);
    // Refus (inventaire envoyé entre-temps, article inconnu de Sage…) : un seul message, articles nommés.
    if (out.rejected.length) {
      const refs = [...new Set(out.rejected.map((r) => r.op.code))];
      toast(`${out.rejected.length} comptage(s) hors ligne refusé(s) (${refs.slice(0, 4).join(', ')}${refs.length > 4 ? '…' : ''}) : ${out.rejected[0].error.message}`, 'err');
    }
    // Inventaire ouvert : relu sur le serveur, avec ce qui attend encore (comptages refusés retirés).
    if (state.current && (touched.has(state.current.id) || out.rejected.length)) {
      try {
        const inv = await api(`/${state.current.id}`, { timeout: COUNT_TIMEOUT_MS });
        if (state.current?.id === inv.id) state.current = { ...rebase(inv, myPending(inv.id)), serverUpdatedAt: inv.updatedAt };
      } catch { /* relu au prochain envoi */ }
      keepCurrent();
    }
    if (state.current) renderLines(); else if (state.tab === 'inventaires' && !state.adding) render();
    if (myPending().length) scheduleFlush(20_000);
  })().finally(() => { flushing = null; });
  return flushing;
}
addEventListener('online', () => scheduleFlush(500));
async function offlineLookup(inv, code) {
  const c = String(code || '').trim().toUpperCase();
  const line = inv.lines.find((l) => l.ref === c || (l.barcode && l.barcode.toUpperCase() === c));
  const article = line ? null : await catalogArticle(c);
  const ref = line?.ref || article?.ref;
  if (!ref) return null;
  const inInv = line || inv.lines.find((l) => l.ref === ref);
  return { ref, name: inInv?.name || article?.name || ref, inScope: !!inInv, counted: inInv?.counted ?? null, unitsPerPack: inInv?.unitsPerPack ?? null, offline: true };
}
// Fenêtre de quantité au scan : unités ou cartons (information libre Sage « unités par colis »).
// Unités par colis vides : le vendeur peut les renseigner (enregistrées dans Sage) ; une valeur déjà
// renseignée ne se modifie qu'avec les droits direction (contrôlé aussi par le serveur).
// Renvoie true si l'article a été trouvé (quiet : pas de message si introuvable, la page bascule sur la recherche).
async function askQuantity(code, { fromCamera = false, quiet = false } = {}) {
  const inv = state.current;
  if (!inv || inv.status !== 'open') return true;
  let info;
  try { info = await api(`/${inv.id}/lookup?code=${encodeURIComponent(code)}`, { timeout: COUNT_TIMEOUT_MS }); } catch (e) {
    // Sans réseau : ligne de l'inventaire ou article du catalogue de l'appareil.
    if (isOffline(e)) info = await offlineLookup(inv, code);
    if (!info) {
      const notFound = e.status === 404 || isOffline(e);
      if (!(quiet && notFound)) { beep(false); toast(isOffline(e) ? `« ${code} » introuvable sur l’appareil (hors ligne).` : e.message, 'err'); }
      return !notFound;
    }
  }
  beep(true);
  // Article choisi : recherche et filtre effacés, il ne reste derrière la fenêtre que les lignes de l'inventaire.
  clearInvSearch();
  const canChangePack = state.me.permissions.some((p) => ['inventory.request', 'inventory.validate'].includes(p));
  const st = { unit: 'unit', qty: 1, editPack: !info.unitsPerPack };
  const m = modal({
    title: `<span class="mono">${esc(info.ref)}</span> · quantité comptée`,
    body: '<div id="qtyBody"></div>',
    foot: '<button class="btn soft" data-close>Annuler</button><button class="btn primary" data-ok>Ajouter au comptage</button>',
  });
  const body = m.el.querySelector('#qtyBody');
  const total = () => (st.unit === 'pack' ? st.qty * (info.unitsPerPack || 0) : st.qty);
  function draw() {
    const pack = info.unitsPerPack;
    body.innerHTML = `<p style="margin:0 0 4px;font-weight:700">${esc(info.name)}</p>
      <p class="muted small" style="margin:0 0 12px">${info.counted !== null ? `Déjà compté : <b>${fmtQty(info.counted)}</b> unité(s)` : 'Pas encore compté'}${info.inScope ? '' : ' · hors périmètre (sera ajouté)'}</p>
      <div class="seg qty-unit" role="group" aria-label="Unité de comptage">
        <button type="button" data-u="unit" class="${st.unit === 'unit' ? 'on' : ''}">Unités</button>
        <button type="button" data-u="pack" class="${st.unit === 'pack' ? 'on' : ''}" ${pack ? '' : 'disabled'}>Cartons</button>
      </div>
      <div class="qty big-qty" style="margin:12px 0 6px">
        <button type="button" data-step="-1" aria-label="Moins">−</button>
        <input id="qtyInput" type="number" inputmode="numeric" min="1" step="1" value="${st.qty}" aria-label="Quantité">
        <button type="button" data-step="1" aria-label="Plus">+</button>
      </div>
      <p id="qtyTotal" class="small" style="margin:0 0 12px"></p>
      <div class="pack-box">
        ${pack && !st.editPack
          ? `<span>1 carton = <b>${pack}</b> unité(s) <span class="muted">(fiche Sage)</span></span>${canChangePack ? '<button type="button" class="link-btn" data-pack-edit>Modifier</button>' : ''}`
          : `<label class="lbl" for="packInput">${pack ? 'Modifier les unités par carton' : 'Unités par carton non renseignées dans Sage'}</label>
             <div class="row"><input id="packInput" class="field" type="number" inputmode="numeric" min="1" step="1" placeholder="ex. 6" value="${pack || ''}"><button type="button" class="btn soft" data-pack-save>Enregistrer dans Sage</button></div>`}
      </div>`;
    const input = body.querySelector('#qtyInput');
    input.addEventListener('input', () => { st.qty = Math.max(1, Math.round(Number(input.value) || 1)); refreshTotal(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    refreshTotal();
  }
  function refreshTotal() {
    const line = body.querySelector('#qtyTotal');
    if (line) line.innerHTML = st.unit === 'pack' ? `${fmtQty(st.qty)} carton(s) × ${info.unitsPerPack} = <b>${fmtQty(total())} unité(s)</b>` : `<b>${fmtQty(total())} unité(s)</b> ajoutée(s)`;
  }
  async function savePack() {
    const v = body.querySelector('#packInput')?.value.trim();
    try {
      const out = await api(`/${inv.id}/lines/${encodeURIComponent(info.ref)}/pack`, { method: 'POST', body: { unitsPerPack: v } });
      info.unitsPerPack = out.unitsPerPack;
      const line = inv.lines.find((l) => l.ref === info.ref);
      if (line) line.unitsPerPack = out.unitsPerPack;
      st.editPack = false;
      st.unit = 'pack';
      toast(`${info.ref} : 1 carton = ${out.unitsPerPack} unité(s), enregistré dans Sage.`);
      draw();
      renderLines();
    } catch (e) { toast(e.message, 'err'); }
  }
  async function submit() {
    if (st.unit === 'pack' && !info.unitsPerPack) { toast('Renseignez d’abord les unités par carton.', 'err'); return; }
    const delta = total();
    m.close();
    await countCode(info.ref, { delta });
    if (fromCamera) document.querySelector('[data-act="scan-count"]')?.click();
  }
  body.addEventListener('click', (e) => {
    const u = e.target.closest('[data-u]');
    if (u && !u.disabled) { st.unit = u.dataset.u; draw(); return; }
    const step = e.target.closest('[data-step]');
    if (step) { st.qty = Math.max(1, st.qty + Number(step.dataset.step)); body.querySelector('#qtyInput').value = st.qty; refreshTotal(); return; }
    if (e.target.closest('[data-pack-edit]')) { st.editPack = true; draw(); return; }
    if (e.target.closest('[data-pack-save]')) savePack();
  });
  m.el.querySelector('[data-ok]').addEventListener('click', submit);
  draw();
  return true; // article trouvé : pas de recherche Sage en plus derrière la fenêtre
}

async function submitInventory() {
  // Les comptages en attente partent d'abord : la direction doit recevoir tout ce qui a été compté.
  if (myPending(state.current.id).length) await flushCounts();
  const inv = state.current;
  const waiting = myPending(inv.id).length;
  if (waiting) { toast(`${waiting} comptage(s) pas encore reçus par le serveur : envoyez à la direction quand le réseau sera revenu.`, 'err'); return; }
  const missing = inv.lines.filter((l) => l.counted === null).length;
  const ok = await confirmBox({
    title: 'Envoyer à la direction',
    html: `<p style="margin-top:0">${inv.lines.length - missing} article(s) compté(s) sur ${inv.lines.length}.</p>
      ${missing ? `<div class="card warn small"><b>${missing} article(s) non compté(s)</b> : ils seront signalés à la direction et ne modifieront pas le stock. Si un article est absent du rayon, saisissez 0.</div>` : ''}
      <p class="small muted">Après l'envoi, le comptage n'est plus modifiable. La direction contrôle les écarts avant d'ajuster Sage.</p>
      <label class="lbl" for="subComment">Commentaire (facultatif)</label><input id="subComment" class="field" placeholder="ex. Réserve non accessible">`,
    okLabel: '<i class="fa-solid fa-paper-plane"></i> Envoyer',
    okClass: 'amber',
  });
  if (!ok) return;
  try {
    const comment = document.getElementById('subComment')?.value || '';
    await api(`/${inv.id}/submit`, { method: 'POST', body: { comment } });
    dropInventory(inv.id);
    toast('Inventaire envoyé à la direction.');
    state.current = null;
    setTab('suivi');
  } catch (e) { toast(e.message, 'err'); }
}

// ── Étiquettes ───────────────────────────────────────────────────────────────
function saveLabels() { save(LABELS_KEY, state.labels); updateBadges(); }
// qty : nombre d'étiquettes ; set = remplace la quantité déjà dans la liste au lieu d'ajouter.
// gammeNo : coloris d'un article à gamme ; demandé s'il n'est pas connu (une ligne par coloris).
const sameLabel = (l, ref, gammeNo) => l.ref === ref && (l.gammeNo || null) === (gammeNo || null);
const colorisFields = (g) => (g ? { gammeNo: g.no, gammeLabel: g.label, code: g.code || '' } : {});
function pickColoris(a) {
  return new Promise((resolve) => {
    let picked = null;
    const m = modal({
      title: `<span class="mono">${esc(a.ref)}</span> · coloris`,
      body: `<p style="margin:0 0 10px;font-weight:700">${esc(a.name)}</p>
        <div class="row wrap" style="gap:8px">${a.gammes.map((g) => `<button type="button" class="btn ${g.no === a.scan?.gammeNo ? 'primary' : 'soft'}" data-coloris="${g.no}">${esc(g.label)} · ${fmtQty(Object.values(g.stocks || {}).reduce((s, n) => s + (Number(n) || 0), 0))}</button>`).join('')}</div>
        <p class="muted small" style="margin:10px 0 0">Le nombre indique le stock, tous dépôts.</p>`,
      foot: '<button class="btn soft" data-close>Annuler</button>',
      onClose: () => resolve(picked),
    });
    m.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-coloris]');
      if (!b) return;
      picked = a.gammes.find((g) => g.no === Number(b.dataset.coloris)) || null;
      m.close();
    });
  });
}
async function addLabel(ref, qty = 1, { set = false, gammeNo = null } = {}) {
  let a = state.search.rows.find((r) => r.ref === ref);
  if (!a) {
    try { a = (await findArticles(ref)).rows.find((r) => r.ref === ref); } catch (e) { toast(e.message, 'err'); return; }
  }
  if (!a) { toast(`${ref} introuvable.`, 'err'); return; }
  let g = null;
  if (a.gammes?.length) {
    g = a.gammes.find((x) => x.no === gammeNo) || await pickColoris(a);
    if (!g) return; // annulé
  }
  const title = g ? `${ref} ${g.label}` : ref;
  const noCode = g && !g.code ? ' · pas de code-barres pour ce coloris dans Sage : référence de l’article imprimée' : '';
  const existing = state.labels.find((l) => sameLabel(l, ref, g?.no) && !l.degriffe);
  if (existing) {
    existing.qty = set ? qty : (Number(existing.qty) || 0) + qty;
    Object.assign(existing, colorisFields(g));
    saveLabels();
    toast(`${title} : ${existing.qty} étiquette(s)${noCode}`, noCode ? 'err' : 'ok');
    return;
  }
  state.labels.push({ ref: a.ref, ...colorisFields(g), name: a.name, family: a.family, priceTtc: a.priceTtc, remisePct: a.remisePct, discountedTtc: a.discountedTtc, clearance: a.clearance === true, qty });
  saveLabels();
  toast(`${title} : ${qty} étiquette(s) ajoutée(s)${noCode}`, noCode ? 'err' : 'ok');
}
// ── Dégriffé : remise propre à un ou plusieurs exemplaires (abîmé, exposition…), en % ou en F ──
const degriffeName = (d) => (d?.expo ? 'Modèle d’expo' : 'Dégriffé');
const degriffeText = (d) => (d.mode === 'pct' ? `-${fmtQty(d.value)} %` : `-${fmtF(d.value)}`);
function degriffePriceHtml(l) {
  const r = applyDegriffe(l);
  return `<s>${fmtF(l.priceTtc)}</s><span class="deg-price">${fmtF(r.discountedTtc)}</span>`;
}
function openDegriffe(i) {
  const l = state.labels[i];
  if (!l) return;
  if (!(l.priceTtc > 0)) { toast('Prix de base non renseigné : impossible de dégriffer.', 'err'); return; }
  let mode = l.degriffe?.mode || 'pct';
  let expo = l.degriffe?.expo === true;
  const qtyMax = Math.max(1, Number(l.qty) || 1);
  const m = modal({
    title: 'Dégriffé ou modèle d’expo',
    body: `<p style="margin:0 0 4px"><b>${esc(l.name)}</b></p>
      <p class="muted small" style="margin:0 0 12px">Réf. ${esc(l.ref)}${l.gammeLabel ? ` · ${esc(l.gammeLabel)}` : ''} · prix de base ${fmtF(l.priceTtc)}${l.remisePct > 0 ? ` (la promotion Sage n’est pas cumulée)` : ''}</p>
      <label class="lbl">Mention sur l’étiquette</label>
      <div class="seg fill" role="group" aria-label="Mention sur l’étiquette" style="margin-bottom:12px">
        <button type="button" data-expo="0" aria-pressed="${!expo}" class="${expo ? '' : 'on'}">Dégriffé</button>
        <button type="button" data-expo="1" aria-pressed="${expo}" class="${expo ? 'on' : ''}">Modèle d’expo</button>
      </div>
      <label class="lbl">Remise</label>
      <div class="seg fill" role="group" aria-label="Type de remise">
        <button type="button" data-mode="pct" aria-pressed="${mode === 'pct'}" class="${mode === 'pct' ? 'on' : ''}">En %</button>
        <button type="button" data-mode="amount" aria-pressed="${mode === 'amount'}" class="${mode === 'amount' ? 'on' : ''}">En francs (F)</button>
      </div>
      <div class="deg-input"><input class="field" type="number" inputmode="decimal" min="0" step="any" id="degValue" value="${l.degriffe ? esc(l.degriffe.value) : ''}" placeholder="0" aria-label="Valeur de la remise"><span id="degUnit">${mode === 'pct' ? '%' : 'F'}</span></div>
      ${qtyMax > 1 && !l.degriffe ? `<label class="lbl" style="margin-top:12px" for="degQty">Exemplaires concernés (sur ${qtyMax})</label>
      <input class="field" type="number" inputmode="numeric" min="1" max="${qtyMax}" id="degQty" value="1">` : ''}
      <div class="deg-preview" id="degPreview"></div>`,
    foot: `${l.degriffe ? '<button class="btn soft" data-remove>Retirer la remise</button>' : '<button class="btn soft" data-close>Annuler</button>'}<button class="btn primary" data-ok>Appliquer</button>`,
  });
  const el = m.el;
  const valueOf = () => Number(String(el.querySelector('#degValue').value).replace(',', '.'));
  const valid = (v) => v > 0 && (mode === 'pct' ? v < 100 : v < l.priceTtc);
  const preview = () => {
    const v = valueOf();
    const box = el.querySelector('#degPreview');
    el.querySelector('#degUnit').textContent = mode === 'pct' ? '%' : 'F';
    if (!v) { box.innerHTML = ''; return; }
    if (!valid(v)) { box.innerHTML = `<span class="deg-err">${mode === 'pct' ? 'Indiquez un pourcentage entre 0 et 100.' : `La remise doit rester inférieure au prix (${fmtF(l.priceTtc)}).`}</span>`; return; }
    const r = applyDegriffe({ ...l, degriffe: { mode, value: v } });
    box.innerHTML = `<s>${fmtF(l.priceTtc)}</s> <b>${fmtF(r.discountedTtc)}</b> <span class="muted small">(-${fmtQty(r.remisePct)} %)</span>`;
  };
  el.querySelectorAll('[data-expo]').forEach((b) => b.addEventListener('click', () => {
    expo = b.dataset.expo === '1';
    el.querySelectorAll('[data-expo]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
  }));
  el.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    el.querySelectorAll('[data-mode]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    preview();
  }));
  el.querySelector('#degValue').addEventListener('input', preview);
  el.querySelector('[data-remove]')?.addEventListener('click', () => {
    delete l.degriffe;
    // Une ligne normale du même article existe déjà : les quantités sont regroupées.
    const twin = state.labels.find((x) => x !== l && sameLabel(x, l.ref, l.gammeNo) && !x.degriffe);
    if (twin) { twin.qty = (Number(twin.qty) || 0) + (Number(l.qty) || 0); state.labels.splice(state.labels.indexOf(l), 1); }
    saveLabels(); m.close(); renderLabels();
  });
  el.querySelector('[data-ok]').addEventListener('click', () => {
    const v = valueOf();
    if (!valid(v)) { preview(); el.querySelector('#degValue').focus(); return; }
    const degriffe = { mode, value: mode === 'pct' ? Math.round(v * 100) / 100 : Math.round(v), ...(expo ? { expo: true } : {}) };
    const n = Math.min(qtyMax, Math.max(1, Math.round(Number(el.querySelector('#degQty')?.value) || qtyMax)));
    if (!l.degriffe && n < qtyMax) {
      // Une partie seulement est dégriffée : nouvelle ligne juste en dessous, le reste garde son prix.
      l.qty = qtyMax - n;
      state.labels.splice(i + 1, 0, { ...l, qty: n, degriffe });
    } else l.degriffe = degriffe;
    saveLabels(); m.close(); renderLabels();
    toast(`${l.ref} : ${degriffeName(degriffe).toLowerCase()} ${degriffeText(degriffe)}`);
  });
  preview();
  setTimeout(() => el.querySelector('#degValue')?.focus(), 50);
}
// Prix et promotion Sage du jour pour chaque article de la liste (elle peut avoir été remplie avant la promo).
// Ligne d'une campagne : prix relu dans la campagne ; campagne terminée ou article retiré, retour au prix Sage.
async function refreshLabelPrices(rows) {
  const articles = new Map();
  const refs = [...new Set(rows.map((l) => l.ref))];
  const worker = async () => {
    for (let ref = refs.shift(); ref; ref = refs.shift()) {
      try { articles.set(ref, (await findArticles(ref)).rows.find((r) => r.ref === ref)); } catch { /* prix de la liste */ }
    }
  };
  const campaigns = new Map(); // id -> campagne relue, null si terminée ; absente : non relue (réseau), prix gardés
  const readAll = [...new Map(rows.filter((l) => l.campaign).map((l) => [l.campaign.id, l.campaign])).values()].map(async (c) => {
    if (isOver(c)) { campaigns.set(c.id, null); return; }
    try { campaigns.set(c.id, await readCampaign(c.id)); } catch (e) { if (e.status === 404) campaigns.set(c.id, null); }
  });
  await Promise.all([...Array.from({ length: 6 }, worker), ...readAll]);
  let reverted = 0;
  const fresh = (l) => {
    const a = articles.get(l.ref);
    const sage = a ? { ...l, ...colorisFields(l.gammeNo && a.gammes?.find((g) => g.no === l.gammeNo)), name: a.name, family: a.family } : l;
    if (l.campaign) {
      if (!campaigns.has(l.campaign.id)) return sage;
      const read = campaigns.get(l.campaign.id);
      const row = read?.labels.find((r) => r.ref === l.ref && r.remisePct > 0);
      if (row) return withCampaignPrice(sage, read.campaign, row);
      if (!a) return l; // prix Sage inconnu : rien à mettre à la place
      reverted += 1;
    }
    const { campaign: _campaign, ...rest } = sage;
    return a ? { ...rest, priceTtc: a.priceTtc, remisePct: a.remisePct, discountedTtc: a.discountedTtc, clearance: a.clearance === true } : l;
  };
  const done = rows.map(fresh);
  if (reverted) toast('Campagne terminée ou modifiée : prix Sage du jour repris pour les articles concernés.', 'err');
  const printed = new Set(rows.map((l) => l.ref));
  // Mêmes objets conservés : l'aperçu et l'impression Godex les suivent.
  for (const l of state.labels) {
    if (!printed.has(l.ref)) continue;
    const next = fresh(l);
    if (!next.campaign) delete l.campaign;
    Object.assign(l, next);
  }
  save(LABELS_KEY, state.labels);
  if (state.tab === 'etiquettes') renderLabels();
  return done;
}
// ── Charger une campagne : tous ses articles remisés d'un coup, aux prix validés ──
async function loadCampaignLabels(id, { onlyPromo = true } = {}) {
  const read = await readCampaign(id);
  const { labels, added, updated } = mergeCampaign(state.labels, read, { onlyPromo });
  state.labels = labels;
  saveLabels();
  if (state.tab === 'etiquettes') renderLabels();
  if (!added && !updated) toast(`${read.campaign.name} : aucun article remisé dans cette campagne.`, 'err');
  else toast(`${read.campaign.name} : ${added} article(s) ajouté(s)${updated ? `, ${updated} mis au prix de la campagne` : ''}`);
}
async function chooseCampaign() {
  const m = modal({ title: 'Charger une campagne', body: '<p class="muted small" style="margin:0" role="status">Lecture des campagnes…</p>', foot: '<button class="btn soft" data-close>Annuler</button>' });
  const body = m.el.querySelector('.modal-body');
  let list;
  try { list = await listCampaigns(); } catch (e) { body.innerHTML = `<p style="margin:0">${esc(e.message)}</p>`; return; }
  if (!list.length) { body.innerHTML = '<p style="margin:0">Aucune campagne en cours ou à venir. Une campagne apparaît ici dès que ses remises sont validées.</p>'; return; }
  body.innerHTML = `<p class="muted small" style="margin:0 0 10px">Ses articles s’ajoutent à la liste, une étiquette chacun, aux prix de la campagne.</p>
    <div class="lq-results">${list.map((c) => `<button type="button" data-campaign="${esc(c.id)}"><span class="grow"><b>${esc(c.name)}</b><span class="muted small">Du ${frDate(c.startDate)} au ${frDate(c.endDate)}${isUpcoming(c) ? ' · à venir' : ''}</span><small>${c.discounted} article(s) remisé(s) sur ${c.products}</small></span><i class="fa-solid fa-plus"></i></button>`).join('')}</div>
    <label class="small" style="display:flex;gap:8px;align-items:center;margin-top:12px"><input type="checkbox" id="campAll"> Ajouter aussi les articles sans remise</label>`;
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-campaign]');
    if (!b || b.disabled) return;
    const buttons = body.querySelectorAll('[data-campaign]');
    buttons.forEach((x) => { x.disabled = true; });
    try { await loadCampaignLabels(b.dataset.campaign, { onlyPromo: !body.querySelector('#campAll').checked }); m.close(); }
    catch (err) { toast(err.message, 'err'); buttons.forEach((x) => { x.disabled = false; }); }
  });
}
const campaignChip = (l) => (l.campaign ? `<span class="chip ${isUpcoming(l.campaign) ? 'amber' : 'blue'}" style="margin-left:6px;white-space:normal">${esc(l.campaign.name)}${isUpcoming(l.campaign) ? ` · dès le ${frDate(l.campaign.startDate)}` : ''}</span>` : '');
// Une ligne par campagne de la liste : période de validité des prix imprimés.
const campaignNotes = () => [...new Map(state.labels.filter((l) => l.campaign && !l.degriffe).map((l) => [l.campaign.id, l.campaign])).values()]
  .map((c) => `<p class="small" style="margin:8px 0 0"><b>${esc(c.name)}</b> : prix de la campagne, valables du ${frDate(c.startDate)} au ${frDate(c.endDate)}.${isUpcoming(c) ? ` Ne posez pas ces étiquettes avant le ${frDate(c.startDate)}.` : ''}</p>`).join('');
function logCampaignLabels(rows) {
  const counts = new Map();
  for (const l of rows) if (l.campaign) counts.set(l.campaign.id, (counts.get(l.campaign.id) || 0) + (Number(l.qty) || 0));
  for (const [id, n] of counts) if (n) logCampaignPrint(id, n).catch(() => {});
}
// Bouton étiquette d'une fiche Stock : imprimer tout le stock ou choisir la quantité.
// L'impression Godex est limitée à 99 étiquettes par référence (serveur).
const LABEL_MAX = 99;
async function chooseLabelQty(ref) {
  const a = state.search.rows.find((r) => r.ref === ref);
  if (!a) { addLabel(ref); return; }
  // Article à gamme : coloris d'abord (celui du scan est mis en avant), puis quantité sur le stock du coloris.
  const g = a.gammes?.length ? await pickColoris(a) : null;
  if (a.gammes?.length && !g) return;
  const stocks = g ? g.stocks : a.stocks;
  const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));
  const clamp = (n) => Math.min(LABEL_MAX, Math.max(1, Math.round(Number(n) || 1)));
  const depot = document.getElementById('sale-depot-' + ref)?.value || state.me.depots[0];
  const depotStock = whole(stocks?.[depot]);
  const allStock = state.me.depots.reduce((s, d) => s + whole(stocks?.[d]), 0);
  const already = Number(state.labels.find((l) => sameLabel(l, ref, g?.no) && !l.degriffe)?.qty) || 0;
  let qty = 1;
  const stockBtn = (n, label) => `<button type="button" class="btn ${n ? 'primary' : 'soft'}" data-stock="${Math.min(n, LABEL_MAX)}" ${n ? '' : 'disabled'} style="width:100%;justify-content:space-between;margin-bottom:8px">
      <span><i class="fa-solid fa-boxes-stacked"></i> ${label}</span><b>${n ? `${Math.min(n, LABEL_MAX)} étiquette(s)${n > LABEL_MAX ? ` (max, stock ${n})` : ''}` : 'stock 0'}</b></button>`;
  const m = modal({
    title: `<span class="mono">${esc(ref)}</span> · étiquettes`,
    body: `<p style="margin:0 0 4px;font-weight:700">${esc(a.name)}${g ? ` <span class="chip blue">${esc(g.label)}</span>` : ''}</p>
      <p class="muted small" style="margin:0 0 12px">${already ? `Déjà <b>${already}</b> dans la liste : la quantité sera remplacée.` : 'Combien d\'étiquettes imprimer ?'}</p>
      ${stockBtn(depotStock, `Tout le stock ${esc(depot)}`)}
      ${state.me.depots.length > 1 && allStock !== depotStock ? stockBtn(allStock, 'Tout le stock (tous dépôts)') : ''}
      <label class="lbl" for="labelQty" style="margin-top:8px">Ou choisir la quantité</label>
      <div class="qty big-qty" style="margin:6px 0 4px">
        <button type="button" data-step="-1" aria-label="Moins">−</button>
        <input id="labelQty" type="number" inputmode="numeric" min="1" max="${LABEL_MAX}" step="1" value="${qty}" aria-label="Nombre d'étiquettes">
        <button type="button" data-step="1" aria-label="Plus">+</button>
      </div>`,
    foot: '<button class="btn soft" data-close>Annuler</button><button class="btn primary" data-ok>Ajouter</button>',
  });
  const input = m.el.querySelector('#labelQty');
  const done = (n) => { m.close(); addLabel(ref, clamp(n), { set: true, gammeNo: g?.no }); };
  input.addEventListener('input', () => { qty = clamp(input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(qty); } });
  m.el.addEventListener('click', (e) => {
    const step = e.target.closest('[data-step]');
    if (step) { qty = clamp(qty + Number(step.dataset.step)); input.value = qty; return; }
    const st = e.target.closest('[data-stock]');
    if (st && !st.disabled) done(st.dataset.stock);
  });
  m.el.querySelector('[data-ok]').addEventListener('click', () => done(qty));
}
const barcodeRoll = () => ({ pageHeightMm: 23, labelHeightMm: 20, gapMm: 3, offsetXMm: 0, offsetYMm: 0, ...(state.labelOpt.roll || {}) });
// Code-barres 42,5 × 18 sur imprimante étiquettes : le serveur imprime sur la Godex réseau (Android ne sait pas l'imprimer).
// Format code-barres 42,5 × 18 : toujours imprimé par le serveur sur la Godex (planche ou rouleau, format du haut
// ou choisi pour l'article) ; les autres formats passent par l'aperçu (imprimante du compte ou fenêtre d'impression).
const labelFmtOf = (l) => (state.labelOpt.mode === 'sheet' && l.labelFormat) || state.labelOpt.formatId;
const godexItems = () => state.labels.filter((l) => labelFmtOf(l) === 'barcode' && Number(l.qty) > 0);
const godexPrint = () => godexItems().length > 0;
let godexBusy = false;
// Version de chaque exemplaire, choisie dans l'aperçu Godex : '' prix en cours, 'std' standard, 'np' sans prix.
// Exemplaires ajoutés ensuite : même version si tous les autres l'ont, sinon prix en cours.
function labelChoices(l) {
  const c = Array.isArray(l.choices) ? l.choices : [];
  const rest = c.length && c.every((x) => x === c[0]) ? c[0] : '';
  return Array.from({ length: Math.max(0, Math.round(Number(l.qty) || 0)) }, (_, k) => c[k] ?? rest);
}
const choicesText = (l) => {
  const c = labelChoices(l);
  return [['np', 'sans prix'], ['std', 'standard']].map(([k, t]) => { const n = c.filter((x) => x === k).length; return n ? (n === c.length ? t : `${n} ${t}`) : ''; }).filter(Boolean).join(' · ');
};
const godexLines = (items) => items.flatMap((l) => {
  const c = labelChoices(l);
  return ['', 'std', 'np'].map((k) => ({ k, qty: c.filter((x) => x === k).length })).filter((x) => x.qty)
    .map(({ k, qty }) => ({ ref: l.ref, ...(l.gammeNo ? { gammeNo: l.gammeNo } : {}), qty, ...(l.campaign && k !== 'np' ? { campaignId: l.campaign.id } : {}), ...(k === 'np' ? { noPrice: true } : l.degriffe ? { degriffe: l.degriffe } : k === 'std' ? { standard: true } : {}) }));
});
// Aperçu Godex : pastilles et choix global repris dans la liste, puis impression telle qu'affichée.
function previewGodex() {
  const items = godexItems();
  printLabels({
    rows: items.flatMap((l) => labelChoices(l).map((k) => ({ ...l, qty: 1, labelFormat: 'barcode', noPrice: k === 'np', standard: k === 'std', source: l }))),
    formatId: 'barcode', mode: 'roll', roll: barcodeRoll(), refresh: refreshLabelPrices,
    godex: {
      name: 'Godex',
      onChoice: (choices, copies) => {
        for (const l of items) l.choices = choices.filter((_, i) => copies[i]?.source === l);
        saveLabels(); renderLabels();
      },
      print: async () => { const err = await printOnGodex(items.filter((l) => state.labels.includes(l))); if (err) throw err; },
    },
  });
}
async function printOnGodex(items = godexItems()) {
  if (godexBusy) return new Error('Impression déjà en cours.');
  const sentItems = items.filter((l) => Number(l.qty) > 0);
  const lines = godexLines(sentItems);
  if (!lines.length) { const err = new Error('Aucune étiquette à imprimer : indiquez au moins une quantité.'); toast(err.message, 'err'); return err; }
  const r = barcodeRoll();
  godexBusy = true;
  renderLabels();
  try {
    const out = await api('/labels/godex', { method: 'POST', body: { lines, roll: { labelHeightMm: r.labelHeightMm, gapMm: r.gapMm, offsetXMm: r.offsetXMm, offsetYMm: r.offsetYMm } } });
    // Les articles imprimés sortent de la liste : un second appui sur Imprimer ne les réimprime pas.
    const sent = new Set(sentItems);
    state.labels = state.labels.filter((l) => !sent.has(l));
    saveLabels();
    toast(`${out.printed} étiquette(s) envoyée(s) à la ${out.printer} · liste d’impression effacée`);
    beep(true);
    return null;
  } catch (e) { toast(e.message, 'err'); return e; }
  finally { godexBusy = false; renderLabels(); }
}
// Formats d'étiquette : [id, nom, taille]. Chaque article peut avoir le sien (planche A4), sinon celui du haut.
const LABEL_FMTS = [['gondole', 'Gondole', '8 × 4 cm'], ['shelf', 'Réglette', '9 × 3 cm'], ['big', 'Affiche', '7 × 20 cm'], ['barcode', 'Code-barres', '42,5 × 18 mm']];
const fmtName = (id) => { const f = LABEL_FMTS.find(([k]) => k === id) || LABEL_FMTS[0]; return `${f[1]} ${f[2]}`; };
// Rouleau : un seul format possible (celui du haut) ; planche : format propre à chaque article.
const labelsForPrint = () => state.labels.filter((l) => labelFmtOf(l) !== 'barcode')
  .map((l) => (state.labelOpt.mode === 'roll' ? (({ labelFormat: _f, ...rest }) => rest)(l) : l));
function renderLabels() {
  const o = state.labelOpt;
  const total = state.labels.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  view.innerHTML = `<div class="stack">
    <h2 class="title"><i class="fa-solid fa-tags"></i> Étiquettes</h2>
    <div class="row">
      <div class="search"><i class="fa-solid fa-magnifying-glass"></i><input id="lq" class="field" type="search" placeholder="Ajouter : réf., désignation ou code-barres" autocomplete="off" enterkeyhint="search" aria-label="Ajouter un article" aria-controls="lqResults" aria-autocomplete="list"></div>
      <button class="btn primary square" data-act="scan-label" aria-label="Scanner"><i class="fa-solid fa-barcode"></i></button>
    </div>
    <button class="btn soft" data-act="load-campaign"><i class="fa-solid fa-tags"></i> Charger une campagne</button>
    <div id="lqResults" class="lq-results" role="listbox" aria-label="Articles trouvés" hidden></div>
    <div class="card">
      <label class="lbl">Format</label>
      <div class="seg fill seg-formats" role="group" aria-label="Format">${LABEL_FMTS.map(([k, l, size]) => `<button data-act="lfmt" data-v="${k}" class="seg-format${o.formatId === k ? ' on' : ''}" aria-pressed="${o.formatId === k}"><span class="seg-thumb" aria-hidden="true"><span data-label-thumb="${k}"></span></span><b>${l}</b><small>${size}</small></button>`).join('')}</div>
      ${o.mode === 'sheet' && state.labels.length ? '<p class="muted small" style="margin:8px 0 0">Format par défaut : chaque article de la liste peut avoir le sien.</p>' : ''}
      ${o.formatId === 'big' || (o.mode === 'sheet' && state.labels.some((l) => l.labelFormat === 'big')) ? `<label class="lbl" style="margin-top:12px">Photo du produit (affiches 7 × 20)</label>
      <div class="seg fill" role="group" aria-label="Photo du produit">${[['1', 'Avec photo'], ['0', 'Sans photo']].map(([k, l]) => `<button data-act="lphoto" data-v="${k}" class="${(o.photo !== false ? '1' : '0') === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
      <label class="lbl" style="margin-top:12px">Impression</label>
      <div class="seg fill" role="group" aria-label="Mode d'impression">${[['sheet', 'Planche A4'], ['roll', 'Imprimante étiquettes']].map(([k, l]) => `<button data-act="lmode" data-v="${k}" class="${o.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${godexPrint() ? `<div class="row wrap" style="gap:10px;margin-top:12px">
        ${[['labelHeightMm', 'Hauteur étiquette (mm)', 15, 60], ['gapMm', 'Espace entre (mm)', 0, 10], ['offsetXMm', 'Décalage → (mm)', 0, 10], ['offsetYMm', 'Décalage ↓ (mm)', -10, 10]].map(([k, l, min, max]) => `<label class="small" style="display:grid;gap:4px">${l}<input class="field" type="number" step="0.5" min="${min}" max="${max}" value="${esc(barcodeRoll()[k])}" data-act="lroll" data-k="${k}" style="width:110px"></label>`).join('')}
      </div>
      <p class="muted small" style="margin:8px 0 0"><i class="fa-solid fa-server"></i> Étiquettes code-barres : toujours imprimées par le serveur sur la Godex G300 du magasin, sans pilote.</p>` : ''}
      ${o.mode === 'sheet' && state.me?.printer ? `<p class="small printer-note"><i class="fa-solid fa-print"></i><span>Imprimée sur <b>${esc(state.me.printer.name)}</b> (${esc(state.me.printer.paper || 'A4')}) depuis l’aperçu, sans fenêtre d’impression.</span></p>` : ''}
      <p class="muted small" style="margin:10px 0 0">Prix TTC Sage ; promotion Sage en cours appliquée automatiquement.</p>
      ${campaignNotes()}
    </div>
    ${state.labels.length ? state.labels.map((l, i) => `
      <article class="item${l.degriffe ? ` item-deg${l.degriffe.expo ? ' item-expo' : ''}` : ''}">
        <div class="row between" style="align-items:flex-start">
          <div class="grow"><span class="tag">${esc(l.ref)}</span>${l.gammeLabel ? `<span class="chip blue" style="margin-left:6px">${esc(l.gammeLabel)}</span>` : ''}${l.gammeNo && !l.code ? '<span class="chip red" style="margin-left:6px">Coloris sans code-barres</span>' : ''}${l.degriffe ? `<span class="deg-badge">${degriffeName(l.degriffe)} ${esc(degriffeText(l.degriffe))}</span>` : campaignChip(l)}${labelFmtOf(l) === 'barcode' && choicesText(l) ? `<span class="tag" style="margin-left:6px">${esc(choicesText(l))}</span>` : ''}<h3>${esc(l.name)}</h3></div>
          <div class="price">${l.degriffe ? degriffePriceHtml(l) : priceHtml(l)}</div>
        </div>
        ${o.mode === 'sheet' ? `<label class="item-format"><span>Format</span>
          <select class="field" data-act="lformat" data-i="${i}" aria-label="Format de l’étiquette ${esc(l.ref)}">
            <option value=""${l.labelFormat ? '' : ' selected'}>Par défaut · ${esc((LABEL_FMTS.find(([k]) => k === o.formatId) || LABEL_FMTS[0])[1])}</option>
            ${LABEL_FMTS.map(([k]) => `<option value="${k}"${l.labelFormat === k ? ' selected' : ''}>${esc(fmtName(k))}</option>`).join('')}
          </select></label>` : ''}
        <div class="row between" style="margin-top:10px">
          <div class="row" style="gap:8px"><button class="btn soft sm" data-act="ldel" data-i="${i}" aria-label="Retirer"><i class="fa-solid fa-trash"></i></button>
          <button class="btn sm ${l.degriffe ? 'deg-on' : 'soft'}" data-act="ldeg" data-i="${i}" aria-label="Dégriffé ou modèle d’expo : remise sur cet article">${l.degriffe ? `${degriffeName(l.degriffe)} ✓` : 'Dégriffé / Expo'}</button></div>
          <div class="qty"><button data-act="lminus" data-i="${i}" aria-label="Moins">−</button><input type="number" min="0" inputmode="numeric" value="${l.qty}" data-act="lqty" data-i="${i}" aria-label="Nombre d'étiquettes"><button data-act="lplus" data-i="${i}" aria-label="Plus">+</button></div>
        </div>
      </article>`).join('') : '<div class="empty"><i class="fa-solid fa-tag"></i>Cherchez un article ci-dessus (réf., désignation ou code-barres), scannez-le, ajoutez-le depuis Stock ou chargez une campagne.</div>'}
    ${state.labels.length ? `<div class="card dark print-bar">
      <button class="btn primary print-main" data-act="print" ${godexBusy ? 'disabled' : ''}><i class="fa-solid ${godexBusy ? 'fa-spinner fa-spin' : 'fa-print'}"></i> ${godexBusy ? 'Envoi…' : `Imprimer ${total} étiquette${total > 1 ? 's' : ''}`}</button>
      ${(() => { const g = godexItems().reduce((n, l) => n + (Number(l.qty) || 0), 0); return g && g < total ? `<p class="print-split">Dont ${g} code-barres sur la Godex, le reste ${state.me?.printer && state.labelOpt.mode === 'sheet' ? `sur ${esc(state.me.printer.name)}` : 'dans l’aperçu'}.</p>` : ''; })()}
      <div class="print-secondary">
        ${godexPrint() ? '<button class="btn soft sm" data-act="print-preview"><i class="fa-solid fa-eye"></i> Aperçu Godex</button>' : ''}
        <button class="btn soft sm" data-act="lclear"><i class="fa-solid fa-trash"></i> Effacer la liste</button>
      </div>
    </div>` : ''}
  </div>`;
  mountLabelThumbs(view, { photo: o.photo !== false });
  const lq = $('#lq');
  // Recherche à la frappe (réf., mots de la désignation ou code-barres) ; Entrée garde l'ajout direct du scanner.
  lq.addEventListener('input', () => {
    clearTimeout(lqTimer);
    const q = lq.value.trim();
    if (q.length < 2) { showLabelResults(null); return; }
    lqTimer = setTimeout(() => searchLabelArticles(q), 250);
  });
  lq.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { lq.value = ''; showLabelResults(null); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); $('#lqResults button')?.focus(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(lqTimer);
    const code = lq.value.trim();
    if (code) addLabelFromCode(code);
  });
  $('#lqResults').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-lref]');
    if (!b) return;
    const a = lqRows.find((r) => r.ref === b.dataset.lref);
    if (a) state.search.rows = [a, ...state.search.rows.filter((r) => r.ref !== a.ref)];
    lq.value = ''; showLabelResults(null);
    await addLabel(b.dataset.lref, 1, { gammeNo: a?.scan?.gammeNo });
    if (state.tab === 'etiquettes') { renderLabels(); $('#lq')?.focus(); }
  });
  $('#lqResults').addEventListener('keydown', (e) => {
    const items = [...$('#lqResults').querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(i + 1, items.length - 1)]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : lq).focus(); }
    else if (e.key === 'Escape') { showLabelResults(null); lq.focus(); }
  });
}
let lqTimer;
let lqRows = [];
let lqSeq = 0;
async function searchLabelArticles(q) {
  const seq = ++lqSeq;
  showLabelResults('loading');
  try {
    const { rows } = await findArticles(q);
    if (seq !== lqSeq || $('#lq')?.value.trim() !== q) return;
    showLabelResults(rows);
  } catch (e) { if (seq === lqSeq) showLabelResults({ error: e.message }); }
}
function showLabelResults(rows) {
  const box = $('#lqResults');
  if (!box) return;
  if (rows === null) { lqSeq++; box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  if (rows === 'loading') { if (!box.children.length) box.innerHTML = '<p class="lq-note">Recherche…</p>'; return; }
  if (rows.error) { box.innerHTML = `<p class="lq-note err">${esc(rows.error)}</p>`; return; }
  lqRows = rows;
  if (!rows.length) { box.innerHTML = '<p class="lq-note">Aucun article trouvé. Essayez un autre mot ou la référence.</p>'; return; }
  const inList = new Map();
  for (const l of state.labels) inList.set(l.ref, (inList.get(l.ref) || 0) + (Number(l.qty) || 0));
  box.innerHTML = rows.slice(0, 30).map((a) => `<button type="button" role="option" data-lref="${esc(a.ref)}">
      <span class="grow"><span class="tag">${esc(a.ref)}</span><b>${esc(a.name)}</b>${inList.has(a.ref) ? `<small>Déjà dans la liste : ${inList.get(a.ref)}</small>` : ''}</span>
      <span class="price">${priceHtml(a)}</span><i class="fa-solid fa-plus"></i>
    </button>`).join('') + (rows.length > 30 ? `<p class="lq-note">${rows.length - 30} autres résultats : précisez la recherche.</p>` : '');
}
async function addLabelFromCode(code) {
  try {
    const { rows } = await findArticles(code);
    const up = code.toUpperCase();
    const a = rows.find((r) => r.ref === up || r.barcode === code || r.scan) || (rows.length === 1 ? rows[0] : null);
    // Plusieurs articles (recherche par désignation) : on les montre pour choisir.
    if (!a && rows.length && $('#lq')) { showLabelResults(rows); return; }
    if (!a) { beep(false); toast(`${code} introuvable.`, 'err'); return; }
    if ($('#lq')) { $('#lq').value = ''; showLabelResults(null); }
    state.search.rows = [a, ...state.search.rows.filter((r) => r.ref !== a.ref)];
    beep(true);
    await addLabel(a.ref, 1, { gammeNo: a.scan?.gammeNo });
    if (state.tab === 'etiquettes') renderLabels();
  } catch (e) { toast(e.message, 'err'); }
}

// ── Suivi ────────────────────────────────────────────────────────────────────
// Carte « Suivi des Ventes & Inventaires » de la maquette : pièce, type, objet, vendeur, total et statut.
const HISTORY_STATUS = {
  open: ['blue', 'clipboard-check', 'En cours de comptage'],
  submitted: ['amber', 'clock', 'Attente Direction'],
  partial: ['amber', 'clock', 'Validé en partie'],
  validated: ['green', 'check-circle-2', 'Validé & injecté Sage'],
  rejected: ['red', 'x', 'Rejeté par la Direction'],
  cancelled: ['', 'x', 'Annulé'],
};
function historyCard(inv) {
  const [tone, ic, label] = HISTORY_STATUS[inv.status] || ['', 'clock', inv.statusLabel];
  const who = inv.submittedBy || inv.createdBy;
  const when = inv.validatedAt || inv.submittedAt || inv.createdAt;
  return `<article class="doc-card"${inv.status === 'open' ? ` data-act="open-inv" data-id="${esc(inv.id)}" role="button" tabindex="0"` : ''}>
    <div class="grow">
      <div class="row wrap" style="gap:6px"><span class="mono doc-ref">${esc(inv.number)}</span><span class="chip">Inventaire (${esc(inv.depot)})</span></div>
      <p class="doc-object">Contrôle Stock Dépôt ${esc(inv.depot)} · ${esc(scopeLabel(inv))}</p>
      <p class="doc-meta">${icon('user', 12)} ${inv.status === 'open' ? 'Demandé par' : 'Vendeur'} : ${esc(who)} • ${frDateTime(when)}</p>
    </div>
    <div class="doc-right"><b class="mono">${inv.counted}/${inv.lines} Articles</b><span class="chip ${tone}">${icon(ic, 12)} ${esc(label)}</span></div>
  </article>`;
}
const ADD_HISTORY_STATUS = {
  submitted: ['amber', 'clock', 'Attente Direction'],
  partial: ['amber', 'clock', 'Traité en partie'],
  validated: ['green', 'check-circle-2', 'Traité par la Direction'],
  rejected: ['red', 'x', 'Rejeté par la Direction'],
  cancelled: ['', 'x', 'Annulé'],
};
function additionCard(add) {
  const [tone, ic, label] = ADD_HISTORY_STATUS[add.status] || ['', 'clock', add.statusLabel];
  return `<article class="doc-card" data-act="add-detail" data-id="${esc(add.id)}" role="button" tabindex="0">
    <div class="grow">
      <div class="row wrap" style="gap:6px"><span class="mono doc-ref">${esc(add.number)}</span><span class="chip">Ajout (${esc(add.depot)})</span>${/TEST/.test(add.database) ? `<span class="chip amber">${esc(add.database)}</span>` : ''}${add.noPu ? `<span class="chip red">${add.noPu} sans PU HT</span>` : ''}${(add.sagePieces || []).map((p) => `<span class="chip green" title="N° de pièce de l'entrée de stock dans Sage">${icon('file-check-2', 12)} Sage <b class="mono">${esc(p)}</b></span>`).join('')}</div>
      <p class="doc-object">Ajout de quantité · ${add.lines} article(s)${add.comment ? ` · ${esc(add.comment)}` : ''}</p>
      <p class="doc-meta">${icon('user', 12)} Vendeur : ${esc(add.createdBy)} • ${frDateTime(add.validatedAt || add.createdAt)}</p>
    </div>
    <div class="doc-right"><b class="mono">+${fmtQty(add.qty)}</b><span class="chip ${tone}">${icon(ic, 12)} ${esc(label)}</span></div>
  </article>`;
}
async function showAddition(id) {
  try {
    const add = await api(`/additions/${id}`);
    const how = { sage: 'Stock Sage ajusté', manual: 'Saisi dans Sage', skip: 'Ignoré' };
    modal({
      title: `<span class="mono">${esc(add.number)}</span> · ${esc(add.statusLabel)}`,
      body: `${add.closedReason ? `<div class="card warn small" style="margin-bottom:10px">Motif : ${esc(add.closedReason)}</div>` : ''}
        ${add.lines.map((l) => `<div class="doc-row"><span class="mono">${esc(l.ref)}</span><span class="ellipsis">${esc(l.name)}${l.gammeLabel ? ` · ${esc(l.gammeLabel)}` : ''}</span><b class="mono">+${fmtQty(l.qty)}</b>
          <span class="small">${l.done && (l.done.how !== 'sage' || l.done.ok) ? (l.done.how === 'sage' && l.done.piece ? `Entrée Sage <b class="mono">${esc(l.done.piece)}</b>` : esc(how[l.done.how])) :l.noPu ? '<span style="color:var(--red)">Sans PU HT</span>' : 'En attente'}</span></div>`).join('')}`,
    });
  } catch (e) { toast(e.message, 'err'); }
}
function renderHistory() {
  const rows = state.list.rows;
  const inventory = state.me?.applications?.inventory !== false && tabShown('inventaires');
  view.innerHTML = '<section class="stack"><h2 class="title">' + icon('file-check-2',20) + 'Suivi Docs</h2>' +
    (salesTab ? '<h3 class="lbl">Devis et bons de commande</h3><div id="saleHistory" class="stack"><p class="muted small">Chargement…</p></div>' : '') +
    (!inventory || !state.additions.length ? '' : '<h3 class="lbl">Ajouts de quantité</h3>' + state.additions.map(additionCard).join('')) +
    (!inventory ? '' : '<h3 class="lbl">Inventaires</h3>' + (rows.length ? rows.map(historyCard).join('')
      : '<div class="empty">' + icon('clipboard-check',28) + '<p>' + (state.list.loading ? 'Chargement…' : 'Aucun inventaire.') + '</p></div>')) + '</section>';
  const history = $('#saleHistory');
  if (history) salesTab.historyHtml().then(html => { if (history.isConnected) history.innerHTML = html; }).catch(e => { if (history.isConnected) history.textContent = e.message; });
}

// ── Événements ───────────────────────────────────────────────────────────────
view.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.tagName === 'INPUT') return;
  const { act, ref } = b.dataset;
  const i = Number(b.dataset.i);
  if (act === 'scan-stock') openScanner({ onCode: (code) => { state.search.q = code; renderStock(); return runSearch(code); } });
  else if (act === 'add-qty') {
    const input = document.getElementById('sale-qty-' + ref);
    if (input) input.value = Math.max(1, Math.round(Number(input.value) || 1) + Number(b.dataset.step));
  } else if (act === 'add-sale') {
    const a = state.search.rows.find(x => x.ref === ref);
    if (a && salesTab) {
      const depot = document.getElementById('sale-depot-' + ref)?.value;
      const input = document.getElementById('sale-qty-' + ref);
      const qty = Math.max(1, Math.round(Number(input?.value) || 1));
      salesTab.addFromStock(a, depot, qty);
      // Quantité supérieure au stock du dépôt choisi : ajout possible (commande), mais signalé au vendeur.
      const stock = Number(a.stocks?.[depot]) || 0;
      toast(qty > stock ? `${qty} × ${ref} ajouté(s) : stock ${depot} = ${fmtQty(stock)}.` : `${qty} × ${ref} ajouté(s) au panier.`, qty > stock ? 'err' : 'ok');
      if (input) input.value = 1;
    }
  }
  else if (act === 'logout') {
    const n = countQueue.pending({ user: state.me.username }).length;
    if (!n) logout();
    else confirmBox({ title: 'Comptages en attente', html: `<p style="margin-top:0">${n} comptage(s) n’ont pas encore été envoyés au serveur. Ils restent sur l’appareil et partiront à votre prochaine connexion sur ce téléphone.</p>`, okLabel: 'Se déconnecter quand même', okClass: 'danger' })
      .then((ok) => { if (ok) logout(); });
  }
  else if (act === 'open-labels') setTab('etiquettes');
  else if (act === 'stock-family') { state.stockFamily = b.dataset.v; renderResults(); }
  else if (act === 'sale-open') salesTab?.openDocument(b.dataset.id).then(() => setTab('vente')).catch(e => toast(e.message, 'err'));
  else if (act === 'add-label') chooseLabelQty(ref);
  else if (act === 'open-inv') openInventory(b.dataset.id);
  else if (act === 'inv-pick') askQuantity(b.dataset.ref);
  else if (act === 'inv-search-clear') clearInvSearch();
  else if (act === 'free') startFree();
  else if (act === 'add-open') openAddition();
  else if (act === 'add-back') { state.adding = null; render(); refreshList(); }
  else if (act === 'add-scan') openScanner({ title: 'Ajout de quantité', onCode: (code) => askAddition(code, { fromCamera: true }) });
  else if (act === 'add-del') { state.adding.lines.splice(i, 1); saveAddition(); renderAddition(); }
  else if (act === 'add-step') { const l = state.adding.lines[i]; l.qty = Math.max(1, l.qty + Number(b.dataset.step)); saveAddition(); renderAddition(); }
  else if (act === 'add-submit') submitAddition();
  else if (act === 'add-pick') askAddition(ref, { gammeNo: Number(b.dataset.g) || null });
  else if (act === 'add-db') switchAdditionDatabase(b.dataset.v);
  else if (act === 'add-clear') { addSearch.q = ''; addSearch.rows = []; renderAddition(); }
  else if (act === 'add-detail') showAddition(b.dataset.id);
  else if (act === 'back') { state.current = null; render(); refreshList(); }
  else if (act === 'scan-count') openScanner({ title: 'Comptage', onCode: (code) => askQuantity(code, { fromCamera: true }) });
  else if (act === 'qty-dialog') askQuantity(ref);
  else if (act === 'filter') { state.filter = b.dataset.f; document.querySelectorAll('[data-act="filter"]').forEach((x) => x.classList.toggle('on', x === b)); renderLines(); }
  else if (act === 'plus') countCode(ref, { delta: 1 });
  else if (act === 'minus') {
    const line = state.current.lines.find((l) => l.ref === ref);
    if (line && line.counted > 0) countCode(ref, { delta: -1 });
    else if (line && line.counted === null) countCode(ref, { set: 0 }); // « − » sur une ligne vide = article absent du rayon
  } else if (act === 'remove') {
    const inv = state.current;
    const line = inv.lines.find((l) => l.ref === ref);
    const dropLocal = () => { inv.lines = inv.lines.filter((l) => l.ref !== ref); keepCurrent(); renderLines(); };
    // Ligne ajoutée hors ligne, inconnue du serveur : on retire la ligne et ses comptages en attente.
    if (line?.localOnly) { countQueue.drop((o) => o.invId === inv.id && o.code === ref && o.user === state.me.username); dropLocal(); }
    else if (myPending(inv.id).some((o) => o.code === ref)) toast('Comptages en attente d’envoi pour cet article : retirez-le quand le réseau sera revenu.', 'err');
    else api(`/${inv.id}/lines/${encodeURIComponent(ref)}`, { method: 'DELETE', timeout: COUNT_TIMEOUT_MS }).then(dropLocal).catch((err) => toast(err.message, 'err'));
  } else if (act === 'submit') submitInventory();
  else if (act === 'scan-label') openScanner({ title: 'Étiquettes', continuous: true, onCode: (code) => addLabelFromCode(code.toUpperCase()) });
  else if (act === 'lfmt') { state.labelOpt.formatId = b.dataset.v; save(LABELS_OPT_KEY, state.labelOpt); renderLabels(); }
  else if (act === 'lphoto') { state.labelOpt.photo = b.dataset.v === '1'; save(LABELS_OPT_KEY, state.labelOpt); renderLabels(); }
  else if (act === 'lmode') { state.labelOpt.mode = b.dataset.v; save(LABELS_OPT_KEY, state.labelOpt); renderLabels(); }
  else if (act === 'lplus' || act === 'lminus') { const l = state.labels[i]; l.qty = Math.max(0, (Number(l.qty) || 0) + (act === 'lplus' ? 1 : -1)); saveLabels(); renderLabels(); }
  else if (act === 'load-campaign') chooseCampaign();
  else if (act === 'ldeg') openDegriffe(i);
  else if (act === 'ldel') { state.labels.splice(i, 1); saveLabels(); renderLabels(); }
  else if (act === 'lclear') {
    const n = state.labels.length;
    confirmBox({ title: 'Effacer la liste d’impression', html: `<p style="margin-top:0">Retirer ${n > 1 ? `les ${n} articles` : 'l’article'} de la liste ? Aucune étiquette ne sera imprimée.</p>`, okLabel: '<i class="fa-solid fa-trash"></i> Effacer', okClass: 'danger' })
      .then((ok) => { if (!ok) return; state.labels = []; saveLabels(); renderLabels(); toast('Liste d’impression effacée.'); });
  }
  else if (act === 'print') {
    const others = labelsForPrint();
    const godex = godexItems();
    // Aperçu d'abord (fenêtre ouverte pendant le geste), puis envoi des code-barres à la Godex.
    if (others.length || !godex.length) printLabels({ rows: others, formatId: state.labelOpt.formatId, mode: state.labelOpt.mode, roll: barcodeRoll(), photo: state.labelOpt.photo !== false, refresh: refreshLabelPrices, printer: state.me?.printer || null });
    logCampaignLabels(others);
    if (godex.length) printOnGodex(godex);
  }
  // Aperçu des étiquettes code-barres envoyées à la Godex (une par étiquette, au format du rouleau).
  else if (act === 'print-preview') previewGodex();
});
view.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'stockDepot') { state.stockDepot = t.value; renderResults(); }
  if (t.id === 'stockOnly') { state.stockOnly = t.checked; try { localStorage.setItem('inv.stockOnly', t.checked ? '1' : '0'); } catch { /* stockage indisponible */ } renderResults(); }
  else if (t.dataset.act === 'add-set') {
    state.adding.lines[Number(t.dataset.i)].qty = Math.max(1, Math.round(Number(t.value) || 1));
    saveAddition();
    renderAddition();
  }
  else if (t.dataset.act === 'set') {
    const v = t.value.trim();
    if (v === '') return;
    countCode(t.dataset.ref, { set: Number(v) });
  } else if (t.dataset.act === 'lroll') {
    const n = Number(String(t.value).replace(',', '.'));
    if (Number.isFinite(n)) { state.labelOpt.roll = { ...barcodeRoll(), [t.dataset.k]: n }; save(LABELS_OPT_KEY, state.labelOpt); }
    renderLabels();
  } else if (t.dataset.act === 'lformat') {
    const l = state.labels[Number(t.dataset.i)];
    if (l) { if (t.value) l.labelFormat = t.value; else delete l.labelFormat; saveLabels(); renderLabels(); }
  } else if (t.dataset.act === 'lqty') {
    state.labels[Number(t.dataset.i)].qty = Math.max(0, Math.round(Number(t.value) || 0));
    saveLabels();
    renderLabels();
  }
});
// Barres de filtres horizontales (catégories…) : au doigt elles défilent seules ; à la souris,
// la molette et le glisser-déposer les font défiler (la barre de défilement est masquée, comme la maquette).
function updateScrollHints(bar) {
  bar.classList.toggle('more-left', bar.scrollLeft > 4);
  bar.classList.toggle('more-right', bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 4);
}
view.addEventListener('wheel', (e) => {
  const bar = e.target.closest('.stock-filters');
  if (!bar || bar.scrollWidth <= bar.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  bar.scrollLeft += e.deltaY;
}, { passive: false });
let dragBar = null;
let dragFrom = 0;
let dragStart = 0;
let dragMoved = false;
view.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse') return;
  const bar = e.target.closest('.stock-filters');
  if (!bar || bar.scrollWidth <= bar.clientWidth) return;
  dragBar = bar; dragFrom = e.clientX; dragStart = bar.scrollLeft; dragMoved = false;
});
window.addEventListener('pointermove', (e) => {
  if (!dragBar) return;
  if (Math.abs(e.clientX - dragFrom) > 5) dragMoved = true;
  if (dragMoved) { dragBar.scrollLeft = dragStart - (e.clientX - dragFrom); dragBar.classList.add('dragging'); }
});
window.addEventListener('pointerup', () => { if (dragBar) dragBar.classList.remove('dragging'); dragBar = null; });
// Un glisser ne doit pas sélectionner la catégorie sous le curseur.
view.addEventListener('click', (e) => { if (dragMoved && e.target.closest('.stock-filters')) { e.stopPropagation(); e.preventDefault(); dragMoved = false; } }, true);
view.addEventListener('scroll', (e) => { if (e.target.classList?.contains('stock-filters')) updateScrollHints(e.target); }, true);
new MutationObserver(() => view.querySelectorAll('.stock-filters').forEach(updateScrollHints)).observe(view, { childList: true, subtree: true });

// Loupe flottante : barre de recherche ouverte au toucher, résultats affichés dans l'onglet Stock.
const quick = $('#quickSearch');
const quickInput = $('#quickSearchInput');
function toggleQuickSearch(open) {
  quick.hidden = !open;
  $('#fabSearch').setAttribute('aria-expanded', String(open));
  $('#fabSearch').classList.toggle('on', open);
  if (open) { quickInput.value = state.search.q; quickInput.focus(); quickInput.select(); }
}
$('#fabSearch').addEventListener('click', () => toggleQuickSearch(quick.hidden));
$('#quickSearchClose').addEventListener('click', () => toggleQuickSearch(false));
quick.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = quickInput.value.trim();
  toggleQuickSearch(false);
  if (state.me?.applications?.store === false || !tabShown('stock')) return;
  state.search.q = q;
  if (state.tab !== 'stock') setTab('stock');
  else renderStock();
  runSearch(q);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !quick.hidden) toggleQuickSearch(false); });

// Douchette : un scan reçu hors champ de saisie depuis l'onglet Stock lance la recherche.
let scanBuffer = '';
let scanAt = 0;
document.addEventListener('keydown', (e) => {
  if (state.tab !== 'stock' || e.target.matches('input, textarea, select')) return;
  if (e.key === 'Enter' && scanBuffer.length >= 4) { state.search.q = scanBuffer; renderStock(); runSearch(scanBuffer); scanBuffer = ''; return; }
  if (e.key.length !== 1) return;
  scanBuffer = Date.now() - scanAt > 80 ? e.key : scanBuffer + e.key;
  scanAt = Date.now();
});

// ── Démarrage ────────────────────────────────────────────────────────────────
(async () => {
  try {
    state.me = await ensureSession({ title: 'Session Vendeur', subtitle: 'Identifiez-vous pour le stock, les ventes Sage 100 et les inventaires.' });
  } catch (e) {
    view.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(e.message)}</div>`;
    return;
  }
  const hasStore = state.me.applications?.store !== false;
  const hasInventory = state.me.applications?.inventory !== false;
  const hasStock = hasStore && tabShown('stock');
  document.querySelector('[data-tab="stock"]').hidden = !hasStock;
  $('#fabSearch').hidden = !hasStock;
  document.querySelector('[data-tab="suivi"]').hidden = !tabShown('suivi');
  const hasLabels = hasStore && tabShown('etiquettes');
  const countTab = hasInventory && tabShown('inventaires');
  $('#navLabels').hidden = !hasLabels;
  $('#btnLabels').hidden = !hasLabels;
  document.querySelector('[data-tab="inventaires"]').hidden = !countTab;
  $('#btnInventory').hidden = !countTab;
  if (hasStore && state.me.permissions.includes('sales.create')) {
    salesTab = createSalesTab({ view, me: state.me });
    $('#navSale').hidden = false;
    $('#btnSale').hidden = false;
    $('#btnSeller').hidden = false;
  }
  $('#who').textContent = `${state.me.displayName || state.me.username} · ${state.me.roleLabel || ''}`;
  const isDirection = hasInventory && state.me.permissions.some(p => ['inventory.request', 'inventory.validate', 'inventory.recount', 'inventory.cancel', 'inventory.reject'].includes(p));
  $('#navDirection').hidden = !isDirection;
  if (isDirection) directionTab = createDirectionTab({ view, me: state.me, scopeLabel, onChange: () => refreshList() });
  // Transfert (dock.js) : bons entre dépôts, pour les comptes dont le rôle voit l'onglet.
  if (hasStore && tabShown('dock')) { dockTab = createDockTab({ view }); $('#navDock').hidden = false; }
  // Catalogue des articles sur l'appareil : recherche possible sans réseau, mis à jour automatiquement.
  if (hasStore) { onCatalogChange(renderCatalogState); startCatalog(); }
  if (state.me.offline) toast('Hors ligne : recherche dans le stock enregistré sur l’appareil.', 'err');
  layoutNav();
  const query = new URLSearchParams(location.search);
  const requested = query.get('tab');
  // Lien d'un email : ouvre la demande d'ajout (direction : écran de contrôle ; vendeur : détail).
  const additionId = query.get('addition');
  // Onglet demandé par le lien s'il est visible, sinon le premier onglet du compte.
  const visible = navTabs().map((b) => b.dataset.tab);
  const first = ['inventaires', 'dock', 'etiquettes'].includes(requested) && visible.includes(requested) ? requested : visible[0];
  if (!first) {
    view.innerHTML = '<div class="empty">' + icon('alert-triangle', 28) + '<p>Aucun onglet de House Store n’est ouvert pour votre rôle. Demandez l’accès à l’administrateur.</p></div>';
    if (hasInventory) scheduleFlush(500);
    return;
  }
  state.tab = first;
  setTab(first);
  // Lien « Imprimer les étiquettes » de Campagnes : la campagne est chargée à l'ouverture.
  const campaignId = query.get('campagne');
  if (campaignId && state.tab === 'etiquettes') {
    history.replaceState(null, '', `${location.pathname}?tab=etiquettes`);
    loadCampaignLabels(campaignId).catch((e) => toast(e.message, 'err'));
  }
  if (additionId && hasInventory) {
    history.replaceState(null, '', location.pathname);
    if (isDirection) { directionTab.openAdditionNext(additionId); setTab('direction'); } else if (countTab) showAddition(additionId);
  }
  refreshList();
  // Comptages restés sur l'appareil (réseau coupé, appli fermée) : envoyés dès l'ouverture.
  if (hasInventory) scheduleFlush(500);
  setInterval(() => { if (!document.hidden && !state.current) refreshList(); }, 60000);
})();
