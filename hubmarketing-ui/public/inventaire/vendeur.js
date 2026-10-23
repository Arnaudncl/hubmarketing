// Page vendeurs (/inventaire), pensée pour le téléphone :
//  - Stock : recherche par référence, désignation ou code-barres (scan caméra ou douchette), stock par dépôt.
//  - Inventaire : comptage des demandes de la direction (ou comptage libre), puis envoi à la direction.
//    Aucune validation ici : seul le back office (/inventaire/direction) ajuste le stock Sage.
//  - Étiquettes : panier d'articles imprimé aux formats magasin (gondole 8 × 4 ou 7 × 20, planche ou rouleau).
import { createSalesTab } from './sales.js';
import { icon } from './vendor/icons.js';
import { animateView } from './reference-ui.js';
import {
  api, esc, fmtF, fmtQty, frDate, frDateTime, toast, beep, ensureSession, logout, modal, confirmBox, openScanner, printLabels, $,
} from './common.js';

const LABELS_KEY = 'inventaire:labels:v1';
const LABELS_OPT_KEY = 'inventaire:labels-opt:v1';
const MAX_LINES_SHOWN = 200;
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } };

const state = {
  me: null,
  tab: 'stock',
  stockDepot: 'ALL',
  stockFamily: 'ALL',
  search: { q: '', rows: [], loading: false, error: '' },
  list: { rows: [], loading: false, error: '' },
  current: null, // inventaire ouvert au comptage
  filter: 'todo',
  lineQuery: '',
  labels: load(LABELS_KEY, []),
  labelOpt: { formatId: 'gondole', mode: 'sheet', ...load(LABELS_OPT_KEY, {}) },
};
const view = $('#view');
let salesTab;
const scopeLabel = (inv) => {
  const t = state.me?.scopeTypes?.[inv.scope?.type] || '';
  const vals = (inv.scope?.labels?.length ? inv.scope.labels : inv.scope?.values || []).slice(0, 3).join(', ');
  const more = (inv.scope?.values?.length || 0) > 3 ? ` +${inv.scope.values.length - 3}` : '';
  return inv.scope?.type === 'free' ? t : `${t} · ${vals}${more}`;
};
const statusChip = (s, label) => {
  const tone = { open: 'blue', submitted: 'amber', validated: 'green', partial: 'amber', rejected: 'red', cancelled: '' }[s] ?? '';
  return `<span class="chip ${tone}">${esc(label || s)}</span>`;
};

// ── Navigation ───────────────────────────────────────────────────────────────
function setTab(tab) {
  if (state.me?.applications?.store === false && ['stock','vente','etiquettes'].includes(tab)) return;
  if (state.me?.applications?.inventory === false && tab === 'inventaires') return;
  state.tab = tab;
  document.querySelectorAll('.bottomnav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab === 'vente') salesTab?.open();
  else { salesTab?.close(); render(); }
  animateView(view);
  if (tab === 'inventaires' || tab === 'suivi') refreshList();
}
document.querySelector('.bottomnav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) { if (b.dataset.tab === 'inventaires' && state.tab === 'inventaires') state.current = null; setTab(b.dataset.tab); }
});
$('#btnLogout').addEventListener('click', logout);
$('#btnLabels').addEventListener('click', () => setTab('etiquettes'));
$('#btnInventory').addEventListener('click', () => setTab('inventaires'));
$('#btnSale').addEventListener('click', () => setTab('vente'));
$('#btnSeller').addEventListener('click', () => { setTab('vente'); view.querySelector('[data-sale-field="sellerCode"]')?.focus(); });

function render() {
  if (state.tab === 'stock') renderStock();
  else if (state.tab === 'vente') salesTab?.render();
  else if (state.tab === 'inventaires') (state.current ? renderCount() : renderInventories());
  else if (state.tab === 'etiquettes') renderLabels();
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
  const n = state.labels.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  $('#labelsBadge').hidden = !n;
  $('#labelsBadge').textContent = n > 99 ? '99+' : n;
}

