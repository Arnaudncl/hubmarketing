// Page autonome "Campagnes marketing" (servie par le serveur central sur /campagnes).
// Étape 1 : périodes et calendrier · Étape 2 : sélection des produits · Étape 3 : remises,
// marge et création des promotions Sage + PrestaShop. Étapes 4 et 5 : à venir.
import {
  DEPOTS, MARGIN_ALERT_PCT, buildProducts, lineMetrics, campaignTotals, suggestProducts,
} from './campaign-math.js';
import { FORMATS, AMBIANCES, formatPriceF, sentenceCase, buildImagePrompt, buildCaptionsPrompt } from './prompts.js';
import { CHANNELS, OBJECTIVES, allocate, defaultPhases, strategyTotals, buildStrategyPrompt, parseAiStrategy } from './strategy.js';

const STATUS = {
  draft: { label: 'Brouillon', badge: 'amber', color: '#d97706' },
  validated: { label: 'Validée', badge: 'indigo', color: '#4f46e5' },
  published: { label: 'Publiée', badge: 'emerald', color: '#059669' },
  done: { label: 'Terminée', badge: 'slate', color: '#94a3b8' },
};
const ROT = {
  surstock: { label: 'Surstock', badge: 'amber' },
  ok: { label: 'Équilibré', badge: 'emerald' },
  rupture: { label: 'Rupture', badge: 'red' },
  none: { label: '—', badge: 'slate' },
};
const ACTIVE_KEY = 'campagnes:active:v1';
const VIEW_KEY = 'campagnes:view:v1';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const xpf = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'XPF', maximumFractionDigits: 0 });
const money = (v) => (Number.isFinite(v) ? xpf.format(Math.round(v)) : '—');
const int = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString('fr-FR') : '—');
const pct = (v, d = 1) => (Number.isFinite(v) ? `${v.toFixed(d).replace('.', ',')} %` : '—');
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
const frDate = (s) => (s ? parseYmd(s).toLocaleDateString('fr-FR') : '');
const todayYmd = () => ymd(new Date());
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* stockage indisponible */ } },
};

const state = {
  session: null,
  tab: 'planner',
  calView: store.get(VIEW_KEY) || 'grid',
  calRef: new Date(),
  campaigns: [],
  activeId: store.get(ACTIVE_KEY) || '',
  draftItems: null, // copie de travail des produits/remises de la campagne active
  dirty: false,
  products: null,
  productsByRef: new Map(),
  dataLoading: false,
  dataError: '',
  sales: null,
  salesInfo: null,
  outlook: null,
  catalog: { q: '', family: '', filter: 'all', limit: 150 },
  decision: { q: '', sortKey: '', sortDir: 1 }, // recherche et tri du tableau des remises
  creative: { format: 'square', ambiance: 'auto', custom: '', showOld: true, onlyDiscounted: true, overrides: {} },
  covers: new Map(), // réf. Sage -> { status: 'loading' | 'ok' | 'none', url }
  visuals: { campaignId: '', list: null, loading: false, error: '' },
  strategy: { campaignId: '', data: null, dirty: false }, // brouillon de la stratégie de la campagne active
  pendingServerCopy: null,
  rev: 0,
  me: null, // { username, role, roleLabel, permissions[] }
  admin: { access: null, dashboard: null, loading: false, error: '', dirty: false },
};
const can = (perm) => !!state.me?.permissions?.includes(perm);

// ── API ──────────────────────────────────────────────────────────────────
class AuthError extends Error {}
async function api(path, { method = 'GET', body, timeoutMs = 60_000 } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(state.session?.username ? { 'x-hub-user': state.session.username } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) throw new AuthError(json?.message || 'Connexion requise.');
  if (!res.ok && res.status !== 207) {
    const err = new Error(json?.error || json?.message || `Erreur ${res.status}`);
    err.status = res.status;
    err.payload = json;
    throw err;
  }
  return { status: res.status, json };
}

