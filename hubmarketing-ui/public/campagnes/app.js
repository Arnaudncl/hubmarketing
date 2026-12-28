// Page autonome "Campagnes marketing" (servie par le serveur central sur /campagnes).
// Étape 1 : périodes et calendrier · Étape 2 : sélection des produits · Étape 3 : remises,
// marge et création des promotions Sage + PrestaShop. Étapes 4 et 5 : à venir.
import {
  DEPOTS, MARGIN_ALERT_PCT, buildProducts, lineMetrics, campaignTotals, suggestProducts, depotKeyOf,
  SLOW_RATIO, slowStatus, slowRanking, stockStatus, SURSTOCK_LEVELS, surstockLevel, suggestCoverage, DEFAULT_COVERAGE_MONTHS, RECENT_MONTHS, SLOW_AGE_MONTHS, MIN_CYCLES,
} from './campaign-math.js';
import { planImport } from './house-import.js';
import { FORMATS, AMBIANCES, formatPriceF, sentenceCase, buildImagePrompt, buildCaptionsPrompt } from './prompts.js';
import { CHANNELS, OBJECTIVES, allocate, defaultPhases, strategyTotals, buildStrategyPrompt, parseAiStrategy } from './strategy.js';
import { LABEL_FORMATS, PRINT_MODES, isPromo, expandCopies, buildPrintDocument, openPrintPreview } from './labels.js';
import {
  REPORT_GROUPS, REPORT_COLUMNS, DEFAULT_REPORT_COLUMNS, buildReportRows, reportTotals, reportColumn, sanitizeColumnKeys, moveColumn,
  CUSTOM_GROUP, NUMERIC_COLUMNS, customKey, formulaRefName, buildCustomColumns, applyCustomColumns, customTotals,
} from './report.js';
import { formulaName } from './formula.js';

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
  recent: { label: 'Arrivage récent', badge: 'indigo' },
  none: { label: '—', badge: 'slate' },
};
const ACTIVE_KEY = 'campagnes:active:v1';
const VIEW_KEY = 'campagnes:view:v1';
const LABEL_MODE_KEY = 'campagnes:labels-mode:v1';
const LABEL_PHOTO_KEY = 'campagnes:labels-photo:v1';
const REPORT_COLS_KEY = 'campagnes:report-cols:v1';
const FREE_KEY = 'campagnes:free-mode:v1'; // « Choisir les produits d'abord » : pas de campagne présélectionnée au chargement
const PRESEL_KEY = 'campagnes:preselection:v1'; // sélection libre (produits choisis avant la campagne), par poste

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
  catalog: { q: '', family: '', filter: 'all', limit: 150, category: '', sub: '', showAllCats: false, level: 0 },
  importer: null, // classeur Excel importé en attente de confirmation
  decision: { q: '', sortKey: '', sortDir: 1 }, // recherche et tri du tableau des remises
  creative: { format: 'square', ambiance: 'auto', custom: '', showOld: true, onlyDiscounted: true, overrides: {} },
  covers: new Map(), // réf. Sage -> { status: 'loading' | 'ok' | 'none', url }
  visuals: { campaignId: '', list: null, loading: false, error: '' },
  strategy: { campaignId: '', data: null, dirty: false }, // brouillon de la stratégie de la campagne active
  pendingServerCopy: null,
  rev: 0,
  me: null, // { username, role, roleLabel, permissions[] }
  admin: { access: null, dashboard: null, loading: false, error: '', dirty: false },
  // Étiquettes magasin : par référence, formats choisis et nombre d'exemplaires ({ big, gondole, copies }).
  // Reporting par promotion : période (vide = dates de la campagne), comparaison, filtres, colonnes choisies.
  report: {
    key: '', data: null, loading: false, error: '', from: '', to: '', compare: 'prev', q: '', promo: '', onlySold: false,
    sortKey: 'amountHt', sortDir: -1, chooser: false, editor: null,
    // Colonnes affichées telles qu'enregistrées (filtrées à l'affichage, une fois les colonnes personnalisées connues).
    colsRaw: (() => { try { return JSON.parse(store.get(REPORT_COLS_KEY)); } catch { return null; } })(),
    custom: { columns: [], values: {}, canEdit: false, built: null }, // colonnes personnalisées partagées
  },
  depotByNo: {}, // DE_No Sage -> clé DEPOTS (ventes par magasin)
  labels: { campaignId: '', campaign: null, list: null, loading: false, error: '', q: '', onlyPromo: true, mode: store.get(LABEL_MODE_KEY) === 'roll' ? 'roll' : 'sheet', photo: store.get(LABEL_PHOTO_KEY) !== '0', sel: {} },
};
const can = (perm) => !!state.me?.permissions?.includes(perm);
// Équipe de vente : remises validées en consultation (sans marge) et étiquettes, rien d'autre.
// Même règle que le serveur (access.js) : étiquettes sans aucun droit de préparation.
const shopRole = () => can('labels.print') && !['planning.create', 'planning.edit', 'planning.delete', 'products.edit', 'products.remove', 'discounts.edit', 'admin'].some(can);
// Retirer un produit : droit dédié, sauf s'il vient d'être ajouté et n'est pas encore enregistré dans la campagne.
const canDrop = (ref) => can('products.remove') || !(getActive()?.items || []).some((i) => i.ref === ref);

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
  setDirty(false);
  // Rechargement complet : rien du compte précédent (catalogue, marges) ne reste en mémoire.
  window.location.reload();
}

// Onglets visibles selon les droits.
function applyPermissions() {
  const shop = shopRole();
  const show = {
    planner: !shop, products: !shop, creation: can('creation.ai'), publish: ['publish', 'visuals.create', 'visuals.edit', 'visuals.delete'].some(can), admin: can('admin'), labels: can('labels.print'), report: !shop,
  };
  document.querySelectorAll('.step-tab').forEach((b) => {
    if (b.dataset.tab in show) b.hidden = !show[b.dataset.tab];
  });
  if (state.tab in show && !show[state.tab]) state.tab = shop ? 'labels' : 'planner';
  document.querySelectorAll('.step-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  // Sous-titre : seulement les étapes accessibles (un gérant s'arrête aux remises).
  $('#brandSteps').textContent = shop
    ? 'Remises validées → Étiquettes & PLV'
    : ['Période', 'Produits', 'Remises', ...(show.creation ? ['Création'] : []), ...(show.publish ? ['Diffusion'] : [])].join(' → ');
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
    // Rechargement complet : page à jour (dernière version déployée) et aucune donnée d'une session
    // précédente en mémoire ; init() reprend la session ouverte par le cookie.
    window.location.reload();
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
  loadSageDb();
  if (!shopRole()) loadSagePromos();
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
  // Équipe de vente : tout vient de la campagne enregistrée (prix et remises validés), jamais des
  // données Sage brutes qui contiennent les prix d'achat.
  if (!shopRole()) loadData();
}

async function loadCampaigns() {
  const { json } = await api('/api/campaigns');
  state.campaigns = Array.isArray(json.campaigns) ? json.campaigns : [];
  if (state.activeId && !getActive()) state.activeId = '';
  if (!state.activeId && store.get(FREE_KEY) !== '1') {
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
    const [products, stock, taxes, sales, catalogues, stockAge, coverage] = await Promise.all([
      api('/api/sage/products', { timeoutMs: 180_000 }),
      api('/api/sage/stock', { timeoutMs: 180_000 }),
      api('/api/sage/taxes?limit=2000', { timeoutMs: 60_000 }),
      api('/api/campaigns/data/sales-window?days=90', { timeoutMs: 120_000 }).catch((e) => ({ error: e })),
      api('/api/campaigns/data/catalogues', { timeoutMs: 60_000 }).catch(() => ({ json: { byNo: {} } })),
      api('/api/campaigns/data/stock-age', { timeoutMs: 180_000 }).catch((e) => ({ error: e })),
      api('/api/campaigns/settings/coverage', { timeoutMs: 30_000 }).catch(() => ({ json: null })),
    ]);
    state.products = buildProducts({
      articles: products.json?.rows || [],
      stockRows: stock.json?.rows || [],
      taxMap: taxes.json?.map || {},
    });
    // Catégorie / sous-catégorie du catalogue Sage ; à défaut, la famille tient lieu de catégorie.
    const catLabel = catalogues.json?.byNo || {};
    for (const p of state.products) {
      p.category = catLabel[p.catNo1] || p.family || '';
      p.subCategory = catLabel[p.catNo2] || '';
    }
    // Historique sur 24 mois : sans lui, le statut retombe sur la rotation 3 mois (campaign-math.js).
    if (stockAge.error) {
      state.stockAge = { ok: false, error: stockAge.error.message };
      notify('warn', `Historique des ventes et des réceptions indisponible : ${esc(stockAge.error.message)}. Le surstock est calculé sur les ventes des 3 derniers mois.`, { sticky: true });
    } else {
      const age = stockAge.json?.byRef || {};
      for (const p of state.products) {
        const a = age[p.ref];
        p.sales12 = a ? a.sales12 : 0;
        p.lastSale = a?.lastSale || '';
        p.lastReceipt = a?.lastReceipt || '';
        p.cycleMonths = a?.cycleMonths ?? null;
      }
      state.stockAge = { ok: true, from: stockAge.json?.from, to: stockAge.json?.to };
    }
    state.coverage = coverage.json || { defaultMonths: DEFAULT_COVERAGE_MONTHS, byCategory: {} };
    state.coverageDraft = null;
    applyCoverageTargets();
    state.productsByRef = new Map(state.products.map((p) => [p.ref, p]));
    state.depotByNo = {};
    for (const row of stock.json?.rows || []) {
      const key = depotKeyOf(row?.LIB_DEPOT || row?.DepotLabel || row?.AS_DesignationDepot || '');
      if (key && row?.DE_No !== undefined && row?.DE_No !== null) state.depotByNo[String(row.DE_No)] = key;
    }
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
  state.draftItems = c ? (c.items || []).map((i) => ({ ref: i.ref, productId: i.productId || '', name: i.name || '', remisePct: Number(i.remisePct) || 0 })) : loadPreselection();
  setDirty(false);
}

// Sélection libre : sans campagne active, la copie de travail est conservée sur le poste (localStorage)
// jusqu'à la création de la campagne.
function loadPreselection() {
  try {
    const list = JSON.parse(store.get(PRESEL_KEY) || '[]');
    return Array.isArray(list) ? list.filter((i) => i?.ref).map((i) => ({ ref: String(i.ref), productId: '', name: String(i.name || ''), remisePct: Number(i.remisePct) || 0 })) : [];
  } catch { return []; }
}
function savePreselection() { store.set(PRESEL_KEY, JSON.stringify(state.draftItems || [])); }
// Modification de la sélection : à enregistrer (campagne) ou conservée sur le poste (sélection libre).
function touchDraft() { if (getActive()) setDirty(true); else savePreselection(); }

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
  store.set(FREE_KEY, '');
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
  const renderers = { planner: renderPlanner, products: renderProducts, decision: renderDecision, creation: renderCreation, publish: renderPublish, admin: renderAdmin, labels: renderLabels, report: renderReport };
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
  $('#session').innerHTML = `${user}${sageDbPicker()}${outlook}`;
  renderSageDbBanner();
}