// ── Stock ────────────────────────────────────────────────────────────────────
let searchTimer;
function renderStock() {
  view.innerHTML = '<section class="stack"><div class="row between"><h2 class="title">' + icon('boxes',20) + 'Stock magasin</h2><div class="row"><button class="btn soft sm" data-act="logout" aria-label="Se déconnecter" title="Se déconnecter">' + icon('log-in',14) + '</button><button class="btn soft sm" data-act="open-labels">' + icon('file-text',14) + 'Étiquettes</button></div></div>' +
    '<div class="row"><div class="search">' + icon('search',19) + '<input id="q" class="field" type="search" inputmode="search" enterkeyhint="search" placeholder="Réf, désignation, code barre…" value="' + esc(state.search.q) + '" autocomplete="off" aria-label="Rechercher un article"></div><button class="btn primary square" data-act="scan-stock" aria-label="Scanner un code-barres">' + icon('qr-code',24) + '</button></div>' +
    '<div id="stockFamilies" class="stock-filters"></div><div class="stock-tools"><label class="row" for="stockDepot">' + icon('warehouse',16) + '<span>Dépôt actif :</span><select id="stockDepot"><option value="ALL">Tous les dépôts</option>' +
    state.me.depots.map(d => '<option value="' + esc(d) + '"' + (state.stockDepot === d ? ' selected' : '') + '>' + esc(d) + '</option>').join('') + '</select></label><span id="product-count" style="white-space:nowrap">0 article</span></div><div id="results" class="stock-results"></div></section>';
  const input = $('#q');
  input.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(input.value), 300); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(input.value); } });
  renderResults();
  if (!state.search.q && !matchMedia('(pointer:coarse)').matches) input.focus();
}