// ── Notifications ────────────────────────────────────────────────────────
function notify(kind, html, { sticky = false } = {}) {
  const icons = { error: 'fa-circle-exclamation', warn: 'fa-triangle-exclamation', info: 'fa-circle-info', ok: 'fa-circle-check' };
  const el = document.createElement('div');
  el.className = `notice ${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.innerHTML = `<i class="fa-solid ${icons[kind]}" aria-hidden="true"></i><div class="grow">${html}</div><button class="icon-btn" aria-label="Fermer"><i class="fa-solid fa-xmark"></i></button>`;
  el.querySelector('button').onclick = () => el.remove();
  $('#notices').prepend(el);
  if (!sticky) setTimeout(() => el.remove(), kind === 'error' ? 15000 : 6000);
}

// ── Chargement ───────────────────────────────────────────────────────────
async function init() {
  try {
    const { json } = await api('/api/campaigns/me');
    state.me = json;
    state.session = { username: json.username };
    await start();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    if (e.status === 403) return showForbidden(e.message);
    notify('error', `Serveur injoignable : ${esc(e.message)}`, { sticky: true });
  }
}

function showLogin() {
  $('#login').hidden = false;
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = true; });
  $('#steps').hidden = true;
  $('#session').innerHTML = '';
  $('#lgUser').focus();
}

function showForbidden(message) {
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = true; });
  $('#steps').hidden = true;
  $('#session').innerHTML = '<button data-action="logout">Changer de compte</button>';
  notify('error', `${esc(message)} <button class="btn sm light" data-action="logout">Changer de compte</button>`, { sticky: true });
}

async function logout() {
  if (!confirmDiscard()) return;
  await Promise.all(['/api/campaigns/auth/logout', '/api/system/auth/logout'].map((u) =>
    fetch(u, { method: 'POST', credentials: 'same-origin' }).catch(() => null)));
  state.me = null;
  $('#notices').innerHTML = '';
  setDirty(false);
  showLogin();
}

// Onglets visibles selon les droits.
function applyPermissions() {
  const show = { creation: can('creation.ai'), publish: can('publish'), admin: can('admin') };
  document.querySelectorAll('.step-tab').forEach((b) => {
    if (b.dataset.tab in show) b.hidden = !show[b.dataset.tab];
  });
  if (state.tab in show && !show[state.tab]) state.tab = 'planner';
  // Sous-titre : seulement les étapes accessibles (un gérant s'arrête aux remises).
  $('#brandSteps').textContent = ['Période', 'Produits', 'Remises', ...(show.creation ? ['Création'] : []), ...(show.publish ? ['Diffusion'] : [])].join(' → ');
}

// Gérant (sans création IA) : « Valider les remises » enregistre puis passe la campagne en « Validée »,
// ce qui la signale à l'administrateur (tableau de bord) pour la création des promotions.
async function validateRemises() {
  const c = getActive();
  if (!c) return;
  if (!(state.draftItems || []).some((i) => i.remisePct > 0)) { notify('warn', 'Saisissez au moins une remise avant de valider.'); return; }
  if (state.dirty) {
    await saveDraft();
    if (state.dirty) return; // enregistrement refusé (conflit, droits…) : le message est déjà affiché
  }
  const current = getActive();
  try {
    const { json } = await api(`/api/campaigns/${encodeURIComponent(current.id)}`, { method: 'PUT', body: { status: 'validated', baseUpdatedAt: current.updatedAt } });
    replaceCampaign(json.campaign);
    notify('ok', 'Remises validées. L’administrateur est prévenu et peut créer les promotions dans Sage et PrestaShop.');
    render();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', esc(e.message));
  }
}

$('#loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const username = $('#lgUser').value.trim();
  const password = $('#lgPass').value;
  $('#loginError').textContent = '';
  if (!username) { $('#loginError').textContent = 'Saisissez votre identifiant.'; return; }
  if (!password) { $('#loginError').textContent = 'Saisissez votre mot de passe Windows.'; return; }
  try {
    // Compte House Insight d'abord ; si c'est un compte Windows, connexion Windows.
    const post = (url) => fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }).then(async (r) => ({ r, json: await r.json().catch(() => ({})) }));
    let { r: res, json } = await post('/api/campaigns/auth/login');
    if (res.status === 404 && json?.code === 'NOT_LOCAL_ACCOUNT') ({ r: res, json } = await post('/api/system/auth/login'));
    if (!res.ok || json?.ok === false) { $('#loginError').textContent = json?.error || json?.message || 'Connexion refusée.'; return; }
    $('#lgPass').value = '';
    $('#login').hidden = true;
    $('#steps').hidden = false;
    await init();
  } catch (e) {
    $('#loginError').textContent = `Connexion impossible : ${e.message}`;
  }
});
['lgUser', 'lgPass'].forEach((id) => $(`#${id}`).addEventListener('input', () => { $('#loginError').textContent = ''; }));

async function start() {
  $('#login').hidden = true;
  $('#steps').hidden = false;
  applyPermissions();
  renderSession();
  // Lien direct depuis House Insight : /campagnes?campaign=<id>&tab=decision
  const params = new URLSearchParams(window.location.search);
  const linkedId = params.get('campaign');
  if (linkedId) { state.activeId = linkedId; store.set(ACTIVE_KEY, linkedId); }
  await loadCampaigns();
  const linkedTab = params.get('tab');
  if (linkedTab && document.querySelector(`.step-tab[data-tab="${CSS.escape(linkedTab)}"]:not([hidden])`)) switchTab(linkedTab);
  if (linkedId || linkedTab) history.replaceState(null, '', window.location.pathname);
  render();
  loadOutlook();
  loadData();
}

async function loadCampaigns() {
  const { json } = await api('/api/campaigns');
  state.campaigns = Array.isArray(json.campaigns) ? json.campaigns : [];
  if (state.activeId && !getActive()) state.activeId = '';
  if (!state.activeId) {
    const today = todayYmd();
    const next = state.campaigns.find((c) => c.endDate >= today) || state.campaigns[state.campaigns.length - 1];
    state.activeId = next?.id || '';
  }
  resetDraft();
}

async function loadData() {
  state.dataLoading = true;
  state.dataError = '';
  render();
  try {
    const [products, stock, taxes, sales] = await Promise.all([
      api('/api/sage/products', { timeoutMs: 180_000 }),
      api('/api/sage/stock', { timeoutMs: 180_000 }),
      api('/api/sage/taxes?limit=2000', { timeoutMs: 60_000 }),
      api('/api/campaigns/data/sales-window?days=90', { timeoutMs: 120_000 }).catch((e) => ({ error: e })),
    ]);
    state.products = buildProducts({
      articles: products.json?.rows || [],
      stockRows: stock.json?.rows || [],
      taxMap: taxes.json?.map || {},
    });
    state.productsByRef = new Map(state.products.map((p) => [p.ref, p]));
    if (sales.error) {
      state.sales = {};
      notify('warn', `Ventes des 3 derniers mois indisponibles : ${esc(sales.error.message)}. La rotation ne peut pas être calculée.`, { sticky: true });
    } else {
      state.sales = sales.json?.byRef || {};
      state.salesInfo = { from: sales.json?.from, to: sales.json?.to };
    }
    if (products.json?.fromOffline) notify('warn', 'Sage injoignable : données produits issues de la dernière copie hors ligne.');
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    state.dataError = e.message;
  } finally {
    state.dataLoading = false;
    render();
  }
}

async function loadOutlook() {
  try {
    const { json } = await api('/api/campaigns/outlook/status');
    state.outlook = json;
  } catch { state.outlook = null; }
  renderSession();
}

// ── Campagne active et brouillon ────────────────────────────────────────
const getActive = () => state.campaigns.find((c) => c.id === state.activeId) || null;
const promotionsCreated = (c) => (c?.promotions || []).some((p) => p.created);

function resetDraft() {
  const c = getActive();
  state.draftItems = c ? (c.items || []).map((i) => ({ ref: i.ref, productId: i.productId || '', name: i.name || '', remisePct: Number(i.remisePct) || 0 })) : null;
  setDirty(false);
}

function setDirty(v) {
  state.dirty = v;
  if (v) state.rev += 1; // révision de la saisie locale, pour ne rien perdre pendant un enregistrement
  $('#savebar').hidden = !v;
}

function confirmDiscard() {
  return !state.dirty || window.confirm('Des modifications ne sont pas enregistrées. Les abandonner ?');
}

function selectCampaign(id, nextTab) {
  const changed = id !== state.activeId;
  if (changed && !confirmDiscard()) return;
  state.activeId = id;
  store.set(ACTIVE_KEY, id);
  if (changed) resetDraft();
  if (nextTab) switchTab(nextTab); else render();
}

function salesOf(ref) { return Number(state.sales?.[ref]?.qty) || 0; }

function draftLines() {
  return (state.draftItems || []).map((item) => {
    const product = state.productsByRef.get(item.ref) || null;
    const m = product ? lineMetrics(product, salesOf(item.ref), item.remisePct) : null;
    return { item, product, m };
  });
}

async function saveDraft() {
  const c = getActive();
  if (!c || !state.dirty) return;
  const items = draftLines().map(({ item, product, m }) => ({
    ref: item.ref,
    productId: item.productId,
    name: product?.name || item.name,
    remisePct: item.remisePct,
    ...(m ? { snapshot: {
      stock: m.stock, sales3m: m.sales3m, rotation: m.rotation ?? 0, costHt: product.costHt, priceTtc: product.priceTtc,
      taxRate: product.taxRate, discountedTtc: m.discountedTtc, marginPct: m.marginPct ?? 0, discountedMarginPct: m.discountedMarginPct ?? 0,
    } } : {}),
  }));
  const savedRev = state.rev;
  try {
    $('#saveBtn').disabled = true;
    const { json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}`, { method: 'PUT', body: { items, baseUpdatedAt: c.updatedAt } });
    replaceCampaign(json.campaign);
    // Saisie modifiée pendant l'enregistrement : on la garde (toujours à enregistrer) au lieu de l'écraser.
    if (state.rev === savedRev) resetDraft();
    notify('ok', 'Campagne enregistrée.');
    render();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    if (e.status === 409 && e.payload?.campaign) {
      state.pendingServerCopy = e.payload.campaign;
      notify('error', `${esc(e.message)} <button class="btn sm light" data-action="reload-campaign">Recharger la campagne</button>`, { sticky: true });
    } else {
      notify('error', esc(e.message));
    }
  } finally {
    $('#saveBtn').disabled = false;
  }
}

function replaceCampaign(updated) {
  const idx = state.campaigns.findIndex((c) => c.id === updated.id);
  if (idx >= 0) state.campaigns[idx] = updated; else state.campaigns.push(updated);
  state.campaigns.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

// ── Navigation ───────────────────────────────────────────────────────────
function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.step-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('#steps').addEventListener('click', (ev) => {
  const btn = ev.target.closest('.step-tab');
  if (btn) switchTab(btn.dataset.tab);
});

function render() {
  if (!$('#login').hidden) return;
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = t.id !== `tab-${state.tab}`; });
  const renderers = { planner: renderPlanner, products: renderProducts, decision: renderDecision, creation: renderCreation, publish: renderPublish, admin: renderAdmin };
  renderers[state.tab]?.();
}

function renderSession() {
  const me = state.me;
  const user = me ? `<span><i class="fa-regular fa-user"></i> ${esc(me.displayName || me.username)} · ${esc(me.roleLabel)} <button data-action="logout">Se déconnecter</button></span>` : '';
  let outlook = '<span><i class="fa-regular fa-calendar"></i> Outlook non configuré</span>';
  const o = state.outlook;
  if (o?.configured) {
    const when = o.at ? new Date(o.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—';
    const err = o.ok === false ? ` <span title="${esc(o.error)}">⚠ erreur</span>` : '';
    const syncBtn = can('outlook.sync') ? ` <button data-action="outlook-sync">${o.running ? 'En cours…' : 'Synchroniser'}</button>` : '';
    outlook = `<span><i class="fa-regular fa-calendar-check"></i> Outlook « ${esc(o.calendarName)} » · synchro ${when}${err}${syncBtn}</span>`;
  }
  $('#session').innerHTML = `${user}${outlook}`;
}

const stepHead = (n, title, desc, actionsHtml = '') => `
  <div class="card head-card">
    <div>
      <div class="title-row"><span class="badge ${n === 5 ? 'emerald' : 'indigo'}">Étape ${n} sur 5</span><h2>${title}</h2></div>
      <p>${desc}</p>
    </div>
    <div class="actions">${actionsHtml}</div>
  </div>`;

const statusBadge = (c) => `<span class="badge ${STATUS[c.status]?.badge || 'slate'}">${STATUS[c.status]?.label || esc(c.status)}</span>`;

function needActive(tabName) {
  return `
    ${stepHead(tabName === 'products' ? 2 : 3, tabName === 'products' ? 'Catalogue &amp; sélection' : 'Remises &amp; promotions', 'Choisissez d’abord une période de campagne.')}
    <div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Aucune campagne sélectionnée. Créez ou sélectionnez une période à l’étape 1.</div>
    <button class="btn primary sm" data-action="tab" data-tab="planner">Aller à l’étape 1</button></div>`;
}

function dataStateHtml() {
  if (state.dataLoading) return '<div class="card pad"><span class="spin"></span> Chargement des produits Sage, du stock et des ventes des 3 derniers mois…</div>';
  if (state.dataError) return `<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">Données produits indisponibles : ${esc(state.dataError)}</div><button class="btn sm light" data-action="reload-data">Réessayer</button></div>`;
  return '';
}

// ── Étape 1 : périodes et calendrier ────────────────────────────────────
function renderPlanner() {
  const views = [['grid', 'fa-table-cells-large', 'Cartes'], ['list', 'fa-list', 'Liste'], ['month', 'fa-calendar-days', 'Mois'], ['week', 'fa-calendar-week', 'Semaine'], ['year', 'fa-calendar', 'Année']];
  const seg = `<div class="seg" role="group" aria-label="Disposition du calendrier">${views.map(([k, ic, l]) => `<button class="${state.calView === k ? 'on' : ''}" data-action="cal-view" data-view="${k}"><i class="fa-solid ${ic}"></i> ${l}</button>`).join('')}</div>`;
  const c = getActive();
  const banner = c ? `
    <div class="banner">
      <div class="banner-l">
        <div class="banner-ic"><i class="fa-solid fa-calendar-check"></i></div>
        <div>
          <span class="kicker">Campagne en cours de préparation</span>
          <h3>${esc(c.name)}</h3>
          <p><i class="fa-regular fa-clock"></i> Du ${frDate(c.startDate)} au ${frDate(c.endDate)}${c.notes ? ` · ${esc(c.notes)}` : ''} · ${statusBadge(c)}</p>
        </div>
      </div>
      <div class="actions">
        ${can('planning.edit') ? '<button class="btn soft" data-action="edit-period"><i class="fa-solid fa-pen"></i> Modifier</button>' : ''}
        <button class="btn primary" data-action="tab" data-tab="products">Étape suivante : choisir les produits <i class="fa-solid fa-arrow-right"></i></button>
      </div>
    </div>` : '';
  $('#tab-planner').innerHTML = `
    ${stepHead(1, 'Périodes de campagne &amp; calendrier marketing', 'Visualisez et pilotez vos temps forts de l’année, synchronisés avec le planning Outlook.',
      `${seg}${can('planning.edit') ? '<button class="btn primary" data-action="new-period"><i class="fa-solid fa-plus"></i> Définir une période</button>' : ''}`)}
    ${banner}
    <div id="calendar">${renderCalendar()}</div>`;
}

const inYear = (c, y) => c.startDate <= `${y}-12-31` && c.endDate >= `${y}-01-01`;
const overlaps = (c, from, to) => c.startDate <= to && c.endDate >= from;

function calNav(unit) {
  return `<div class="cal-nav">
    <button class="btn soft sm" data-action="cal-move" data-dir="-1" data-unit="${unit}" aria-label="Précédent"><i class="fa-solid fa-chevron-left"></i></button>
    <button class="btn soft sm" data-action="cal-today">Aujourd’hui</button>
    <button class="btn soft sm" data-action="cal-move" data-dir="1" data-unit="${unit}" aria-label="Suivant"><i class="fa-solid fa-chevron-right"></i></button>
  </div>`;
}

function renderCalendar() {
  const y = state.calRef.getFullYear();
  const view = state.calView;
  if (view === 'grid' || view === 'list') {
    const list = state.campaigns.filter((c) => inYear(c, y));
    const head = `<div class="cal-head"><h3>Année ${y} · ${list.length} campagne${list.length > 1 ? 's' : ''}</h3>${calNav('year')}</div>`;
    if (!list.length) return `${head}<div class="card empty">Aucune campagne en ${y}. Cliquez sur « Définir une période » pour en créer une.</div>`;
    if (view === 'grid') return `${head}<div class="grid-cards">${list.map(eventCard).join('')}</div>`;
    return `${head}<div class="card table-wrap"><table class="tbl"><thead><tr>
      <th>Campagne</th><th>Début</th><th>Fin</th><th>Objectif</th><th>Statut</th><th class="num">Produits</th><th class="num">Actions</th></tr></thead><tbody>
      ${list.map((c) => `<tr class="${c.id === state.activeId ? 'sel' : ''}">
        <td class="pname">${c.id === state.activeId ? '<i class="fa-solid fa-circle" style="color:#4f46e5;font-size:8px"></i> ' : ''}${esc(c.name)}</td>
        <td>${frDate(c.startDate)}</td><td>${frDate(c.endDate)}</td><td class="small muted">${esc(c.notes)}</td>
        <td>${statusBadge(c)}</td><td class="num">${(c.items || []).length}</td>
        <td class="num"><button class="btn primary sm" data-action="select" data-id="${c.id}" data-next="products">Sélectionner</button>
        ${can('planning.edit') ? `<button class="icon-btn" data-action="delete" data-id="${c.id}" aria-label="Supprimer ${esc(c.name)}"><i class="fa-solid fa-trash"></i></button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
  }
  if (view === 'month') {
    const first = new Date(y, state.calRef.getMonth(), 1);
    const label = cap(first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }));
    const startOffset = (first.getDay() + 6) % 7;
    const gridStart = new Date(first); gridStart.setDate(1 - startOffset);
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart); d.setDate(gridStart.getDate() + i);
      const ds = ymd(d);
      const evs = state.campaigns.filter((c) => overlaps(c, ds, ds));
      cells.push(`<div class="day ${d.getMonth() !== first.getMonth() ? 'out' : ''} ${evs.length ? 'has' : ''} ${ds === todayYmd() ? 'today' : ''}">
        <span class="dn">${d.getDate()}</span>
        ${evs.slice(0, 3).map((c) => `<button class="ev-chip st-${c.status}" data-action="select" data-id="${c.id}" title="${esc(c.name)}">${esc(c.name)}</button>`).join('')}
        ${evs.length > 3 ? `<span class="small muted">+${evs.length - 3}</span>` : ''}</div>`);
    }
    return `<div class="card pad"><div class="cal-head"><h3>${label}</h3>${calNav('month')}</div>
      <div class="dow"><div>Lun</div><div>Mar</div><div>Mer</div><div>Jeu</div><div>Ven</div><div>Sam</div><div>Dim</div></div>
      <div class="month-grid">${cells.join('')}</div></div>`;
  }
  if (view === 'week') {
    const ref = new Date(state.calRef);
    const monday = new Date(ref); monday.setDate(ref.getDate() - ((ref.getDay() + 6) % 7));
    const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(monday); d.setDate(monday.getDate() + i); return d; });
    const label = `Semaine du ${days[0].toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} au ${days[6].toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;
    return `<div class="card pad"><div class="cal-head"><h3>${label}</h3>${calNav('week')}</div><div class="week-grid">
      ${days.map((d) => {
        const ds = ymd(d);
        const evs = state.campaigns.filter((c) => overlaps(c, ds, ds));
        return `<div class="wday ${ds === todayYmd() ? 'today' : ''}"><span class="wd">${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' })}</span>
          ${evs.length ? evs.map((c) => `<div><div class="wev" data-action="select" data-id="${c.id}">${esc(c.name)}</div><div class="wsub">${STATUS[c.status]?.label || ''} · ${(c.items || []).length} produit(s)</div></div>`).join('') : '<span class="small muted">Aucune campagne</span>'}
        </div>`;
      }).join('')}</div></div>`;
  }
  // Année : 12 mois + frise
  const months = Array.from({ length: 12 }, (_, m) => {
    const from = ymd(new Date(y, m, 1));
    const to = ymd(new Date(y, m + 1, 0));
    const evs = state.campaigns.filter((c) => overlaps(c, from, to));
    const isCurrent = new Date().getFullYear() === y && new Date().getMonth() === m;
    return `<div class="ymonth ${isCurrent ? 'current' : ''}">
      <div class="mname"><span>${new Date(y, m, 1).toLocaleDateString('fr-FR', { month: 'long' })}</span>${evs.length ? `<span class="badge emerald">${evs.length} planifiée${evs.length > 1 ? 's' : ''}</span>` : '<span class="badge slate">Libre</span>'}</div>
      ${evs.map((c) => `<div><button class="yev" data-action="select" data-id="${c.id}">${esc(c.name)}</button><div class="ydates">${frDate(c.startDate)} → ${frDate(c.endDate)}</div></div>`).join('')}
    </div>`;
  }).join('');
  return `<div class="card pad"><div class="cal-head"><h3>Vue annuelle ${y}</h3>${calNav('year')}</div><div class="year-grid">${months}</div>${renderTimeline(y)}</div>`;
}

function renderTimeline(y) {
  const list = state.campaigns.filter((c) => inYear(c, y));
  if (!list.length) return '';
  const yStart = new Date(y, 0, 1).getTime();
  const span = new Date(y + 1, 0, 1).getTime() - yStart;
  const pos = (s) => Math.min(100, Math.max(0, ((parseYmd(s).getTime() - yStart) / span) * 100));
  const todayLine = new Date().getFullYear() === y ? `<div class="tl-today" style="left:${pos(todayYmd())}%"></div>` : '';
  const monthsHtml = Array.from({ length: 12 }, (_, m) => `<div>${new Date(y, m, 1).toLocaleDateString('fr-FR', { month: 'short' })}</div>`).join('');
  const rows = list.map((c) => {
    const left = pos(c.startDate);
    const end = parseYmd(c.endDate); end.setDate(end.getDate() + 1);
    const right = Math.min(100, ((end.getTime() - yStart) / span) * 100);
    return `<div class="tl-row"><button class="tl-bar" data-action="select" data-id="${c.id}" style="left:${left}%;width:${Math.max(0.6, right - left)}%;background:${STATUS[c.status]?.color || '#94a3b8'}" title="${esc(c.name)} · ${frDate(c.startDate)} → ${frDate(c.endDate)}">${esc(c.name)}</button></div>`;
  }).join('');
  return `<div class="timeline"><div class="tl"><div class="tl-months">${monthsHtml}</div><div class="tl-body">${todayLine}${rows}</div></div></div>`;
}

function eventCard(c) {
  const active = c.id === state.activeId;
  const promos = (c.promotions || []).filter((p) => p.created).length;
  const outlook = c.outlook?.missing ? '<span class="badge red" title="L’événement a été supprimé dans Outlook"><i class="fa-regular fa-calendar-xmark"></i> Retiré d’Outlook</span>'
    : c.outlook?.eventId ? '<span class="badge slate"><i class="fa-regular fa-calendar-check"></i> Outlook</span>' : '';
  return `<div class="ev-card ${active ? 'active' : ''}">
    <div>
      <div class="ev-top"><span class="badge indigo"><i class="fa-regular fa-calendar"></i> ${frDate(c.startDate)} → ${frDate(c.endDate)}</span>
        ${can('planning.edit') ? `<button class="icon-btn" data-action="delete" data-id="${c.id}" aria-label="Supprimer ${esc(c.name)}"><i class="fa-solid fa-trash"></i></button>` : ''}</div>
      <h4>${esc(c.name)}</h4>
      ${c.notes ? `<p class="obj">${esc(c.notes)}</p>` : ''}
      <div class="ev-meta">${statusBadge(c)}<span class="badge slate"><i class="fa-solid fa-box"></i> ${(c.items || []).length} produit(s)</span>
        ${promos ? `<span class="badge emerald"><i class="fa-solid fa-tags"></i> ${promos} promo Sage</span>` : ''}${outlook}</div>
    </div>
    <div class="ev-foot">${active ? '<span class="on"><i class="fa-solid fa-circle-check"></i> Période active</span>' : '<span class="muted">Non sélectionnée</span>'}
      <button class="btn light sm" data-action="select" data-id="${c.id}" data-next="products">Sélectionner</button></div>
  </div>`;
}

// Modale période (création / modification)
let periodMode = 'create';
function openPeriodModal(mode) {
  periodMode = mode;
  const c = mode === 'edit' ? getActive() : null;
  const today = new Date();
  $('#periodTitle').textContent = c ? 'Modifier la période de campagne' : 'Définir une nouvelle période de campagne';
  $('#pmSubmit').textContent = c ? 'Enregistrer' : 'Enregistrer et sélectionner';
  $('#pmName').value = c?.name || '';
  $('#pmStart').value = c?.startDate || ymd(today);
  $('#pmEnd').value = c?.endDate || ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14));
  $('#pmNotes').value = c?.notes || '';
  $('#pmStatus').value = c?.status || 'draft';
  $('#pmStatusWrap').hidden = !c;
  $('#pmError').textContent = '';
  $('#periodModal').showModal();
  $('#pmName').focus();
}
['pmName', 'pmStart', 'pmEnd'].forEach((id) => $(`#${id}`).addEventListener('input', () => { $('#pmError').textContent = ''; }));
$('#periodForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const body = { name: $('#pmName').value.trim(), startDate: $('#pmStart').value, endDate: $('#pmEnd').value, notes: $('#pmNotes').value.trim() };
  if (!body.name) { $('#pmError').textContent = 'Donnez un nom à la campagne.'; return; }
  if (!body.startDate || !body.endDate) { $('#pmError').textContent = 'Renseignez les dates de début et de fin.'; return; }
  if (body.endDate < body.startDate) { $('#pmError').textContent = 'La date de fin doit être après la date de début.'; return; }
  try {
    $('#pmSubmit').disabled = true;
    if (periodMode === 'edit') {
      const c = getActive();
      const { json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}`, { method: 'PUT', body: { ...body, status: $('#pmStatus').value, baseUpdatedAt: c.updatedAt } });
      replaceCampaign(json.campaign);
      notify('ok', 'Période mise à jour.');
    } else {
      if (!confirmDiscard()) return;
      const { json } = await api('/api/campaigns', { method: 'POST', body: { ...body, status: 'draft', items: [] } });
      replaceCampaign(json.campaign);
      state.activeId = json.campaign.id;
      store.set(ACTIVE_KEY, json.campaign.id);
      resetDraft();
      state.calRef = parseYmd(json.campaign.startDate);
      notify('ok', `Campagne « ${esc(json.campaign.name)} » créée.`);
    }
    $('#periodModal').close();
    render();
  } catch (e) {
    if (e instanceof AuthError) { $('#periodModal').close(); return showLogin(); }
    $('#pmError').textContent = e.message;
  } finally {
    $('#pmSubmit').disabled = false;
  }
});

async function deleteCampaign(id) {
  const c = state.campaigns.find((x) => x.id === id);
  if (!c) return;
  const promos = (c.promotions || []).filter((p) => p.created);
  const extra = promos.length ? `\n\nAttention : ${promos.length} promotion(s) Sage déjà créée(s) ne seront PAS supprimées (à retirer dans le module Promotions).` : '';
  if (!window.confirm(`Supprimer la campagne « ${c.name} » ?${c.outlook?.eventId ? '\nL’événement Outlook associé sera aussi supprimé.' : ''}${extra}`)) return;
  try {
    await api(`/api/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.campaigns = state.campaigns.filter((x) => x.id !== id);
    if (state.activeId === id) { state.activeId = ''; resetDraft(); }
    notify('ok', 'Campagne supprimée.');
    render();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', esc(e.message));
  }
}

// ── Étape 2 : catalogue et sélection ────────────────────────────────────
function renderProducts() {
  const c = getActive();
  if (!c) { $('#tab-products').innerHTML = needActive('products'); return; }
  const locked = promotionsCreated(c);
  const readOnly = !can('products.edit');
  const selected = new Set((state.draftItems || []).map((i) => i.ref));
  const head = stepHead(2, 'Catalogue produits &amp; sélection', `Cochez les références à inclure dans « ${esc(c.name)} » et surveillez les risques de rupture.`,
    `<button class="btn soft" data-action="export-catalog"><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter CSV</button>
     <span class="badge indigo">${selected.size} produit(s) sélectionné(s)</span>
     <button class="btn primary" data-action="tab" data-tab="decision">Étape suivante : remises <i class="fa-solid fa-arrow-right"></i></button>`);
  const dataHtml = dataStateHtml();
  if (dataHtml) { $('#tab-products').innerHTML = head + dataHtml; return; }

  const all = state.products || [];
  const statusCache = new Map(all.map((p) => [p.ref, lineMetrics(p, salesOf(p.ref), 0).status]));
  const withStock = all.filter((p) => p.stock > 0 && !p.dormant);
  const ruptures = withStock.filter((p) => statusCache.get(p.ref) === 'rupture').length;
  const surstock = withStock.filter((p) => statusCache.get(p.ref) === 'surstock').length;
  const families = [...new Set(all.map((p) => p.family).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  const { q, family, filter, limit } = state.catalog;

  let rows;
  if (filter === 'suggest') {
    rows = suggestProducts(all, state.sales, { limit: 60 }).map((s) => s.product);
  } else {
    const needle = q.trim().toLowerCase();
    rows = all.filter((p) => {
      if (filter === 'selected') return selected.has(p.ref);
      if (p.dormant && !selected.has(p.ref)) return false;
      if (family && p.family !== family) return false;
      if (needle && !`${p.ref} ${p.name} ${p.family} ${p.supplier}`.toLowerCase().includes(needle)) return false;
      if (filter === 'stock' && p.stock <= 0) return false;
      if (['surstock', 'ok', 'rupture'].includes(filter) && (p.stock <= 0 || statusCache.get(p.ref) !== filter)) return false;
      return true;
    });
    rows.sort((a, b) => (selected.has(b.ref) - selected.has(a.ref)) || (b.stock - a.stock));
  }
  const shown = rows.slice(0, limit);

  $('#tab-products').innerHTML = `${head}
    ${locked ? '<div class="notice info"><i class="fa-solid fa-lock"></i><div class="grow">Les promotions de cette campagne sont déjà créées dans Sage : la sélection est figée. Créez une nouvelle campagne pour une autre opération.</div></div>' : ''}
    <div class="kpis">
      ${kpi('blue', 'fa-box-open', 'Références en stock', int(withStock.length), 'Normandie + Magenta + Expo MA')}
      ${kpi('red', 'fa-triangle-exclamation', 'Alertes rupture', int(ruptures), 'Ventes 3 mois > 1,2 × stock', 'bad-t')}
      ${kpi('amber', 'fa-rotate', 'Produits en surstock', int(surstock), 'Ventes 3 mois < 0,5 × stock')}
      ${kpi('purple', 'fa-calendar-days', 'Période active', esc(c.name), `${frDate(c.startDate)} → ${frDate(c.endDate)}`, '', true)}
    </div>
    <div class="card">
      <div class="tbl-head">
        <h3>Sélection des produits pour la campagne</h3>
        <div class="actions">
          <input type="search" class="field sm" style="width:260px" placeholder="Référence, désignation, fournisseur" value="${esc(q)}" data-input="catalog-q" aria-label="Rechercher un produit">
          <select class="field sm" data-input="catalog-family" aria-label="Famille"><option value="">Toutes les familles</option>${families.map((f) => `<option ${f === family ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>
          <select class="field sm" data-input="catalog-filter" aria-label="Filtre">
            ${[['all', 'Tous les produits'], ['stock', 'En stock'], ['suggest', 'Propositions (surstock)'], ['surstock', 'Surstock'], ['ok', 'Équilibré'], ['rupture', 'Rupture'], ['selected', 'Sélectionnés']]
              .map(([v, l]) => `<option value="${v}" ${v === filter ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
      </div>
      ${filter === 'suggest' ? '<div class="notice info" style="margin:16px 20px 0"><i class="fa-solid fa-lightbulb"></i><div class="grow">Produits en surstock (ventes 3 mois inférieures à la moitié du stock), classés par valeur de stock immobilisée. Bons candidats à remiser.</div></div>' : ''}
      <div class="table-wrap"><table class="tbl"><thead><tr>
        <th class="ctr">Sélec.</th><th>Produit</th><th>Famille</th><th class="num">Prix TTC</th><th>Stock &amp; alerte</th><th>Rotation</th><th class="num">Ventes 3 mois</th><th class="num">Marge initiale</th>
      </tr></thead><tbody>
      ${shown.length ? shown.map((p) => catalogRow(p, selected.has(p.ref), locked || readOnly)).join('') : '<tr><td colspan="8" class="empty">Aucun produit ne correspond.</td></tr>'}
      </tbody></table></div>
      ${rows.length > shown.length ? `<div class="more"><button class="btn soft sm" data-action="more">Afficher plus (${int(rows.length - shown.length)} restants)</button></div>` : ''}
    </div>`;
}

function kpi(color, icon, label, value, hint = '', valueClass = '', small = false) {
  return `<div class="kpi"><div class="kpi-ic ${color}"><i class="fa-solid ${icon}"></i></div><div style="min-width:0">
    <p class="k-label">${label}</p><p class="k-value ${small ? 'sm' : ''} ${valueClass}" ${small ? `title="${value}"` : ''}>${value}</p>${hint ? `<p class="k-hint">${hint}</p>` : ''}</div></div>`;
}

const depotDetail = (p) => DEPOTS.map((d) => `<span class="dep">${d.label} ${p.stockByDepot[d.key] || 0}</span>`).join(' ');

function rotationCell(m) {
  const r = ROT[m.status] || ROT.none;
  const value = m.rotation === null ? '' : ` ${m.rotation.toFixed(2).replace('.', ',')}`;
  const cover = m.coverageDays !== null ? `<div class="psub">${int(m.coverageDays)} j de stock</div>` : (m.stock > 0 ? '<div class="psub">aucune vente</div>' : '');
  return `<span class="badge ${r.badge}">${r.label}${value}</span>${cover}`;
}

function catalogRow(p, isSel, locked) {
  const m = lineMetrics(p, salesOf(p.ref), 0);
  return `<tr class="${isSel ? 'sel' : ''}">
    <td class="ctr"><input type="checkbox" class="chk" data-action="toggle" data-ref="${esc(p.ref)}" ${isSel ? 'checked' : ''} ${locked ? 'disabled' : ''} aria-label="Sélectionner ${esc(p.name)}"></td>
    <td><div class="prow">${rowThumb(p.ref)}<div><div class="pname">${esc(p.name)}</div><div class="psub">${esc(p.ref)}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</div></div></div></td>
    <td>${p.family ? `<span class="chip">${esc(p.family)}</span>` : ''}</td>
    <td class="num">${money(p.priceTtc)}</td>
    <td><div><b>${int(p.stock)} u.</b> ${m.status === 'rupture' ? '<span class="badge red"><i class="fa-solid fa-triangle-exclamation"></i> Risque</span>' : ''}</div><div class="psub" title="Stock par dépôt">${depotDetail(p)}</div></td>
    <td>${rotationCell(m)}</td>
    <td class="num"><b style="color:#4f46e5">${int(m.sales3m)}</b></td>
    <td class="num ${m.marginPct === null ? 'muted' : 'ok-t'}">${m.marginPct === null ? 'coût inconnu' : pct(m.marginPct)}</td>
  </tr>`;
}

function toggleProduct(ref) {
  const c = getActive();
  if (!c || promotionsCreated(c) || !can('products.edit')) return;
  const items = state.draftItems || (state.draftItems = []);
  const idx = items.findIndex((i) => i.ref === ref);
  if (idx >= 0) items.splice(idx, 1);
  else {
    const p = state.productsByRef.get(ref);
    items.push({ ref, productId: '', name: p?.name || ref, remisePct: 0 });
  }
  setDirty(true);
  renderProducts();
}

// ── Étape 3 : remises, marge et promotions ──────────────────────────────
function renderDecision() {
  const c = getActive();
  if (!c) { $('#tab-decision').innerHTML = needActive('decision'); return; }
  const locked = promotionsCreated(c);
  const rights = { remise: !locked && can('discounts.edit'), remove: !locked && can('products.edit') };
  const validated = c.status === 'validated' && !state.dirty;
  const nextAction = can('creation.ai')
    ? '<button class="btn primary" data-action="tab" data-tab="creation">Étape suivante : création <i class="fa-solid fa-arrow-right"></i></button>'
    : locked
      ? '<span class="badge emerald"><i class="fa-solid fa-check"></i> Promotions créées</span>'
      : validated
        ? '<span class="badge emerald"><i class="fa-solid fa-check"></i> Remises validées</span>'
        : (can('planning.edit') && rights.remise ? '<button class="btn success" data-action="validate-remises"><i class="fa-solid fa-check"></i> Valider les remises</button>' : '');
  const head = stepHead(3, 'Remises, simulation de marge &amp; promotions',
    can('promotions.apply')
      ? 'Ajustez la remise de chaque produit, vérifiez la marge puis créez les promotions dans Sage et PrestaShop.'
      : 'Ajustez la remise de chaque produit, vérifiez la marge puis validez les remises : l’administrateur créera les promotions.',
    `<button class="btn soft" data-action="export-decision"><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter CSV</button>
     ${nextAction}`);
  const dataHtml = dataStateHtml();
  if (dataHtml) { $('#tab-decision').innerHTML = head + dataHtml; return; }

  const lines = draftLines();
  const shownLines = filterSortDecision(lines);
  const known = lines.filter((l) => l.m);
  const totals = campaignTotals(known.map((l) => l.m));
  const missing = lines.filter((l) => !l.m);
  const noRemise = known.filter((l) => !(l.item.remisePct > 0)).length;

  $('#tab-decision').innerHTML = `${head}
    <div class="kpis">
      ${kpi('indigo', 'fa-sack-dollar', 'CA prévisionnel TTC', money(totals.potentialTtc), 'Si le stock sélectionné est écoulé au prix remisé')}
      ${kpi('emerald', 'fa-coins', 'Marge nette prévue (HT)', money(totals.potentialMarginHt), totals.missingCost ? `${totals.missingCost} produit(s) sans coût exclus` : 'Prix remisé HT − coût (CMUP)', 'ok-t')}
      ${kpi('purple', 'fa-percent', 'Taux de marge moyen', pct(totals.avgDiscountedMarginPct), 'Pondéré par le CA HT prévu')}
      ${kpi('red', 'fa-triangle-exclamation', `Marges < ${MARGIN_ALERT_PCT} %`, int(totals.alerts), 'Produits à revoir', totals.alerts ? 'bad-t' : '')}
    </div>
    ${missing.length ? `<div class="notice warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">${missing.length} référence(s) introuvable(s) dans Sage : ${missing.map((l) => esc(l.item.ref)).join(', ')}.</div></div>` : ''}
    ${!lines.length ? `<div class="notice warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">Aucun produit sélectionné. Retournez à l’étape 2 pour cocher des produits.</div><button class="btn sm light" data-action="tab" data-tab="products">Étape 2</button></div>` : ''}
    <div class="card">
      <div class="tbl-head">
        <h3>Tableau de décision tarifaire &amp; remises</h3>
        <div class="actions">
          ${locked ? '<span class="badge emerald"><i class="fa-solid fa-lock"></i> Figé : promotions créées</span>' : !rights.remise ? '<span class="badge slate"><i class="fa-solid fa-eye"></i> Consultation</span>' : `
          <label class="small muted" for="globalRemise">Remise globale</label>
          <input id="globalRemise" type="number" class="remise-in" min="0" max="90" step="1" placeholder="%">
          <button class="btn light sm" data-action="apply-global">${shownLines.length < lines.length ? `Appliquer aux ${shownLines.length} affichés` : 'Appliquer à tous'}</button>`}
          <input type="search" class="field sm" style="width:240px" placeholder="Rechercher (réf., désignation, famille)" value="${esc(state.decision.q)}" data-input="decision-q" aria-label="Rechercher dans le tableau des remises">
          <span class="small muted">${shownLines.length < lines.length ? `${shownLines.length} affiché(s) sur ` : ''}${lines.length} produit(s)</span>
        </div>
      </div>
      <div class="table-wrap"><table class="tbl"><thead><tr>
        ${sortTh('name', 'Produit')}${sortTh('priceTtc', 'Prix actuel TTC', true)}${sortTh('stock', 'Stock')}${sortTh('sales3m', 'Ventes 3 m', true)}${sortTh('rotation', 'Rotation')}${sortTh('marginPct', 'Marge init.', true)}
        ${sortTh('remisePct', 'Remise', true)}${sortTh('discountedTtc', 'Prix remisé TTC', true)}${sortTh('discountedMarginPct', 'Marge remisée', true)}<th class="num">Action</th>
      </tr></thead><tbody>
        ${shownLines.map((l) => decisionRow(l, rights)).join('') || `<tr><td colspan="10" class="empty">${lines.length ? 'Aucun produit ne correspond à la recherche.' : 'Aucun produit.'}</td></tr>`}
      </tbody>
      ${known.length ? `<tfoot><tr><td>Total</td><td></td><td>${int(known.reduce((a, l) => a + l.m.stock, 0))} u.</td><td class="num">${int(known.reduce((a, l) => a + l.m.sales3m, 0))}</td><td></td><td></td><td></td>
        <td class="num">${money(totals.potentialTtc)}</td><td class="num">${pct(totals.avgDiscountedMarginPct)}</td><td></td></tr></tfoot>` : ''}
      </table></div>
    </div>
    <p class="small muted">Rotation = ventes des 3 derniers mois ÷ stock (Normandie + Magenta + Expo MA)${state.salesInfo ? `, ventes du ${frDate(state.salesInfo.from)} au ${frDate(state.salesInfo.to)}` : ''}. Prix remisé arrondi au franc. Marge calculée sur le prix HT (TGC déduite) et le CMUP.</p>
    ${renderPromotionsPanel(c, noRemise)}`;
}

// Recherche (réf., désignation, famille) puis tri par colonne ; les totaux restent calculés sur tout.
const DECISION_SORT = {
  name: (l) => (l.product?.name || l.item.name || l.item.ref).toLowerCase(),
  priceTtc: (l) => l.product?.priceTtc,
  stock: (l) => l.m?.stock,
  sales3m: (l) => l.m?.sales3m,
  rotation: (l) => l.m?.rotation,
  marginPct: (l) => l.m?.marginPct,
  remisePct: (l) => l.item.remisePct,
  discountedTtc: (l) => l.m?.discountedTtc,
  discountedMarginPct: (l) => l.m?.discountedMarginPct,
};
function filterSortDecision(lines) {
  const { q, sortKey, sortDir } = state.decision;
  const needle = q.trim().toLowerCase();
  let out = needle
    ? lines.filter((l) => `${l.item.ref} ${l.product?.name || l.item.name} ${l.product?.family || ''} ${l.product?.supplier || ''}`.toLowerCase().includes(needle))
    : [...lines];
  const get = DECISION_SORT[sortKey];
  if (get) {
    out = out.sort((a, b) => {
      const va = get(a); const vb = get(b);
      const missA = va === null || va === undefined || Number.isNaN(va);
      const missB = vb === null || vb === undefined || Number.isNaN(vb);
      if (missA || missB) return missA - missB; // valeurs inconnues toujours en bas
      return (typeof va === 'string' ? va.localeCompare(vb, 'fr') : va - vb) * sortDir;
    });
  }
  return out;
}
function sortTh(key, label, num = false) {
  const on = state.decision.sortKey === key;
  const icon = on ? (state.decision.sortDir > 0 ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  return `<th class="${num ? 'num' : ''}" aria-sort="${on ? (state.decision.sortDir > 0 ? 'ascending' : 'descending') : 'none'}">
    <button class="th-sort ${on ? 'on' : ''}" data-action="decision-sort" data-key="${key}">${label} <i class="fa-solid ${icon}" aria-hidden="true"></i></button></th>`;
}

function decisionRow({ item, product: p, m }, rights) {
  if (!p) {
    return `<tr><td><div class="pname">${esc(item.name || item.ref)}</div><div class="psub">${esc(item.ref)} · introuvable dans Sage</div></td><td colspan="8"></td>
      <td class="num">${!rights.remove ? '' : `<button class="icon-btn" data-action="remove" data-ref="${esc(item.ref)}" aria-label="Retirer"><i class="fa-solid fa-trash"></i></button>`}</td></tr>`;
  }
  const alert = m.marginAlert && item.remisePct > 0;
  return `<tr>
    <td><div class="prow">${rowThumb(p.ref)}<div><div class="pname">${esc(p.name)}</div><div class="psub">${esc(p.ref)}${p.taxKnown ? ` · TGC ${int(p.taxRate)} %` : ' · <span class="bad-t">TGC inconnue</span>'}</div></div></div></td>
    <td class="num">${money(p.priceTtc)}</td>
    <td><b>${int(p.stock)} u.</b><div class="psub">${depotDetail(p)}</div></td>
    <td class="num">${int(m.sales3m)}</td>
    <td>${rotationCell(m)}</td>
    <td class="num">${m.marginPct === null ? '<span class="muted">—</span>' : pct(m.marginPct)}</td>
    <td class="num">${!rights.remise ? `<b>${pct(item.remisePct, 0)}</b>` : `<input type="number" class="remise-in" min="0" max="90" step="1" value="${item.remisePct || 0}" data-input="remise" data-ref="${esc(item.ref)}" aria-label="Remise ${esc(p.name)} en pourcentage">`}</td>
    <td class="num price-new">${money(m.discountedTtc)}</td>
    <td class="num ${m.discountedMarginPct === null ? 'muted' : alert ? 'bad-t' : 'ok-t'}">${alert ? '<i class="fa-solid fa-triangle-exclamation"></i> ' : ''}${pct(m.discountedMarginPct)}
      <div class="psub">${m.unitMarginHt === null ? 'coût inconnu' : `${money(m.unitMarginHt)} / u. HT`}</div></td>
    <td class="num">${!rights.remove ? '' : `<button class="icon-btn" data-action="remove" data-ref="${esc(item.ref)}" aria-label="Retirer ${esc(p.name)}"><i class="fa-solid fa-trash"></i></button>`}</td>
  </tr>`;
}

function renderPromotionsPanel(c, noRemise) {
  const promos = c.promotions || [];
  const failed = promos.filter((p) => !p.created);
  const created = promos.filter((p) => p.created);
  const groups = new Map();
  (state.draftItems || []).forEach((i) => { if (i.remisePct > 0) groups.set(i.remisePct, (groups.get(i.remisePct) || 0) + 1); });
  const canApply = !state.dirty && groups.size > 0 && (created.length === 0 || failed.length > 0);
  const list = promos.length ? `<div class="promo-list">${promos.map((p) => `
    <div class="promo-row"><span class="pct">−${String(p.remisePct).replace('.', ',')} %</span>
      <div class="grow"><b>${esc(p.intitule)}</b><div class="psub">${p.refs.length} référence(s)${p.promoId ? ` · promotion Sage n° ${p.promoId}` : ''} · ${new Date(p.at).toLocaleString('fr-FR')}</div>
      ${p.blockedRefs?.length ? `<div class="psub bad-t">Déjà en promotion sur la période : ${p.blockedRefs.map(esc).join(', ')}</div>` : ''}
      ${p.droppedRefs?.length ? `<div class="psub">Ignorées (hors Sage) : ${p.droppedRefs.map(esc).join(', ')}</div>` : ''}
      ${!p.created ? `<div class="psub bad-t">${esc(p.message)}</div>` : ''}</div>
      <span class="badge ${p.created ? 'emerald' : 'red'}"><i class="fa-solid ${p.created ? 'fa-check' : 'fa-xmark'}"></i> Sage</span>
      <span class="badge ${p.prestaOk ? 'emerald' : p.created ? 'amber' : 'slate'}"><i class="fa-solid fa-globe"></i> PrestaShop ${p.prestaOk ? 'OK' : p.created ? 'à vérifier' : '—'}</span>
    </div>`).join('')}</div>` : '';
  return `<div class="card pad">
    <div class="tbl-head" style="padding:0 0 14px;border:0">
      <div><h3><i class="fa-solid fa-tags" style="color:#4f46e5"></i> Promotions Sage &amp; PrestaShop</h3>
      <p class="small muted">Une promotion Sage est créée par taux de remise, du ${frDate(c.startDate)} au ${frDate(c.endDate)}, puis répercutée en prix spécifiques sur le site.</p></div>
      ${can('promotions.apply')
        ? `<button class="btn success" data-action="apply-promos" ${canApply ? '' : 'disabled'}><i class="fa-solid fa-rocket"></i> ${failed.length && created.length ? 'Relancer les promotions en échec' : 'Créer les promotions dans Sage et PrestaShop'}</button>`
        : '<span class="badge slate"><i class="fa-solid fa-lock"></i> Réservé à l’administrateur</span>'}
    </div>
    ${state.dirty && can('promotions.apply') ? '<div class="notice warn"><i class="fa-solid fa-floppy-disk"></i><div class="grow">Enregistrez la campagne avant de créer les promotions.</div></div>' : ''}
    ${!can('promotions.apply') && groups.size && !created.length ? '<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Une fois les remises enregistrées, l’administrateur crée les promotions dans Sage et PrestaShop depuis cette page.</div></div>' : ''}
    ${!promos.length && groups.size ? `<p class="small muted">${groups.size} promotion(s) à créer : ${[...groups.entries()].sort((a, b) => a[0] - b[0]).map(([r, n]) => `−${r} % (${n} produit${n > 1 ? 's' : ''})`).join(' · ')}${noRemise ? ` · ${noRemise} produit(s) sans remise ne seront pas mis en promotion` : ''}.</p>` : ''}
    ${!groups.size && !promos.length ? '<p class="small muted">Saisissez au moins une remise pour préparer les promotions.</p>' : ''}
    ${list}
  </div>`;
}

async function applyPromotions() {
  const c = getActive();
  if (!c || state.dirty) return;
  let plan;
  try {
    ({ json: plan } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/promotions/plan`));
  } catch (e) { notify('error', esc(e.message)); return; }
  if (!plan.toCreate?.length) { notify('info', 'Aucune nouvelle promotion à créer.'); return; }
  const lines = draftLines();
  const alerts = lines.filter((l) => l.m?.marginAlert && l.item.remisePct > 0).length;
  const body = `
    <p class="muted" style="margin-bottom:12px">Les promotions suivantes vont être <b>créées réellement dans Sage</b>, puis appliquées en prix spécifiques sur <b>PrestaShop</b>. Elles seront actives en caisse et sur le site pendant la période.</p>
    <div class="promo-list">${plan.toCreate.map((p) => `<div class="promo-row"><span class="pct">−${String(p.remisePct).replace('.', ',')} %</span>
      <div class="grow"><b>${esc(p.intitule)}</b><div class="psub">${p.refs.length} référence(s) · du ${frDate(p.dateDebut)} au ${frDate(p.dateFin)}</div></div></div>`).join('')}</div>
    ${alerts ? `<div class="notice warn" style="margin-top:12px"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">${alerts} produit(s) ont une marge remisée inférieure à ${MARGIN_ALERT_PCT} %.</div></div>` : ''}`;
  const ok = await confirmModal('Créer les promotions ?', body, 'Créer les promotions');
  if (!ok) return;
  const btn = document.querySelector('[data-action="apply-promos"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Création en cours (Sage puis PrestaShop)…'; }
  try {
    const { status, json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/promotions/apply`, { method: 'POST', body: { baseUpdatedAt: c.updatedAt }, timeoutMs: 16 * 60_000 });
    if (json.campaign) { replaceCampaign(json.campaign); resetDraft(); }
    notify(status === 200 ? 'ok' : 'warn', esc(json.message || (status === 200 ? 'Promotions créées.' : 'Création partielle : voir le détail.')), { sticky: status !== 200 });
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', esc(e.message), { sticky: true });
  }
  render();
}

function confirmModal(title, bodyHtml, okLabel) {
  return new Promise((resolve) => {
    const dlg = $('#confirmModal');
    $('#cfTitle').textContent = title;
    $('#cfBody').innerHTML = bodyHtml;
    $('#cfOk').textContent = okLabel;
    const done = (v) => { dlg.close(); resolve(v); };
    $('#cfOk').onclick = () => done(true);
    dlg.querySelector('[data-close]').onclick = () => done(false);
    dlg.oncancel = () => resolve(false);
    dlg.showModal();
  });
}

// ── Étape 4 : consignes pour ChatGPT Plus ───────────────────────────────
const CREATIVE_KEY = 'campagnes:creative:v1';
function loadCreativePrefs() {
  try { Object.assign(state.creative, JSON.parse(store.get(CREATIVE_KEY) || '{}')); } catch { /* réglages par défaut */ }
}
function saveCreativePrefs() {
  const { format, ambiance, custom, showOld, onlyDiscounted, overrides } = state.creative;
  store.set(CREATIVE_KEY, JSON.stringify({ format, ambiance, custom, showOld, onlyDiscounted, overrides }));
}
loadCreativePrefs();

// Photo produit PrestaShop (même origine : téléchargeable et affichable).
// Chargées 4 par 4 ; chaque miniature déjà affichée est mise à jour sur place (pas de re-rendu).
const coverQueue = [];
let coverRunning = 0;
function loadCover(ref) {
  if (!ref || state.covers.has(ref)) return;
  state.covers.set(ref, { status: 'loading' });
  coverQueue.push(ref);
  pumpCovers();
}
function pumpCovers() {
  while (coverRunning < 4 && coverQueue.length) {
    const ref = coverQueue.shift();
    coverRunning += 1;
    api(`/api/prestashop/url-by-reference?ref=${encodeURIComponent(ref)}`)
      .then(({ json }) => {
        const id = Number(json?.productId || 0);
        state.covers.set(ref, id ? { status: 'ok', url: `/api/prestashop/product-cover/${id}` } : { status: 'none' });
      })
      .catch(() => state.covers.set(ref, { status: 'none' }))
      .finally(() => {
        coverRunning -= 1;
        document.querySelectorAll(`[data-cover="${CSS.escape(ref)}"]`).forEach((el) => { el.innerHTML = coverInner(ref); });
        pumpCovers();
      });
  }
}
function coverInner(ref) {
  const c = state.covers.get(ref);
  return c?.status === 'ok' ? `<img src="${c.url}" alt="" loading="lazy">`
    : c?.status === 'none' ? '<i class="fa-regular fa-image" title="Pas de photo sur le site"></i>'
      : c?.status === 'loading' ? '<span class="spin"></span>' : '<i class="fa-regular fa-image"></i>';
}
function coverHtml(ref) {
  return `<div class="thumb" data-cover="${esc(ref)}">${coverInner(ref)}</div>`;
}
// Miniature de ligne (étapes 2 et 3) : chargée quand elle devient visible à l'écran.
const rowThumb = (ref) => `<div class="thumb sm" data-cover="${esc(ref)}" data-lazy-cover>${coverInner(ref)}</div>`;
const coverObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    coverObserver.unobserve(e.target);
    loadCover(e.target.dataset.cover);
  }
}, { rootMargin: '300px' }) : null;
new MutationObserver(() => {
  document.querySelectorAll('[data-lazy-cover]:not([data-watched])').forEach((el) => {
    el.dataset.watched = '1';
    if (coverObserver) coverObserver.observe(el); else loadCover(el.dataset.cover);
  });
}).observe(document.body, { childList: true, subtree: true });

// Copie dans le presse-papiers, y compris en HTTP (http://house n'est pas un « contexte sécurisé »).
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* repli ci-dessous */ }
  const ta = Object.assign(document.createElement('textarea'), { value: text });
  ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function creativeProducts() {
  return draftLines()
    .filter((l) => l.product && (!state.creative.onlyDiscounted || l.item.remisePct > 0))
    .map((l) => {
      const o = state.creative.overrides[l.item.ref] || {};
      return {
        ref: l.item.ref,
        name: o.name ?? l.product.name,
        subtitle: o.subtitle ?? sentenceCase(l.product.family),
        priceTtc: l.product.priceTtc,
        discountedTtc: l.m.discountedTtc,
        remisePct: l.item.remisePct,
      };
    });
}
function imagePromptFor(p) {
  const { format, ambiance, custom, showOld } = state.creative;
  return buildImagePrompt({ ...p, format, ambiance, customAmbiance: custom, showOldPrice: showOld });
}

function renderCreation() {
  const el = $('#tab-creation');
  const c = getActive();
  const head = stepHead(4, 'Création des visuels avec ChatGPT', 'Consignes prêtes à coller dans ChatGPT Plus, avec la photo du produit et le logo House en pièces jointes. Les prix viennent du tableau validé.',
    `<a class="btn soft" href="/campagnes/logo-house.png" download="logo-house.png"><i class="fa-solid fa-download"></i> Logo House</a>
     <button class="btn primary" data-action="tab" data-tab="publish">Étape suivante : déposer les visuels <i class="fa-solid fa-arrow-right"></i></button>`);
  if (!c) { el.innerHTML = `${head}<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Sélectionnez d’abord une campagne à l’étape 1.</div></div>`; return; }
  const dataHtml = dataStateHtml();
  if (dataHtml) { el.innerHTML = head + dataHtml; return; }
  const cr = state.creative;
  const products = creativeProducts();
  products.forEach((p) => loadCover(p.ref));
  const captions = buildCaptionsPrompt({ campaignName: c.name, startDate: c.startDate, endDate: c.endDate, products });
  el.innerHTML = `${head}
    <div class="card pad">
      <div class="howto">
        <div><b>1. Photo + logo</b>Téléchargez la photo du produit et le logo House (bouton en haut).</div>
        <div><b>2. Consigne</b>Cliquez sur « Copier la consigne » du produit.</div>
        <div><b>3. ChatGPT</b>Nouvelle conversation : joignez la photo et le logo, collez la consigne, envoyez.</div>
        <div><b>4. Vérifiez</b>Nom, prix et ancien prix doivent être exacts. Sinon, demandez la correction à ChatGPT.</div>
        <div><b>5. Déposez</b>Téléchargez l’image et déposez-la à l’étape 5.</div>
      </div>
    </div>
    <div class="card pad" style="display:grid;gap:14px">
      <div><label class="lbl">Format</label><div class="chips">${Object.entries(FORMATS).map(([k, v]) => `<button class="chip-btn ${cr.format === k ? 'on' : ''}" data-action="creative-format" data-format="${k}">${v.label} · ${v.size}</button>`).join('')}</div></div>
      <div class="two" style="grid-template-columns:minmax(0,1fr) minmax(0,2fr)">
        <div><label class="lbl" for="crAmb">Ambiance</label><select id="crAmb" class="field" data-input="creative-setting" data-key="ambiance">${AMBIANCES.map((a) => `<option value="${a.id}" ${cr.ambiance === a.id ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</select></div>
        <div><label class="lbl" for="crCustom">Ambiance personnalisée (remplace la liste)</label><input id="crCustom" class="field" value="${esc(cr.custom)}" placeholder="un jardin tropical au coucher du soleil, piscine en arrière-plan" data-input="creative-setting" data-key="custom"></div>
      </div>
      <div class="chips">
        <label class="chip-btn ${cr.showOld ? 'on' : ''}"><input type="checkbox" class="chk" ${cr.showOld ? 'checked' : ''} data-input="creative-setting" data-key="showOld"> Afficher l’ancien prix barré et le % de remise</label>
        <label class="chip-btn ${cr.onlyDiscounted ? 'on' : ''}"><input type="checkbox" class="chk" ${cr.onlyDiscounted ? 'checked' : ''} data-input="creative-setting" data-key="onlyDiscounted"> Seulement les produits remisés</label>
      </div>
    </div>
    ${products.length ? `<div class="prompt-grid">${products.map((p) => `
      <div class="card prompt-card">
        <div class="prompt-head">
          ${coverHtml(p.ref)}
          <div style="flex:1;min-width:0;display:grid;gap:6px">
            <input class="field sm" style="width:100%" value="${esc(p.name)}" data-input="creative-override" data-ref="${esc(p.ref)}" data-field="name" aria-label="Nom affiché sur le visuel">
            <input class="field sm" style="width:100%" value="${esc(p.subtitle)}" data-input="creative-override" data-ref="${esc(p.ref)}" data-field="subtitle" placeholder="Sous-titre (ex. Salon extérieur)" aria-label="Sous-titre">
            <div class="small"><b class="price-new">${formatPriceF(p.remisePct > 0 ? p.discountedTtc : p.priceTtc)}</b>${p.remisePct > 0 ? ` <s class="muted">${formatPriceF(p.priceTtc)}</s> <span class="badge red">-${p.remisePct} %</span>` : ''} <span class="psub">· ${esc(p.ref)}</span></div>
          </div>
        </div>
        <textarea class="prompt-text" readonly aria-label="Consigne pour ChatGPT">${esc(imagePromptFor(p))}</textarea>
        <div class="actions">
          <button class="btn primary sm" data-action="copy-prompt" data-ref="${esc(p.ref)}"><i class="fa-regular fa-copy"></i> Copier la consigne</button>
          ${state.covers.get(p.ref)?.status === 'ok' ? `<a class="btn soft sm" href="${state.covers.get(p.ref).url}" download="${esc(p.ref)}.jpg"><i class="fa-solid fa-download"></i> Photo produit</a>` : ''}
        </div>
      </div>`).join('')}</div>`
      : `<div class="notice warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">Aucun produit ${cr.onlyDiscounted ? 'remisé ' : ''}dans cette campagne. Saisissez des remises à l’étape 3${cr.onlyDiscounted ? ' ou décochez « Seulement les produits remisés »' : ''}.</div></div>`}
    ${products.length ? `<div class="card pad" style="display:grid;gap:10px">
      <h3 style="font-weight:700"><i class="fa-solid fa-pen-nib" style="color:#4f46e5"></i> Textes des publications</h3>
      <p class="small muted">Légendes Instagram/Facebook et hashtags pour tous les produits. Collez-les ensuite dans chaque visuel à l’étape 5.</p>
      <textarea class="prompt-text" readonly aria-label="Consigne pour les textes">${esc(captions)}</textarea>
      <div><button class="btn primary sm" data-action="copy-captions"><i class="fa-regular fa-copy"></i> Copier la consigne des textes</button></div>
    </div>` : ''}`;
}

// ── Étape 5 : stratégie marketing et budget ─────────────────────────────
function campaignPotentialTtc() {
  const lines = draftLines().filter((l) => l.m);
  return campaignTotals(lines.map((l) => l.m)).potentialTtc || 0;
}
function strategyDraft(c) {
  const st = state.strategy;
  if (st.campaignId !== c.id) {
    const saved = c.strategy;
    st.campaignId = c.id;
    st.dirty = false;
    st.data = saved
      ? JSON.parse(JSON.stringify(saved))
      : { budget: 0, objective: 'destockage', caTarget: campaignPotentialTtc(), channels: allocate(0, 'destockage'), phases: defaultPhases(c.startDate, c.endDate) };
    // Canaux ajoutés depuis l'enregistrement : présents avec 0 F.
    CHANNELS.forEach(({ key }) => { if (!st.data.channels.some((x) => x.key === key)) st.data.channels.push({ key, planned: 0, spent: 0, notes: '' }); });
  }
  return st.data;
}
function renderStrategyCard(c) {
  const d = strategyDraft(c);
  const t = strategyTotals(d, campaignPotentialTtc());
  const chLabel = (k) => CHANNELS.find((x) => x.key === k)?.label || k;
  const pctOf = (v) => (d.budget > 0 ? `${Math.round((v / d.budget) * 100)} %` : '—');
  return `<div class="card pad" style="display:grid;gap:14px">
    <div class="tbl-head" style="padding:0;border:0"><div><h3><i class="fa-solid fa-chess" style="color:#4f46e5"></i> Stratégie &amp; budget</h3>
      <p class="small muted">Fixez le budget, répartissez-le par canal, suivez le dépensé et planifiez les temps forts.${d.updatedAt ? ` Enregistrée le ${new Date(d.updatedAt).toLocaleString('fr-FR')} par ${esc(d.updatedBy)}.` : ''}</p></div>
      <div class="actions">${state.strategy.dirty ? '<span class="badge amber">Non enregistrée</span>' : ''}
        <button class="btn soft sm" data-action="strat-copy"><i class="fa-regular fa-copy"></i> Consigne plan média (ChatGPT)</button>
        <button class="btn primary sm" data-action="strat-save" ${state.strategy.dirty ? '' : 'disabled'}><i class="fa-solid fa-floppy-disk"></i> Enregistrer la stratégie</button></div></div>
    <div class="two" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
      <div><label class="lbl" for="stBudget">Budget total (F)</label><input id="stBudget" class="field" type="number" min="0" step="1000" value="${d.budget || ''}" placeholder="500000" data-input="strat" data-field="budget"></div>
      <div><label class="lbl" for="stObj">Objectif</label><select id="stObj" class="field" data-input="strat" data-field="objective">${Object.entries(OBJECTIVES).map(([k, o]) => `<option value="${k}" ${d.objective === k ? 'selected' : ''}>${o.label}</option>`).join('')}</select></div>
      <div><label class="lbl" for="stCa">CA visé TTC (F)</label><input id="stCa" class="field" type="number" min="0" step="1000" value="${d.caTarget || ''}" data-input="strat" data-field="caTarget"></div>
    </div>
    <div class="kpis">
      ${kpi('indigo', 'fa-wallet', 'Budget', money(t.budget), t.shareOfCa !== null ? `${pct(t.shareOfCa)} du CA visé` : (t.budget > 0 ? 'Saisissez le CA visé' : 'Saisissez le budget'))}
      ${kpi('purple', 'fa-list-check', 'Réparti', money(t.planned), t.overPlanned ? 'Dépasse le budget' : `Reste à répartir : ${money(t.budget - t.planned)}`, t.overPlanned ? 'bad-t' : '')}
      ${kpi('amber', 'fa-receipt', 'Dépensé', money(t.spent), `Restant : ${money(t.remaining)}`, t.overSpent ? 'bad-t' : '')}
      ${kpi('emerald', 'fa-arrow-trend-up', 'Retour attendu', t.roi !== null ? `× ${t.roi.toFixed(1).replace('.', ',')}` : '—', 'CA visé ÷ budget')}
    </div>
    ${t.overPlanned ? '<div class="notice error"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">La répartition dépasse le budget fixé.</div></div>' : ''}
    ${t.overSpent ? '<div class="notice error"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">Les dépenses dépassent le budget fixé.</div></div>' : ''}
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Canal</th><th class="num">Prévu (F)</th><th class="num">Part</th><th class="num">Dépensé (F)</th><th class="num">Écart</th><th>Notes</th></tr></thead><tbody>
      ${d.channels.map((ch) => `<tr><td class="pname">${esc(chLabel(ch.key))}</td>
        <td class="num"><input class="remise-in" style="width:120px" type="number" min="0" step="1000" value="${ch.planned || 0}" data-input="strat-ch" data-key="${ch.key}" data-field="planned" aria-label="Prévu ${esc(chLabel(ch.key))}"></td>
        <td class="num small muted">${pctOf(ch.planned)}</td>
        <td class="num"><input class="remise-in" style="width:120px" type="number" min="0" step="1000" value="${ch.spent || 0}" data-input="strat-ch" data-key="${ch.key}" data-field="spent" aria-label="Dépensé ${esc(chLabel(ch.key))}"></td>
        <td class="num ${ch.spent > ch.planned ? 'bad-t' : 'muted'}">${money(ch.planned - ch.spent)}</td>
        <td><input class="field sm" style="width:100%" value="${esc(ch.notes)}" placeholder="ciblage, support, contact…" data-input="strat-ch" data-key="${ch.key}" data-field="notes"></td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td class="num">${money(t.planned)}</td><td class="num">${pctOf(t.planned)}</td><td class="num">${money(t.spent)}</td><td class="num">${money(t.planned - t.spent)}</td><td></td></tr></tfoot></table></div>
    <div class="actions"><button class="btn light sm" data-action="strat-allocate"><i class="fa-solid fa-wand-magic-sparkles"></i> Proposer une répartition (${esc((OBJECTIVES[d.objective] || OBJECTIVES.destockage).label)})</button>
      <button class="btn soft sm" data-action="strat-phases"><i class="fa-regular fa-calendar"></i> Recalculer les temps forts</button></div>
    <div style="display:grid;gap:8px"><h3 style="font-weight:700;font-size:14px">Temps forts</h3>
      ${d.phases.map((p, i) => `<div class="promo-row" style="align-items:flex-start">
        <input class="field sm" style="width:150px" value="${esc(p.label)}" data-input="strat-ph" data-idx="${i}" data-field="label" aria-label="Temps fort">
        <input class="field sm" type="date" value="${esc(p.date)}" data-input="strat-ph" data-idx="${i}" data-field="date" aria-label="Date">
        <textarea class="field" style="flex:1;min-width:220px;height:56px;padding:8px 10px" data-input="strat-ph" data-idx="${i}" data-field="actions" aria-label="Actions">${esc(p.actions)}</textarea></div>`).join('')}
    </div>
    <div style="display:grid;gap:8px"><h3 style="font-weight:700;font-size:14px"><i class="fa-solid fa-robot" style="color:#4f46e5"></i> Stratégie de l’IA</h3>
      <p class="small muted">Copiez la consigne du plan média, collez-la dans ChatGPT, Claude ou Gemini, puis collez ici sa réponse complète. Elle est enregistrée avec la campagne ; le bouton reprend les montants par canal et les temps forts de son bloc JSON final.</p>
      <textarea id="stPlan" class="field" style="height:${d.plan ? 320 : 140}px;padding:10px 12px;font-family:inherit;line-height:1.5" placeholder="Collez ici la stratégie rédigée par l’IA…" data-input="strat" data-field="plan">${esc(d.plan || '')}</textarea>
      <div class="actions"><button class="btn light sm" data-action="strat-import"><i class="fa-solid fa-file-import"></i> Appliquer les montants et temps forts de l’IA</button></div>
    </div>
  </div>`;
}
// Le re-rendu au « change » ne doit pas avaler le clic qui a provoqué la sortie du champ.
let pointerDown = false;
let pendingPublishRender = false;
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
document.addEventListener('pointerup', () => {
  pointerDown = false;
  if (pendingPublishRender) setTimeout(() => { if (pendingPublishRender) renderPublish(); }, 0);
}, true);
function importAiStrategy() {
  const d = state.strategy.data;
  const ta = $('#stPlan');
  if (ta) d.plan = ta.value;
  const r = parseAiStrategy(d.plan);
  if (r.error) { notify('warn', esc(r.error)); return; }
  const prev = new Map(d.channels.map((c) => [c.key, c]));
  d.budget = r.budget;
  d.channels = r.channels.map((c) => ({ ...c, spent: prev.get(c.key)?.spent || 0, notes: c.notes || prev.get(c.key)?.notes || '' }));
  if (r.phases.length) d.phases = r.phases;
  setStrategyDirty();
  notify('ok', `Stratégie de l’IA appliquée : budget ${esc(money(r.budget))}, ${r.phases.length} temps fort(s).${r.ignored.length ? ` Canaux non numériques ignorés : ${esc(r.ignored.join(', '))}.` : ''} Vérifiez puis enregistrez.`);
}
async function saveStrategy() {
  const c = getActive();
  if (!c || !state.strategy.data) return;
  try {
    const { json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/strategy`, { method: 'PUT', body: state.strategy.data });
    replaceCampaign(json.campaign);
    state.strategy.campaignId = ''; // recharge depuis la version enregistrée
    notify('ok', 'Stratégie enregistrée.');
    renderPublish();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', esc(e.message));
  }
}
function setStrategyDirty() {
  state.strategy.dirty = true;
  if (pointerDown) pendingPublishRender = true; else renderPublish();
}

// ── Étape 5 : visuels et diffusion ──────────────────────────────────────
const CHANNEL_LABELS = { instagram: 'Instagram', 'instagram-story': 'Story Instagram', facebook: 'Facebook', site: 'Site', magasin: 'Magasin' };
const VISUAL_STATUS = { draft: ['slate', 'À publier'], scheduled: ['indigo', 'Programmé'], published: ['emerald', 'Publié'] };

async function loadVisuals(campaignId) {
  state.visuals = { campaignId, list: null, loading: true, error: '' };
  try {
    const { json } = await api(`/api/campaigns/${encodeURIComponent(campaignId)}/visuals`);
    if (state.visuals.campaignId === campaignId) state.visuals.list = json.visuals || [];
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    state.visuals.error = e.message;
  } finally {
    state.visuals.loading = false;
    if (state.tab === 'publish') renderPublish();
  }
}

async function uploadVisuals(files) {
  const c = getActive();
  if (!c || !files?.length) return;
  for (const file of files) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { notify('warn', `« ${esc(file.name)} » ignoré : PNG, JPEG ou WEBP uniquement.`); continue; }
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(c.id)}/visuals`, {
        method: 'POST', credentials: 'same-origin', body: file,
        headers: { 'Content-Type': file.type, 'x-filename': encodeURIComponent(file.name) },
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) return showLogin();
      if (!res.ok) throw new Error(json?.error || `Erreur ${res.status}`);
      (state.visuals.list ||= []).push(json.visual);
    } catch (e) {
      notify('error', `« ${esc(file.name)} » : ${esc(e.message)}`);
    }
  }
  renderPublish();
}

const visualTimers = new Map();
function saveVisual(vid, patch, delay = 0) {
  const c = getActive();
  const v = (state.visuals.list || []).find((x) => x.id === vid);
  if (!c || !v) return;
  Object.assign(v, patch);
  clearTimeout(visualTimers.get(vid));
  visualTimers.set(vid, setTimeout(async () => {
    try {
      const { json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/visuals/${encodeURIComponent(vid)}`, { method: 'PUT', body: patch });
      Object.assign(v, json.visual);
    } catch (e) {
      if (e instanceof AuthError) return showLogin();
      notify('error', `Visuel non enregistré : ${esc(e.message)}`);
    }
  }, delay));
}

function renderPublish() {
  pendingPublishRender = false;
  const el = $('#tab-publish');
  const c = getActive();
  const head = stepHead(5, 'Visuels & diffusion', 'Déposez les visuels créés avec ChatGPT, ajoutez la légende, les canaux et la date de publication.');
  if (!c) { el.innerHTML = `${head}<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Sélectionnez d’abord une campagne à l’étape 1.</div></div>`; return; }
  if (state.visuals.campaignId !== c.id) { loadVisuals(c.id); el.innerHTML = `${head}<div class="card pad"><span class="spin"></span> Chargement des visuels…</div>`; return; }
  if (state.visuals.error) { el.innerHTML = `${head}<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">${esc(state.visuals.error)}</div></div>`; return; }
  const list = state.visuals.list || [];
  const items = state.draftItems || [];
  const nameOf = (ref) => state.productsByRef.get(ref)?.name || items.find((i) => i.ref === ref)?.name || ref;
  const fileUrl = (v, dl) => `/api/campaigns/${encodeURIComponent(c.id)}/visuals/${encodeURIComponent(v.id)}/file${dl ? '?download=1' : ''}`;
  const planned = [...list].filter((v) => v.scheduledAt).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const toCheck = list.filter((v) => !v.checked).length;
  el.innerHTML = `${head}
    ${renderStrategyCard(c)}
    <label class="dropzone" data-dropzone>
      <i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i>
      <b>Déposez ici les visuels créés dans ChatGPT</b>
      <span class="small">ou cliquez pour les choisir · PNG, JPEG ou WEBP · 15 Mo maximum par image</span>
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden data-input="visual-upload">
    </label>
    ${toCheck ? `<div class="notice warn"><i class="fa-solid fa-spell-check"></i><div class="grow">${toCheck} visuel(s) à vérifier : relisez le nom, le prix et l’ancien prix avant publication, puis cochez « Prix et textes vérifiés ».</div></div>` : ''}
    ${list.length ? `<div class="visual-grid">${list.map((v) => {
      const [badge, label] = VISUAL_STATUS[v.status] || VISUAL_STATUS.draft;
      return `<div class="card visual-card">
        <div class="visual-img"><img src="${fileUrl(v)}" alt="${esc(v.originalName)}" loading="lazy"></div>
        <div class="visual-body">
          <div class="ev-top"><span class="badge ${badge}">${label}</span><span class="small muted" title="${esc(v.originalName)}">${esc((v.originalName || '').slice(0, 32))}</span></div>
          <select class="field sm" style="width:100%" data-input="visual-field" data-vid="${v.id}" data-field="ref" aria-label="Produit du visuel">
            <option value="">Produit : aucun / plusieurs</option>
            ${items.map((i) => `<option value="${esc(i.ref)}" ${v.ref === i.ref ? 'selected' : ''}>${esc(nameOf(i.ref))} · ${esc(i.ref)}</option>`).join('')}
          </select>
          <textarea class="field" placeholder="Légende de la publication (collez le texte obtenu dans ChatGPT)" data-input="visual-caption" data-vid="${v.id}" aria-label="Légende">${esc(v.caption)}</textarea>
          <div class="chips">${Object.entries(CHANNEL_LABELS).map(([k, lbl]) => `<label class="chip-btn ${v.channels.includes(k) ? 'on' : ''}"><input type="checkbox" class="chk" ${v.channels.includes(k) ? 'checked' : ''} data-input="visual-channel" data-vid="${v.id}" data-channel="${k}"> ${lbl}</label>`).join('')}</div>
          <div class="two">
            <div><label class="lbl">Publication prévue</label><input type="datetime-local" class="field sm" style="width:100%" value="${esc(v.scheduledAt)}" data-input="visual-field" data-vid="${v.id}" data-field="scheduledAt"></div>
            <div><label class="lbl">Statut</label><select class="field sm" style="width:100%" data-input="visual-field" data-vid="${v.id}" data-field="status">${Object.entries(VISUAL_STATUS).map(([k, [, l]]) => `<option value="${k}" ${v.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          </div>
          <label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="chk" ${v.checked ? 'checked' : ''} data-input="visual-field" data-vid="${v.id}" data-field="checked"> Prix et textes vérifiés</label>
          <div class="actions">
            <a class="btn soft sm" href="${fileUrl(v, true)}"><i class="fa-solid fa-download"></i> Télécharger</a>
            <button class="btn soft sm" data-action="visual-copy-caption" data-vid="${v.id}"><i class="fa-regular fa-copy"></i> Copier la légende</button>
            <button class="icon-btn" data-action="visual-delete" data-vid="${v.id}" aria-label="Supprimer le visuel"><i class="fa-solid fa-trash"></i></button>
          </div>
        </div>
      </div>`;
    }).join('')}</div>` : '<div class="card empty">Aucun visuel déposé pour cette campagne.</div>'}
    ${planned.length ? `<div class="card"><div class="tbl-head"><h3><i class="fa-regular fa-calendar" style="color:#4f46e5"></i> Planning de diffusion</h3></div>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Canaux</th><th>Produit</th><th>Statut</th><th>Vérifié</th></tr></thead><tbody>
      ${planned.map((v) => `<tr><td>${new Date(v.scheduledAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td>
        <td>${v.channels.map((k) => `<span class="chip">${CHANNEL_LABELS[k]}</span>`).join(' ') || '<span class="muted">—</span>'}</td>
        <td>${v.ref ? esc(nameOf(v.ref)) : '<span class="muted">—</span>'}</td>
        <td><span class="badge ${(VISUAL_STATUS[v.status] || VISUAL_STATUS.draft)[0]}">${(VISUAL_STATUS[v.status] || VISUAL_STATUS.draft)[1]}</span></td>
        <td>${v.checked ? '<span class="ok-t"><i class="fa-solid fa-check"></i></span>' : '<span class="bad-t">à vérifier</span>'}</td></tr>`).join('')}
      </tbody></table></div></div>` : ''}
    <p class="small muted">Publication sur les réseaux : pour l’instant, téléchargez le visuel et copiez la légende, puis publiez-les (ou programmez-les dans Metricool). La publication automatique pourra être branchée plus tard.</p>`;
}

// ── Administration : tableau de bord et droits ──────────────────────────
async function loadAdmin() {
  state.admin.loading = true; state.admin.error = '';
  renderAdmin();
  try {
    const [dash, access] = await Promise.all([api('/api/campaigns/admin/dashboard'), state.admin.dirty ? null : api('/api/campaigns/admin/access')]);
    state.admin.dashboard = dash.json;
    if (access) state.admin.access = access.json;
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    state.admin.error = e.message;
  } finally {
    state.admin.loading = false;
    if (state.tab === 'admin') renderAdmin();
  }
}

function renderAdmin() {
  const el = $('#tab-admin');
  if (!can('admin')) { el.innerHTML = ''; return; }
  const { dashboard: d, access: a, loading, error } = state.admin;
  if (!d && !loading && !error) { loadAdmin(); return; }
  const head = `<div class="card head-card"><div><div class="title-row"><span class="badge indigo"><i class="fa-solid fa-shield-halved"></i> Administrateur</span><h2>Tableau de bord &amp; droits</h2></div>
    <p>Vue d’ensemble des campagnes, points à traiter, activité et gestion des accès.</p></div>
    <div class="actions"><button class="btn soft" data-action="admin-refresh"><i class="fa-solid fa-rotate"></i> Actualiser</button></div></div>`;
  if (error) { el.innerHTML = `${head}<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">${esc(error)}</div></div>`; return; }
  if (!d) { el.innerHTML = `${head}<div class="card pad"><span class="spin"></span> Chargement…</div>`; return; }
  const k = d.kpis;
  const levelIcon = { error: ['red', 'fa-circle-exclamation'], warn: ['amber', 'fa-triangle-exclamation'], info: ['indigo', 'fa-circle-info'] };
  const o = d.outlook || {};
  el.innerHTML = `${head}
    <div class="kpis">
      ${kpi('indigo', 'fa-play', 'Campagnes en cours', int(k.running), `${int(k.upcoming30)} à venir sous 30 jours`)}
      ${kpi('blue', 'fa-box-open', 'Produits en campagne', int(k.activeProducts), 'Campagnes en cours et à venir')}
      ${kpi('emerald', 'fa-sack-dollar', 'CA TTC prévisionnel', money(k.activePotentialTtc), 'Stock remisé, dernières sauvegardes')}
      ${kpi('purple', 'fa-tags', 'Promotions Sage', int(k.promosCreated), k.promosFailed ? `${k.promosFailed} en échec` : 'Aucun échec', '', false)}
      ${kpi('red', 'fa-triangle-exclamation', 'Alertes marge', int(k.marginAlerts), `Marges remisées < ${MARGIN_ALERT_PCT} %`, k.marginAlerts ? 'bad-t' : '')}
      ${kpi('amber', 'fa-users', 'Utilisateurs actifs', int(k.users), `${int(k.byStatus.draft || 0)} brouillon(s) · ${int(k.byStatus.validated || 0)} validée(s)`)}
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px">
      <div class="card pad"><h3 style="font-weight:700;margin-bottom:12px"><i class="fa-solid fa-list-check" style="color:#4f46e5"></i> Points à traiter</h3>
        ${d.todo.length ? `<div class="promo-list" style="margin:0">${d.todo.map((t) => `<div class="promo-row"><span class="badge ${levelIcon[t.level][0]}"><i class="fa-solid ${levelIcon[t.level][1]}"></i></span>
          <div class="grow"><b>${esc(t.name)}</b><div class="psub">${esc(t.text)}</div></div>
          <button class="btn light sm" data-action="select" data-id="${esc(t.campaignId)}" data-next="decision">Ouvrir</button></div>`).join('')}</div>` : '<p class="muted">Rien à signaler sur les 45 prochains jours.</p>'}
      </div>
      <div class="card pad"><h3 style="font-weight:700;margin-bottom:12px"><i class="fa-regular fa-calendar-check" style="color:#4f46e5"></i> Synchronisation Outlook</h3>
        ${o.configured ? `<p><b>${esc(o.calendarName)}</b> · ${esc(o.mailbox)}</p>
          <p class="small muted">Toutes les ${int(o.intervalMin)} min · dernière synchro ${o.at ? new Date(o.at).toLocaleString('fr-FR') : 'pas encore'}</p>
          ${o.ok === false ? `<div class="notice error" style="margin-top:10px"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">${esc(o.error)}</div></div>` : o.ok ? '<p class="small ok-t" style="margin-top:8px"><i class="fa-solid fa-check"></i> Dernière synchro réussie</p>' : ''}`
          : '<p class="muted">Non configurée.</p>'}
      </div>
    </div>
    <div class="card"><div class="tbl-head"><h3>Campagnes en cours et à venir (30 jours)</h3></div>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>Campagne</th><th>Période</th><th>Statut</th><th class="num">Produits</th><th class="num">Remisés</th><th class="num">CA TTC prévu</th><th>Promotions</th><th class="num"></th></tr></thead><tbody>
      ${d.next.length ? d.next.map((c) => `<tr><td class="pname">${c.running ? '<span class="badge emerald">En cours</span> ' : ''}${esc(c.name)}</td>
        <td class="small">${frDate(c.startDate)} → ${frDate(c.endDate)}</td><td>${statusBadge(c)}</td>
        <td class="num">${int(c.products)}</td><td class="num">${int(c.discounted)}</td><td class="num">${money(c.potentialTtc)}</td>
        <td>${c.promosCreated ? `<span class="badge emerald">${c.promosCreated} créée(s)</span>` : c.promosFailed ? `<span class="badge red">${c.promosFailed} échec(s)</span>` : '<span class="badge slate">À créer</span>'}</td>
        <td class="num"><button class="btn light sm" data-action="select" data-id="${esc(c.id)}" data-next="decision">Ouvrir</button></td></tr>`).join('') : '<tr><td colspan="8" class="empty">Aucune campagne en cours ou à venir.</td></tr>'}
      </tbody></table></div></div>
    <div class="card"><div class="tbl-head"><div><h3><i class="fa-solid fa-file-zipper" style="color:#4f46e5"></i> Dossiers des campagnes</h3>
      <p class="small muted">Disponible dès que des produits sont sélectionnés. ZIP : photos des produits nommées par la désignation + fichier Excel (désignation, prix public TTC, remise, prix remisé).</p></div></div>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>Campagne</th><th>Période</th><th>Statut</th><th class="num">Produits</th><th class="num">Remisés</th><th class="num"></th></tr></thead><tbody>
      ${(d.folders || []).length ? d.folders.map((c) => `<tr><td class="pname">${esc(c.name)}${c.status === 'validated' && c.updatedBy ? `<div class="psub">validée par ${esc(c.updatedBy)}</div>` : ''}</td>
        <td class="small">${frDate(c.startDate)} → ${frDate(c.endDate)}</td><td>${statusBadge(c)}</td>
        <td class="num">${int(c.products)}</td><td class="num">${int(c.discounted)}</td>
        <td class="num" style="white-space:nowrap"><a class="btn soft sm" href="/studio/?campaign=${encodeURIComponent(c.id)}" target="_blank" rel="noopener" data-action="canva-studio" data-id="${esc(c.id)}" title="Produits à gauche, Canva à droite (dans House Insight)"><i class="fa-solid fa-palette"></i> Studio Canva</a>
          <a class="btn primary sm" href="/api/campaigns/${encodeURIComponent(c.id)}/export.zip" data-action="zip-download"><i class="fa-solid fa-download"></i> Télécharger le ZIP</a></td></tr>`).join('')
        : '<tr><td colspan="6" class="empty">Aucune campagne en cours ou à venir avec des produits.</td></tr>'}
      </tbody></table></div></div>
    ${renderAccessEditor(a)}
    <div class="card"><div class="tbl-head"><h3>Activité récente</h3></div>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Utilisateur</th><th>Action</th><th>Campagne</th><th>Détail</th></tr></thead><tbody>
      ${d.activity.length ? d.activity.map((x) => `<tr><td class="small" style="white-space:nowrap">${new Date(x.at).toLocaleString('fr-FR')}</td><td>${esc(x.user)}</td><td>${esc(x.action)}</td>
        <td>${esc(x.campaignName)}</td><td class="small muted">${esc(x.detail)}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">Aucune activité enregistrée.</td></tr>'}
      </tbody></table></div></div>`;
}

function renderAccessEditor(a) {
  if (!a) return '';
  const roleIds = Object.keys(a.roles);
  const roleOptions = (sel) => roleIds.map((r) => `<option value="${esc(r)}" ${r === sel ? 'selected' : ''}>${esc(a.roles[r].label)}</option>`).join('');
  return `<div class="card">
    <div class="tbl-head"><div><h3><i class="fa-solid fa-user-lock" style="color:#4f46e5"></i> Utilisateurs &amp; droits</h3>
      <p class="small muted">Chaque utilisateur se connecte soit avec son compte Windows (mot de passe Windows), soit avec un compte House Insight dont vous définissez le mot de passe.${a.envAdmins?.length ? ` Toujours administrateur (server.env) : ${a.envAdmins.map(esc).join(', ')}.` : ''}</p></div>
      <div class="actions">${state.admin.dirty ? '<span class="badge amber">Non enregistré</span>' : a.updatedAt ? `<span class="small muted">Modifié le ${new Date(a.updatedAt).toLocaleString('fr-FR')} par ${esc(a.updatedBy)}</span>` : ''}
        <button class="btn primary sm" data-action="admin-save-access" ${state.admin.dirty ? '' : 'disabled'}>Enregistrer les droits</button></div></div>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Identifiant</th><th>Nom affiché</th><th>Rôle</th><th>Connexion</th><th class="ctr">Actif</th><th class="num"></th></tr></thead><tbody>
      ${a.users.map((u, i) => `<tr>
        <td><input class="field sm" value="${esc(u.username)}" data-input="admin-user" data-idx="${i}" data-field="username" aria-label="Identifiant" placeholder="prenom.nom"></td>
        <td><input class="field sm" value="${esc(u.displayName)}" data-input="admin-user" data-idx="${i}" data-field="displayName" aria-label="Nom affiché" placeholder="Prénom Nom"></td>
        <td><select class="field sm" data-input="admin-user" data-idx="${i}" data-field="role" aria-label="Rôle">${roleOptions(u.role)}</select></td>
        <td><select class="field sm" data-input="admin-user" data-idx="${i}" data-field="auth" aria-label="Type de connexion">
          <option value="windows" ${u.auth !== 'local' ? 'selected' : ''}>Windows</option><option value="local" ${u.auth === 'local' ? 'selected' : ''}>Compte House Insight</option></select>
          ${u.auth === 'local' ? `<div style="margin-top:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">${u.hasPassword ? '<span class="badge emerald"><i class="fa-solid fa-key"></i> Mot de passe défini</span>' : '<span class="badge amber">Pas de mot de passe</span>'}
            <button class="btn light sm" data-action="admin-set-password" data-idx="${i}" ${state.admin.dirty ? 'disabled title="Enregistrez d’abord les droits"' : ''}>${u.hasPassword ? 'Réinitialiser' : 'Définir'}</button></div>` : ''}</td>
        <td class="ctr"><input type="checkbox" class="chk" ${u.active ? 'checked' : ''} data-input="admin-user" data-idx="${i}" data-field="active" aria-label="Compte actif"></td>
        <td class="num"><button class="icon-btn" data-action="admin-remove-user" data-idx="${i}" aria-label="Retirer ${esc(u.username)}"><i class="fa-solid fa-trash"></i></button></td></tr>`).join('')}
      <tr><td colspan="6"><button class="btn light sm" data-action="admin-add-user"><i class="fa-solid fa-user-plus"></i> Ajouter un utilisateur</button></td></tr>
    </tbody></table></div>
    <div class="tbl-head" style="border-top:1px solid var(--s100)"><h3>Rôles et permissions</h3>
      <div class="actions"><input class="field sm" id="newRoleName" placeholder="Nom du nouveau rôle" maxlength="60" aria-label="Nom du nouveau rôle"><button class="btn light sm" data-action="admin-add-role"><i class="fa-solid fa-plus"></i> Ajouter le rôle</button></div></div>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Permission</th>${roleIds.map((r) => `<th class="ctr">${esc(a.roles[r].label)}${r !== 'admin' && r !== 'lecture' ? ` <button class="icon-btn" data-action="admin-remove-role" data-role="${esc(r)}" aria-label="Supprimer le rôle ${esc(a.roles[r].label)}"><i class="fa-solid fa-xmark"></i></button>` : ''}</th>`).join('')}</tr></thead><tbody>
      ${a.permissions.map((p) => `<tr><td>${esc(p.label)}</td>${roleIds.map((r) => `<td class="ctr"><input type="checkbox" class="chk" data-input="admin-perm" data-role="${esc(r)}" data-perm="${esc(p.key)}" ${a.roles[r].permissions.includes(p.key) ? 'checked' : ''} ${r === 'admin' ? 'disabled' : ''} aria-label="${esc(p.label)} pour ${esc(a.roles[r].label)}"></td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
  </div>`;
}

let pwdUser = null;
function openPasswordModal(user) {
  if (!user?.username || state.admin.dirty) return;
  pwdUser = user;
  const min = state.admin.access?.passwordMinLength || 8;
  $('#pwdTitle').textContent = `${user.hasPassword ? 'Réinitialiser' : 'Définir'} le mot de passe de ${user.displayName || user.username}`;
  $('#pwdHint').textContent = `Identifiant de connexion : ${user.username}. Au moins ${min} caractères. Communiquez-le à la personne de vive voix, pas par écrit.`;
  $('#pwd1').value = ''; $('#pwd2').value = ''; $('#pwdError').textContent = '';
  $('#pwdShow').checked = false; $('#pwd1').type = 'password'; $('#pwd2').type = 'password';
  $('#pwdModal').showModal();
  $('#pwd1').focus();
}
$('#pwdShow').addEventListener('change', () => { const t = $('#pwdShow').checked ? 'text' : 'password'; $('#pwd1').type = t; $('#pwd2').type = t; });
['pwd1', 'pwd2'].forEach((id) => $(`#${id}`).addEventListener('input', () => { $('#pwdError').textContent = ''; }));
$('#pwdForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const min = state.admin.access?.passwordMinLength || 8;
  const p1 = $('#pwd1').value; const p2 = $('#pwd2').value;
  if (p1.length < min) { $('#pwdError').textContent = `Le mot de passe doit contenir au moins ${min} caractères.`; return; }
  if (p1 !== p2) { $('#pwdError').textContent = 'Les deux mots de passe ne sont pas identiques.'; return; }
  try {
    $('#pwdSubmit').disabled = true;
    await api(`/api/campaigns/admin/users/${encodeURIComponent(pwdUser.username)}/password`, { method: 'POST', body: { password: p1 } });
    $('#pwdModal').close();
    $('#pwd1').value = ''; $('#pwd2').value = '';
    notify('ok', `Mot de passe enregistré pour ${esc(pwdUser.displayName || pwdUser.username)}.`);
    state.admin.access = null;
    loadAdmin();
  } catch (e) {
    if (e instanceof AuthError) { $('#pwdModal').close(); return showLogin(); }
    $('#pwdError').textContent = e.message;
  } finally {
    $('#pwdSubmit').disabled = false;
  }
});
document.querySelectorAll('#pwdModal [data-close]').forEach((b) => b.addEventListener('click', () => { $('#pwd1').value = ''; $('#pwd2').value = ''; $('#pwdModal').close(); }));

function setAdminDirty() { state.admin.dirty = true; renderAdmin(); }

async function saveAccess() {
  const a = state.admin.access;
  const users = a.users.filter((u) => u.username.trim());
  const dup = users.map((u) => u.username.trim().toLowerCase()).find((n, i, arr) => arr.indexOf(n) !== i);
  if (dup) { notify('warn', `L’identifiant « ${esc(dup)} » apparaît deux fois.`); return; }
  try {
    const { json } = await api('/api/campaigns/admin/access', { method: 'PUT', body: { roles: a.roles, users } });
    state.admin.access = json;
    state.admin.dirty = false;
    notify('ok', 'Droits enregistrés. Ils s’appliquent dès la prochaine action des utilisateurs.');
    loadAdmin();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', esc(e.message));
  }
}

// ── Exports CSV ─────────────────────────────────────────────────────────
function downloadCsv(filename, header, rows) {
  const cell = (v) => { const s = String(v ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([String.fromCharCode(0xfeff) + csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const slug = (s) => String(s || 'campagne').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
const num2 = (v) => (Number.isFinite(v) ? v.toFixed(2).replace('.', ',') : '');

function exportDecision() {
  const c = getActive();
  const rows = draftLines().filter((l) => l.m).map(({ item, product: p, m }) => [
    p.ref, p.name, p.family, p.priceTtc, p.stock, ...DEPOTS.map((d) => p.stockByDepot[d.key] || 0), m.sales3m, num2(m.rotation), m.coverageDays ?? '',
    num2(m.marginPct), item.remisePct, m.discountedTtc, num2(m.discountedMarginPct), m.unitMarginHt === null ? '' : Math.round(m.unitMarginHt),
  ]);
  downloadCsv(`decision-${slug(c?.name)}.csv`,
    ['Référence', 'Désignation', 'Famille', 'Prix TTC', 'Stock total', ...DEPOTS.map((d) => `Stock ${d.label}`), 'Ventes 3 mois', 'Rotation', 'Couverture (j)', 'Marge %', 'Remise %', 'Prix remisé TTC', 'Marge remisée %', 'Marge / u HT'], rows);
}
function exportCatalog() {
  const rows = (state.products || []).filter((p) => p.stock > 0).map((p) => {
    const m = lineMetrics(p, salesOf(p.ref), 0);
    return [p.ref, p.name, p.family, p.supplier, p.priceTtc, p.stock, ...DEPOTS.map((d) => p.stockByDepot[d.key] || 0), m.sales3m, num2(m.rotation), ROT[m.status]?.label, num2(m.marginPct)];
  });
  downloadCsv('catalogue-campagnes.csv', ['Référence', 'Désignation', 'Famille', 'Fournisseur', 'Prix TTC', 'Stock total', ...DEPOTS.map((d) => `Stock ${d.label}`), 'Ventes 3 mois', 'Rotation', 'Statut', 'Marge %'], rows);
}

// ── Événements ───────────────────────────────────────────────────────────
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const { action } = el.dataset;
  if (action === 'tab') switchTab(el.dataset.tab);
  else if (action === 'cal-view') { state.calView = el.dataset.view; store.set(VIEW_KEY, state.calView); renderPlanner(); }
  else if (action === 'cal-today') { state.calRef = new Date(); renderPlanner(); }
  else if (action === 'cal-move') {
    const d = new Date(state.calRef); const dir = Number(el.dataset.dir);
    if (el.dataset.unit === 'month') d.setMonth(d.getMonth() + dir, 1);
    else if (el.dataset.unit === 'week') d.setDate(d.getDate() + 7 * dir);
    else d.setFullYear(d.getFullYear() + dir);
    state.calRef = d; renderPlanner();
  }
  else if (action === 'new-period') openPeriodModal('create');
  else if (action === 'edit-period') openPeriodModal('edit');
  else if (action === 'select') selectCampaign(el.dataset.id, el.dataset.next || '');
  else if (action === 'delete') deleteCampaign(el.dataset.id);
  else if (action === 'toggle') toggleProduct(el.dataset.ref);
  else if (action === 'more') { state.catalog.limit += 150; renderProducts(); }
  else if (action === 'remove') {
    state.draftItems = (state.draftItems || []).filter((i) => i.ref !== el.dataset.ref);
    setDirty(true); renderDecision();
  }
  else if (action === 'apply-global') {
    const v = Number($('#globalRemise')?.value);
    if ($('#globalRemise')?.value === '' || !Number.isFinite(v) || v < 0 || v > 90) { notify('warn', 'Saisissez une remise globale entre 0 et 90 %.'); return; }
    // Avec une recherche active, seuls les produits affichés reçoivent la remise.
    const shown = new Set(filterSortDecision(draftLines()).map((l) => l.item.ref));
    (state.draftItems || []).forEach((i) => { if (shown.has(i.ref)) i.remisePct = Math.round(v); });
    setDirty(true); renderDecision();
  }
  else if (action === 'decision-sort') {
    const key = el.dataset.key;
    const d = state.decision;
    if (d.sortKey !== key) { d.sortKey = key; d.sortDir = key === 'name' ? 1 : -1; }
    else if (d.sortDir === (key === 'name' ? 1 : -1)) d.sortDir = -d.sortDir;
    else d.sortKey = ''; // 3e clic : ordre d'origine
    renderDecision();
  }
  else if (action === 'apply-promos') applyPromotions();
  else if (action === 'validate-remises') validateRemises();
  else if (action === 'export-decision') exportDecision();
  else if (action === 'export-catalog') exportCatalog();
  else if (action === 'reload-data') loadData();
  else if (action === 'reload-campaign' && state.pendingServerCopy) {
    replaceCampaign(state.pendingServerCopy); state.pendingServerCopy = null; resetDraft(); el.closest('.notice')?.remove(); render();
  }
  else if (action === 'outlook-sync') syncOutlook();
  else if (action === 'logout') logout();
  else if (action === 'strat-allocate') {
    const d = state.strategy.data;
    if (!(d?.budget > 0)) { notify('warn', 'Saisissez d’abord le budget total.'); return; }
    d.channels = allocate(d.budget, d.objective, d.channels); setStrategyDirty();
  }
  else if (action === 'strat-phases') { const c = getActive(); state.strategy.data.phases = defaultPhases(c.startDate, c.endDate); setStrategyDirty(); }
  else if (action === 'strat-save') saveStrategy();
  else if (action === 'strat-import') importAiStrategy();
  else if (action === 'strat-copy') {
    const c = getActive();
    copyText(buildStrategyPrompt({ campaign: c, strategy: state.strategy.data, products: creativeProducts() }))
      .then((ok) => notify(ok ? 'ok' : 'warn', ok ? 'Consigne du plan média copiée : collez-la dans ChatGPT.' : 'Copie impossible.'));
  }
  else if (action === 'canva-studio' && typeof window.desktopShell?.openCanvaStudio === 'function') {
    ev.preventDefault(); // dans House Insight : fenêtre partagée produits | Canva
    window.desktopShell.openCanvaStudio(el.dataset.id);
  }
  else if (action === 'zip-download') notify('info', 'Préparation du dossier : récupération des photos sur le site, le téléchargement démarre dans quelques secondes…');
  else if (action === 'creative-format') { state.creative.format = el.dataset.format; saveCreativePrefs(); renderCreation(); }
  else if (action === 'copy-prompt') {
    const p = creativeProducts().find((x) => x.ref === el.dataset.ref);
    if (p) copyText(imagePromptFor(p)).then((ok) => notify(ok ? 'ok' : 'warn', ok ? 'Consigne copiée : collez-la dans ChatGPT avec la photo et le logo.' : 'Copie impossible : sélectionnez le texte et faites Ctrl+C.'));
  }
  else if (action === 'copy-captions') {
    const c = getActive();
    copyText(buildCaptionsPrompt({ campaignName: c.name, startDate: c.startDate, endDate: c.endDate, products: creativeProducts() }))
      .then((ok) => notify(ok ? 'ok' : 'warn', ok ? 'Consigne des textes copiée.' : 'Copie impossible : sélectionnez le texte et faites Ctrl+C.'));
  }
  else if (action === 'visual-copy-caption') {
    const v = (state.visuals.list || []).find((x) => x.id === el.dataset.vid);
    if (v?.caption) copyText(v.caption).then((ok) => notify(ok ? 'ok' : 'warn', ok ? 'Légende copiée.' : 'Copie impossible : sélectionnez le texte et faites Ctrl+C.'));
    else notify('info', 'Aucune légende pour ce visuel.');
  }
  else if (action === 'visual-delete') {
    const c = getActive();
    if (!window.confirm('Supprimer ce visuel ?')) return;
    api(`/api/campaigns/${encodeURIComponent(c.id)}/visuals/${encodeURIComponent(el.dataset.vid)}`, { method: 'DELETE' })
      .then(() => { state.visuals.list = (state.visuals.list || []).filter((x) => x.id !== el.dataset.vid); renderPublish(); })
      .catch((e) => notify('error', esc(e.message)));
  }
  else if (action === 'admin-refresh') loadAdmin();
  else if (action === 'admin-set-password') openPasswordModal(state.admin.access.users[Number(el.dataset.idx)]);
  else if (action === 'admin-save-access') saveAccess();
  else if (action === 'admin-add-user') { state.admin.access.users.push({ username: '', displayName: '', role: 'gerant' in state.admin.access.roles ? 'gerant' : 'lecture', auth: 'local', active: true, hasPassword: false }); setAdminDirty(); }
  else if (action === 'admin-remove-user') { state.admin.access.users.splice(Number(el.dataset.idx), 1); setAdminDirty(); }
  else if (action === 'admin-add-role') {
    const label = ($('#newRoleName')?.value || '').trim();
    if (!label) { notify('warn', 'Donnez un nom au nouveau rôle.'); return; }
    const id = slug(label).slice(0, 30) || `role-${Date.now()}`;
    if (state.admin.access.roles[id]) { notify('warn', 'Ce rôle existe déjà.'); return; }
    state.admin.access.roles[id] = { label, permissions: ['view'] };
    setAdminDirty();
  }
  else if (action === 'admin-remove-role') {
    const r = el.dataset.role;
    const used = state.admin.access.users.filter((u) => u.role === r).length;
    if (used) { notify('warn', `Ce rôle est attribué à ${used} utilisateur(s) : changez-leur de rôle d’abord.`); return; }
    delete state.admin.access.roles[r];
    setAdminDirty();
  }
});

let searchTimer = null;
let decisionTimer = null;
document.addEventListener('input', (ev) => {
  const t = ev.target.closest('[data-input="visual-caption"]');
  if (t) saveVisual(t.dataset.vid, { caption: t.value }, 700);
});
document.addEventListener('dragover', (ev) => {
  const z = ev.target.closest?.('[data-dropzone]');
  if (z) { ev.preventDefault(); z.classList.add('over'); }
});
document.addEventListener('dragleave', (ev) => { ev.target.closest?.('[data-dropzone]')?.classList.remove('over'); });
document.addEventListener('drop', (ev) => {
  const z = ev.target.closest?.('[data-dropzone]');
  if (!z) return;
  ev.preventDefault(); z.classList.remove('over');
  uploadVisuals([...(ev.dataTransfer?.files || [])]);
});
document.addEventListener('input', (ev) => {
  const d = ev.target.closest('[data-input="decision-q"]');
  if (!d) return;
  clearTimeout(decisionTimer);
  decisionTimer = setTimeout(() => {
    state.decision.q = d.value; renderDecision();
    const input = document.querySelector('[data-input="decision-q"]');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }, 200);
});
document.addEventListener('input', (ev) => {
  const el = ev.target.closest('[data-input="catalog-q"]');
  if (!el) return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.catalog.q = el.value; state.catalog.limit = 150; renderProducts();
    const input = document.querySelector('[data-input="catalog-q"]');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }, 250);
});
document.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-input]');
  if (!el) return;
  const kind = el.dataset.input;
  if (kind === 'strat') {
    const d = state.strategy.data;
    d[el.dataset.field] = ['objective', 'plan'].includes(el.dataset.field) ? el.value : Math.max(0, Math.round(Number(el.value) || 0));
    setStrategyDirty(); return;
  }
  if (kind === 'strat-ch') {
    const ch = state.strategy.data.channels.find((x) => x.key === el.dataset.key);
    if (!ch) return;
    ch[el.dataset.field] = el.dataset.field === 'notes' ? el.value : Math.max(0, Math.round(Number(el.value) || 0));
    setStrategyDirty(); return;
  }
  if (kind === 'strat-ph') {
    const p = state.strategy.data.phases[Number(el.dataset.idx)];
    if (!p) return;
    p[el.dataset.field] = el.value;
    setStrategyDirty(); return;
  }
  if (kind === 'creative-setting') {
    const key = el.dataset.key;
    state.creative[key] = el.type === 'checkbox' ? el.checked : el.value;
    saveCreativePrefs(); renderCreation(); return;
  }
  if (kind === 'creative-override') {
    const ref = el.dataset.ref;
    state.creative.overrides[ref] = { ...(state.creative.overrides[ref] || {}), [el.dataset.field]: el.value };
    saveCreativePrefs(); renderCreation(); return;
  }
  if (kind === 'visual-upload') { uploadVisuals([...el.files]); el.value = ''; return; }
  if (kind === 'visual-field') {
    const value = el.type === 'checkbox' ? el.checked : el.value;
    saveVisual(el.dataset.vid, { [el.dataset.field]: value });
    if (el.dataset.field !== 'ref') renderPublish();
    return;
  }
  if (kind === 'visual-channel') {
    const v = (state.visuals.list || []).find((x) => x.id === el.dataset.vid);
    if (!v) return;
    const set = new Set(v.channels);
    if (el.checked) set.add(el.dataset.channel); else set.delete(el.dataset.channel);
    saveVisual(v.id, { channels: [...set] });
    renderPublish(); return;
  }
  if (kind === 'admin-user') {
    const u = state.admin.access.users[Number(el.dataset.idx)];
    if (!u) return;
    u[el.dataset.field] = el.type === 'checkbox' ? el.checked : el.value;
    setAdminDirty();
    return;
  }
  if (kind === 'admin-perm') {
    const role = state.admin.access.roles[el.dataset.role];
    if (!role) return;
    const set = new Set(role.permissions);
    if (el.checked) set.add(el.dataset.perm); else set.delete(el.dataset.perm);
    role.permissions = [...set];
    setAdminDirty();
    return;
  }
  if (kind === 'catalog-family') { state.catalog.family = el.value; state.catalog.limit = 150; renderProducts(); }
  else if (kind === 'catalog-filter') { state.catalog.filter = el.value; state.catalog.limit = 150; renderProducts(); }
  else if (kind === 'remise') {
    const item = (state.draftItems || []).find((i) => i.ref === el.dataset.ref);
    if (!item) return;
    const v = Number(el.value);
    item.remisePct = Number.isFinite(v) ? Math.min(90, Math.max(0, Math.round(v))) : 0;
    setDirty(true);
    renderDecision();
    document.querySelector(`[data-input="remise"][data-ref="${CSS.escape(item.ref)}"]`)?.focus();
  }
});

$('#saveBtn').addEventListener('click', saveDraft);
$('#discardBtn').addEventListener('click', () => { resetDraft(); render(); });
document.querySelectorAll('#periodModal [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
window.addEventListener('beforeunload', (ev) => { if (state.dirty) { ev.preventDefault(); ev.returnValue = ''; } });

async function syncOutlook() {
  if (state.outlook?.running) return;
  state.outlook = { ...state.outlook, running: true }; renderSession();
  try {
    const { json } = await api('/api/campaigns/outlook/sync', { method: 'POST', timeoutMs: 180_000 });
    const s = json.summary || {};
    notify('ok', `Synchronisation Outlook terminée : ${s.imported || 0} importée(s), ${s.pulled || 0} mise(s) à jour depuis Outlook, ${(s.pushedNew || 0) + (s.pushedUpdates || 0)} envoyée(s).`);
    if (!state.dirty) { await loadCampaigns(); render(); }
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', `Synchronisation Outlook : ${esc(e.message)}`);
  }
  loadOutlook();
}

init();