// ── Base Sage de la session (administrateur) ─────────────────────────────
// Même choix que dans House Insight (cookie commun) : HOUSE par défaut, autre base (ex. EXP_REDSTORE) en consultation.
async function loadSageDb() {
  try {
    const { json } = await api('/api/system/sage-db/session');
    state.sageDb = json;
  } catch { state.sageDb = null; }
  renderSession();
}
function sageDbPicker() {
  const s = state.sageDb;
  if (!s?.isAdmin || !(s.databases?.length > 1)) return '';
  const opts = s.databases.map((db) => `<option value="${esc(db)}"${db === s.activeDatabase ? ' selected' : ''}>${esc(db)}</option>`).join('');
  return `<span class="sage-db${s.scoped ? ' is-scoped' : ''}" title="Base Sage active (choix réservé à l’administrateur, pour cette session uniquement)"><i class="fa-solid fa-database" aria-hidden="true"></i> Base Sage <select data-sage-db aria-label="Base Sage active">${opts}</select></span>`;
}
function renderSageDbBanner() {
  const s = state.sageDb;
  const el = $('#sageDbBanner');
  el.hidden = !s?.scoped;
  el.innerHTML = s?.scoped
    ? `<span>Base Sage <b>${esc(s.activeDatabase)}</b> · consultation seule — ce ne sont pas les données ${esc(s.defaultDatabase)}. Modifications des campagnes et promotions désactivées.</span> <button data-action="sage-db-default">Revenir à ${esc(s.defaultDatabase)}</button>`
    : '';
}
async function switchSageDb(database) {
  const s = state.sageDb;
  if (!s || !database || database === s.activeDatabase) return;
  const toDefault = database.toLowerCase() === String(s.defaultDatabase || '').toLowerCase();
  if (!toDefault && !window.confirm(`Passer sur la base Sage ${database} ?

Consultation seule : les modifications Sage, PrestaShop et campagnes seront désactivées tant que vous n'êtes pas revenu sur ${s.defaultDatabase}.
Les autres utilisateurs restent sur ${s.defaultDatabase}.`)) { renderSession(); return; }
  if (!confirmDiscard()) { renderSession(); return; }
  try {
    await api('/api/system/sage-db/session', { method: 'POST', body: { database } });
    setDirty(false);
    // Rechargement complet : aucune donnée de l'ancienne base ne reste affichée.
    window.location.reload();
  } catch (e) {
    notify('error', `Bascule de base Sage impossible : ${esc(e.message)}`);
    renderSession();
  }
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
    <div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Aucune campagne sélectionnée. Créez ou sélectionnez une période à l’étape 1, ou choisissez d’abord les produits à l’étape 2 puis créez la campagne avec cette sélection.</div>
    <button class="btn soft sm" data-action="tab" data-tab="products">Choisir les produits</button>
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
      `${seg}${canImport() ? '<button class="btn soft" data-action="import-xlsx"><i class="fa-solid fa-file-import" style="color:#4f46e5"></i> Importer une sélection XLSX</button>' : ''}${can('products.edit') ? '<button class="btn soft" data-action="free-select"><i class="fa-solid fa-basket-shopping"></i> Choisir les produits d’abord</button>' : ''}${can('planning.create') ? '<button class="btn primary" data-action="new-period"><i class="fa-solid fa-plus"></i> Définir une période</button>' : ''}`)}
    ${banner}
    <div id="calendar">${renderCalendar()}</div>
    ${sagePromosCard()}`;
}

// ── Promotions en cours dans Sage (base active : HOUSE, ou celle choisie par l'administrateur) ──
async function loadSagePromos() {
  state.sagePromos = { ...(state.sagePromos || {}), loading: true, error: '' };
  if (state.tab === 'planner') render();
  try {
    const { json } = await api('/api/sage/promotions?limit=500&nocache=1');
    state.sagePromos = { loading: false, error: '', rows: json.rows || [] };
  } catch (e) {
    state.sagePromos = { loading: false, error: e.message, rows: [] };
  }
  if (state.tab === 'planner') render();
}
function sagePromosCard() {
  const p = state.sagePromos;
  if (!p) return '';
  const db = state.sageDb;
  const dbName = db?.activeDatabase || db?.defaultDatabase || '';
  const dbBadge = dbName ? `<span class="badge ${db?.scoped ? 'amber' : 'slate'}"><i class="fa-solid fa-database"></i> ${esc(dbName)}</span>` : '';
  const day = (iso) => (iso ? frDate(iso.slice(0, 10)) : 'sans date');
  const rows = (p.rows || []).filter((r) => r.status === 'en_cours');
  let body;
  if (p.loading && !p.rows) body = '<div class="muted">Chargement des promotions Sage…</div>';
  else if (p.error) body = `<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">Promotions Sage indisponibles : ${esc(p.error)}</div></div>`;
  else if (!rows.length) body = '<div class="muted">Aucune promotion en cours dans Sage.</div>';
  else {
    body = `<div class="table-wrap"><table class="tbl"><thead><tr><th>Promotion</th><th>Remise</th><th>Début</th><th>Fin</th><th>Articles</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.intitule)}</td><td>${r.remise ? `-${esc(String(r.remise))} %` : '—'}</td><td>${day(r.dateDebut)}</td><td>${day(r.dateFin)}</td><td>${r.articles || '—'}</td></tr>`).join('')}
    </tbody></table></div>`;
  }
  return `<div class="card sage-promos">
    <div class="cal-head"><h3>Promotions en cours dans Sage · ${rows.length} ${dbBadge}</h3>
      <button class="btn soft sm" data-action="reload-sage-promos"${p.loading ? ' disabled' : ''}><i class="fa-solid fa-rotate"></i> Actualiser</button></div>
    ${body}
  </div>`;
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
      ${list.map((c) => `<tr class="clickable ${c.id === state.activeId ? 'sel' : ''}" data-action="select" data-id="${c.id}" data-next="products" title="Ouvrir ${esc(c.name)}">
        <td class="pname">${c.id === state.activeId ? '<i class="fa-solid fa-circle" style="color:#4f46e5;font-size:8px"></i> ' : ''}${esc(c.name)}</td>
        <td>${frDate(c.startDate)}</td><td>${frDate(c.endDate)}</td><td class="small muted">${esc(c.notes)}</td>
        <td>${statusBadge(c)}</td><td class="num">${(c.items || []).length}</td>
        <td class="num"><button class="btn primary sm" data-action="select" data-id="${c.id}" data-next="products">Sélectionner</button>
        ${can('planning.delete') ? `<button class="icon-btn" data-action="delete" data-id="${c.id}" aria-label="Supprimer ${esc(c.name)}"><i class="fa-solid fa-trash"></i></button>` : ''}</td></tr>`).join('')}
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
  // Toute la carte sélectionne la campagne (les boutons internes gardent leur propre action).
  return `<div class="ev-card clickable ${active ? 'active' : ''}" data-action="select" data-id="${c.id}" data-next="products" title="Ouvrir ${esc(c.name)}">
    <div>
      <div class="ev-top"><span class="badge indigo"><i class="fa-regular fa-calendar"></i> ${frDate(c.startDate)} → ${frDate(c.endDate)}</span>
        ${can('planning.delete') ? `<button class="icon-btn" data-action="delete" data-id="${c.id}" aria-label="Supprimer ${esc(c.name)}"><i class="fa-solid fa-trash"></i></button>` : ''}</div>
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
let periodCarry = null; // produits à reprendre dans la campagne créée (sélection libre ou import)
let periodMode = 'create';
function openPeriodModal(mode, preset = null) {
  periodMode = mode;
  periodCarry = preset?.items || null;
  const c = mode === 'edit' ? getActive() : null;
  const today = new Date();
  $('#periodTitle').textContent = c ? 'Modifier la période de campagne' : 'Définir une nouvelle période de campagne';
  $('#pmSubmit').textContent = c ? 'Enregistrer' : 'Enregistrer et sélectionner';
  $('#pmName').value = c?.name || '';
  $('#pmStart').value = c?.startDate || ymd(today);
  $('#pmEnd').value = c?.endDate || ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14));
  $('#pmNotes').value = c?.notes || '';
  if (preset?.name) $('#pmName').value = preset.name;
  if (preset?.startDate) $('#pmStart').value = preset.startDate;
  if (preset?.endDate) $('#pmEnd').value = preset.endDate;
  if (periodCarry) $('#pmSubmit').textContent = `Créer la campagne (${periodCarry.length} produit(s))`;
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
      const carry = periodCarry;
      const items = (carry || []).map((i) => ({ ref: i.ref, productId: i.productId || '', name: i.name || i.ref, remisePct: Number(i.remisePct) || 0 }));
      const { json } = await api('/api/campaigns', { method: 'POST', body: { ...body, status: 'draft', items } });
      replaceCampaign(json.campaign);
      if (carry && !state.activeId) store.set(PRESEL_KEY, '[]'); // la sélection libre devient la campagne
      state.activeId = json.campaign.id;
      store.set(ACTIVE_KEY, json.campaign.id);
      store.set(FREE_KEY, '');
      resetDraft();
      state.calRef = parseYmd(json.campaign.startDate);
      notify('ok', `Campagne « ${esc(json.campaign.name)} » créée${items.length ? ` avec ${items.length} produit(s) : vérifiez les remises puis enregistrez.` : '.'}`);
      if (items.length) {
        $('#periodModal').close();
        // Instantané des prix, marges et stocks : enregistré depuis le tableau des remises.
        if (state.products) setDirty(true);
        switchTab('decision');
        return;
      }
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
  const free = !c; // sélection libre : produits d'abord, campagne créée ensuite
  const locked = c ? promotionsCreated(c) : false;
  const readOnly = !can('products.edit');
  const selected = new Set((state.draftItems || []).map((i) => i.ref));
  const importBtn = canImport() ? '<button class="btn soft" data-action="import-xlsx"><i class="fa-solid fa-file-import" style="color:#4f46e5"></i> Importer XLSX</button>' : '';
  const head = free
    ? stepHead(2, 'Sélection des produits', 'Sélectionnez d’abord les produits (ou importez un fichier Excel), puis créez la campagne avec cette sélection.',
      `${importBtn}<button class="btn soft" data-action="export-catalog"><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter XLSX</button>
       <span class="badge indigo">${selected.size} produit(s) sélectionné(s)</span>
       ${can('planning.create') ? `<button class="btn primary" data-action="create-from-selection" ${selected.size ? '' : 'disabled'}><i class="fa-solid fa-calendar-plus"></i> Créer la campagne avec la sélection</button>` : ''}`)
    : stepHead(2, 'Catalogue produits &amp; sélection', `Cochez les références à inclure dans « ${esc(c.name)} » et surveillez les risques de rupture.`,
      `${importBtn}<button class="btn soft" data-action="export-catalog"><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter XLSX</button>
       <span class="badge indigo">${selected.size} produit(s) sélectionné(s)</span>
       <button class="btn primary" data-action="tab" data-tab="decision">Étape suivante : remises <i class="fa-solid fa-arrow-right"></i></button>`);
  const dataHtml = dataStateHtml();
  if (dataHtml) { $('#tab-products').innerHTML = head + dataHtml; return; }

  const all = state.products || [];
  const statusCache = new Map(all.map((p) => [p.ref, lineMetrics(p, salesOf(p.ref), 0).status]));
  const slowCache = new Map(all.map((p) => [p.ref, slowStatus(p, salesOf(p.ref))]));
  const withStock = all.filter((p) => p.stock > 0 && !p.dormant);
  const ruptures = withStock.filter((p) => statusCache.get(p.ref) === 'rupture').length;
  const surstock = withStock.filter((p) => statusCache.get(p.ref) === 'surstock').length;
  const unsold = withStock.filter((p) => slowCache.get(p.ref) === 'unsold').length;
  const slow = withStock.filter((p) => slowCache.get(p.ref) === 'slow').length;
  const levelCache = new Map(withStock.filter((p) => statusCache.get(p.ref) === 'surstock').map((p) => [p.ref, surstockLevel(p)]));
  const levelCount = SURSTOCK_LEVELS.map((l) => [...levelCache.values()].filter((v) => v === l.level).length);
  const families = [...new Set(all.map((p) => p.family).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  const { q, family, filter, limit, category, sub, level } = state.catalog;
  // 'priority' = surstock ET non / peu vendus sur 3 mois (les deux indicateurs se combinent)
  const has = (key) => filter === key || (filter === 'priority' && (key === 'surstock' || key === 'slow'));
  const priority = withStock.filter((p) => statusCache.get(p.ref) === 'surstock' && slowCache.get(p.ref)).length;

  let rows;
  if (filter === 'suggest') {
    rows = suggestProducts(all, state.sales, { limit: 60 }).map((s) => s.product);
  } else {
    const needle = q.trim().toLowerCase();
    rows = all.filter((p) => {
      if (filter === 'selected') return selected.has(p.ref);
      if (p.dormant && !selected.has(p.ref)) return false;
      if (family && p.family !== family) return false;
      if (category && p.category !== category) return false;
      if (sub && p.subCategory !== sub) return false;
      if (needle && !`${p.ref} ${p.name} ${p.family} ${p.category} ${p.subCategory} ${p.supplier}`.toLowerCase().includes(needle)) return false;
      if (filter === 'stock' && p.stock <= 0) return false;
      if (['surstock', 'ok', 'rupture', 'recent'].includes(filter) && (p.stock <= 0 || statusCache.get(p.ref) !== filter)) return false;
      if (filter === 'priority' && (p.stock <= 0 || statusCache.get(p.ref) !== 'surstock')) return false;
      if (has('slow') && !slowCache.get(p.ref)) return false;
      if (has('surstock') && level && levelCache.get(p.ref) !== level) return false;
      return true;
    });
    if (filter === 'priority') {
      // Les moins vendus sur 3 mois d'abord, puis le surstock le plus long, puis la plus forte valeur immobilisée.
      rows.sort((a, b) => (salesOf(a.ref) - salesOf(b.ref)) || ((levelCache.get(b.ref) || 0) - (levelCache.get(a.ref) || 0))
        || (b.stock * (b.costHt || 0) - a.stock * (a.costHt || 0)));
    } else if (filter === 'slow') {
      // Les moins vendus d'abord, puis la plus forte valeur de stock immobilisée.
      rows.sort((a, b) => (salesOf(a.ref) - salesOf(b.ref)) || (b.stock * (b.costHt || 0) - a.stock * (a.costHt || 0)));
    } else if (filter === 'surstock' && state.stockAge?.ok) {
      // Du plus critique au plus léger, puis la plus forte valeur de stock immobilisée.
      rows.sort((a, b) => ((levelCache.get(b.ref) || 0) - (levelCache.get(a.ref) || 0)) || (b.stock * (b.costHt || 0) - a.stock * (a.costHt || 0)));
    } else {
      rows.sort((a, b) => (selected.has(b.ref) - selected.has(a.ref)) || (b.stock - a.stock));
    }
  }
  const shown = rows.slice(0, limit);
  // « Tout cocher » porte sur toutes les lignes filtrées (famille incluse), pas seulement celles affichées,
  // et exclut les références déjà en promotion Sage sur la période de la campagne. Sans campagne (sélection
  // libre), pas de période : la vérification se fait une fois la campagne créée.
  const pw = free ? { ready: true, error: '', byRef: new Map() } : promoWindowFor(c);
  const overlapOf = overlapResolver(free ? null : c, pw);
  const promoRef = (p) => overlapOf(p.ref);
  const eligible = rows.filter((p) => !promoRef(p)?.blocked);
  const inPromo = rows.length - eligible.length;
  const toTransfer = rows.filter((p) => promoRef(p)?.kind === 'transfer' && selected.has(p.ref)).length;
  state.catalog.visibleRefs = rows.map((p) => p.ref);
  state.catalog.eligibleRefs = pw.ready ? eligible.map((p) => p.ref) : [];
  const selInRows = rows.filter((p) => selected.has(p.ref)).length;
  const allRowsSelected = eligible.length > 0 && eligible.every((p) => selected.has(p.ref));
  const bulkDisabled = locked || readOnly || filter === 'selected' || !pw.ready || (!eligible.length && !selInRows);
  const scope = sub || category || family;
  const bulkLabel = !pw.ready
    ? (pw.error ? 'Promos Sage indisponibles' : 'Vérification des promos…')
    : allRowsSelected
      ? `Tout décocher${scope ? ` « ${esc(scope)} »` : ''} (${int(selInRows)})`
      : `Tout cocher${scope ? ` « ${esc(scope)} »` : ''} (${int(eligible.length)})`;
  const bulkTitle = `Coche ou décoche tous les produits correspondant aux filtres (catégorie, famille, recherche, statut)${inPromo ? ` — ${inPromo} produit(s) en déstockage ou dans une démarque plus récente exclus` : ''}`;
  const kf = (key) => `data-action="kpi-filter" data-filter="${key}" aria-pressed="${key === 'priority' ? filter === key : has(key)}"`;
  const catChip = category
    ? `<span class="chip on">${esc(category)}${sub ? ` › ${esc(sub)}` : ''} <button class="chip-x" data-action="cat-clear" title="Retirer le filtre catégorie" aria-label="Retirer le filtre catégorie">×</button></span>`
    : '';
  const freeNotice = free
    ? `<div class="notice info"><i class="fa-solid fa-basket-shopping"></i><div class="grow"><b>Sélection libre</b> (aucune campagne active) : la sélection est conservée sur ce poste. Une fois les produits choisis, cliquez sur « Créer la campagne avec la sélection » pour fixer la période, puis réglez les remises à l’étape 3.</div>${state.campaigns.length ? '<button class="btn light sm" data-action="tab" data-tab="planner">Choisir une campagne existante</button>' : ''}</div>`
    : '';
  const lastKpi = free
    ? kpi('purple', 'fa-basket-shopping', 'Sélection libre', `${int(selected.size)} produit(s)`, 'Campagne à créer', '', true)
    : kpi('purple', 'fa-calendar-days', 'Période active', esc(c.name), `${frDate(c.startDate)} → ${frDate(c.endDate)}`, '', true);
  const history = !!state.stockAge?.ok;
  const slowHint = `${int(unsold)} sans vente · ${int(slow)} à moins de ${Math.round(SLOW_RATIO * 100)} % du stock vendu${history ? ` (stock de plus de ${SLOW_AGE_MONTHS} mois)` : ''}`;
  const surstockHint = history ? SURSTOCK_LEVELS.map((l, i) => [l, levelCount[i]]).filter(([l, n]) => l.level !== 1 || n > 0).map(([l, n]) => `${int(n)} ${l.label}`).join(' · ') : 'Ventes 3 mois < 0,5 × stock';

  $('#tab-products').innerHTML = `${head}
    ${freeNotice}
    ${locked ? '<div class="notice info"><i class="fa-solid fa-lock"></i><div class="grow">Les promotions de cette campagne sont déjà créées dans Sage : la sélection est figée. Créez une nouvelle campagne pour une autre opération.</div></div>' : ''}
    <div class="kpis">
      ${kpi('blue', 'fa-box-open', 'Références en stock', int(withStock.length), 'Normandie + Magenta + Expo MA', '', false, kf('stock'))}
      ${kpi('red', 'fa-triangle-exclamation', 'Alertes rupture', int(ruptures), 'Ventes 3 mois > 1,2 × stock', 'bad-t', false, kf('rupture'))}
      ${kpi('amber', 'fa-rotate', 'Produits en surstock', int(surstock), surstockHint, '', false, kf('surstock'))}
      ${kpi('slate', 'fa-snowflake', 'Non / peu vendus (3 mois)', int(unsold + slow), slowHint, '', false, kf('slow'))}
      ${kpi('red', 'fa-fire', 'À déstocker en priorité', int(priority), 'En surstock et non / peu vendus sur 3 mois', priority ? 'bad-t' : '', false, kf('priority'))}
      ${lastKpi}
    </div>
    ${slowCategoriesCard(all)}
    <div class="card">
      <div class="tbl-head">
        <h3>${free ? 'Sélection des produits' : 'Sélection des produits pour la campagne'} ${catChip}</h3>
        <div class="actions">
          <input type="search" class="field sm" style="width:260px" placeholder="Référence, désignation, fournisseur" value="${esc(q)}" data-input="catalog-q" aria-label="Rechercher un produit">
          <select class="field sm" data-input="catalog-family" aria-label="Famille"><option value="">Toutes les familles</option>${families.map((f) => `<option ${f === family ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>
          <select class="field sm" data-input="catalog-filter" aria-label="Filtre">
            ${[['all', 'Tous les produits'], ['stock', 'En stock'], ['suggest', 'Propositions (surstock)'], ['surstock', 'Surstock'], ['slow', 'Non / peu vendus (3 mois)'], ['priority', 'Surstock + non / peu vendus'], ['recent', 'Arrivages récents'], ['ok', 'Équilibré'], ['rupture', 'Rupture'], ['selected', 'Sélectionnés']]
              .map(([v, l]) => `<option value="${v}" ${v === filter ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <button class="btn soft sm" data-action="toggle-all" ${bulkDisabled ? 'disabled' : ''} title="${esc(bulkTitle)}"><i class="fa-solid fa-${allRowsSelected ? 'square-minus' : 'square-check'}"></i> ${bulkLabel}</button>
        </div>
      </div>
      ${pw.ready && inPromo ? `<div class="notice info" style="margin:16px 20px 0"><i class="fa-solid fa-tags"></i><div class="grow">${int(inPromo)} produit(s) de cette liste ne peuvent pas entrer dans la campagne : en <span class="badge red">Déstockage</span> (promotion sans date de fin, prioritaire) ou déjà dans une <span class="badge amber">Démarque plus récente</span>. Ils ne peuvent pas être cochés et seront exclus à la création des promotions.</div></div>` : ''}
      ${pw.ready && toTransfer ? `<div class="notice warn" style="margin:16px 20px 0"><i class="fa-solid fa-right-left"></i><div class="grow">${int(toTransfer)} produit(s) sélectionné(s) sont dans une démarque précédente (badge <span class="badge indigo">Démarque précédente</span>) : à la création des promotions, ils seront <b>retirés de cette démarque</b> (liste de la campagne, promotion Sage et prix PrestaShop) pour passer dans celle-ci.</div></div>` : ''}
      ${pw.error ? `<div class="notice error" style="margin:16px 20px 0"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">Impossible de vérifier les promotions Sage en cours sur la période : ${esc(pw.error)}. « Tout cocher » est désactivé. <button class="btn soft sm" data-action="reload-promo-window">Réessayer</button></div></div>` : ''}
      ${filter === 'suggest' ? '<div class="notice info" style="margin:16px 20px 0"><i class="fa-solid fa-lightbulb"></i><div class="grow">Produits en surstock (ventes 3 mois inférieures à la moitié du stock), classés par valeur de stock immobilisée. Bons candidats à remiser.</div></div>' : ''}
      ${filter === 'slow' ? `<div class="notice info" style="margin:16px 20px 0"><i class="fa-solid fa-snowflake"></i><div class="grow">Produits en stock${history ? ` depuis au moins ${SLOW_AGE_MONTHS} mois` : ''}, sans vente ou ayant écoulé moins de ${Math.round(SLOW_RATIO * 100)} % de leur stock sur les 3 derniers mois, du moins vendu au plus vendu. Cliquez aussi sur « Produits en surstock » pour ne garder que ceux en surstock.</div></div>` : ''}
      ${filter === 'priority' ? `<div class="notice error" style="margin:16px 20px 0"><i class="fa-solid fa-fire"></i><div class="grow"><b>À déstocker en priorité</b> : produits en surstock <b>et</b> sans vente ou presque sur les 3 derniers mois${history ? ` (stock de plus de ${SLOW_AGE_MONTHS} mois)` : ''}. Triés du moins vendu au plus vendu, puis du surstock le plus long. Cliquez sur un des deux indicateurs pour retirer ce critère.</div></div>` : ''}
      ${filter === 'surstock' && history ? '<div class="notice info" style="margin:16px 20px 0"><i class="fa-solid fa-hourglass-half"></i><div class="grow">Stock qui couvre plus de mois de ventes (12 derniers mois) que la durée visée pour sa catégorie. Les arrivages récents ne sont pas comptés. Durées réglées par l’administrateur (onglet Administration). Période selon la couverture : 1 à 2 ans, 2 à 3 ans, 3 à 5 ans, plus de 5 ans (ou aucune vente sur 12 mois).</div></div>' : ''}
      ${has('surstock') && history ? `<div class="chips" style="margin:12px 20px 0">${[[0, 'Toutes les périodes', levelCount.reduce((a, b) => a + b, 0)], ...SURSTOCK_LEVELS.map((l, i) => [l.level, l.label.charAt(0).toUpperCase() + l.label.slice(1), levelCount[i]]).filter(([v, , n]) => v !== 1 || n > 0)]
        .map(([v, l, n]) => `<button class="chip-btn ${level === v ? 'on' : ''}" data-action="surstock-level" data-level="${v}" aria-pressed="${level === v}">${l} (${int(n)})</button>`).join('')}</div>` : ''}
      <div class="table-wrap scroll"><table class="tbl dense"><thead><tr>
        <th class="ctr"><input type="checkbox" class="chk" id="catalog-check-all" data-action="toggle-all" ${allRowsSelected ? 'checked' : ''} ${bulkDisabled ? 'disabled' : ''} title="Tout cocher / décocher (filtres courants)" aria-label="Tout sélectionner"></th><th>Produit</th><th>Famille</th><th class="num">Prix TTC</th><th class="num">CMUP HT</th><th>Stock &amp; alerte</th><th>Rotation</th><th class="num">Ventes 3 mois</th><th class="num">Marge initiale</th>
      </tr></thead><tbody>
      ${shown.length ? shown.map((p) => catalogRow(p, selected.has(p.ref), locked || (selected.has(p.ref) ? !canDrop(p.ref) : readOnly), promoRef(p))).join('') : '<tr><td colspan="9" class="empty">Aucun produit ne correspond.</td></tr>'}
      </tbody></table></div>
      ${rows.length > shown.length ? `<div class="more"><button class="btn soft sm" data-action="more">Afficher plus (${int(rows.length - shown.length)} restants)</button></div>` : ''}
    </div>`;
  const checkAll = $('#catalog-check-all');
  if (checkAll) checkAll.indeterminate = selInRows > 0 && !allRowsSelected;
}

// Classement des catégories Sage (puis des sous-catégories de la catégorie choisie) par stock immobilisé
// dans des produits non ou peu vendus sur 3 mois. Chaque tuile filtre la liste.
function slowCategoriesCard(all) {
  const { category, sub, showAllCats } = state.catalog;
  const cats = slowRanking(all, salesOf, (p) => p.category);
  if (!cats.length) return '';
  const tile = (g, attrs, active) => `<button type="button" class="cat-tile ${active ? 'on' : ''}" ${attrs} aria-pressed="${active}">
      <span class="cat-name">${esc(g.key)}</span>
      <span class="cat-val">${money(g.slowValue)}</span>
      <span class="cat-sub">${int(g.slow)} / ${int(g.refs)} réf. non ou peu vendues${g.unsold ? ` · ${int(g.unsold)} sans vente` : ''}</span>
    </button>`;
  const shownCats = showAllCats ? cats : cats.slice(0, 8);
  const subs = category ? slowRanking(all.filter((p) => p.category === category), salesOf, (p) => p.subCategory) : [];
  return `<div class="card pad cat-card">
    <div class="cat-head">
      <h3><i class="fa-solid fa-ranking-star" style="color:#d97706"></i> Moins bien vendus par catégorie <span class="muted small">(non ou peu vendus sur 3 mois${state.stockAge?.ok ? `, stock de plus de ${SLOW_AGE_MONTHS} mois` : ''}, classés par stock immobilisé au CMUP)</span></h3>
      ${cats.length > 8 ? `<button class="btn light sm" data-action="cat-all">${showAllCats ? 'Réduire' : `Voir les ${cats.length} catégories`}</button>` : ''}
    </div>
    <div class="cat-grid">${shownCats.map((g) => tile(g, `data-action="cat-filter" data-cat="${esc(g.key)}"`, category === g.key && !sub)).join('')}</div>
    ${subs.length ? `<div class="cat-subhead">Sous-catégories de « ${esc(category)} »</div>
      <div class="cat-grid">${subs.map((g) => tile(g, `data-action="cat-filter" data-cat="${esc(category)}" data-sub="${esc(g.key)}"`, sub === g.key)).join('')}</div>` : ''}
  </div>`;
}

function kpi(color, icon, label, value, hint = '', valueClass = '', small = false, action = '') {
  const inner = `<div class="kpi-ic ${color}"><i class="fa-solid ${icon}"></i></div><div style="min-width:0">
    <p class="k-label">${label}</p><p class="k-value ${small ? 'sm' : ''} ${valueClass}" ${small ? `title="${value}"` : ''}>${value}</p>${hint ? `<p class="k-hint">${hint}</p>` : ''}</div>`;
  if (action) return `<button type="button" class="kpi kpi-btn ${action.includes('aria-pressed="true"') ? 'on' : ''}" ${action} title="Filtrer la liste">${inner}</button>`;
  return `<div class="kpi">${inner}</div>`;
}

// Coût unitaire HT : CMUP du stock, à défaut prix d'achat Sage (même règle que le calcul des marges).
function costCell(p) {
  if (!(p.costHt > 0)) return '<td class="num muted">coût inconnu</td>';
  return `<td class="num">${money(p.costHt)}${p.costSource === 'cmup' ? '' : '<div class="psub">prix d’achat</div>'}</td>`;
}

const depotDetail = (p) => DEPOTS.map((d) => `<span class="dep">${d.label} ${p.stockByDepot[d.key] || 0}</span>`).join(' ');

function rotationCell(m) {
  const r = ROT[m.status] || ROT.none;
  if (m.coverageMonths !== null && m.coverageMonths !== undefined) {
    const age = m.ageMonths !== null ? ` · reçu il y a ${int(m.ageMonths)} mois` : '';
    const lvl = m.status === 'surstock' && m.surstockLevel ? SURSTOCK_LEVELS[m.surstockLevel - 1] : null;
    const badge = lvl ? `<span class="badge s${lvl.level}">Surstock ${lvl.label}</span>` : `<span class="badge ${r.badge}">${r.label}</span>`;
    const target = lvl && m.targetMonths ? ` · visé ${int(m.targetMonths)} mois` : '';
    return `${badge}<div class="psub">${coverageText(m.coverageMonths)}${target}${age}</div>`;
  }
  const value = m.rotation === null ? '' : ` ${m.rotation.toFixed(2).replace('.', ',')}`;
  const cover = m.coverageDays !== null ? `<div class="psub">${int(m.coverageDays)} j de stock</div>` : (m.stock > 0 ? '<div class="psub">aucune vente</div>' : '');
  return `<span class="badge ${r.badge}">${r.label}${value}</span>${cover}`;
}

function catalogRow(p, isSel, locked, promo) {
  const m = lineMetrics(p, salesOf(p.ref), 0);
  const promoBadge = promo ? ` <span class="badge ${promo.badge}" title="${esc(promo.title)}">${esc(promo.label)}</span>` : '';
  const blocked = !!promo?.blocked && !isSel;
  return `<tr class="${isSel ? 'sel' : ''}">
    <td class="ctr"><input type="checkbox" class="chk" data-action="toggle" data-ref="${esc(p.ref)}" ${isSel ? 'checked' : ''} ${locked || blocked ? 'disabled' : ''} ${blocked ? `title="${esc(promo.title)}"` : ''} aria-label="Sélectionner ${esc(p.name)}"></td>
    <td><div class="prow">${rowThumb(p.ref)}<div><div class="pname">${esc(p.name)}${promoBadge}</div><div class="psub">${esc(p.ref)}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</div></div></div></td>
    <td>${p.family ? `<span class="chip">${esc(p.family)}</span>` : ''}</td>
    <td class="num">${money(p.priceTtc)}</td>
    ${costCell(p)}
    <td><div><b>${int(p.stock)} u.</b> ${m.status === 'rupture' ? '<span class="badge red"><i class="fa-solid fa-triangle-exclamation"></i> Risque</span>' : ''}</div><div class="psub" title="Stock par dépôt">${depotDetail(p)}</div></td>
    <td>${rotationCell(m)}</td>
    <td class="num"><b style="color:#4f46e5">${int(m.sales3m)}</b></td>
    <td class="num ${m.marginPct === null ? 'muted' : 'ok-t'}">${m.marginPct === null ? 'coût inconnu' : pct(m.marginPct)}</td>
  </tr>`;
}

function toggleProduct(ref) {
  const c = getActive();
  if (promotionsCreated(c)) return;
  const items = state.draftItems || (state.draftItems = []);
  const idx = items.findIndex((i) => i.ref === ref);
  if (idx >= 0) {
    if (!canDrop(ref)) return;
    items.splice(idx, 1);
  } else {
    if (!can('products.edit')) return;
    const ov = c ? overlapResolver(c, promoWindowFor(c))(ref) : null;
    if (ov?.blocked) { notify('warn', `${esc(ref)} : ${esc(ov.title)}.`); return; }
    const p = state.productsByRef.get(ref);
    items.push({ ref, productId: '', name: p?.name || ref, remisePct: 0 });
  }
  touchDraft();
  renderProducts();
}

// Chevauchements (mêmes règles que server/modules/campaigns/overlap.js) :
//  - déstockage Sage sans date de fin : prioritaire, l'article ne peut pas entrer dans la campagne ;
//  - démarque (Sage ou campagne) qui commence le même jour ou plus tard : elle l'emporte, article exclu ;
//  - démarque qui commence avant : l'article sera retiré de celle-ci à la création des promotions.
function overlapResolver(c, pw) {
  if (!c) return () => null;
  const ownPromoIds = new Set((c.promotions || []).filter((p) => p.promoId).map((p) => Number(p.promoId)));
  const others = state.campaigns.filter((o) => o.id !== c.id && o.startDate <= c.endDate && o.endDate >= c.startDate);
  const promoOwner = new Map();
  const inCampaign = new Map();
  const pctIn = new Map();
  for (const o of others) {
    (o.promotions || []).forEach((p) => { if (p.created && p.promoId) promoOwner.set(Number(p.promoId), o); });
    (o.items || []).forEach((i) => {
      const ref = String(i.ref).toUpperCase();
      const prev = inCampaign.get(ref);
      if (!prev || o.startDate > prev.startDate) {
        inCampaign.set(ref, o); // la plus récente décide
        pctIn.set(ref, Number(i.remisePct) || 0);
      }
    });
  }
  const byRef = pw?.byRef || new Map();
  // otherPct : taux de remise de la promotion où se trouve déjà l'article (null si inconnu).
  let otherPct = null;
  const make = (kind, title) => ({
    kind, title, blocked: kind !== 'transfer', otherPct,
    badge: kind === 'destockage' ? 'red' : kind === 'transfer' ? 'indigo' : 'amber',
    label: kind === 'destockage' ? 'Déstockage' : kind === 'transfer' ? 'Démarque précédente' : 'Démarque plus récente',
  });
  return (refIn) => {
    const ref = String(refIn).toUpperCase();
    const s = byRef.get(ref);
    const sOwn = s && ownPromoIds.has(Number(s.promoId));
    const sPct = s && Number.isFinite(Number(s.remisePct)) && s.remisePct !== null ? Number(s.remisePct) : null;
    otherPct = sPct;
    if (s && !sOwn && s.permanent) {
      return make('destockage', `En déstockage sans date de fin : « ${s.intitule || 'Promotion Sage'} »${s.promoId ? ` (n° ${s.promoId})` : ''}, prioritaire`);
    }
    const o = inCampaign.get(ref) || (s && promoOwner.get(Number(s.promoId))) || null;
    if (o) {
      if (pctIn.has(ref)) otherPct = pctIn.get(ref);
      return o.startDate < c.startDate
        ? make('transfer', `Dans « ${o.name} » (à partir du ${frDate(o.startDate)}) : sera retiré de cette démarque`)
        : make('later', `Déjà dans « ${o.name} » qui commence le ${frDate(o.startDate)}`);
    }
    if (s && !sOwn) {
      return s.debut && s.debut >= c.startDate
        ? make('later', `Déjà dans la promotion Sage « ${s.intitule} » (n° ${s.promoId}) qui commence le ${frDate(s.debut)}`)
        : make('transfer', `Dans la promotion Sage « ${s.intitule} » (n° ${s.promoId}) : sera retiré de cette promotion`);
    }
    return null;
  };
}

// Promotions Sage qui chevauchent la période de la campagne, rechargées si les dates changent.
function promoWindowFor(c) {
  const key = `${c.startDate}|${c.endDate}`;
  const pw = state.promoWindow;
  if (pw?.key === key) return pw;
  loadPromoWindow(key, c.startDate, c.endDate);
  return state.promoWindow;
}
async function loadPromoWindow(key, from, to) {
  state.promoWindow = { key, ready: false, error: '', byRef: null };
  try {
    const { json } = await api(`/api/sage/promotions/refs-in-window?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    if (state.promoWindow?.key !== key) return;
    state.promoWindow = { key, ready: true, error: '', byRef: new Map((json.rows || []).map((r) => [String(r.ref || '').toUpperCase(), r])) };
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    if (state.promoWindow?.key !== key) return;
    state.promoWindow = { key, ready: false, error: e.message, byRef: null };
  }
  if (state.tab === 'products') renderProducts();
  else if (state.tab === 'decision') renderDecision();
}

function toggleAllProducts() {
  const c = getActive();
  if (promotionsCreated(c) || !can('products.edit') || (c && !state.promoWindow?.ready)) return;
  const refs = state.catalog.eligibleRefs || [];
  const items = state.draftItems || (state.draftItems = []);
  const current = new Set(items.map((i) => i.ref));
  if (refs.length && refs.every((r) => current.has(r))) {
    const drop = new Set(state.catalog.visibleRefs || []);
    state.draftItems = items.filter((i) => !drop.has(i.ref) || !canDrop(i.ref));
  } else {
    refs.filter((r) => !current.has(r)).forEach((ref) => {
      const p = state.productsByRef.get(ref);
      items.push({ ref, productId: '', name: p?.name || ref, remisePct: 0 });
    });
  }
  touchDraft();
  renderProducts();
}

// ── Étape 3 : remises, marge et promotions ──────────────────────────────
function renderDecision() {
  if (shopRole()) { renderShopDecision(); return; }
  const c = getActive();
  if (!c) { $('#tab-decision').innerHTML = needActive('decision'); return; }
  const locked = promotionsCreated(c);
  const rights = { remise: !locked && can('discounts.edit'), remove: !locked && can('products.remove'), dropOf: (ref) => !locked && canDrop(ref) };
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
    `${canImport() && !locked ? '<button class="btn soft" data-action="import-xlsx"><i class="fa-solid fa-file-import" style="color:#4f46e5"></i> Importer XLSX</button>' : ''}
     <button class="btn soft" data-action="export-house"><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter XLSX House</button>
     <button class="btn soft" data-action="export-decision"><i class="fa-solid fa-table" style="color:#64748b"></i> Tableau XLSX</button>
     ${can('promotions.apply') && !locked ? '<button class="btn success" data-action="goto-promos"><i class="fa-solid fa-rocket"></i> Créer les promotions</button>' : ''}
     ${nextAction}`);
  const dataHtml = dataStateHtml();
  if (dataHtml) { $('#tab-decision').innerHTML = head + dataHtml; return; }

  const lines = draftLines();
  const shownLines = filterSortDecision(lines);
  // Chevauchements : déstockage prioritaire / démarque plus récente (exclus), démarque précédente (transférés).
  const pw = locked ? null : promoWindowFor(c);
  const overlapOf = overlapResolver(locked ? null : c, pw);
  rights.overlapOf = overlapOf;
  const overlapLines = lines.map((l) => ({ ...l, ov: overlapOf(l.item.ref) })).filter((l) => l.ov);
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
    ${overlapCard(c, pw, overlapLines, rights)}
    <div id="promos-panel">${renderPromotionsPanel(c, noRemise)}</div>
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
      <div class="table-wrap scroll"><table class="tbl dense"><thead><tr>
        ${sortTh('name', 'Produit')}${sortTh('priceTtc', 'Prix actuel TTC', true)}${sortTh('costHt', 'CMUP HT', true)}${sortTh('stock', 'Stock')}${sortTh('sales3m', 'Ventes 3 m', true)}${sortTh('rotation', 'Rotation')}${sortTh('marginPct', 'Marge init.', true)}
        ${sortTh('remisePct', 'Remise', true)}${sortTh('discountedTtc', 'Prix remisé TTC', true)}${sortTh('discountedMarginPct', 'Marge remisée', true)}<th class="num">Action</th>
      </tr></thead><tbody>
        ${shownLines.map((l) => decisionRow(l, rights)).join('') || `<tr><td colspan="11" class="empty">${lines.length ? 'Aucun produit ne correspond à la recherche.' : 'Aucun produit.'}</td></tr>`}
      </tbody>
      ${known.length ? `<tfoot><tr><td>Total</td><td></td><td></td><td>${int(known.reduce((a, l) => a + l.m.stock, 0))} u.</td><td class="num">${int(known.reduce((a, l) => a + l.m.sales3m, 0))}</td><td></td><td></td><td></td>
        <td class="num">${money(totals.potentialTtc)}</td><td class="num">${pct(totals.avgDiscountedMarginPct)}</td><td></td></tr></tfoot>` : ''}
      </table></div>
    </div>
    <p class="small muted">Rotation = ventes des 3 derniers mois ÷ stock (Normandie + Magenta + Expo MA)${state.salesInfo ? `, ventes du ${frDate(state.salesInfo.from)} au ${frDate(state.salesInfo.to)}` : ''}. Prix remisé arrondi au franc. Marge calculée sur le prix HT (TGC déduite) et le CMUP.</p>`;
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
  costHt: (l) => (l.product?.costHt > 0 ? l.product.costHt : null),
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

// Liste des articles exclus de la promotion (et de ceux repris d'une démarque précédente), étape 3.
function overlapCard(c, pw, overlapLines, rights) {
  if (!c || promotionsCreated(c)) return '';
  if (pw && !pw.ready) {
    return pw.error
      ? `<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">Impossible de vérifier les promotions Sage de la période : ${esc(pw.error)}. Les exclusions seront contrôlées à la création des promotions.</div><button class="btn soft sm" data-action="reload-promo-window">Réessayer</button></div>`
      : '<div class="notice info"><span class="spin"></span><div class="grow">Vérification des articles en déstockage et des autres démarques…</div></div>';
  }
  if (!overlapLines.length) {
    return '<div class="notice ok"><i class="fa-solid fa-circle-check"></i><div class="grow">Aucun article exclu : aucun produit de la sélection n’est en déstockage ni dans une autre démarque sur la période.</div></div>';
  }
  const excluded = overlapLines.filter((l) => l.ov.blocked);
  const groups = OVERLAP_GROUPS.map((g) => ({ ...g, list: overlapLines.filter((l) => overlapGroup(l) === g.key) })).filter((g) => g.list.length);
  const pctCell = (v) => (v === null || v === undefined ? '<span class="muted">—</span>' : pct(v, 0));
  const row = (l) => `<tr>
      <td><div class="pname">${esc(l.product?.name || l.item.name || l.item.ref)}</div><div class="psub">${esc(l.item.ref)}</div></td>
      <td>${l.ov.blocked ? '<span class="badge red">Exclu</span>' : '<span class="badge indigo">Transféré ici</span>'}</td>
      <td class="num">${pctCell(l.ov.otherPct)}</td>
      <td class="num"><b>${l.item.remisePct > 0 ? pct(l.item.remisePct, 0) : '—'}</b></td>
      <td class="small">${esc(l.ov.title)}</td></tr>`;
  const table = (list) => `<div class="table-wrap scroll" style="max-height:340px"><table class="tbl dense"><thead><tr><th>Produit</th><th>Décision</th><th class="num">Remise actuelle</th><th class="num">Remise prévue</th><th>Détail</th></tr></thead>
      <tbody>${list.map(row).join('')}</tbody></table></div>`;
  return `<div class="card">
    <div class="tbl-head">
      <h3><i class="fa-solid fa-ban" style="color:#dc2626"></i> Articles exclus ou déjà en promotion
        ${groups.map((g) => `<span class="badge ${g.badge}">${int(g.list.length)} ${esc(g.short)}</span>`).join(' ')}</h3>
      <div class="actions">
        <button class="btn soft sm" data-action="export-excluded"><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter les listes</button>
        ${excluded.length && rights.remove ? `<button class="btn light sm" data-action="drop-excluded"><i class="fa-solid fa-trash"></i> Retirer les ${int(excluded.length)} exclus de la sélection</button>` : ''}
      </div>
    </div>
    ${groups.map((g) => `<details class="ov-group" ${g.open ? 'open' : ''}>
      <summary><span class="badge ${g.badge}">${int(g.list.length)}</span> <b>${esc(g.title)}</b> <span class="small muted">— ${esc(g.hint)}</span></summary>
      ${table(g.list)}
    </details>`).join('')}
  </div>`;
}

// Listes de l'étape 3 : chaque article concerné apparaît dans une seule liste.
const OVERLAP_GROUPS = [
  { key: 'destockage', badge: 'red', short: 'en déstockage', open: true, title: 'Articles en déstockage', hint: 'promotion Sage sans date de fin, prioritaire : exclus de cette campagne' },
  { key: 'rate', badge: 'amber', short: 'autre taux', open: true, title: 'Articles avec un autre taux de remise', hint: 'déjà dans une autre démarque à un taux différent de celui prévu ici' },
  { key: 'later', badge: 'amber', short: 'démarque plus récente', open: false, title: 'Articles dans une démarque plus récente', hint: 'même taux, la démarque qui commence plus tard est conservée : exclus' },
  { key: 'transfer', badge: 'indigo', short: 'repris', open: false, title: 'Articles repris d’une démarque précédente', hint: 'même taux, retirés de la démarque précédente à la création des promotions' },
];
function overlapGroup(l) {
  if (l.ov.kind === 'destockage') return 'destockage';
  const other = l.ov.otherPct;
  if (other !== null && other !== undefined && Math.abs(Number(other) - Number(l.item.remisePct || 0)) > 0.01) return 'rate';
  return l.ov.kind;
}

function decisionOverlapLines() {
  const c = getActive();
  const overlapOf = overlapResolver(c, c ? promoWindowFor(c) : null);
  return draftLines().map((l) => ({ ...l, ov: overlapOf(l.item.ref) })).filter((l) => l.ov);
}

function decisionRow({ item, product: p, m }, rights) {
  if (!p) {
    return `<tr><td><div class="pname">${esc(item.name || item.ref)}</div><div class="psub">${esc(item.ref)} · introuvable dans Sage</div></td><td colspan="9"></td>
      <td class="num">${!rights.dropOf(item.ref) ? '' : `<button class="icon-btn" data-action="remove" data-ref="${esc(item.ref)}" aria-label="Retirer"><i class="fa-solid fa-trash"></i></button>`}</td></tr>`;
  }
  const alert = m.marginAlert && item.remisePct > 0;
  const ov = rights.overlapOf ? rights.overlapOf(item.ref) : null;
  const ovBadge = ov ? ` <span class="badge ${ov.badge}" title="${esc(ov.title)}">${ov.blocked ? 'Exclu · ' : ''}${esc(ov.label)}</span>` : '';
  return `<tr class="${ov?.blocked ? 'excluded' : ''}">
    <td><div class="prow">${rowThumb(p.ref)}<div><div class="pname">${esc(p.name)}</div>${ovBadge ? `<div>${ovBadge}</div>` : ''}<div class="psub">${esc(p.ref)}${p.taxKnown ? ` · TGC ${int(p.taxRate)} %` : ' · <span class="bad-t">TGC inconnue</span>'}</div></div></div></td>
    <td class="num">${money(p.priceTtc)}</td>
    ${costCell(p)}
    <td><b>${int(p.stock)} u.</b><div class="psub">${depotDetail(p)}</div></td>
    <td class="num">${int(m.sales3m)}</td>
    <td>${rotationCell(m)}</td>
    <td class="num">${m.marginPct === null ? '<span class="muted">—</span>' : pct(m.marginPct)}</td>
    <td class="num">${!rights.remise ? `<b>${pct(item.remisePct, 0)}</b>` : `<input type="number" class="remise-in" min="0" max="90" step="1" value="${item.remisePct || 0}" data-input="remise" data-ref="${esc(item.ref)}" aria-label="Remise ${esc(p.name)} en pourcentage">`}</td>
    <td class="num price-new">${money(m.discountedTtc)}</td>
    <td class="num ${m.discountedMarginPct === null ? 'muted' : alert ? 'bad-t' : 'ok-t'}">${alert ? '<i class="fa-solid fa-triangle-exclamation"></i> ' : ''}${pct(m.discountedMarginPct)}
      <div class="psub">${m.unitMarginHt === null ? 'coût inconnu' : `${money(m.unitMarginHt)} / u. HT`}</div></td>
    <td class="num">${!rights.dropOf(item.ref) ? '' : `<button class="icon-btn" data-action="remove" data-ref="${esc(item.ref)}" aria-label="Retirer ${esc(p.name)}"><i class="fa-solid fa-trash"></i></button>`}</td>
  </tr>`;
}

// ── Équipe de vente ───────────────────────────────────────────────────────
// Choix de la campagne (l'étape 1 n'est pas affichée en magasin). list : campagnes proposées.
function campaignPicker(list) {
  if (!list.length) return '';
  const active = list.some((c) => c.id === state.activeId);
  return `<select class="field sm" data-input="pick-campaign" aria-label="Campagne">
    ${active ? '' : '<option value="" selected disabled>Choisir une campagne validée</option>'}
    ${list.map((c) => `<option value="${esc(c.id)}" ${c.id === state.activeId ? 'selected' : ''}>${esc(c.name)} · ${frDate(c.startDate)} → ${frDate(c.endDate)}</option>`).join('')}
  </select>`;
}
const labelCampaigns = () => state.campaigns.filter((c) => c.status !== 'draft');
const NO_VALIDATED = '<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Aucune campagne aux remises validées pour le moment. Elles apparaîtront ici dès leur validation.</div></div>';

// Remises en consultation : prix, stock et remises enregistrés à la validation, sans coût ni marge.
function renderShopDecision() {
  const c = getActive();
  const head = `<div class="card head-card">
    <div><div class="title-row"><span class="badge slate"><i class="fa-solid fa-eye"></i> Consultation</span><h2>Remises &amp; prix promo</h2></div>
      <p>${c ? `Du ${frDate(c.startDate)} au ${frDate(c.endDate)} · ${statusBadge(c)}` : 'Prix et remises validés de la campagne.'}</p></div>
    <div class="actions">${campaignPicker(state.campaigns)}
      ${can('labels.print') ? '<button class="btn primary" data-action="tab" data-tab="labels"><i class="fa-solid fa-tags"></i> Préparer les étiquettes</button>' : ''}</div>
  </div>`;
  if (!c) { $('#tab-decision').innerHTML = head + NO_VALIDATED; return; }
  const needle = state.decision.q.trim().toLowerCase();
  const items = (c.items || []).filter((i) => !needle || `${i.ref} ${i.name}`.toLowerCase().includes(needle));
  const rot = (v) => (Number.isFinite(v) ? v.toFixed(2).replace('.', ',') : '—');
  $('#tab-decision').innerHTML = `${head}
    <div class="card">
      <div class="tbl-head"><h3>Produits de la campagne</h3>
        <div class="actions">
          <input type="search" class="field sm" style="width:240px" placeholder="Rechercher (réf., désignation)" value="${esc(state.decision.q)}" data-input="decision-q" aria-label="Rechercher un produit">
          <span class="small muted">${items.length < (c.items || []).length ? `${items.length} affiché(s) sur ` : ''}${(c.items || []).length} produit(s)</span>
        </div></div>
      <div class="table-wrap"><table class="tbl"><thead><tr>
        <th>Produit</th><th class="num">Prix TTC</th><th>Stock</th><th class="num">Ventes 3 m</th><th class="num">Rotation</th><th class="num">Remise</th><th class="num">Prix remisé TTC</th>
      </tr></thead><tbody>
        ${items.map((i) => {
          const s = i.snapshot || {};
          return `<tr>
            <td><div class="prow">${rowThumb(i.ref)}<div><div class="pname">${esc(i.name || i.ref)}</div><div class="psub">${esc(i.ref)}</div></div></div></td>
            <td class="num">${money(s.priceTtc)}</td>
            <td>${Number.isFinite(s.stock) ? `<b>${int(s.stock)} u.</b>` : '—'}</td>
            <td class="num">${int(s.sales3m)}</td>
            <td class="num">${rot(s.rotation)}</td>
            <td class="num">${i.remisePct > 0 ? `<span class="badge red">-${int(i.remisePct)} %</span>` : '—'}</td>
            <td class="num price-new">${money(Number.isFinite(s.discountedTtc) ? s.discountedTtc : s.priceTtc)}</td>
          </tr>`;
        }).join('') || `<tr><td colspan="7" class="empty">${(c.items || []).length ? 'Aucun produit ne correspond à la recherche.' : 'Aucun produit.'}</td></tr>`}
      </tbody></table></div>
    </div>
    <p class="small muted">Prix, stock et ventes enregistrés lors de la validation des remises. Prix remisé arrondi au franc.</p>`;
}

async function loadLabels(id) {
  state.labels = { ...state.labels, campaignId: id, campaign: null, list: null, loading: true, error: '', sel: {} };
  try {
    const { json } = await api(`/api/campaigns/${encodeURIComponent(id)}/labels`, { timeoutMs: 180_000 });
    if (state.labels.campaignId !== id) return;
    state.labels.campaign = json.campaign;
    state.labels.list = Array.isArray(json.labels) ? json.labels : [];
    // Aucun format coché au départ (le magasin choisit), 1 exemplaire par défaut.
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    if (state.labels.campaignId === id) state.labels.error = e.message;
  } finally {
    if (state.labels.campaignId === id) { state.labels.loading = false; if (state.tab === 'labels') renderLabels(); }
  }
}

function shownLabels() {
  const { list, q, onlyPromo } = state.labels;
  const needle = q.trim().toLowerCase();
  return (list || []).filter((r) => (!onlyPromo || isPromo(r)) && (!needle || `${r.ref} ${r.name} ${r.family}`.toLowerCase().includes(needle)));
}
const labelSel = (ref) => {
  if (!state.labels.sel[ref]) state.labels.sel[ref] = { big: false, gondole: false, copies: 1 };
  return state.labels.sel[ref];
};
// Exemplaires à imprimer pour un format : nombre choisi si le format est coché, sinon 0.
const labelQty = (r, formatId) => { const s = labelSel(r.ref); return s[formatId] ? s.copies : 0; };
const labelCount = (rows, formatId) => rows.reduce((a, r) => a + labelQty(r, formatId), 0);

function renderLabels() {
  const el = $('#tab-labels');
  const choices = labelCampaigns();
  const c = getActive();
  const head = `<div class="card head-card">
    <div><div class="title-row"><span class="badge indigo"><i class="fa-solid fa-store"></i> Magasin</span><h2>Étiquettes promo &amp; PLV</h2></div>
      <p>Choisissez la campagne, cochez pour chaque produit l’étiquette 7 × 20 cm et/ou l’étiquette gondole 8 × 4 cm, puis imprimez.</p></div>
    <div class="actions">${campaignPicker(choices)}</div>
  </div>`;
  if (!choices.length) { el.innerHTML = head + NO_VALIDATED; return; }
  if (!c || c.status === 'draft') {
    el.innerHTML = `${head}<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Les étiquettes sont disponibles une fois les remises validées : choisissez une campagne validée.</div></div>`;
    return;
  }
  const L = state.labels;
  if (L.campaignId !== c.id) { loadLabels(c.id); }
  if (L.loading || L.campaignId !== c.id) { el.innerHTML = `${head}<div class="card pad"><span class="spin"></span> Chargement des produits et des prix de la campagne…</div>`; return; }
  if (L.error) {
    el.innerHTML = `${head}<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">${esc(L.error)}</div><button class="btn sm light" data-action="labels-reload">Réessayer</button></div>`;
    return;
  }
  const rows = shownLabels();
  const nBig = labelCount(rows, 'big');
  const nGon = labelCount(rows, 'gondole');
  const typeBox = (r, f) => `<input type="checkbox" class="chk" ${labelSel(r.ref)[f] ? 'checked' : ''} data-input="label-type" data-ref="${esc(r.ref)}" data-format="${f}" aria-label="${esc(LABEL_FORMATS[f].label)} pour ${esc(r.name)}">`;
  const allBox = (f) => { const on = rows.length > 0 && rows.every((r) => labelSel(r.ref)[f]); return `<input type="checkbox" class="chk" ${on ? 'checked' : ''} data-input="label-type-all" data-format="${f}" aria-label="Cocher ${esc(LABEL_FORMATS[f].label)} pour tous les produits affichés">`; };
  el.innerHTML = `${head}
    <div class="card">
      <div class="tbl-head"><h3>Produits de « ${esc(c.name)} »</h3>
        <div class="actions">
          <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" class="chk" data-input="labels-promo" ${L.onlyPromo ? 'checked' : ''}> Produits remisés uniquement</label>
          <input type="search" class="field sm" style="width:220px" placeholder="Rechercher (réf., désignation)" value="${esc(L.q)}" data-input="labels-q" aria-label="Rechercher un produit">
        </div></div>
      <div class="table-wrap"><table class="tbl"><thead><tr>
        <th>Produit</th><th class="num">Prix TTC</th><th class="num">Remise</th><th class="num">Prix remisé TTC</th>
        <th class="ctr"><label style="display:inline-flex;gap:6px;align-items:center">${allBox('big')} Étiquette 7 × 20</label></th>
        <th class="ctr"><label style="display:inline-flex;gap:6px;align-items:center">${allBox('gondole')} Gondole 8 × 4</label></th>
        <th class="num">Quantité</th>
      </tr></thead><tbody>
        ${rows.map((r) => `<tr>
          <td><div class="prow">${rowThumb(r.ref)}<div><div class="pname">${esc(r.name)}</div><div class="psub">${esc(r.ref)}${r.family ? ` · ${esc(r.family)}` : ''}</div></div></div></td>
          <td class="num">${money(r.priceTtc)}</td>
          <td class="num">${isPromo(r) ? `<span class="badge red">-${int(r.remisePct)} %</span>` : '—'}</td>
          <td class="num price-new">${money(isPromo(r) ? r.discountedTtc : r.priceTtc)}</td>
          <td class="ctr">${typeBox(r, 'big')}</td>
          <td class="ctr">${typeBox(r, 'gondole')}</td>
          <td class="num"><input type="number" class="remise-in" min="1" max="999" step="1" value="${labelSel(r.ref).copies}" data-input="label-copies" data-ref="${esc(r.ref)}" aria-label="Nombre d’exemplaires pour ${esc(r.name)}"></td>
        </tr>`).join('') || `<tr><td colspan="7" class="empty">${(L.list || []).length ? 'Aucun produit ne correspond.' : 'Aucun produit dans cette campagne.'}</td></tr>`}
      </tbody>
      <tfoot><tr><td colspan="4">Total à imprimer</td><td class="ctr">${int(nBig)}</td><td class="ctr">${int(nGon)}</td><td></td></tr></tfoot>
      </table></div>
    </div>
    <div class="card head-card">
      <div><label class="lbl" for="labelsMode">Impression</label>
        <select id="labelsMode" class="field sm" data-input="labels-mode">${Object.entries(PRINT_MODES).map(([k, l]) => `<option value="${k}" ${L.mode === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <p class="small muted" style="margin-top:6px">${L.mode === 'roll' ? 'Une étiquette par page, au format exact de l’étiquette.' : 'Planche A4 : 2 étiquettes 7 × 20 par page (portrait), 14 étiquettes gondole par page. Imprimez à 100 % puis découpez le long des bordures.'}</p>
        <label class="small" style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" class="chk" data-input="labels-photo" ${L.photo ? 'checked' : ''}> Photo du produit sur l’étiquette 7 × 20</label></div>
      <div class="actions">
        <button class="btn primary" data-action="labels-print" data-format="big" ${nBig ? '' : 'disabled'}><i class="fa-solid fa-print"></i> ${int(nBig)} étiquette(s) 7 × 20 cm</button>
        <button class="btn primary" data-action="labels-print" data-format="gondole" ${nGon ? '' : 'disabled'}><i class="fa-solid fa-print"></i> ${int(nGon)} étiquette(s) gondole 8 × 4 cm</button>
      </div>
    </div>`;
}

// Code-barres CODE128 de la référence (bibliothèque servie par le serveur), redimensionnable.
const barcodeCache = new Map();
function barcodeSvg(ref) {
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

function printLabels(formatId) {
  const L = state.labels;
  if (!L.campaign) return;
  const rows = expandCopies(shownLabels(), (r) => labelQty(r, formatId));
  if (!rows.length) { notify('warn', 'Aucune étiquette à imprimer : indiquez au moins une quantité.'); return; }
  const html = buildPrintDocument({
    formatId, mode: L.mode, rows, campaign: L.campaign, logoUrl: `${window.location.origin}/campagnes/logo-house-noir.png`, barcode: barcodeSvg, photo: L.photo,
    image: (r) => { const c = state.covers.get(r.ref); const u = r.image || (c?.status === 'ok' ? c.url : ''); return u ? new URL(u, window.location.origin).href : ''; },
  });
  const preview = openPrintPreview(html);
  preview.document.getElementById('printBtn')?.addEventListener('click', () => preview.window.print());
  api(`/api/campaigns/${encodeURIComponent(L.campaign.id)}/labels/printed`, { method: 'POST', body: { format: formatId, count: rows.length } }).catch(() => {});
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
    ${(c.overlapTransferred || []).map((t) => `<div class="notice info" style="margin-top:12px"><i class="fa-solid fa-right-left"></i><div class="grow">${t.refs.length} article(s) transféré(s) vers la démarque « ${esc(t.toName)} » le ${new Date(t.at).toLocaleDateString('fr-FR')} et retiré(s) de cette campagne : ${t.refs.slice(0, 12).map(esc).join(', ')}${t.refs.length > 12 ? ' …' : ''}</div></div>`).join('')}
    ${c.overlapExcluded?.length ? `<div class="notice warn" style="margin-top:12px"><i class="fa-solid fa-ban"></i><div class="grow">${c.overlapExcluded.length} article(s) exclu(s) à la création (déstockage prioritaire ou démarque plus récente) : ${c.overlapExcluded.slice(0, 12).map((x) => `${esc(x.ref)} <span class="muted">(${esc(x.label)})</span>`).join(', ')}${c.overlapExcluded.length > 12 ? ' …' : ''}</div></div>` : ''}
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
  let ov;
  try {
    ({ json: ov } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/overlaps`));
  } catch (e) { notify('error', esc(e.message)); return; }
  const excludedSet = new Set((ov.excluded || []).map((x) => x.ref));
  const lines = draftLines();
  const alerts = lines.filter((l) => l.m?.marginAlert && l.item.remisePct > 0 && !excludedSet.has(l.item.ref)).length;
  const listRefsShort = (refs) => `${refs.slice(0, 12).map(esc).join(', ')}${refs.length > 12 ? ` … (+${refs.length - 12})` : ''}`;
  const byReason = new Map();
  (ov.excluded || []).forEach((x) => { if (!byReason.has(x.label)) byReason.set(x.label, []); byReason.get(x.label).push(x.ref); });
  const transfers = [
    ...(ov.transfers?.campaigns || []).map((t) => `<li>« ${esc(t.name)} » (du ${frDate(t.startDate)}) : ${t.refs.length} article(s) retiré(s) de la liste — ${listRefsShort(t.refs)}</li>`),
    ...(ov.transfers?.sage || []).map((p) => `<li>Promotion Sage n° ${p.promoId}${p.intitule ? ` « ${esc(p.intitule)} »` : ''} : ${p.refs.length} article(s) retiré(s) (+ prix spécifiques PrestaShop)</li>`),
  ];
  const overlapHtml = `
    ${byReason.size ? `<div class="notice warn" style="margin-top:12px"><i class="fa-solid fa-ban"></i><div class="grow"><b>${excludedSet.size} article(s) exclu(s) de cette campagne</b> (ils restent dans leur promotion actuelle) :
      <ul style="margin:6px 0 0 18px">${[...byReason.entries()].map(([label, refs]) => `<li>${esc(label)} : ${listRefsShort(refs)}</li>`).join('')}</ul></div></div>` : ''}
    ${transfers.length ? `<div class="notice error" style="margin-top:12px"><i class="fa-solid fa-right-left"></i><div class="grow"><b>Démarque précédente</b> : ces articles passent dans cette campagne et sont d’abord <b>retirés</b> de :
      <ul style="margin:6px 0 0 18px">${transfers.join('')}</ul><div class="psub">Retrait réel dans Sage et PrestaShop, non réversible automatiquement.</div></div></div>` : ''}
    ${ov.sageChecked === false ? '<div class="notice warn" style="margin-top:12px"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">Promotions Sage non vérifiées sur ce serveur : seuls les chevauchements entre campagnes sont pris en compte.</div></div>' : ''}`;
  const body = `
    <p class="muted" style="margin-bottom:12px">Les promotions suivantes vont être <b>créées réellement dans Sage</b>, puis appliquées en prix spécifiques sur <b>PrestaShop</b>. Elles seront actives en caisse et sur le site pendant la période.</p>
    <div class="promo-list">${plan.toCreate.map((p) => {
      const n = p.refs.filter((r) => !excludedSet.has(r)).length;
      return `<div class="promo-row"><span class="pct">−${String(p.remisePct).replace('.', ',')} %</span>
      <div class="grow"><b>${esc(p.intitule)}</b><div class="psub">${n} référence(s)${n < p.refs.length ? ` (${p.refs.length - n} exclue(s))` : ''} · du ${frDate(p.dateDebut)} au ${frDate(p.dateFin)}</div></div></div>`;
    }).join('')}</div>
    ${overlapHtml}
    ${alerts ? `<div class="notice warn" style="margin-top:12px"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">${alerts} produit(s) ont une marge remisée inférieure à ${MARGIN_ALERT_PCT} %.</div></div>` : ''}`;
  const ok = await confirmModal('Créer les promotions ?', body, transfers.length ? 'Retirer de la démarque précédente et créer' : 'Créer les promotions');
  if (!ok) return;
  const btn = document.querySelector('[data-action="apply-promos"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Création en cours (Sage puis PrestaShop)…'; }
  try {
    const { status, json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/promotions/apply`, { method: 'POST', body: { baseUpdatedAt: c.updatedAt }, timeoutMs: 16 * 60_000 });
    if (json.campaign) { replaceCampaign(json.campaign); resetDraft(); }
    (json.campaigns || []).forEach(replaceCampaign);
    const moved = (json.overlaps?.transfers?.campaigns || []).reduce((a, t) => a + t.refs.length, 0) + (json.overlaps?.transfers?.sage || []).filter((p) => !p.campaignId).reduce((a, p) => a + p.refs.length, 0);
    const extra = [json.overlaps?.excluded?.length ? `${json.overlaps.excluded.length} article(s) exclu(s)` : '', moved ? `${moved} article(s) retiré(s) de la démarque précédente` : ''].filter(Boolean).join(' · ');
    notify(status === 200 ? 'ok' : 'warn', `${esc(json.message || (status === 200 ? 'Promotions créées.' : 'Création partielle : voir le détail.'))}${extra ? `<br>${esc(extra)}.` : ''}`, { sticky: status !== 200 });
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    if (e.payload?.campaign) { replaceCampaign(e.payload.campaign); resetDraft(); }
    notify('error', esc(e.message), { sticky: true });
  }
  state.promoWindow = null;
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
    ${can('publish') ? renderStrategyCard(c) : ''}
    ${can('visuals.create') ? `<label class="dropzone" data-dropzone>
      <i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i>
      <b>Déposez ici les visuels créés dans ChatGPT</b>
      <span class="small">ou cliquez pour les choisir · PNG, JPEG ou WEBP · 15 Mo maximum par image</span>
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden data-input="visual-upload">
    </label>` : ''}
    ${toCheck ? `<div class="notice warn"><i class="fa-solid fa-spell-check"></i><div class="grow">${toCheck} visuel(s) à vérifier : relisez le nom, le prix et l’ancien prix avant publication, puis cochez « Prix et textes vérifiés ».</div></div>` : ''}
    ${list.length ? `<div class="visual-grid">${list.map((v) => {
      const [badge, label] = VISUAL_STATUS[v.status] || VISUAL_STATUS.draft;
      return `<div class="card visual-card">
        <div class="visual-img"><img src="${fileUrl(v)}" alt="${esc(v.originalName)}" loading="lazy"></div>
        <div class="visual-body">
          <fieldset class="visual-fields" ${can('visuals.edit') ? '' : 'disabled'}>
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
          </fieldset>
          <div class="actions">
            <a class="btn soft sm" href="${fileUrl(v, true)}"><i class="fa-solid fa-download"></i> Télécharger</a>
            <button class="btn soft sm" data-action="visual-copy-caption" data-vid="${v.id}"><i class="fa-regular fa-copy"></i> Copier la légende</button>
            ${can('visuals.delete') ? `<button class="icon-btn" data-action="visual-delete" data-vid="${v.id}" aria-label="Supprimer le visuel"><i class="fa-solid fa-trash"></i></button>` : ''}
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
    ${coverageCard()}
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

// ── Exports ──────────────────────────────────────────────────────────────
const slug = (s) => String(s || 'campagne').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();

// ── Échange Excel « format House » : import d'une sélection, export de la table des remises ──
const canImport = () => !shopRole() && ['products.edit', 'discounts.edit'].some(can);

function pickImportFile() {
  if (!canImport()) return;
  if (!state.products) { notify('warn', state.dataLoading ? 'Les produits Sage sont en cours de chargement : réessayez dans un instant.' : 'Produits Sage indisponibles : rechargez les données avant d’importer.'); return; }
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  input.addEventListener('change', () => { if (input.files?.[0]) uploadImportFile(input.files[0]); });
  input.click();
}

async function uploadImportFile(file) {
  notify('info', `Lecture de « ${esc(file.name)} »…`);
  try {
    const res = await fetch('/api/campaigns/import/parse', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', body: file,
      headers: { 'Content-Type': 'application/octet-stream', ...(state.session?.username ? { 'x-hub-user': state.session.username } : {}) },
      signal: AbortSignal.timeout(120_000),
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error(json.error || `Erreur ${res.status}`);
    const c = getActive();
    const activeOk = c && !promotionsCreated(c);
    // Feuille proposée par défaut : celle qui contient le plus de remises.
    const remised = (sh) => sh.rows.filter((r) => r.remisePct > 0).length;
    const sheetIdx = json.sheets.reduce((best, sh, i, arr) => (remised(sh) > remised(arr[best]) ? i : best), 0);
    state.importer = {
      fileName: file.name, sheets: json.sheets, sheetIdx,
      dest: activeOk ? 'active' : (can('planning.create') ? 'new' : 'free'),
      mode: 'merge', noRemise: 'add', derive: false,
    };
    renderImport();
    $('#importModal').showModal();
  } catch (e) {
    notify('error', `Import impossible : ${esc(e.message)}`);
  }
}

function readImportForm() {
  const im = state.importer;
  if (!im) return;
  const box = $('#importBody');
  const val = (sel) => box.querySelector(sel)?.value;
  const prevSheet = im.sheetIdx;
  im.sheetIdx = Number(val('#imSheet')) || 0;
  im.dest = box.querySelector('input[name="imDest"]:checked')?.value || im.dest;
  im.mode = val('#imMode') || 'merge';
  im.noRemise = val('#imNoRemise') || 'add';
  im.derive = prevSheet === im.sheetIdx && !!box.querySelector('#imDerive')?.checked;
}

function importPlan(im) {
  const sheet = im.sheets[im.sheetIdx];
  const plan = planImport(sheet.rows, {
    currentItems: im.dest === 'new' ? [] : (state.draftItems || []), productsByRef: state.productsByRef,
    mode: im.dest === 'new' || (im.dest === 'active' && !can('products.remove')) ? 'merge' : im.mode, noRemise: im.noRemise, deriveFromTarget: im.derive,
  });
  // Sans le droit de remise, seule la sélection est reprise (le serveur refuserait les remises).
  if (!can('discounts.edit')) plan.items.forEach((i) => { i.remisePct = 0; });
  return { sheet, plan };
}

function renderImport() {
  const im = state.importer;
  if (!im) return;
  const c = getActive();
  const dests = [];
  if (c && !promotionsCreated(c)) dests.push(['active', `Campagne active « ${esc(c.name)} »`, `${(state.draftItems || []).length} produit(s) actuellement`]);
  if (can('planning.create')) dests.push(['new', 'Nouvelle campagne', 'période à confirmer à l’étape suivante']);
  if (!c) dests.push(['free', 'Sélection libre', 'créer la campagne plus tard']);
  if (!dests.some(([k]) => k === im.dest)) im.dest = dests[0]?.[0] || 'free';
  const { sheet, plan } = importPlan(im);
  const st = plan.stats;
  const withRemise = sheet.rows.filter((r) => r.remisePct > 0).length;
  const listRefs = (refs) => esc(refs.slice(0, 12).join(', ')) + (refs.length > 12 ? ` … (+${refs.length - 12})` : '');
  $('#importBody').innerHTML = `
    <h3><i class="fa-solid fa-file-import" style="color:#4f46e5"></i> Importer une sélection Excel</h3>
    <p class="small muted">${esc(im.fileName)} · les références sont recherchées dans la base Sage active (stock, prix et TGC de cette base).</p>
    <div><label class="lbl" for="imSheet">Feuille</label>
      <select id="imSheet" class="field" data-input="import-opt">
        ${im.sheets.map((sh, i) => `<option value="${i}" ${i === im.sheetIdx ? 'selected' : ''}>${esc(sh.name)} — ${int(sh.rows.length)} réf., ${int(sh.rows.filter((r) => r.remisePct > 0).length)} remisée(s)</option>`).join('')}
      </select>
      <p class="small muted" style="margin-top:4px">Colonnes reconnues : ${esc(sheet.columns.ref)}${sheet.columns.name ? ` · ${esc(sheet.columns.name)}` : ''}${sheet.columns.remise ? ` · <b>${esc(sheet.columns.remise)}</b>` : ' · <b>aucune colonne remise</b>'}${sheet.columns.target ? ` · ${esc(sheet.columns.target)}` : ''}${sheet.period ? ` · période ${frDate(sheet.period.startDate)} → ${frDate(sheet.period.endDate)}` : ''}</p>
    </div>
    <div><span class="lbl">Destination</span>
      <div class="im-dests">${dests.map(([k, label, hint]) => `<label class="im-dest ${im.dest === k ? 'on' : ''}"><input type="radio" name="imDest" value="${k}" data-input="import-opt" ${im.dest === k ? 'checked' : ''}> <span><b>${label}</b><br><span class="small muted">${hint}</span></span></label>`).join('')}</div>
    </div>
    <div class="two">
      ${im.dest !== 'new' ? `<div><label class="lbl" for="imMode">Sélection existante</label>
        <select id="imMode" class="field" data-input="import-opt">
          <option value="merge" ${im.mode === 'merge' ? 'selected' : ''}>Compléter (remises du fichier appliquées)</option>
          ${im.dest === 'active' && !can('products.remove') ? '' : `<option value="replace" ${im.mode === 'replace' ? 'selected' : ''}>Remplacer par le fichier</option>`}
        </select></div>` : '<div></div>'}
      <div><label class="lbl" for="imNoRemise">Lignes sans remise</label>
        <select id="imNoRemise" class="field" data-input="import-opt">
          <option value="add" ${im.noRemise === 'add' ? 'selected' : ''}>Les ajouter sans remise</option>
          <option value="skip" ${im.noRemise === 'skip' ? 'selected' : ''}>Les ignorer</option>
        </select></div>
    </div>
    ${sheet.columns.target ? `<label class="small im-check"><input type="checkbox" id="imDerive" class="chk" data-input="import-opt" ${im.derive ? 'checked' : ''}>
      Quand la remise est vide, la déduire de « ${esc(sheet.columns.target)} » (comparé au prix TTC de la base active)</label>
      ${im.derive ? '<div class="notice warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">Les prix du fichier peuvent venir d’une autre base (ex. House Tahiti, TVA 16 %) : vérifiez les remises déduites à l’étape 3. Chaque taux distinct crée une promotion Sage.</div></div>' : ''}` : ''}
    <div class="notice ${st.added + st.updated ? 'ok' : 'warn'}"><i class="fa-solid fa-list-check"></i><div class="grow">
      <b>${int(st.added + st.updated + st.unchanged)}</b> référence(s) reprise(s) sur ${int(st.total)} : ${int(st.added)} ajoutée(s), ${int(st.updated)} remise(s) modifiée(s)${st.unchanged ? `, ${int(st.unchanged)} inchangée(s)` : ''}${st.removed ? `, <b>${int(st.removed)} retirée(s)</b> de la sélection` : ''}.
      ${st.derived ? `<br>${int(st.derived)} remise(s) déduite(s) du nouveau tarif.` : ''}
      ${st.skippedNoRemise ? `<br>${int(st.skippedNoRemise)} ligne(s) sans remise ignorée(s).` : ''}
      ${st.noStock ? `<br>${int(st.noStock)} produit(s) sans stock dans les 3 dépôts.` : ''}
      <br>Sélection après import : ${int(st.items)} produit(s), ${int(st.promoRates)} taux de remise distinct(s) → ${int(st.promoRates)} promotion(s) Sage.
      ${!can('discounts.edit') && withRemise ? '<br><b>Vous n’avez pas le droit de modifier les remises : seule la sélection sera reprise.</b>' : ''}
    </div></div>
    ${st.unknown.length ? `<div class="notice warn"><i class="fa-solid fa-circle-question"></i><div class="grow"><b>${int(st.unknown.length)} référence(s) absente(s) de la base active</b>, ignorées : ${listRefs(st.unknown)}</div></div>` : ''}
    ${st.dormant.length ? `<div class="notice warn"><i class="fa-solid fa-moon"></i><div class="grow">${int(st.dormant.length)} article(s) en sommeil ignoré(s) : ${listRefs(st.dormant)}</div></div>` : ''}
    <div class="modal-foot">
      <button type="button" class="btn soft" id="imCancel">Annuler</button>
      <button type="button" class="btn primary" data-action="import-apply" ${st.added + st.updated + st.unchanged + st.removed ? '' : 'disabled'}>${im.dest === 'new' ? 'Continuer : période de la campagne' : 'Importer'}</button>
    </div>`;
  $('#imCancel').onclick = () => { $('#importModal').close(); state.importer = null; };
}

function applyImport() {
  const im = state.importer;
  if (!im) return;
  readImportForm();
  const { sheet, plan } = importPlan(im);
  $('#importModal').close();
  state.importer = null;
  if (im.dest === 'new') {
    openPeriodModal('create', { items: plan.items, name: sheet.name.slice(0, 160), ...(sheet.period || {}) });
    return;
  }
  state.draftItems = plan.items;
  if (im.dest === 'active') {
    setDirty(true);
    notify('ok', `${int(plan.stats.added + plan.stats.updated)} ligne(s) importée(s) depuis « ${esc(sheet.name)} » : vérifiez les remises puis enregistrez.`);
    switchTab('decision');
  } else {
    savePreselection();
    state.catalog.filter = 'selected';
    notify('ok', `Sélection libre : ${int(plan.items.length)} produit(s). Créez la campagne quand la sélection est prête.`);
    switchTab('products');
  }
}

// Table des remises au format House (formules actives, ré-importable).
async function exportHouseXlsx() {
  const c = getActive();
  if (!c) return;
  const lines = draftLines().map(({ item, product: p, m }) => ({
    ref: item.ref, name: p?.name || item.name, family: p?.subCategory || p?.family || '', stock: m?.stock ?? 0,
    costHt: p?.costHt || null, sales: m?.sales3m ?? 0, priceTtc: p?.priceTtc || null, taxRate: p?.taxRate || 0, remisePct: item.remisePct,
  }));
  if (!lines.length) { notify('warn', 'Aucun produit dans la campagne.'); return; }
  const si = state.salesInfo;
  const btn = document.querySelector('[data-action="export-house"]');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(c.id)}/house.xlsx`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(state.session?.username ? { 'x-hub-user': state.session.username } : {}) },
      body: JSON.stringify({ lines, salesLabel: si?.from ? `Ventes ${frDate(si.from)} → ${frDate(si.to)}` : 'Ventes 3 mois' }),
    });
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Erreur ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `selection-${slug(c.name)}.xlsx` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    notify('error', `Export Excel impossible : ${esc(e.message)}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Couverture de stock : durée visée par catégorie (au-delà : surstock) ──
// Durée de couverture de chaque produit : réglage de sa catégorie, sinon la durée par défaut.
function applyCoverageTargets() {
  const cov = state.coverage || { defaultMonths: DEFAULT_COVERAGE_MONTHS, byCategory: {} };
  for (const p of state.products || []) p.targetMonths = cov.byCategory[p.category] || cov.defaultMonths;
}
const coverageText = (m) => (m === Infinity ? 'aucune vente sur 12 mois' : m > 60 ? 'plus de 5 ans de stock' : `${int(m)} mois de stock`);

// Administration : suggestions calculées sur l'historique (rythme réel des réceptions), modifiables.
function coverageCard() {
  if (!state.products) return `<div class="card pad"><h3 style="font-weight:700"><i class="fa-solid fa-hourglass-half" style="color:#4f46e5"></i> Couverture de stock par catégorie</h3><p class="muted">${state.dataLoading ? '<span class="spin"></span> Chargement des produits…' : 'Produits Sage indisponibles.'}</p></div>`;
  if (!state.stockAge?.ok) {
    return `<div class="card pad"><h3 style="font-weight:700"><i class="fa-solid fa-hourglass-half" style="color:#4f46e5"></i> Couverture de stock par catégorie</h3>
      <div class="notice warn" style="margin-top:12px"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">Historique des ventes et des réceptions indisponible${state.stockAge?.error ? ` : ${esc(state.stockAge.error)}` : ''}. Le surstock est calculé avec l’ancienne règle (ventes 3 mois).</div></div></div>`;
  }
  const saved = state.coverage || { defaultMonths: DEFAULT_COVERAGE_MONTHS, byCategory: {} };
  const draft = state.coverageDraft || (state.coverageDraft = { defaultMonths: saved.defaultMonths, byCategory: { ...saved.byCategory } });
  const rows = suggestCoverage(state.products, (p) => p.category);
  const withSuggestion = rows.filter((r) => r.suggested !== null);
  const dirty = JSON.stringify(draft) !== JSON.stringify({ defaultMonths: saved.defaultMonths, byCategory: saved.byCategory });
  const cell = (v, unit = 'mois') => (v === null ? '<span class="muted">—</span>' : `${String(Math.round(v * 10) / 10).replace('.', ',')} ${unit}`);
  return `<div class="card"><div class="tbl-head"><div>
      <h3><i class="fa-solid fa-hourglass-half" style="color:#4f46e5"></i> Couverture de stock par catégorie</h3>
      <p class="small muted">Un produit est en <b>surstock</b> quand son stock couvre plus de mois de ventes que la durée retenue pour sa catégorie (ventes des 12 derniers mois). Suggestion = intervalle médian entre deux réceptions d’un même article sur 24 mois, c’est-à-dire le rythme réel des imports (entre 3 et 24 mois ; pas de suggestion sous ${MIN_CYCLES} articles réceptionnés au moins deux fois). Arrivages de moins de ${RECENT_MONTHS} mois : pas encore jugés.</p>
      ${saved.updatedAt ? `<p class="small muted">Enregistré le ${new Date(saved.updatedAt).toLocaleString('fr-FR')}${saved.updatedBy ? ` par ${esc(saved.updatedBy)}` : ''}.</p>` : ''}
    </div>
    <div class="actions">
      <label class="small" style="display:flex;gap:6px;align-items:center">Durée par défaut <input type="number" class="field sm" style="width:80px" min="1" max="36" value="${draft.defaultMonths}" data-input="cov-default" aria-label="Durée de couverture par défaut en mois"> mois</label>
      <button class="btn soft sm" data-action="cov-apply-suggestions" ${withSuggestion.length ? '' : 'disabled'}><i class="fa-solid fa-wand-magic-sparkles"></i> Reprendre les ${int(withSuggestion.length)} suggestions</button>
      <button class="btn primary sm" data-action="cov-save" ${dirty ? '' : 'disabled'}><i class="fa-solid fa-floppy-disk"></i> Enregistrer</button>
    </div></div>
    <div class="table-wrap"><table class="tbl"><thead><tr>
      <th>Catégorie</th><th class="num">Réf. en stock</th><th class="num">Réf. avec historique</th><th class="num">Rythme des imports</th><th class="num">Couverture actuelle (médiane)</th><th class="num">Suggestion</th><th class="num">Durée retenue</th><th class="num">En surstock</th>
    </tr></thead><tbody>
    ${rows.map((r) => {
      const target = draft.byCategory[r.key] || draft.defaultMonths;
      const over = state.products.filter((p) => p.category === r.key && !p.dormant && p.stock > 0 && stockStatus({ ...p, targetMonths: target }, salesOf(p.ref)) === 'surstock').length;
      return `<tr><td class="pname">${esc(r.key)}</td><td class="num">${int(r.refs)}</td><td class="num">${int(r.cycles)}</td>
        <td class="num">${cell(r.medianCycle)}</td>
        <td class="num">${cell(r.medianCoverage)}${r.noSale ? `<div class="psub">${int(r.noSale)} sans vente sur 12 mois</div>` : ''}</td>
        <td class="num">${r.suggested === null ? '<span class="muted" title="Trop peu d’historique de réceptions">—</span>' : `<b>${int(r.suggested)} mois</b>`}</td>
        <td class="num"><input type="number" class="field sm" style="width:72px" min="1" max="36" placeholder="${draft.defaultMonths}" value="${draft.byCategory[r.key] || ''}" data-input="cov-cat" data-cat="${esc(r.key)}" aria-label="Durée retenue pour ${esc(r.key)} en mois"></td>
        <td class="num">${int(over)} <span class="muted small">/ ${int(r.refs)}</span></td></tr>`;
    }).join('') || '<tr><td colspan="8" class="empty">Aucune catégorie avec du stock.</td></tr>'}
    </tbody></table></div></div>`;
}

async function saveCoverage() {
  const draft = state.coverageDraft;
  if (!draft) return;
  try {
    const { json } = await api('/api/campaigns/settings/coverage', { method: 'PUT', body: draft });
    state.coverage = json;
    state.coverageDraft = { defaultMonths: json.defaultMonths, byCategory: { ...json.byCategory } };
    applyCoverageTargets();
    notify('ok', 'Durées de couverture enregistrées : le surstock est recalculé.');
    render();
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    notify('error', `Enregistrement impossible : ${esc(e.message)}`);
  }
}

function exportDecision() {
  const c = getActive();
  const lines = draftLines().filter((l) => l.m);
  if (!c || !lines.length) { notify('warn', 'Aucun produit dans la campagne.'); return; }
  downloadXlsx(`remises-${slug(c.name)}.xlsx`, {
    title: `${c.name} · tableau des remises (${frDate(c.startDate)} → ${frDate(c.endDate)})`,
    subtitle: exportSubtitle(),
    sheetName: 'Remises',
    columns: [...productColumns(), { label: 'Remise', type: 'pct0' }, { label: 'Prix remisé TTC', type: 'money' }, { label: 'Marge remisée %', type: 'pct' }, { label: 'Marge / u HT', type: 'money' }],
    rows: lines.map(({ item, product: p, m }) => [...productCells(p, m), item.remisePct, m.discountedTtc, finite(m.discountedMarginPct), m.unitMarginHt === null ? null : Math.round(m.unitMarginHt)]),
  }, 'export-decision');
}
function exportExcluded() {
  const c = getActive();
  const lines = decisionOverlapLines();
  if (!c || !lines.length) { notify('info', 'Aucun article exclu.'); return; }
  const order = new Map(OVERLAP_GROUPS.map((g, i) => [g.key, i]));
  lines.sort((a, b) => order.get(overlapGroup(a)) - order.get(overlapGroup(b)) || a.item.ref.localeCompare(b.item.ref));
  downloadXlsx(`exclus-${slug(c.name)}.xlsx`, {
    title: `${c.name} · articles exclus ou déjà en promotion (${frDate(c.startDate)} → ${frDate(c.endDate)})`,
    subtitle: exportSubtitle(),
    sheetName: 'Exclus',
    columns: [{ label: 'Liste', type: 'text' }, { label: 'Référence', type: 'text' }, { label: 'Désignation', type: 'text' }, { label: 'Famille', type: 'text' }, { label: 'Stock', type: 'int' },
      { label: 'Prix TTC', type: 'money' }, { label: 'Remise actuelle', type: 'pct0' }, { label: 'Remise prévue', type: 'pct0' }, { label: 'Décision', type: 'text' }, { label: 'Détail', type: 'text' }],
    rows: lines.map((l) => {
      const { item, product: p, ov } = l;
      return [OVERLAP_GROUPS.find((g) => g.key === overlapGroup(l))?.title || '', item.ref, p?.name || item.name || '', p?.family || '', p ? p.stock : null, p ? p.priceTtc : null,
        ov.otherPct ?? null, item.remisePct, ov.blocked ? 'Exclu' : 'Retiré de la démarque précédente', ov.title];
    }),
  }, 'export-excluded');
}
// Colonnes communes aux exports Excel (catalogue, tableau des remises) : coût, stock, ventes, couverture.
function statusLabel(m) {
  const lvl = m.status === 'surstock' && m.surstockLevel ? SURSTOCK_LEVELS[m.surstockLevel - 1] : null;
  return lvl ? `Surstock ${lvl.label}` : (ROT[m.status]?.label || '');
}
const finite = (v) => (Number.isFinite(v) ? v : null);
const round1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
function productColumns() {
  return [
    { label: 'Référence', type: 'text' }, { label: 'Désignation', type: 'text' }, { label: 'Catégorie', type: 'text' }, { label: 'Sous-catégorie', type: 'text' },
    { label: 'Famille', type: 'text' }, { label: 'Fournisseur', type: 'text' }, { label: 'Prix TTC', type: 'money' }, { label: 'CMUP HT', type: 'money' },
    { label: 'Source du coût', type: 'text' }, { label: 'Stock total', type: 'int' }, ...DEPOTS.map((d) => ({ label: `Stock ${d.label}`, type: 'int' })),
    { label: 'Valeur stock (CMUP)', type: 'money' }, { label: 'Ventes 3 mois', type: 'int' }, { label: 'Ventes 12 mois', type: 'int' }, { label: 'Rotation 3 mois', type: 'number' },
    { label: 'Couverture (mois)', type: 'number' }, { label: 'Durée visée (mois)', type: 'int' }, { label: 'Statut', type: 'text' },
    { label: 'Dernière réception', type: 'text' }, { label: 'Marge %', type: 'pct' },
  ];
}
function productCells(p, m) {
  const cov = m.coverageMonths;
  return [
    p.ref, p.name, p.category || '', p.subCategory || '', p.family, p.supplier, p.priceTtc, p.costHt > 0 ? Math.round(p.costHt) : null,
    p.costSource === 'cmup' ? 'CMUP' : p.costSource === 'prix-achat' ? 'Prix d’achat' : 'Inconnu', p.stock, ...DEPOTS.map((d) => p.stockByDepot[d.key] || 0),
    p.costHt > 0 ? Math.round(p.stock * p.costHt) : null, m.sales3m, finite(p.sales12), round1(m.rotation),
    cov === Infinity ? null : round1(cov), m.targetMonths, cov === Infinity && m.status === 'surstock' ? `${statusLabel(m)} (aucune vente sur 12 mois)` : statusLabel(m),
    p.lastReceipt ? frDate(p.lastReceipt) : '', finite(m.marginPct),
  ];
}
async function downloadXlsx(filename, body, btnAction) {
  const btn = document.querySelector(`[data-action="${btnAction}"]`);
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/campaigns/export.xlsx', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(state.session?.username ? { 'x-hub-user': state.session.username } : {}) },
      body: JSON.stringify(body),
    });
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Erreur ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    notify('error', `Export Excel impossible : ${esc(e.message)}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}
const exportSubtitle = () => [
  state.salesInfo?.from ? `Ventes 3 mois du ${frDate(state.salesInfo.from)} au ${frDate(state.salesInfo.to)}` : '',
  state.stockAge?.ok ? 'ventes 12 mois et réceptions lues dans HOUSE_REPORTING' : 'historique 12 mois indisponible',
  `extrait le ${new Date().toLocaleString('fr-FR')}`,
].filter(Boolean).join(' · ');

function exportCatalog() {
  const products = (state.products || []).filter((p) => p.stock > 0);
  if (!products.length) { notify('warn', 'Aucun produit en stock à exporter.'); return; }
  downloadXlsx(`catalogue-campagnes-${todayYmd()}.xlsx`, {
    title: 'Catalogue · produits en stock (Normandie + Magenta + Expo MA)',
    subtitle: exportSubtitle(),
    sheetName: 'Catalogue',
    columns: productColumns(),
    rows: products.map((p) => productCells(p, lineMetrics(p, salesOf(p.ref), 0))),
  }, 'export-catalog');
}

// ── Reporting par promotion (gérants) ─────────────────────────────────────
// Ventes réalisées sur la période (Sage, HOUSE_REPORTING), CMUP des ventes, marge et colonnes au choix,
// dont des colonnes personnalisées partagées : calculées (formule) ou de saisie (texte / nombre).
const R = () => state.report;
const reportKey = (c) => `${state.sageDb?.activeDatabase || ''}|${c.id}|${R().from}|${R().to}|${R().compare}`;

// Base Sage autre que HOUSE (administrateur) : le reporting porte sur les promotions Sage de cette base,
// pas sur les campagnes (qui sont celles de HOUSE). « Toutes les promotions en cours » par défaut.
const reportOnSagePromos = () => !!state.sageDb?.scoped;
async function loadReportSagePromos() {
  const s = (state.reportSage ||= { promos: null, selected: 'sage-all', loading: false, error: '' });
  if (s.loading) return;
  s.loading = true; s.error = '';
  try {
    const { json } = await api('/api/campaigns/sage-promos');
    s.promos = json.promos || [];
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    s.promos = []; s.error = e.message;
  } finally {
    s.loading = false;
    if (state.tab === 'report') renderReport();
  }
}
function reportCampaign() {
  if (!reportOnSagePromos()) return getActive();
  const s = state.reportSage;
  if (!s?.promos) return null;
  if (s.selected === 'sage-all') return { id: 'sage-all', name: 'Toutes les promotions en cours', sage: true };
  if (s.selected === 'sage-discounted') return { id: 'sage-discounted', name: 'Ventes remisées (toutes)', sage: true };
  const p = s.promos.find((x) => x.id === s.selected);
  return p ? { id: p.id, name: p.name, startDate: p.startDate, endDate: p.endDate, sage: true } : null;
}
const PROMO_STATUS = { en_cours: 'en cours', a_venir: 'à venir', terminee: 'terminée' };
function sagePromoPicker() {
  const s = state.reportSage;
  if (!s?.promos) return '';
  const when = (p) => (p.startDate || p.endDate ? `${p.startDate ? frDate(p.startDate) : '…'} → ${p.endDate ? frDate(p.endDate) : '…'}` : 'sans date');
  const running = s.promos.filter((p) => p.status === 'en_cours').length;
  return `<select class="field sm" data-input="pick-sage-promo" aria-label="Promotion Sage">
    <option value="sage-all" ${s.selected === 'sage-all' ? 'selected' : ''}>Toutes les promotions en cours (${running})</option>
    <option value="sage-discounted" ${s.selected === 'sage-discounted' ? 'selected' : ''}>Ventes remisées (toutes) · promotion Sage ou remise sur la ligne</option>
    ${s.promos.map((p) => `<option value="${esc(p.id)}" ${p.id === s.selected ? 'selected' : ''}>${esc(p.name)} · ${when(p)} · ${PROMO_STATUS[p.status] || ''} · ${p.articles} art.</option>`).join('')}
  </select>`;
}
const cmpLabel = () => (R().data?.periods?.compare === 'n1' ? 'N-1' : 'période préc.');
const colLabel = (col) => col.label.replace('{cmp}', cmpLabel());
const builtCustom = () => R().custom.built || buildCustomColumns([]);
const colOf = (key) => builtCustom().byKey.get(key) || reportColumn(key);
const visibleColKeys = () => sanitizeColumnKeys(R().colsRaw, builtCustom().columns.map((c) => c.key));
const CUSTOM_KIND_LABELS = { formula: 'Calculée (formule)', number: 'Saisie : nombre', text: 'Saisie : texte' };
const CUSTOM_FORMAT_LABELS = { number: 'Nombre (2 décimales)', int: 'Nombre entier', money: 'Montant (F)', pct: 'Pourcentage (en points)' };

function setCustom(columns, values = R().custom.values, canEdit = R().custom.canEdit) {
  R().custom = { columns, values, canEdit, built: buildCustomColumns(columns) };
}

async function loadReport(nocache = false) {
  const c = reportCampaign();
  if (!c) return;
  const r = R();
  r.key = reportKey(c);
  r.loading = true; r.error = '';
  renderReport();
  const q = new URLSearchParams({ compare: r.compare });
  if (r.from) q.set('from', r.from);
  if (r.to) q.set('to', r.to);
  if (nocache) q.set('nocache', '1');
  const key = r.key;
  try {
    const [{ json }, custom] = await Promise.all([
      api(c.sage ? `/api/campaigns/sage-promos/${encodeURIComponent(c.id)}/report?${q}` : `/api/campaigns/${encodeURIComponent(c.id)}/report?${q}`, { timeoutMs: 120_000 }),
      c.sage ? null : api(`/api/campaigns/${encodeURIComponent(c.id)}/report/custom`).then((x) => x.json).catch(() => null),
    ]);
    if (R().key !== key) return; // autre campagne ou période demandée entre-temps
    r.data = json;
    if (custom) setCustom(custom.columns || [], custom.values || {}, !!custom.canEdit);
    else if (c.sage) setCustom(R().custom.columns || [], {}, false); // promotion Sage : pas de saisie
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    if (R().key !== key) return;
    r.data = null; r.error = e.message;
  } finally {
    if (R().key === key) { r.loading = false; if (state.tab === 'report') renderReport(); }
  }
}

function allReportRows() {
  return applyCustomColumns(buildReportRows(R().data, state.productsByRef, state.depotByNo), builtCustom(), R().custom.values);
}

function reportRows() {
  const r = R();
  let rows = allReportRows();
  const needle = r.q.trim().toLowerCase();
  if (needle) rows = rows.filter((x) => `${x.ref} ${x.name} ${x.family} ${x.supplier}`.toLowerCase().includes(needle));
  if (r.promo) rows = rows.filter((x) => x.promotion === r.promo);
  if (r.onlySold) rows = rows.filter((x) => x.qty !== 0);
  const get = r.sortKey === 'name' ? (x) => x.name.toLowerCase() : colOf(r.sortKey)?.get;
  if (get) {
    rows.sort((a, b) => {
      const va = get(a); const vb = get(b);
      const missA = va === null || va === undefined || va === ''; const missB = vb === null || vb === undefined || vb === '';
      if (missA || missB) return missA - missB;
      return (typeof va === 'string' ? String(va).localeCompare(String(vb), 'fr') : va - vb) * r.sortDir;
    });
  }
  return rows;
}

function reportTotalsAll(rows) {
  const t = reportTotals(rows);
  t.custom = customTotals(rows, t, builtCustom());
  return t;
}

const evolHtml = (v) => (v === null || v === undefined ? '<span class="muted">—</span>'
  : `<span class="${v >= 0 ? 'ok-t' : 'bad-t'}">${v >= 0 ? '+' : ''}${pct(v)}</span>`);
function cellHtml(col, v, row) {
  if (v === null || v === undefined || v === '') return '<span class="muted">—</span>';
  if (col.type === 'money') {
    const fiche = col.key === 'cmup' && row?.cmupSource === 'fiche';
    return `${money(v)}${fiche ? ' <i class="fa-solid fa-circle-info muted" title="Coût absent des lignes de vente Sage : CMUP actuel de la fiche article"></i>' : ''}`;
  }
  if (col.type === 'int') return int(v);
  if (col.type === 'number') return Number.isFinite(v) ? v.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) : '—';
  if (col.type === 'pct') return pct(v);
  if (col.type === 'pct0') return v ? pct(v, 0) : '<span class="muted">—</span>';
  if (col.type === 'evol') return evolHtml(v);
  return esc(v);
}

// Cellule de saisie (colonne personnalisée « Saisie ») : enregistrée sur le serveur à la sortie du champ.
function inputCellHtml(col, row) {
  const v = col.get(row);
  if (!R().custom.canEdit) return cellHtml(col, v, row);
  const value = v === null || v === undefined ? '' : String(v).replace('.', col.input === 'number' ? ',' : '.');
  return `<input class="cell-in ${col.input === 'number' ? 'num' : ''}" ${col.input === 'number' ? 'inputmode="decimal"' : ''} value="${esc(value)}"
    data-input="report-cell" data-ref="${esc(row.ref)}" data-col="${esc(col.custom.id)}" aria-label="${esc(col.label)} ${esc(row.name)}">`;
}

function reportSortTh(key, label, num) {
  const r = R();
  const on = r.sortKey === key;
  const icon = on ? (r.sortDir > 0 ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  return `<th class="${num ? 'num' : ''}" aria-sort="${on ? (r.sortDir > 0 ? 'ascending' : 'descending') : 'none'}">
    <button class="th-sort ${on ? 'on' : ''}" data-action="report-sort" data-key="${esc(key)}">${esc(label)} <i class="fa-solid ${icon}" aria-hidden="true"></i></button></th>`;
}

// ── Éditeur de colonne personnalisée ──
const newCustomDraft = () => ({ id: '', label: '', kind: 'formula', format: 'money', formula: '', total: 'formula' });
function editorPreview(draft) {
  if (draft.kind !== 'formula') return '';
  if (!draft.formula.trim()) return '<span class="muted">Écrivez la formule ou cliquez sur les colonnes ci-dessous.</span>';
  const others = R().custom.columns.filter((c) => c.id !== draft.id);
  const built = buildCustomColumns([...others, { ...draft, id: draft.id || 'apercu' }]);
  const col = built.byKey.get(customKey(draft.id || 'apercu'));
  if (col.error) return `<span class="bad-t"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(col.error)}</span>`;
  const rows = applyCustomColumns(buildReportRows(R().data, state.productsByRef, state.depotByNo), built, R().custom.values);
  const sample = rows.find((x) => x.qty > 0) || rows[0];
  if (!sample) return '<span class="ok-t"><i class="fa-solid fa-check"></i> Formule valide.</span>';
  return `<span class="ok-t"><i class="fa-solid fa-check"></i> Formule valide.</span> <span class="muted">Exemple sur « ${esc(sample.name)} » :</span> <b>${cellHtml(col, col.get(sample), sample)}</b>`;
}

function editorHtml() {
  const d = R().editor;
  const names = [...NUMERIC_COLUMNS, ...builtCustom().columns.filter((c) => c.type !== 'text' && c.custom.id !== d.id)];
  const opt = (map, value) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${value === k ? 'selected' : ''}>${esc(l)}</option>`).join('');
  return `<div class="col-editor">
    <h4>${d.id ? `Modifier la colonne « ${esc(d.label)} »` : 'Nouvelle colonne'}</h4>
    <div class="col-editor-grid">
      <label class="lbl">Nom de la colonne<input class="field sm" maxlength="60" value="${esc(d.label)}" data-input="report-ed" data-field="label" placeholder="Ex. Prix moyen, Objectif, Commentaire"></label>
      <label class="lbl">Type<select class="field sm" data-input="report-ed-kind">${opt(CUSTOM_KIND_LABELS, d.kind)}</select></label>
      ${d.kind === 'text' ? '' : `<label class="lbl">Affichage<select class="field sm" data-input="report-ed-format">${opt(CUSTOM_FORMAT_LABELS, d.format)}</select></label>
      <label class="lbl">Ligne Total<select class="field sm" data-input="report-ed" data-field="total">
        ${opt(d.kind === 'formula' ? { formula: 'Formule appliquée aux totaux', sum: 'Somme des lignes', none: 'Vide' } : { sum: 'Somme des lignes', none: 'Vide' }, d.total)}</select></label>`}
    </div>
    ${d.kind === 'formula' ? `
      <label class="lbl" for="reportEdFormula">Formule</label>
      <textarea id="reportEdFormula" class="field formula-in" rows="2" data-input="report-ed" data-field="formula" spellcheck="false" placeholder="[CA HT] / [Qté vendue]">${esc(d.formula)}</textarea>
      <div class="small" id="reportEdPreview" aria-live="polite">${editorPreview(d)}</div>
      <p class="small muted" style="margin:8px 0 4px">Cliquez pour insérer une colonne · opérations : + − × (*) ÷ (/), parenthèses, « 5 % » = 0,05.${d.format === 'pct' ? ' Pourcentage en points : ex. [Marge HT] / [CA HT] * 100.' : ''}</p>
      <div class="chips">${names.map((c) => `<button type="button" class="chip-btn" data-action="report-ed-insert" data-name="${esc(formulaRefName(c))}">${esc(formulaRefName(c))}</button>`).join('')}</div>`
    : `<p class="small muted">La valeur se tape directement dans le tableau, produit par produit. Elle est enregistrée pour cette campagne et visible par les autres gérants.</p>`}
    <div class="modal-foot" style="padding:12px 0 0">
      <button class="btn soft sm" data-action="report-ed-cancel">Annuler</button>
      <button class="btn primary sm" data-action="report-ed-save"><i class="fa-solid fa-check"></i> Enregistrer la colonne</button>
    </div>
  </div>`;
}