async function runSearch(q) {
  state.search.q = q.trim();
  if (state.search.q.length < 2) { state.search.rows = []; renderResults(); return; }
  state.search.loading = true;
  renderResults();
  try {
    const { rows } = await api(`/articles?q=${encodeURIComponent(state.search.q)}`);
    state.search.rows = rows;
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
  const rows = s.rows.filter(a => state.stockFamily === 'ALL' || a.family === state.stockFamily);
  const count = $('#product-count'); if (count) count.textContent = rows.length + ' article(s)';
  if (!s.q) { box.innerHTML = '<div class="empty">' + icon('scan',32) + '<p style="margin-top:10px">Recherchez une référence, un nom ou scannez une étiquette House Store.</p></div>'; return; }
  if (!rows.length) { box.innerHTML = '<div class="empty">' + icon('boxes',32) + '<p style="margin-top:10px">Aucun article trouvé.</p></div>'; return; }
  box.innerHTML = rows.map(a => {
    const selectedDepot = state.stockDepot !== 'ALL' ? state.stockDepot : (state.me.depots.find(d => Number(a.stocks[d]) > 0) || state.me.depots[0]);
    return '<article class="item"><div class="row between" style="align-items:flex-start"><div class="grow"><div class="row wrap" style="gap:5px"><span class="tag">' + esc(a.ref) + '</span>' + (a.family ? '<span class="chip green">' + esc(a.family) + '</span>' : '') + '</div><h3>' + esc(a.name) + '</h3></div><div class="price">' + priceHtml(a) + '<span class="muted small" style="display:block;font-weight:400;font-size:10px">' + (a.priceIsTtc ? 'TTC' : 'HT') + '</span></div></div>' +
      '<div class="stocks">' + Object.entries(a.stocks).map(([depot,qty]) => '<div><span>' + esc(depot) + '</span><b class="' + (qty > 0 ? '' : 'zero') + '">' + fmtQty(qty) + '</b></div>').join('') + '</div><div class="stock-actions">' +
      '<select id="sale-depot-' + esc(a.ref) + '" aria-label="Dépôt pour ' + esc(a.ref) + '">' + state.me.depots.map(d => '<option value="' + esc(d) + '"' + (d === selectedDepot ? ' selected' : '') + '>' + esc(d) + ' (' + fmtQty(a.stocks[d]) + ')</option>').join('') + '</select>' +
      (state.me.permissions.includes('sales.create') ? '<button class="btn primary sm" data-act="add-sale" data-ref="' + esc(a.ref) + '">' + icon('shopping-bag',15) + 'Ajouter</button>' : '') +
      '<button class="btn soft sm" data-act="add-label" data-ref="' + esc(a.ref) + '" aria-label="Créer une étiquette">' + icon('file-text',15) + '</button></div></article>';
  }).join('');
}

// ── Inventaires à compter ────────────────────────────────────────────────────
async function refreshList() {
  if (state.me?.applications?.inventory === false) return;
  state.list.loading = true;
  try {
    const { rows } = await api('/');
    state.list.rows = rows;
    state.list.error = '';
  } catch (e) { state.list.error = e.message; }
  state.list.loading = false;
  if ((state.tab === 'inventaires' && !state.current) || state.tab === 'suivi') render();
  else updateBadges();
}
function inventoryCard(inv) {
  const pct = inv.lines ? Math.round((inv.counted / inv.lines) * 100) : 0;
  const late = inv.dueDate && inv.status === 'open' && inv.dueDate < new Date().toISOString().slice(0, 10);
  return `<article class="item${inv.recount ? ' recount' : ''}">
    <div class="row between"><span class="tag">${esc(inv.number)}</span>${statusChip(inv.status, inv.statusLabel)}</div>
    <h3>${esc(inv.depot)} · ${esc(scopeLabel(inv))}</h3>
    ${inv.note ? `<p class="small" style="margin:6px 0 0;white-space:pre-line">${esc(inv.note)}</p>` : ''}
    <p class="muted small" style="margin:6px 0">Demandé par ${esc(inv.createdBy)} le ${frDate(inv.createdAt)}${inv.dueDate ? ` · <b style="color:${late ? 'var(--red)' : 'inherit'}">pour le ${frDate(inv.dueDate)}</b>` : ''}${inv.recount ? ` · <b>${inv.recount} à recompter</b>` : ''}</p>
    <div class="row"><div class="progress grow"><span style="width:${pct}%"></span></div><span class="small mono">${inv.counted}/${inv.lines}</span></div>
    ${inv.status === 'open' && state.me.permissions.includes('inventory.count') ? `<button class="btn primary block" style="margin-top:10px" data-act="open-inv" data-id="${esc(inv.id)}"><i class="fa-solid fa-clipboard-list"></i> ${inv.counted ? 'Reprendre le comptage' : 'Commencer le comptage'}</button>` : ''}
  </article>`;
}
function renderInventories() {
  const open = state.list.rows.filter((r) => r.status === 'open');
  view.innerHTML = `<div class="stack">
    <div class="row between"><h2 class="title"><i class="fa-solid fa-clipboard-check" style="color:var(--amber)"></i> Inventaires</h2>
      <button class="btn soft sm" data-act="free"><i class="fa-solid fa-plus"></i> Comptage libre</button></div>
    <div class="card warn small"><i class="fa-solid fa-shield-halved"></i> Vos comptages sont envoyés à la direction, qui contrôle les écarts avant toute modification du stock Sage.</div>
    ${state.list.error ? `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(state.list.error)}</div>` : ''}
    ${!state.list.error && !open.length ? `<div class="empty"><i class="fa-regular fa-circle-check"></i>${state.list.loading ? 'Chargement…' : 'Aucun inventaire demandé pour le moment.'}</div>` : ''}
    <div>${open.map((inv) => inventoryCard(inv)).join('')}</div>
  </div>`;
}
async function openInventory(id) {
  try {
    state.current = await api(`/${id}`);
    state.filter = state.current.lines.some((l) => l.counted === null) ? 'todo' : 'all';
    state.lineQuery = '';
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

// ── Écran de comptage ────────────────────────────────────────────────────────
function renderCount() {
  const inv = state.current;
  view.innerHTML = `<div class="stack">
    <div class="row"><button class="btn soft sm" data-act="back"><i class="fa-solid fa-arrow-left"></i> Inventaires</button><span class="grow"></span>${statusChip(inv.status, inv.statusLabel)}</div>
    <div class="card dark">
      <div class="row between"><span class="mono small" style="color:#94a3b8">${esc(inv.number)}</span><span class="small" style="color:#94a3b8">${esc(inv.depot)}</span></div>
      <div style="font-weight:700;margin-top:2px">${esc(scopeLabel(inv))}</div>
      ${inv.note ? `<div class="small" style="color:#cbd5e1;margin-top:4px;white-space:pre-line">${esc(inv.note)}</div>` : ''}
      <div class="row" style="margin-top:10px"><div class="progress grow" style="background:#334155"><span id="prog" style="width:0"></span></div><span class="small mono" id="progTxt"></span></div>
      ${inv.blind ? '<div class="small" style="color:#94a3b8;margin-top:6px"><i class="fa-solid fa-eye-slash"></i> Comptage à l’aveugle : comptez ce que vous voyez, sans regarder le stock.</div>' : ''}
    </div>
    ${inv.status === 'open' ? `<div class="row">
      <div class="search"><i class="fa-solid fa-barcode"></i><input id="scan" class="field" placeholder="Scanner ou saisir une réf. puis Entrée" autocomplete="off" autocapitalize="characters" enterkeyhint="done" aria-label="Scanner ou saisir une référence"></div>
      <button class="btn amber square" data-act="scan-count" aria-label="Scanner avec la caméra"><i class="fa-solid fa-camera"></i></button>
    </div>` : '<div class="card warn small">Inventaire envoyé : il n’est plus modifiable.</div>'}
    <div class="row wrap between">
      <div class="seg" role="group" aria-label="Filtre">
        ${[['todo', 'À compter'], ['done', 'Comptés'], ['all', 'Tous']].map(([k, l]) => `<button data-act="filter" data-f="${k}" class="${state.filter === k ? 'on' : ''}">${l}</button>`).join('')}
      </div>
      <input id="lineQ" class="field" style="max-width:150px;padding:8px 10px" placeholder="Filtrer…" value="${esc(state.lineQuery)}" aria-label="Filtrer les lignes">
    </div>
    <div id="lines"></div>
    ${inv.status === 'open' ? `<div class="card dark row between">
      <div class="small" style="color:#94a3b8">Articles comptés<br><b class="mono" style="color:#fff;font-size:16px" id="sumTxt"></b></div>
      <button class="btn amber" data-act="submit"><i class="fa-solid fa-paper-plane"></i> Envoyer à la direction</button>
    </div>` : ''}
  </div>`;
  const scan = $('#scan');
  if (scan) {
    scan.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const code = scan.value.trim();
      scan.value = '';
      if (code) countCode(code, { delta: 1 });
    });
    if (!matchMedia('(pointer:coarse)').matches) scan.focus();
  }
  $('#lineQ').addEventListener('input', (e) => { state.lineQuery = e.target.value; renderLines(); });
  renderLines();
}
function renderLines() {
  const inv = state.current;
  const box = $('#lines');
  if (!box || !inv) return;
  const q = state.lineQuery.trim().toUpperCase();
  const counted = inv.lines.filter((l) => l.counted !== null).length;
  const pct = inv.lines.length ? Math.round((counted / inv.lines.length) * 100) : 0;
  $('#prog').style.width = `${pct}%`;
  $('#progTxt').textContent = `${counted}/${inv.lines.length}`;
  if ($('#sumTxt')) $('#sumTxt').textContent = `${counted} / ${inv.lines.length}`;
  let lines = inv.lines.filter((l) => (state.filter === 'todo' ? l.counted === null : state.filter === 'done' ? l.counted !== null : true));
  if (q) lines = lines.filter((l) => `${l.ref} ${l.name} ${l.barcode} ${l.family}`.toUpperCase().includes(q));
  // Recomptages demandés par la direction en premier.
  lines.sort((a, b) => Number(b.recount) - Number(a.recount));
  if (!lines.length) {
    const msg = state.filter === 'todo' && !q && inv.lines.length ? 'Tout est compté. Vérifiez puis envoyez à la direction.'
      : !inv.lines.length ? 'Scannez le premier article du rayon.' : 'Aucune ligne.';
    box.innerHTML = `<div class="empty"><i class="fa-regular fa-circle-check"></i>${msg}</div>`;
    return;
  }
  const editable = inv.status === 'open';
  box.innerHTML = lines.slice(0, MAX_LINES_SHOWN).map((l) => `
    <article class="item${l.counted !== null ? ' done' : ''}${l.recount ? ' recount' : ''}" data-ref="${esc(l.ref)}">
      <div class="row between" style="align-items:flex-start">
        <div class="grow">
          <div class="row wrap"><span class="tag">${esc(l.ref)}</span>${l.recount ? '<span class="chip amber">À recompter</span>' : ''}${l.extra ? '<span class="chip blue">Ajouté</span>' : ''}</div>
          <h3>${esc(l.name)}</h3>
          <div class="muted small">${esc(l.family || '')}${l.countedBy ? ` · ${esc(l.countedBy)}` : ''}</div>
        </div>
        ${l.theoAtCount !== undefined && l.theoAtCount !== null ? `<div class="small muted" style="text-align:right">Stock Sage<br><b class="mono" style="color:var(--ink)">${fmtQty(l.theoAtCount)}</b></div>` : ''}
      </div>
      <div class="row between" style="margin-top:10px">
        ${editable && (l.extra || inv.scope.type === 'free') ? `<button class="btn soft sm" data-act="remove" data-ref="${esc(l.ref)}" aria-label="Retirer ${esc(l.ref)}"><i class="fa-solid fa-trash"></i></button>` : '<span></span>'}
        <div class="qty">
          <button data-act="minus" data-ref="${esc(l.ref)}" ${editable ? '' : 'disabled'} aria-label="Moins un">−</button>
          <input type="number" inputmode="numeric" min="0" step="1" value="${l.counted ?? ''}" placeholder="—" data-act="set" data-ref="${esc(l.ref)}" ${editable ? '' : 'disabled'} aria-label="Quantité comptée pour ${esc(l.ref)}">
          <button data-act="plus" data-ref="${esc(l.ref)}" ${editable ? '' : 'disabled'} aria-label="Plus un">+</button>
        </div>
      </div>
    </article>`).join('') + (lines.length > MAX_LINES_SHOWN ? `<p class="muted small" style="text-align:center">${lines.length - MAX_LINES_SHOWN} autres lignes : filtrez ou scannez.</p>` : '');
}
async function countCode(code, change) {
  const inv = state.current;
  if (!inv || inv.status !== 'open') return;
  try {
    const out = await api(`/${inv.id}/count`, { method: 'POST', body: { code, ...change } });
    const idx = inv.lines.findIndex((l) => l.ref === out.line.ref);
    if (idx >= 0) inv.lines[idx] = out.line;
    else inv.lines.push(out.line);
    beep(true);
    if (change.delta > 0 && state.filter === 'todo') {
      // Le scan affiche la ligne comptée même si le filtre « À compter » la masquerait.
      state.filter = 'all';
      document.querySelectorAll('[data-act="filter"]').forEach((b) => b.classList.toggle('on', b.dataset.f === state.filter));
    }
    renderLines();
    const el = document.querySelector(`#lines [data-ref="${CSS.escape(out.line.ref)}"]`);
    if (el) { el.classList.add('flash'); if (change.delta > 0) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    if (change.delta > 0) toast(`${out.line.ref} · ${fmtQty(out.line.counted)} compté(s)`);
  } catch (e) {
    beep(false);
    toast(e.message, 'err');
    renderLines();
  }
}
async function submitInventory() {
  const inv = state.current;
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
    toast('Inventaire envoyé à la direction.');
    state.current = null;
    setTab('suivi');
  } catch (e) { toast(e.message, 'err'); }
}

// ── Étiquettes ───────────────────────────────────────────────────────────────
function saveLabels() { save(LABELS_KEY, state.labels); updateBadges(); }
async function addLabel(ref) {
  const existing = state.labels.find((l) => l.ref === ref);
  if (existing) { existing.qty = (Number(existing.qty) || 0) + 1; saveLabels(); toast(`${ref} : ${existing.qty} étiquette(s)`); return; }
  let a = state.search.rows.find((r) => r.ref === ref);
  if (!a) {
    try { a = (await api(`/articles?q=${encodeURIComponent(ref)}`)).rows.find((r) => r.ref === ref); } catch (e) { toast(e.message, 'err'); return; }
  }
  if (!a) { toast(`${ref} introuvable.`, 'err'); return; }
  state.labels.push({ ref: a.ref, name: a.name, family: a.family, priceTtc: a.priceTtc, remisePct: a.remisePct, discountedTtc: a.discountedTtc, qty: 1 });
  saveLabels();
  toast(`${ref} ajouté aux étiquettes`);
}
function renderLabels() {
  const o = state.labelOpt;
  const total = state.labels.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  view.innerHTML = `<div class="stack">
    <h2 class="title"><i class="fa-solid fa-tags"></i> Étiquettes</h2>
    <div class="row">
      <div class="search"><i class="fa-solid fa-magnifying-glass"></i><input id="lq" class="field" placeholder="Ajouter : réf. ou code-barres puis Entrée" autocomplete="off" aria-label="Ajouter un article"></div>
      <button class="btn primary square" data-act="scan-label" aria-label="Scanner"><i class="fa-solid fa-barcode"></i></button>
    </div>
    <div class="card">
      <label class="lbl">Format</label>
      <div class="seg" role="group" aria-label="Format">${[['gondole', 'Gondole 8 × 4'], ['big', 'Affiche 7 × 20']].map(([k, l]) => `<button data-act="lfmt" data-v="${k}" class="${o.formatId === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <label class="lbl" style="margin-top:12px">Impression</label>
      <div class="seg" role="group" aria-label="Mode d'impression">${[['sheet', 'Planche A4'], ['roll', 'Imprimante étiquettes']].map(([k, l]) => `<button data-act="lmode" data-v="${k}" class="${o.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <p class="muted small" style="margin:10px 0 0">Prix TTC Sage ; promotion Sage en cours appliquée automatiquement.</p>
    </div>
    ${state.labels.length ? state.labels.map((l, i) => `
      <article class="item">
        <div class="row between" style="align-items:flex-start">
          <div class="grow"><span class="tag">${esc(l.ref)}</span><h3>${esc(l.name)}</h3></div>
          <div class="price">${priceHtml(l)}</div>
        </div>
        <div class="row between" style="margin-top:10px">
          <button class="btn soft sm" data-act="ldel" data-i="${i}" aria-label="Retirer"><i class="fa-solid fa-trash"></i></button>
          <div class="qty"><button data-act="lminus" data-i="${i}" aria-label="Moins">−</button><input type="number" min="0" inputmode="numeric" value="${l.qty}" data-act="lqty" data-i="${i}" aria-label="Nombre d'étiquettes"><button data-act="lplus" data-i="${i}" aria-label="Plus">+</button></div>
        </div>
      </article>`).join('') : '<div class="empty"><i class="fa-solid fa-tag"></i>Ajoutez des articles depuis Stock ou en scannant ici.</div>'}
    ${state.labels.length ? `<div class="card dark row between">
      <button class="btn soft sm" data-act="lclear"><i class="fa-solid fa-trash"></i> Vider</button>
      <button class="btn primary" data-act="print"><i class="fa-solid fa-print"></i> Imprimer ${total} étiquette(s)</button>
    </div>` : ''}
  </div>`;
  $('#lq').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const code = e.target.value.trim().toUpperCase();
    e.target.value = '';
    if (code) addLabelFromCode(code);
  });
}
async function addLabelFromCode(code) {
  try {
    const { rows } = await api(`/articles?q=${encodeURIComponent(code)}`);
    const a = rows.find((r) => r.ref === code || r.barcode === code) || (rows.length === 1 ? rows[0] : null);
    if (!a) { beep(false); toast(rows.length ? `${rows.length} articles correspondent : précisez la référence.` : `${code} introuvable.`, 'err'); return; }
    state.search.rows = [a, ...state.search.rows.filter((r) => r.ref !== a.ref)];
    beep(true);
    await addLabel(a.ref);
    if (state.tab === 'etiquettes') renderLabels();
  } catch (e) { toast(e.message, 'err'); }
}