function reportChooserHtml() {
  const r = R();
  const keys = visibleColKeys();
  const chosen = new Set(keys);
  const canEdit = r.custom.canEdit;
  const optHtml = (col) => `<label class="col-opt"><input type="checkbox" class="chk" data-input="report-col" data-key="${esc(col.key)}" ${chosen.has(col.key) ? 'checked' : ''}> ${esc(colLabel(col))}</label>`;
  const groups = REPORT_GROUPS.map((g) => `
    <fieldset class="col-group"><legend>${esc(g)}</legend>${REPORT_COLUMNS.filter((col) => col.group === g).map(optHtml).join('')}</fieldset>`).join('');
  const customs = builtCustom().columns;
  const mine = `<fieldset class="col-group mine"><legend>${CUSTOM_GROUP}</legend>
    ${customs.map((col) => `<div class="col-opt-row">${optHtml(col)}
      <span class="badge slate" title="${esc(col.custom.kind === 'formula' ? col.custom.formula : CUSTOM_KIND_LABELS[col.custom.kind])}">${col.custom.kind === 'formula' ? 'ƒ' : col.custom.kind === 'number' ? '123' : 'Abc'}</span>
      ${col.error ? `<i class="fa-solid fa-triangle-exclamation bad-t" title="${esc(col.error)}"></i>` : ''}
      ${canEdit ? `<button class="icon-btn" data-action="report-ed-open" data-id="${esc(col.custom.id)}" aria-label="Modifier ${esc(col.label)}"><i class="fa-solid fa-pen"></i></button>
      <button class="icon-btn" data-action="report-ed-delete" data-id="${esc(col.custom.id)}" aria-label="Supprimer ${esc(col.label)}"><i class="fa-solid fa-trash"></i></button>` : ''}</div>`).join('')
      || '<p class="small muted" style="margin:4px 0">Aucune colonne personnalisée pour l’instant.</p>'}
    ${canEdit && !r.editor ? '<button class="btn primary sm" style="margin-top:8px" data-action="report-ed-open"><i class="fa-solid fa-plus"></i> Créer une colonne</button>' : ''}
  </fieldset>`;
  const order = keys.map((k, i) => {
    const col = colOf(k);
    return `<span class="col-chip">${esc(colLabel(col))}
      <button class="icon-btn" data-action="report-col-move" data-key="${esc(k)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Déplacer ${esc(colLabel(col))} à gauche"><i class="fa-solid fa-chevron-left"></i></button>
      <button class="icon-btn" data-action="report-col-move" data-key="${esc(k)}" data-dir="1" ${i === keys.length - 1 ? 'disabled' : ''} aria-label="Déplacer ${esc(colLabel(col))} à droite"><i class="fa-solid fa-chevron-right"></i></button>
      <button class="icon-btn" data-action="report-col-remove" data-key="${esc(k)}" aria-label="Retirer ${esc(colLabel(col))}"><i class="fa-solid fa-xmark"></i></button></span>`;
  }).join('');
  return `<div class="card pad col-chooser">
    <div class="tbl-head" style="padding:0 0 10px"><h3>Colonnes du tableau</h3>
      <div class="actions"><button class="btn soft sm" data-action="report-cols-reset"><i class="fa-solid fa-rotate-left"></i> Colonnes par défaut</button>
      <button class="btn primary sm" data-action="report-chooser">Fermer</button></div></div>
    ${r.editor ? editorHtml() : ''}
    <div class="col-groups">${mine}${groups}</div>
    <p class="small muted" style="margin:12px 0 6px">Colonnes affichées, dans l’ordre (après « Produit »), mémorisées sur ce poste :</p>
    <div class="col-order">${order}</div>
  </div>`;
}

function renderReport() {
  const el = $('#tab-report');
  if (shopRole()) { el.innerHTML = ''; return; }
  const r = R();
  const onSage = reportOnSagePromos();
  if (onSage && !state.reportSage?.promos) {
    if (!state.reportSage?.loading) loadReportSagePromos();
    el.innerHTML = '<div class="card pad"><span class="spin"></span> Lecture des promotions Sage de la base…</div>';
    return;
  }
  const c = reportCampaign();
  const picker = onSage ? sagePromoPicker() : campaignPicker(state.campaigns);
  const head = (actions = '') => `
    <div class="card head-card">
      <div>
        <div class="title-row"><span class="badge emerald"><i class="fa-solid fa-chart-column"></i> Reporting</span><h2>Résultats de la promotion</h2></div>
        <p>Ventes réalisées sur la période, CMUP et marge par produit. Ajoutez les colonnes dont vous avez besoin, y compris vos propres calculs et saisies.</p>
      </div>
      <div class="actions">${picker}${actions}</div>
    </div>`;
  if (!c) { el.innerHTML = head() + '<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">Choisissez une campagne pour afficher ses résultats.</div></div>'; return; }
  if (r.key !== reportKey(c) && !r.loading) { loadReport(); return; }

  const d = r.data;
  const p = d?.periods;
  const controls = `
    <div class="card pad report-bar">
      <label class="small">Du <input type="date" class="field sm" data-input="report-from" value="${esc(r.from || p?.from || c.startDate)}"></label>
      <label class="small">au <input type="date" class="field sm" data-input="report-to" value="${esc(r.to || p?.to || c.endDate)}"></label>
      ${r.from || r.to ? '<button class="btn ghost sm" data-action="report-period-reset" title="Revenir aux dates de la campagne"><i class="fa-solid fa-rotate-left"></i> Dates de la campagne</button>' : ''}
      <label class="small">Comparer à
        <select class="field sm" data-input="report-compare">
          <option value="prev" ${r.compare === 'prev' ? 'selected' : ''}>la période précédente</option>
          <option value="n1" ${r.compare === 'n1' ? 'selected' : ''}>la même période N-1</option>
        </select></label>
      ${p ? `<span class="small muted">Comparaison : du ${frDate(p.prevFrom)} au ${frDate(p.prevTo)}</span>` : ''}
      <span class="grow"></span>
      <button class="btn soft sm" data-action="report-reload" ${r.loading ? 'disabled' : ''}><i class="fa-solid fa-arrows-rotate"></i> Actualiser</button>
    </div>`;
  const actions = `<button class="btn primary" data-action="report-chooser"><i class="fa-solid fa-table-columns"></i> Ajouter / choisir des colonnes</button>
    <button class="btn soft" data-action="report-export-xlsx" ${d ? '' : 'disabled'}><i class="fa-solid fa-file-excel" style="color:#059669"></i> Exporter Excel</button>`;

  if (r.loading && !d) { el.innerHTML = head(actions) + controls + '<div class="card pad"><span class="spin"></span> Lecture des ventes dans Sage…</div>'; return; }
  if (r.error) {
    el.innerHTML = head(actions) + controls + `<div class="notice error"><i class="fa-solid fa-circle-exclamation"></i><div class="grow">Reporting indisponible : ${esc(r.error)}</div><button class="btn sm light" data-action="report-reload">Réessayer</button></div>`;
    return;
  }
  if (!d) { el.innerHTML = head(actions) + controls; return; }

  const all = allReportRows();
  const rows = reportRows();
  const t = reportTotalsAll(rows);
  const cols = visibleColKeys().map(colOf).filter(Boolean);
  const promos = [...new Set(all.map((x) => x.promotion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  const filtered = rows.length < all.length;
  const evolHint = (v) => (v === null ? `pas de vente ${cmpLabel()}` : `${v >= 0 ? '+' : ''}${pct(v)} vs ${cmpLabel()}`);
  const notices = [
    p.upcoming ? '<div class="notice info"><i class="fa-solid fa-circle-info"></i><div class="grow">La campagne n’a pas encore commencé : aucune vente sur la période pour l’instant.</div></div>' : '',
    !all.length ? '<div class="notice warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">Aucun produit dans cette campagne.</div></div>' : '',
    t.missingCost ? `<div class="notice warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="grow">${t.missingCost} produit(s) vendu(s) sans coût connu : exclus de la marge.</div></div>` : '',
    state.dataLoading ? '<div class="notice info"><span class="spin"></span><div class="grow">Chargement des fiches produits (stock, prix, famille)…</div></div>' : '',
  ].join('');
  const cell = (col, x) => (col.input ? inputCellHtml(col, x) : cellHtml(col, col.get(x), x));
  const numCls = (col) => (col.type !== 'text' ? 'num' : '');

  el.innerHTML = `${head(actions)}${controls}
    ${r.chooser ? reportChooserHtml() : ''}
    <div class="kpis">
      ${kpi('indigo', 'fa-sack-dollar', `CA HT · ${int(p.days)} j`, money(t.amountHt), evolHint(t.evolAmount))}
      ${kpi('blue', 'fa-cart-shopping', 'Quantités vendues', int(t.qty), `${t.qtyOrdered ? `dont ${int(t.qtyOrdered)} en commande · ` : ''}${int(t.sold)} produit(s) vendu(s) sur ${int(t.count)} · ${evolHint(t.evolQty)}`)}
      ${kpi('emerald', 'fa-coins', 'Marge HT réalisée', money(t.margin), `Coût des ventes au CMUP : ${money(t.cost)}`, 'ok-t')}
      ${kpi('purple', 'fa-percent', 'Taux de marge', pct(t.marginPct), 'Marge ÷ CA HT des produits au coût connu')}
    </div>
    ${notices}
    <div class="card">
      <div class="tbl-head">
        <h3>${esc(c.name)} · du ${frDate(p.from)} au ${frDate(p.to)}</h3>
        <div class="actions">
          ${promos.length > 1 ? `<select class="field sm" data-input="report-promo" aria-label="Promotion Sage">
            <option value="">Toutes les promotions</option>
            ${promos.map((x) => `<option value="${esc(x)}" ${r.promo === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : ''}
          <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" class="chk" data-input="report-sold" ${r.onlySold ? 'checked' : ''}> Produits vendus seulement</label>
          <input type="search" class="field sm" style="width:220px" placeholder="Rechercher (réf., désignation, famille)" value="${esc(r.q)}" data-input="report-q" aria-label="Rechercher dans le reporting">
          <span class="small muted">${filtered ? `${rows.length} affiché(s) sur ` : ''}${all.length} produit(s)</span>
        </div>
      </div>
      <div class="table-wrap"><table class="tbl"><thead><tr>
        ${reportSortTh('name', 'Produit', false)}${cols.map((col) => reportSortTh(col.key, colLabel(col), col.type !== 'text')).join('')}
        <th class="add-col"><button class="btn primary sm" data-action="report-chooser" title="Ajouter une colonne" aria-label="Ajouter une colonne"><i class="fa-solid fa-plus"></i></button></th>
      </tr></thead><tbody>
        ${rows.map((x) => `<tr>
          <td><div class="prow">${rowThumb(x.ref)}<div><div class="pname">${esc(x.name)}</div><div class="psub">${esc(x.ref)}</div></div></div></td>
          ${cols.map((col) => `<td class="${numCls(col)}">${cell(col, x)}</td>`).join('')}<td></td>
        </tr>`).join('') || `<tr><td colspan="${cols.length + 2}" class="empty">${all.length ? 'Aucun produit ne correspond aux filtres.' : 'Aucun produit.'}</td></tr>`}
      </tbody>
      ${rows.length ? `<tfoot><tr><td>Total${filtered ? ' affiché' : ''}</td>
        ${cols.map((col) => `<td class="${numCls(col)}">${col.total ? cellHtml(col, col.total(t)) : ''}</td>`).join('')}<td></td></tr></tfoot>` : ''}
      </table></div>
    </div>
    <p class="small muted">Ventes Sage : tickets de caisse, factures (avoirs déduits) et commandes clients pas encore facturées (bons de commande, préparations, bons de livraison ; devis exclus), datées du jour de la commande. Mises à jour toutes les minutes environ.
      CMUP = coût moyen enregistré par Sage sur chaque ligne vendue, pondéré par les quantités. Marge = CA HT − quantités × CMUP.
      Taux d’écoulement = vendu ÷ (vendu + stock actuel).</p>`;
}

// ── Colonnes personnalisées : enregistrement (partagé) ──
async function saveCustomColumns(columns, message) {
  try {
    const { json } = await api('/api/campaigns/report/columns', { method: 'PUT', body: { columns } });
    setCustom(json.columns || []);
    if (message) notify('ok', message);
    return json.columns || [];
  } catch (e) {
    if (e instanceof AuthError) { showLogin(); return null; }
    notify('error', esc(e.message));
    return null;
  }
}

async function saveEditor() {
  const r = R();
  const d = { ...r.editor, label: r.editor.label.trim().replace(/[[\]]/g, '') };
  if (!d.label) { notify('warn', 'Donnez un nom à la colonne.'); return; }
  const taken = [...NUMERIC_COLUMNS.map(formulaRefName), ...REPORT_COLUMNS.map((c) => c.label), 'Produit', 'Référence', 'Désignation',
    ...r.custom.columns.filter((c) => c.id !== d.id).map((c) => c.label)].map(formulaName);
  if (taken.includes(formulaName(d.label))) { notify('warn', `Une colonne s’appelle déjà « ${esc(d.label)} » : choisissez un autre nom.`); return; }
  if (d.kind === 'formula') {
    const others = r.custom.columns.filter((c) => c.id !== d.id);
    const col = buildCustomColumns([...others, { ...d, id: d.id || 'apercu' }]).byKey.get(customKey(d.id || 'apercu'));
    if (col.error) { notify('warn', `Formule à corriger : ${esc(col.error)}`); return; }
  }
  const list = d.id ? r.custom.columns.map((c) => (c.id === d.id ? d : c)) : [...r.custom.columns, d];
  const saved = await saveCustomColumns(list, d.id ? 'Colonne modifiée.' : 'Colonne créée et ajoutée au tableau.');
  if (!saved) return;
  r.editor = null;
  if (!d.id) {
    const created = saved.find((c) => c.label === d.label);
    if (created) { setReportCols([...visibleColKeys(), customKey(created.id)]); return; }
  }
  renderReport();
}

async function deleteCustomColumn(id) {
  const col = R().custom.columns.find((c) => c.id === id);
  if (!col) return;
  const usedBy = builtCustom().columns.filter((c) => c.refs.includes(customKey(id))).map((c) => `« ${c.label} »`);
  const warn = col.kind === 'formula' ? '' : ' Les valeurs saisies dans cette colonne seront effacées pour toutes les campagnes.';
  if (!window.confirm(`Supprimer la colonne « ${col.label} » pour tous les gérants ?${warn}${usedBy.length ? `\nElle est utilisée par ${usedBy.join(', ')}.` : ''}`)) return;
  if (await saveCustomColumns(R().custom.columns.filter((c) => c.id !== id), 'Colonne supprimée.')) {
    if (R().editor?.id === id) R().editor = null;
    renderReport();
  }
}

async function saveReportCell(el) {
  const c = getActive();
  const { ref, col } = el.dataset;
  const values = R().custom.values;
  try {
    const { json } = await api(`/api/campaigns/${encodeURIComponent(c.id)}/report/values`, { method: 'PUT', body: { ref, columnId: col, value: el.value } });
    const cells = (values[ref] ||= {});
    if (json.value === null) delete cells[col]; else cells[col] = json.value;
    el.classList.remove('bad');
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    el.classList.add('bad');
    notify('error', esc(e.message));
    return;
  }
  // Re-rendu (formules et totaux) en gardant le champ où l'utilisateur est passé (Tab / clic).
  setTimeout(() => {
    const a = document.activeElement;
    const sel = a?.dataset?.input === 'report-cell' ? `[data-input="report-cell"][data-ref="${CSS.escape(a.dataset.ref)}"][data-col="${CSS.escape(a.dataset.col)}"]` : '';
    renderReport();
    if (sel) document.querySelector(sel)?.focus();
  }, 0);
}

// ── Export Excel : le tableau tel qu'affiché (colonnes, filtres, tri), mis en forme par le serveur ──
async function exportReportXlsx() {
  const r = R();
  const c = reportCampaign();
  if (!r.data || !c) return;
  const cols = visibleColKeys().map(colOf).filter(Boolean);
  const rows = reportRows();
  const t = reportTotalsAll(rows);
  const p = r.data.periods;
  const body = {
    title: `${c.name} · résultats de la promotion`,
    subtitle: `Ventes du ${frDate(p.from)} au ${frDate(p.to)} · comparaison du ${frDate(p.prevFrom)} au ${frDate(p.prevTo)}${r.promo ? ` · ${r.promo}` : ''}${r.q ? ` · recherche « ${r.q} »` : ''} · extrait le ${new Date().toLocaleString('fr-FR')}`,
    columns: [{ label: 'Référence', type: 'text' }, { label: 'Désignation', type: 'text' }, ...cols.map((col) => ({ label: colLabel(col), type: col.type }))],
    rows: rows.map((x) => [x.ref, x.name, ...cols.map((col) => col.get(x) ?? null)]),
    totals: [`Total${rows.length < (r.data.items || []).length ? ' affiché' : ''}`, '', ...cols.map((col) => (col.total ? col.total(t) ?? null : null))],
  };
  const btn = document.querySelector('[data-action="report-export-xlsx"]');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/campaigns/${encodeURIComponent(c.id)}/report.xlsx`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(state.session?.username ? { 'x-hub-user': state.session.username } : {}) },
      body: JSON.stringify(body),
    });
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Erreur ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `reporting-${slug(c.name)}-${p.from}_${p.to}.xlsx` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    notify('error', `Export Excel impossible : ${esc(e.message)}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setReportCols(cols) {
  const r = R();
  r.colsRaw = cols.length ? cols : [...DEFAULT_REPORT_COLUMNS];
  store.set(REPORT_COLS_KEY, JSON.stringify(r.colsRaw));
  renderReport();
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
  else if (action === 'kpi-filter') {
    const cur = state.catalog.filter; const key = el.dataset.filter;
    const pair = { surstock: 'slow', slow: 'surstock' };
    let next;
    if (pair[key] && cur === 'priority') next = pair[key]; // retire ce critère, garde l'autre
    else if (pair[key] && cur === pair[key]) next = 'priority'; // ajoute ce critère à l'autre
    else next = cur === key ? 'all' : key;
    const keepsLevel = ['priority', 'surstock'];
    if (!keepsLevel.includes(next) || !keepsLevel.includes(cur)) state.catalog.level = 0;
    state.catalog.filter = next;
    state.catalog.limit = 150; renderProducts();
  }
  else if (action === 'cat-filter') {
    const cat = el.dataset.cat || ''; const sub = el.dataset.sub || '';
    const same = state.catalog.category === cat && state.catalog.sub === sub;
    state.catalog.category = same ? (sub ? cat : '') : cat;
    state.catalog.sub = same ? '' : sub;
    if (state.catalog.category && !['slow', 'surstock'].includes(state.catalog.filter)) state.catalog.filter = 'slow';
    state.catalog.limit = 150; renderProducts();
  }
  else if (action === 'surstock-level') { state.catalog.level = Number(el.dataset.level) || 0; state.catalog.limit = 150; renderProducts(); }
  else if (action === 'cat-clear') { state.catalog.category = ''; state.catalog.sub = ''; state.catalog.limit = 150; renderProducts(); }
  else if (action === 'cat-all') { state.catalog.showAllCats = !state.catalog.showAllCats; renderProducts(); }
  else if (action === 'free-select') {
    if (!confirmDiscard()) return;
    state.activeId = ''; store.set(ACTIVE_KEY, ''); store.set(FREE_KEY, '1'); resetDraft(); switchTab('products');
  }
  else if (action === 'create-from-selection') {
    if (!(state.draftItems || []).length) return;
    openPeriodModal('create', { items: state.draftItems.map((i) => ({ ...i })) });
  }
  else if (action === 'import-xlsx') pickImportFile();
  else if (action === 'import-apply') applyImport();
  else if (action === 'export-house') exportHouseXlsx();
  else if (action === 'cov-save') saveCoverage();
  else if (action === 'cov-apply-suggestions') {
    const d = state.coverageDraft;
    if (!d) return;
    for (const r of suggestCoverage(state.products || [], (p) => p.category)) if (r.suggested !== null) d.byCategory[r.key] = r.suggested;
    renderAdmin();
  }
  else if (action === 'edit-period') openPeriodModal('edit');
  else if (action === 'select') selectCampaign(el.dataset.id, el.dataset.next || '');
  else if (action === 'delete') deleteCampaign(el.dataset.id);
  else if (action === 'toggle') toggleProduct(el.dataset.ref);
  else if (action === 'toggle-all') toggleAllProducts();
  else if (action === 'reload-promo-window') { state.promoWindow = null; if (state.tab === 'decision') renderDecision(); else renderProducts(); }
  else if (action === 'export-excluded') exportExcluded();
  else if (action === 'goto-promos') {
    if (state.dirty) notify('warn', 'Enregistrez la campagne avant de créer les promotions.');
    document.getElementById('promos-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  else if (action === 'drop-excluded') {
    const drop = new Set(decisionOverlapLines().filter((l) => l.ov.blocked).map((l) => l.item.ref));
    if (!drop.size || !window.confirm(`Retirer ${drop.size} article(s) exclu(s) de la sélection de la campagne ?`)) return;
    state.draftItems = (state.draftItems || []).filter((i) => !drop.has(i.ref));
    setDirty(true); renderDecision();
    notify('ok', `${int(drop.size)} article(s) exclu(s) retiré(s) de la sélection : enregistrez la campagne.`);
  }
  else if (action === 'more') { state.catalog.limit += 150; renderProducts(); }
  else if (action === 'remove') {
    state.draftItems = (state.draftItems || []).filter((i) => i.ref !== el.dataset.ref);
    setDirty(true); renderDecision();
  }
  else if (action === 'apply-global') {
    const v = Number($('#globalRemise')?.value);
    if ($('#globalRemise')?.value === '' || !Number.isFinite(v) || v < 0 || v > 90) { notify('warn', 'Saisissez une remise globale entre 0 et 90 %.'); return; }
    // Avec une recherche active, seuls les produits affichés reçoivent la remise.
    // Les articles exclus (déstockage, démarque plus récente) ne reçoivent pas la remise globale.
    const blocked = new Set(decisionOverlapLines().filter((l) => l.ov.blocked).map((l) => l.item.ref));
    const shown = new Set(filterSortDecision(draftLines()).map((l) => l.item.ref));
    (state.draftItems || []).forEach((i) => { if (shown.has(i.ref) && !blocked.has(i.ref)) i.remisePct = Math.round(v); });
    if (blocked.size) notify('info', `${int(blocked.size)} article(s) exclu(s) n’ont pas reçu la remise globale.`);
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
  else if (action === 'labels-print') printLabels(el.dataset.format);
  else if (action === 'labels-reload') { state.labels.campaignId = ''; renderLabels(); }
  else if (action === 'apply-promos') applyPromotions();
  else if (action === 'validate-remises') validateRemises();
  else if (action === 'export-decision') exportDecision();
  else if (action === 'report-reload') loadReport(true);
  else if (action === 'report-export-xlsx') exportReportXlsx();
  else if (action === 'report-ed-open') {
    const found = R().custom.columns.find((c) => c.id === el.dataset.id);
    R().editor = found ? { ...newCustomDraft(), ...found } : newCustomDraft();
    R().chooser = true; renderReport();
    document.querySelector('[data-input="report-ed"][data-field="label"]')?.focus();
  }
  else if (action === 'report-ed-cancel') { R().editor = null; renderReport(); }
  else if (action === 'report-ed-save') saveEditor();
  else if (action === 'report-ed-delete') deleteCustomColumn(el.dataset.id);
  else if (action === 'report-ed-insert') {
    const ta = $('#reportEdFormula');
    if (!ta || !R().editor) return;
    const ins = `[${el.dataset.name}]`;
    const at = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, at);
    const pad = before && !/[\s(]$/.test(before) ? ' ' : '';
    ta.value = `${before}${pad}${ins} ${ta.value.slice(ta.selectionEnd ?? at)}`;
    R().editor.formula = ta.value;
    ta.focus(); ta.selectionStart = ta.selectionEnd = before.length + pad.length + ins.length + 1;
    $('#reportEdPreview').innerHTML = editorPreview(R().editor);
  }
  else if (action === 'report-chooser') { R().chooser = !R().chooser; renderReport(); }
  else if (action === 'report-cols-reset') setReportCols([]);
  else if (action === 'report-col-move') setReportCols(moveColumn(visibleColKeys(), el.dataset.key, Number(el.dataset.dir)));
  else if (action === 'report-col-remove') setReportCols(visibleColKeys().filter((k) => k !== el.dataset.key));
  else if (action === 'report-period-reset') { R().from = ''; R().to = ''; renderReport(); }
  else if (action === 'report-sort') {
    const r = R(); const key = el.dataset.key;
    const first = key === 'name' || colOf(key)?.type === 'text' ? 1 : -1;
    if (r.sortKey !== key) { r.sortKey = key; r.sortDir = first; }
    else if (r.sortDir === first) r.sortDir = -first;
    else r.sortKey = ''; // 3e clic : ordre de la campagne
    renderReport();
  }
  else if (action === 'export-catalog') exportCatalog();
  else if (action === 'reload-data') loadData();
  else if (action === 'reload-sage-promos') loadSagePromos();
  else if (action === 'reload-campaign' && state.pendingServerCopy) {
    replaceCampaign(state.pendingServerCopy); state.pendingServerCopy = null; resetDraft(); el.closest('.notice')?.remove(); render();
  }
  else if (action === 'outlook-sync') syncOutlook();
  else if (action === 'logout') logout();
  else if (action === 'sage-db-default') switchSageDb(state.sageDb?.defaultDatabase);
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
  const el = ev.target.closest('[data-input="report-ed"]');
  if (!el || !R().editor) return;
  R().editor[el.dataset.field] = el.value;
  if (el.dataset.field === 'formula') $('#reportEdPreview').innerHTML = editorPreview(R().editor);
});
// Saisie dans le tableau : Entrée = cellule du dessous (comme un tableur), Échap = annuler la frappe.
document.addEventListener('keydown', (ev) => {
  const el = ev.target.closest?.('[data-input="report-cell"]');
  if (!el) return;
  if (ev.key === 'Escape') { el.value = el.defaultValue; el.blur(); return; }
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  const cells = [...document.querySelectorAll(`[data-input="report-cell"][data-col="${CSS.escape(el.dataset.col)}"]`)];
  const next = cells[cells.indexOf(el) + (ev.shiftKey ? -1 : 1)];
  if (next) next.focus(); else el.blur();
});
let reportTimer = null;
document.addEventListener('input', (ev) => {
  const el = ev.target.closest('[data-input="report-q"]');
  if (!el) return;
  clearTimeout(reportTimer);
  reportTimer = setTimeout(() => {
    R().q = el.value; renderReport();
    const input = document.querySelector('[data-input="report-q"]');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }, 200);
});
let labelsTimer = null;
document.addEventListener('input', (ev) => {
  const el = ev.target.closest('[data-input="labels-q"]');
  if (!el) return;
  clearTimeout(labelsTimer);
  labelsTimer = setTimeout(() => {
    state.labels.q = el.value; renderLabels();
    const input = document.querySelector('[data-input="labels-q"]');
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
  if (ev.target.matches?.('[data-sage-db]')) { switchSageDb(ev.target.value); return; }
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
  if (kind === 'pick-sage-promo') { state.reportSage.selected = el.value; R().from = ''; R().to = ''; R().promo = ''; renderReport(); return; }
  if (kind === 'pick-campaign') { if (el.value) { R().from = ''; R().to = ''; R().promo = ''; selectCampaign(el.value); } return; }
  if (kind === 'report-from' || kind === 'report-to') {
    if (!el.value) return;
    R()[kind === 'report-from' ? 'from' : 'to'] = el.value;
    renderReport(); return;
  }
  if (kind === 'report-compare') { R().compare = el.value === 'n1' ? 'n1' : 'prev'; renderReport(); return; }
  if (kind === 'report-promo') { R().promo = el.value; renderReport(); return; }
  if (kind === 'report-cell') { saveReportCell(el); return; }
  if (kind === 'report-ed-kind' && R().editor) {
    const d = R().editor;
    d.kind = el.value;
    d.total = d.kind === 'formula' ? 'formula' : 'sum';
    if (d.kind === 'number' && d.format === 'money') d.format = 'int';
    renderReport(); return;
  }
  if (kind === 'report-ed-format' && R().editor) { R().editor.format = el.value; renderReport(); return; }
  if (kind === 'report-ed' && R().editor) { R().editor[el.dataset.field] = el.value; return; }
  if (kind === 'report-sold') { R().onlySold = el.checked; renderReport(); return; }
  if (kind === 'report-col') {
    const cols = el.checked ? [...visibleColKeys(), el.dataset.key] : visibleColKeys().filter((k) => k !== el.dataset.key);
    if (!cols.length) { notify('warn', 'Gardez au moins une colonne.'); el.checked = true; return; }
    setReportCols(cols); return;
  }
  if (kind === 'label-type') { labelSel(el.dataset.ref)[el.dataset.format] = el.checked; renderLabels(); return; }
  if (kind === 'label-type-all') {
    for (const r of shownLabels()) labelSel(r.ref)[el.dataset.format] = el.checked;
    renderLabels(); return;
  }
  if (kind === 'label-copies') {
    labelSel(el.dataset.ref).copies = Math.max(1, Math.min(999, Math.round(Number(el.value) || 1)));
    renderLabels();
    document.querySelector(`[data-input="label-copies"][data-ref="${CSS.escape(el.dataset.ref)}"]`)?.focus();
    return;
  }
  if (kind === 'labels-promo') { state.labels.onlyPromo = el.checked; renderLabels(); return; }
  if (kind === 'labels-photo') { state.labels.photo = !!el.checked; store.set(LABEL_PHOTO_KEY, el.checked ? '1' : '0'); return; }
  if (kind === 'labels-mode') { state.labels.mode = el.value === 'roll' ? 'roll' : 'sheet'; store.set(LABEL_MODE_KEY, state.labels.mode); renderLabels(); return; }
  if (kind === 'import-opt') { readImportForm(); renderImport(); return; }
  if (kind === 'cov-default' || kind === 'cov-cat') {
    const d = state.coverageDraft;
    if (!d) return;
    const v = Math.round(Number(el.value));
    const ok = Number.isFinite(v) && v >= 1 && v <= 36;
    if (kind === 'cov-default') { if (ok) d.defaultMonths = v; } else if (ok) d.byCategory[el.dataset.cat] = v; else delete d.byCategory[el.dataset.cat];
    renderAdmin(); return;
  }
  if (kind === 'catalog-family') { state.catalog.family = el.value; state.catalog.limit = 150; renderProducts(); }
  else if (kind === 'catalog-filter') { state.catalog.filter = el.value; state.catalog.level = 0; state.catalog.limit = 150; renderProducts(); }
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