// ── Suivi ────────────────────────────────────────────────────────────────────
function renderHistory() {
  const rows = state.list.rows;
  view.innerHTML = '<section class="stack"><h2 class="title">' + icon('file-check-2',20) + 'Suivi Docs</h2>' +
    (salesTab ? '<h3 class="lbl">Devis et bons de commande</h3><div id="saleHistory" class="stack"><p class="muted small">Chargement…</p></div>' : '') +
    (state.me?.applications?.inventory === false ? '' : '<h3 class="lbl">Inventaires</h3>' + (rows.length ? rows.map(inv => '<div>' + inventoryCard(inv) + (inv.submittedAt ? '<p class="muted small" style="margin:4px 4px 0">Envoyé par ' + esc(inv.submittedBy) + ' le ' + frDateTime(inv.submittedAt) + (inv.validatedAt ? ' · validé par ' + esc(inv.validatedBy) + ' le ' + frDateTime(inv.validatedAt) : '') + '</p>' : '') + '</div>').join('')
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
  else if (act === 'add-sale') { const a = state.search.rows.find(x => x.ref === ref); if (a && salesTab) { salesTab.addFromStock(a, document.getElementById('sale-depot-' + ref)?.value); toast('Article ajouté au panier de vente.'); } }
  else if (act === 'logout') logout();
  else if (act === 'open-labels') setTab('etiquettes');
  else if (act === 'stock-family') { state.stockFamily = b.dataset.v; renderResults(); }
  else if (act === 'sale-open') salesTab?.openDocument(b.dataset.id).then(() => setTab('vente')).catch(e => toast(e.message, 'err'));
  else if (act === 'add-label') addLabel(ref);
  else if (act === 'open-inv') openInventory(b.dataset.id);
  else if (act === 'free') startFree();
  else if (act === 'back') { state.current = null; render(); refreshList(); }
  else if (act === 'scan-count') openScanner({ title: 'Comptage', continuous: true, onCode: (code) => countCode(code, { delta: 1 }) });
  else if (act === 'filter') { state.filter = b.dataset.f; document.querySelectorAll('[data-act="filter"]').forEach((x) => x.classList.toggle('on', x === b)); renderLines(); }
  else if (act === 'plus') countCode(ref, { delta: 1 });
  else if (act === 'minus') {
    const line = state.current.lines.find((l) => l.ref === ref);
    if (line && line.counted > 0) countCode(ref, { delta: -1 });
    else if (line && line.counted === null) countCode(ref, { set: 0 }); // « − » sur une ligne vide = article absent du rayon
  } else if (act === 'remove') {
    api(`/${state.current.id}/lines/${encodeURIComponent(ref)}`, { method: 'DELETE' })
      .then(() => { state.current.lines = state.current.lines.filter((l) => l.ref !== ref); renderLines(); })
      .catch((err) => toast(err.message, 'err'));
  } else if (act === 'submit') submitInventory();
  else if (act === 'scan-label') openScanner({ title: 'Étiquettes', continuous: true, onCode: (code) => addLabelFromCode(code.toUpperCase()) });
  else if (act === 'lfmt') { state.labelOpt.formatId = b.dataset.v; save(LABELS_OPT_KEY, state.labelOpt); renderLabels(); }
  else if (act === 'lmode') { state.labelOpt.mode = b.dataset.v; save(LABELS_OPT_KEY, state.labelOpt); renderLabels(); }
  else if (act === 'lplus' || act === 'lminus') { const l = state.labels[i]; l.qty = Math.max(0, (Number(l.qty) || 0) + (act === 'lplus' ? 1 : -1)); saveLabels(); renderLabels(); }
  else if (act === 'ldel') { state.labels.splice(i, 1); saveLabels(); renderLabels(); }
  else if (act === 'lclear') { state.labels = []; saveLabels(); renderLabels(); }
  else if (act === 'print') printLabels({ rows: state.labels, formatId: state.labelOpt.formatId, mode: state.labelOpt.mode });
});
view.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'stockDepot') { state.stockDepot = t.value; renderResults(); }
  else if (t.dataset.act === 'set') {
    const v = t.value.trim();
    if (v === '') return;
    countCode(t.dataset.ref, { set: Number(v) });
  } else if (t.dataset.act === 'lqty') {
    state.labels[Number(t.dataset.i)].qty = Math.max(0, Math.round(Number(t.value) || 0));
    saveLabels();
    renderLabels();
  }
});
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
    state.me = await ensureSession({ title: 'Magasin', subtitle: 'Connectez-vous avec votre compte House Insight pour le stock, les ventes et les inventaires.' });
  } catch (e) {
    view.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(e.message)}</div>`;
    return;
  }
  const hasStore = state.me.applications?.store !== false;
  const hasInventory = state.me.applications?.inventory !== false;
  document.querySelector('[data-tab="stock"]').hidden = !hasStore;
  document.querySelector('[data-tab="inventaires"]').hidden = !hasInventory;
  $('#btnInventory').hidden = !hasInventory;
  if (hasStore && state.me.permissions.includes('sales.create')) {
    salesTab = createSalesTab({ view, me: state.me });
    $('#navSale').hidden = false;
    $('#btnSale').hidden = false;
    $('#btnSeller').hidden = false;
  }
  $('#who').textContent = `${state.me.displayName || state.me.username} · ${state.me.roleLabel || ''}`;
  $('#navDirection').hidden = !hasInventory || !state.me.permissions.some(p => ['inventory.request','inventory.validate','admin'].includes(p));
  const requested = new URLSearchParams(location.search).get('tab');
  if (!hasStore || (requested === 'inventaires' && hasInventory)) state.tab = 'inventaires';
  setTab(state.tab);
  refreshList();
  setInterval(() => { if (!document.hidden && !state.current) refreshList(); }, 60000);
})();
