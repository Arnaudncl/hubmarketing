import { DOC_TYPES, MODES, PNF_OPTIONS, STATUS, addPayment, docType, orderBalance, orderDeposit, buildSagePayload, cartTotals, createMockSage, createSale, createSyncEngine, fmtF, installmentSchedule, lineTotal, localDate, newRequestId, paymentLabel, paymentState, scheduleDatesError } from './core.js';
import { createStore } from './db.js';
import { ARTICLES as DEMO_ARTICLES, CLIENTS as DEMO_CLIENTS, DEPOT as DEMO_DEPOT, SELLERS as DEMO_SELLERS } from './catalogue.js';
import { liveSage, login, readBootstrap, readSession, readStatus, searchClients } from './live.js';

// Référentiel courant : fictif en démo, copie locale de Sage en caisse réelle.
let ARTICLES = DEMO_ARTICLES;
let CLIENTS = DEMO_CLIENTS;
let SELLERS = DEMO_SELLERS;
let DEPOT = DEMO_DEPOT;
let FAMILIES = ['Tout', ...new Set(DEMO_ARTICLES.map((a) => a.family))];
let catalogAt = '';
let memoryPrefix = 'encaissement:demo:';
const MAX_SHOWN = 60;

const ICONS = {
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.6 12.4a2 2 0 0 0 2 1.6h8.2a2 2 0 0 0 2-1.5L21.5 8H6"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  wifi: '<path d="M2 8.8a15 15 0 0 1 20 0"/><path d="M5 12.9a10 10 0 0 1 14 0"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="M12 20h.01"/>',
  wifiOff: '<path d="m2 2 20 20"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="M5 12.9a10 10 0 0 1 4.2-2.6"/><path d="M19 12.9a10 10 0 0 0-3-2"/><path d="M2 8.8a15 15 0 0 1 4.2-2.7"/><path d="M22 8.8A15 15 0 0 0 10.7 5"/><path d="M12 20h.01"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="m19 6-1 14a2 2 0 0 1-2 1H8a2 2 0 0 1-2-1L5 6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4M12 17h.01"/>',
  printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/>',
  especes: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  carte: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  cheque: '<path d="M3 7h18v10H3z"/><path d="M7 12h6M7 15h3"/>',
  virement: '<path d="M4 8h14l-4-4"/><path d="M20 16H6l4 4"/>',
};
const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (selector, root = document) => root.querySelector(selector);

const memory = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(memoryPrefix + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(memoryPrefix + key, JSON.stringify(value)); } catch { toast('Le navigateur ne peut pas conserver le panier.', 'err'); } },
};

// Caisse réelle : le vendeur Sage est choisi, jamais supposé (repris ensuite d'une vente à l'autre).
const emptyCart = () => ({ type: 'FA', lines: [], clientCode: CLIENTS[0]?.code ?? '', sellerCode: memory.get('seller', state?.live ? '' : SELLERS[0]) });
var state = {
  live: null, connectorOk: true, authNeeded: false, blockedReason: '', clientResults: [],
  tab: 'caisse', query: '', family: 'Tout', sales: [], cartOpen: false, syncing: null,
  cart: memory.get('cart', null) || emptyCart(),
  simulatedOffline: memory.get('simOffline', false),
  browserOnline: navigator.onLine,
  scenario: memory.get('scenario', 'normal'),
  pay: null, offlineReady: false,
};
const view = $('#view');
let store; let engine; let activeTicket = null;

// Démo : réseau réel du navigateur + interrupteur. En version réelle, ajouter un test du connecteur (/sales/status),
// car navigator.onLine reste vrai quand seul le serveur Sage ou le Wi-Fi du magasin est coupé.
// Caisse réelle : le connecteur est testé régulièrement (voir probe), car navigator.onLine ne suffit pas.
const isOnline = () => state.browserOnline && (state.live ? state.connectorOk && !state.authNeeded : !state.simulatedOffline);

function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'err' ? 5000 : 2600);
}

const saveCart = () => memory.set('cart', state.cart);
const totals = () => cartTotals(state.cart.lines);
const itemCount = () => state.cart.lines.reduce((sum, line) => sum + line.quantity, 0);
// Seules les factures sortent du stock local : un devis ou une commande ne le diminue pas.
// En caisse réelle, ne déduire que ce que la dernière copie du stock Sage ne contient pas encore.
const notYetInCatalog = (s) => !state.live || s.status !== 'sent' || !s.syncedAt || s.syncedAt > catalogAt;
const soldQuantity = (ref) => state.sales.filter((s) => docType(s) === 'FA' && notYetInCatalog(s)).reduce((sum, sale) => sum + sale.lines.filter((l) => l.articleRef === ref).reduce((n, l) => n + l.quantity, 0), 0);
const localStock = (article) => article.stock - soldQuantity(article.ref);
const unsynced = () => state.sales.filter((s) => s.status !== 'sent');
const sameDay = (iso, date = new Date()) => new Date(iso).toDateString() === date.toDateString();
const time = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dateTime = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
const stamp = (date = new Date()) => `${String(date.getFullYear()).slice(2)}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;

async function reload() { state.sales = await store.listSales(); }

function renderChrome() {
  const online = isOnline();
  $('#netDot').classList.toggle('off', !online);
  $('#netLabel').textContent = !state.browserOnline ? 'Réseau de l’appareil coupé'
    : state.live ? (state.authNeeded ? 'Session expirée' : online ? `En ligne · ${state.live.displayName}` : 'Sage indisponible')
    : online ? 'En ligne' : 'Hors ligne (simulé)';
  const modeStrip = $('#modeStrip');
  if (state.live) modeStrip.innerHTML = `<b>${state.live.database === 'HOUSE' ? 'CAISSE' : 'TEST'}</b> Base Sage ${esc(state.live.database)} · dépôt ${esc(DEPOT)} · ${ARTICLES.length} articles${catalogAt ? ` · catalogue du ${esc(dateTime(catalogAt))}` : ''}`;
  const toggle = $('#netToggle');
  toggle.hidden = !!state.live;
  toggle.classList.toggle('off', state.simulatedOffline);
  toggle.innerHTML = state.simulatedOffline ? `${icon('wifi')}Rétablir le réseau` : `${icon('wifiOff')}Couper le réseau`;
  toggle.setAttribute('aria-pressed', String(state.simulatedOffline));

  const waiting = state.sales.filter((s) => ['pending', 'sending'].includes(s.status)).length;
  const toCheck = state.sales.filter((s) => s.status === 'uncertain').length;
  const refused = state.sales.filter((s) => s.status === 'failed').length;
  const strip = $('#stateStrip');
  let tone = ''; let text;
  if (state.syncing) { tone = 'syncing'; text = `${icon('refresh')}Envoi vers Sage : ${state.syncing.done + 1} sur ${state.syncing.total}…`; }
  else if (state.authNeeded) { tone = 'offline'; text = `${icon('alert')}Session expirée : l’encaissement continue, reconnectez-vous pour envoyer à Sage. <button type="button" class="btn sm" id="relogin">Se reconnecter</button>`; }
  else if (!online) { tone = 'offline'; text = `${icon('wifiOff')}Hors ligne : l’encaissement continue. ${waiting + toCheck} document(s) enregistré(s) sur ce poste, envoi au retour du réseau.`; }
  else if (refused) {
    const stock = state.sales.filter((s) => s.status === 'failed' && s.refusal === 'stock').length;
    tone = 'problem';
    text = `${icon('alert')}${refused} document(s) refusé(s) par Sage à traiter${stock ? `, dont ${stock} pour stock à corriger` : ''}. L’encaissement continue.`;
  }
  else if (toCheck) { tone = 'offline'; text = `${icon('alert')}${toCheck} envoi(s) à vérifier : la réponse de Sage n’est pas arrivée.`; }
  else if (waiting) { tone = 'syncing'; text = `${icon('clock')}${waiting} document(s) en attente d’envoi.`; }
  else text = `${icon('check')}Tous les documents sont dans Sage.`;
  strip.className = 'state-strip ' + tone;
  strip.innerHTML = text;

  const badge = $('#syncBadge');
  const count = unsynced().length;
  badge.hidden = !count;
  badge.textContent = count > 99 ? '99+' : String(count);
  document.querySelectorAll('.bottomnav [data-tab]').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === state.tab);
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

// ── Caisse ──────────────────────────────────────────────────────────────────
// Code scanné → équivalents GS1 : un carton porte souvent un GTIN-14 (indicateur + EAN-13 avec une
// autre clé) ou un code préfixé de 0, alors que Sage ne connaît que l'EAN-13 / UPC-A de l'article.
// Même logique que server/modules/barcode.js.
function gs1CheckDigit(body) {
  let sum = 0;
  for (let i = body.length - 1, w = 3; i >= 0; i -= 1, w = w === 3 ? 1 : 3) sum += Number(body[i]) * w;
  return String((10 - (sum % 10)) % 10);
}
function barcodeCandidates(raw) {
  const code = String(raw || '').trim();
  if (!code) return [];
  const out = [code];
  if (/^\d{14}$/.test(code)) {
    out.push(code.slice(1, 13) + gs1CheckDigit(code.slice(1, 13)));
    if (code[0] === '0') out.push(code.slice(1));
    if (code.startsWith('00')) out.push(code.slice(2));
  } else if (/^0\d{12}$/.test(code)) out.push(code.slice(1));
  else if (/^\d{12}$/.test(code)) out.push(`0${code}`);
  return out;
}
const barcodeMatches = (barcode, q) => !!barcode && barcodeCandidates(q).includes(String(barcode).trim().toLowerCase());

function matchingArticles() {
  const q = state.query.trim().toLowerCase();
  return ARTICLES.filter((a) => (state.family === 'Tout' || a.family === state.family)
    && (!q || a.name.toLowerCase().includes(q) || a.ref.toLowerCase().includes(q) || barcodeMatches(a.barcode, q)));
}

function renderCatalogue() {
  const grid = $('#articleGrid');
  if (!grid) return;
  const rows = matchingArticles();
  grid.innerHTML = rows.length ? rows.slice(0, MAX_SHOWN).map((a) => {
    const stock = localStock(a);
    return `<button type="button" class="article" data-act="add" data-ref="${esc(a.ref)}"><span class="ref">${esc(a.ref)}</span><span class="name">${esc(a.name)}</span><span class="price amount">${fmtF(a.unitTtc)}</span><span class="stock${stock <= 2 ? ' low' : ''}">Stock local : ${stock}</span></button>`;
  }).join('') + (rows.length > MAX_SHOWN ? `<div class="grid-more">${MAX_SHOWN} articles affichés sur ${rows.length} : précisez la recherche.</div>` : '') : '<div class="empty" style="grid-column:1/-1">Aucun article trouvé.</div>';
  $('#familyBar').innerHTML = FAMILIES.map((f) => `<button type="button" data-act="family" data-family="${esc(f)}" class="${f === state.family ? 'on' : ''}" aria-pressed="${f === state.family}">${esc(f)}</button>`).join('');
}

function renderCart() {
  const cart = $('#cart');
  if (!cart) return;
  const t = totals();
  cart.classList.toggle('open', state.cartOpen);
  const lines = state.cart.lines.map((l, i) => `<div class="cart-line stack" style="gap:8px">
      <div class="row between" style="align-items:flex-start"><h3>${esc(l.name)}</h3><button type="button" class="icon-btn" data-act="remove" data-i="${i}" aria-label="Retirer ${esc(l.name)}">${icon('trash')}</button></div>
      <div class="row between wrap"><div class="qty"><button type="button" data-act="minus" data-i="${i}" aria-label="Diminuer la quantité">−</button><input type="number" min="1" max="9999" step="1" inputmode="numeric" value="${l.quantity}" data-field="quantity" data-i="${i}" aria-label="Quantité"><button type="button" data-act="plus" data-i="${i}" aria-label="Augmenter la quantité">+</button></div>
      <label class="discount">Remise %<input type="number" min="0" max="100" step="any" inputmode="decimal" value="${l.discountPercent ?? ''}" data-field="discountPercent" data-i="${i}" aria-label="Remise de cet article"></label>
      <strong class="amount">${fmtF(lineTotal(l))}</strong></div></div>`).join('');
  const type = state.cart.type || 'FA';
  cart.innerHTML = `<div class="card stack">
    <div class="row between"><h2 style="font-size:16px">Panier</h2><div class="row">${state.cart.lines.length ? `<button type="button" class="btn danger sm" data-act="clear">${icon('trash')}Vider</button>` : ''}<button type="button" class="icon-btn cart-close" data-act="close-cart" aria-label="Fermer le panier">${icon('x')}</button></div></div>
    <div class="doc-types" role="group" aria-label="Type de document">${Object.entries(DOC_TYPES).map(([key, d]) => `<button type="button" data-act="doc-type" data-type="${key}" class="${key === type ? 'on' : ''}" aria-pressed="${key === type}">${esc(d.label)}</button>`).join('')}</div>
    <div class="row wrap" style="align-items:flex-start">
      <label style="flex:1 1 150px"><span class="lbl">Client</span><select class="field" data-field="clientCode">${CLIENTS.map((c) => `<option value="${esc(c.code)}"${c.code === state.cart.clientCode ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label style="flex:1 1 150px"><span class="lbl">Vendeur</span><select class="field" data-field="sellerCode">${state.live ? `<option value=""${state.cart.sellerCode ? '' : ' selected'}>Choisir</option>` : ''}${SELLERS.map((s) => `<option${s === state.cart.sellerCode ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
    </div>
    ${state.live ? `<div class="client-search"><input class="field" id="clientQuery" placeholder="Autre client Sage…" aria-label="Rechercher un client Sage"${isOnline() ? '' : ' disabled'}><button type="button" class="btn sm" data-act="client-search"${isOnline() ? '' : ' disabled'}>Chercher</button></div>
    ${state.clientResults.map((c, i) => `<button type="button" class="client-result" data-act="client-pick" data-i="${i}">${esc(c.code)} · ${esc(c.name)}</button>`).join('')}` : ''}
    <div>${lines || '<div class="empty">Touchez un article pour l’ajouter.</div>'}</div>
    <div class="totals"><div class="row between"><span>Total HT</span><span class="amount">${fmtF(t.ht)}</span></div><div class="row between"><span>TGC</span><span class="amount">${fmtF(t.tgc)}</span></div><div class="row between grand"><span>Total TTC</span><span class="amount">${fmtF(t.ttc)}</span></div></div>
    <p class="provisional">${type === 'FA' ? 'Totaux calculés sur ce poste. Sage recalcule à la création de la pièce et tout écart sera signalé.' : type === 'BC' ? 'Totaux calculés sur ce poste, Sage recalcule à la création. Acompte facultatif, pas de sortie de stock.' : 'Totaux calculés sur ce poste, Sage recalcule à la création. Pas de règlement ni de sortie de stock.'}</p>
    <button type="button" class="btn primary block big" data-act="checkout"${state.cart.lines.length ? '' : ' disabled'}>${esc(DOC_TYPES[type].action)} ${state.cart.lines.length ? fmtF(t.ttc) : ''}</button>
  </div>`;
  const bar = $('#cartBar');
  if (bar) {
    bar.hidden = !state.cart.lines.length;
    bar.innerHTML = `<span class="amount">${itemCount()} art. · ${fmtF(t.ttc)}</span><span>Voir le panier</span>`;
  }
}

function renderCaisse() {
  view.innerHTML = `<section class="pos">
    <div class="stack">
      <div class="search">${icon('search')}<input class="field" id="articleSearch" type="search" enterkeyhint="search" autocomplete="off" placeholder="Réf, désignation ou code-barres" aria-label="Rechercher un article" value="${esc(state.query)}"></div>
      <div class="families" id="familyBar"></div>
      <div class="grid" id="articleGrid"></div>
    </div>
    <aside class="cart" id="cart" aria-label="Panier"></aside>
  </section>
  <button type="button" class="cart-bar" id="cartBar" data-act="open-cart" hidden></button>`;
  renderCatalogue();
  renderCart();
}

function addArticle(article) {
  const row = state.cart.lines.find((l) => l.articleRef === article.ref);
  if (row) row.quantity += 1;
  else state.cart.lines.push({ articleRef: article.ref, name: article.name, unitTtc: article.unitTtc, rate: article.rate, quantity: 1, discountPercent: null });
  if ((state.cart.type || 'FA') === 'FA' && localStock(article) - (row?.quantity ?? 1) < 0) toast(`Stock local dépassé pour ${article.ref} : vente possible, à contrôler.`, 'err');
  saveCart();
  renderCart();
}

// ── Règlement ───────────────────────────────────────────────────────────────
function openPayment(order = null) {
  // kind : vente (facture), order (acompte d'une commande) ou balance (solde d'une commande existante).
  const kind = order ? 'balance' : (state.cart.type || 'FA') === 'BC' ? 'order' : 'sale';
  state.pay = { kind, order, total: order ? orderBalance(order) : totals().ttc, payments: [], mode: 'especes', error: '', saving: false, pnfOn: false, pnfCount: PNF_OPTIONS[0], pnfDates: null };
  renderPayment();
  $('#payDlg').showModal();
  $('#payAmount')?.select();
}

function renderPayment() {
  const dlg = $('#payDlg');
  const total = state.pay.total;
  const { remaining, change } = paymentState(total, state.pay.payments);
  const def = MODES[state.pay.mode];
  const isOrder = state.pay.kind === 'order';
  const balanceOf = state.pay.kind === 'balance' ? state.pay.order : null;
  // Raccourcis espèces : montant exact, puis arrondi aux coupures supérieures.
  const notes = [...new Set([remaining, ...[1000, 5000, 10000].map((n) => Math.ceil(remaining / n) * n)])].filter((n) => n > 0);
  dlg.innerHTML = `<form class="stack" id="payForm">
    <div class="row between"><h2 id="payTitle">${balanceOf ? `Solde de la commande ${esc(balanceOf.ticket)}` : isOrder ? 'Acompte (facultatif)' : 'Règlement'}</h2><button type="button" class="icon-btn" data-pay="close" aria-label="Fermer">${icon('x')}</button></div>
    <div class="due"><span>${isOrder ? 'Reste à payer sur la commande' : remaining ? 'Reste à encaisser' : 'Vente réglée'}</span><strong>${fmtF(remaining)}</strong><span>${balanceOf ? `Commande ${fmtF(balanceOf.totals.ttc)} · acomptes versés ${fmtF(orderDeposit(balanceOf))}` : `Total ${fmtF(total)}`}</span></div>
    ${state.pay.payments.length ? `<div class="stack" style="gap:6px">${state.pay.payments.map((p, i) => `<div class="tender"><span>${esc(paymentLabel(p))}${p.reference ? ` · ${esc(p.reference)}` : ''}</span><span class="row"><strong class="amount">${fmtF(p.amount)}</strong><button type="button" class="icon-btn" style="width:36px;height:36px" data-pay="remove" data-i="${i}" aria-label="Retirer ce règlement">${icon('x')}</button></span></div>`).join('')}</div>` : ''}
    ${remaining ? `<div class="modes" role="group" aria-label="Mode de règlement">${Object.entries(MODES).map(([key, m]) => `<button type="button" data-pay="mode" data-mode="${key}" class="${key === state.pay.mode ? 'on' : ''}" aria-pressed="${key === state.pay.mode}">${icon(key)}${esc(m.label)}</button>`).join('')}</div>
    ${state.pay.mode === 'carte' ? `<div class="pnf"><label class="pnf-check"><input type="checkbox" id="pnfOn"${state.pay.pnfOn ? ' checked' : ''}><b>Paiement en plusieurs fois (PNF)</b></label>
      <div class="pnf-counts" id="pnfCounts" role="group" aria-label="Nombre d’échéances"${state.pay.pnfOn ? '' : ' hidden'}>${PNF_OPTIONS.map((n) => `<button type="button" data-pay="pnf" data-n="${n}" class="${n === state.pay.pnfCount ? 'on' : ''}" aria-pressed="${n === state.pay.pnfCount}">${n} fois</button>`).join('')}</div></div>` : ''}
    <label><span class="lbl">${state.pay.mode === 'especes' ? 'Montant reçu' : 'Montant'}</span><input class="field amount" id="payAmount" type="number" min="1" step="1" inputmode="numeric" value="${isOrder ? '' : remaining}"${isOrder ? ' placeholder="Montant de l’acompte"' : ''}></label>
    <p class="provisional">${isOrder ? 'Plusieurs modes possibles. Sans acompte, validez directement la commande.' : 'Montant partiel possible : le reste se règle ensuite avec un autre mode.'}</p>
    <div id="pnfSchedule"></div>
    ${state.pay.mode === 'especes' ? `<div class="notes">${notes.map((n) => `<button type="button" class="btn sm" data-pay="note" data-amount="${n}">${fmtF(n)}</button>`).join('')}</div>` : ''}
    ${def.reference ? `<label><span class="lbl">${esc(def.reference)} (facultatif)</span><input class="field" id="payRef" maxlength="30" autocomplete="off"></label>` : ''}
    ${state.pay.mode === 'carte' ? '<p class="provisional">Passez le paiement sur le TPE puis notez son numéro d’autorisation. La caisse ne pilote pas le terminal.</p>' : ''}
    <button type="submit" class="btn block">${isOrder ? 'Ajouter cet acompte' : 'Ajouter ce règlement'}</button>` : ''}
    ${change ? `<div class="change"><span>Monnaie à rendre</span><strong>${fmtF(change)}</strong></div>` : ''}
    ${state.pay.error ? `<p class="small" role="alert" style="color:var(--red)">${esc(state.pay.error)}</p>` : ''}
    <button type="button" class="btn primary block big" data-pay="validate"${(remaining && !isOrder) || state.pay.saving ? ' disabled' : ''}>${icon('check')}${state.pay.saving ? 'Enregistrement…' : balanceOf ? 'Valider et créer la facture' : isOrder ? (state.pay.payments.length ? 'Valider la commande avec acompte' : 'Valider la commande sans acompte') : 'Valider la vente'}</button>
  </form>`;
  updatePnf();
}

const frDate = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR');
const scheduleHtml = (schedule) => `<ol class="schedule">${schedule.map((s) => `<li><span>${esc(frDate(s.date))}</span><strong class="amount">${fmtF(s.amount)}</strong></li>`).join('')}</ol>`;
const scheduleFormHtml = (schedule) => `<ol class="schedule">${schedule.map((s, i) => `<li><label class="schedule-date"><span aria-hidden="true">${i + 1}.</span><input type="date" min="${localDate(new Date())}" value="${esc(s.date)}" data-pnf-date="${i}" aria-label="Date de l’échéance ${i + 1}"></label><strong class="amount">${fmtF(s.amount)}</strong></li>`).join('')}</ol>`;

// Mise à jour ciblée : un nouveau rendu du formulaire effacerait le montant et le numéro déjà saisis.
function updatePnf() {
  const box = $('#pnfSchedule');
  if (!box) return;
  const active = state.pay.mode === 'carte' && state.pay.pnfOn;
  const counts = $('#pnfCounts');
  if (counts) {
    counts.hidden = !active;
    counts.querySelectorAll('button').forEach((b) => {
      const on = Number(b.dataset.n) === state.pay.pnfCount;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  const amount = Number($('#payAmount')?.value);
  box.innerHTML = active && Number.isInteger(amount) && amount >= state.pay.pnfCount
    ? `<span class="lbl">Dates d’encaissement (modifiables)</span>${scheduleFormHtml(installmentSchedule(amount, state.pay.pnfCount, new Date(), state.pay.pnfDates))}<p class="small" id="pnfDateError" role="alert"></p>` : '';
  showPnfDateError();
}

function showPnfDateError() {
  const message = $('#pnfDateError');
  if (message) message.textContent = state.pay.pnfDates ? scheduleDatesError(state.pay.pnfDates) : '';
}

function applyPayment(amount) {
  const reference = $('#payRef')?.value || '';
  let added = false;
  try {
    const { mode, pnfOn, pnfCount, pnfDates } = state.pay;
    const installments = mode === 'carte' && pnfOn ? pnfCount : 1;
    state.pay.payments = addPayment(state.pay.total, state.pay.payments, { mode, amount, reference, installments, dates: installments > 1 ? pnfDates : null });
    added = true;
    state.pay.error = '';
    state.pay.pnfOn = false;
    state.pay.pnfDates = null;
    // Règlement partiel : on propose l'autre mode le plus courant pour solder la vente.
    if (paymentState(state.pay.total, state.pay.payments).remaining) state.pay.mode = mode === 'carte' ? 'especes' : 'carte';
  } catch (error) { state.pay.error = error.message; }
  renderPayment();
  // Saisie refusée : le vendeur corrige sa saisie au lieu de tout retaper.
  if (!added) {
    if ($('#payAmount')) $('#payAmount').value = amount;
    if ($('#payRef')) $('#payRef').value = reference;
    updatePnf();
  }
  $('#payAmount')?.select();
}

// Le ticket n'est affiché qu'après l'écriture sur le poste : aucun document annoncé ne peut être perdu.
async function saveDocument(payments) {
  const client = CLIENTS.find((c) => c.code === state.cart.clientCode);
  const sale = createSale({
    id: newRequestId(), type: state.cart.type || 'FA', lines: state.cart.lines, totals: totals(), payments,
    clientCode: client.code, clientName: client.name, sellerCode: state.cart.sellerCode, depotCode: DEPOT,
  });
  const saved = await store.addSale(sale, stamp());
  memory.set('seller', state.cart.sellerCode);
  state.cart = emptyCart();
  state.cartOpen = false;
  saveCart();
  return saved;
}

async function finishDocument(saved) {
  await reload();
  render();
  showTicket(saved.id);
  engine.run();
}

// Solde d'une commande : une facture liée, sans toucher au panier en cours.
async function saveBalance(order, payments) {
  const sale = createSale({
    id: newRequestId(), type: 'FA', lines: order.lines, totals: order.totals, payments, fromOrder: order.id, depositPaid: orderDeposit(order),
    clientCode: order.clientCode, clientName: order.clientName, sellerCode: order.sellerCode, depotCode: order.depotCode,
  });
  return store.addSale(sale, stamp());
}

let savingDocument = false;
async function createWithoutPayment() {
  if (savingDocument) return;
  savingDocument = true;
  try { await finishDocument(await saveDocument([])); }
  catch (error) { toast('Document non enregistré sur ce poste : ' + error.message, 'err'); }
  finally { savingDocument = false; }
}

async function validateSale() {
  if (!state.pay || state.pay.saving) return;
  state.pay.saving = true;
  renderPayment();
  try {
    const saved = state.pay.kind === 'balance' ? await saveBalance(state.pay.order, state.pay.payments) : await saveDocument(state.pay.payments);
    state.pay = null;
    $('#payDlg').close();
    await finishDocument(saved);
  } catch (error) {
    if (!state.pay) { toast('Erreur après enregistrement : ' + error.message, 'err'); return; }
    state.pay.saving = false;
    state.pay.error = 'Vente non enregistrée sur ce poste : ' + error.message;
    renderPayment();
  }
}

function saleStatusHtml(sale) {
  const def = STATUS[sale.status];
  const review = sale.status === 'sent' && sale.result?.needsReview;
  const label = review ? 'Créé, à contrôler' : sale.status === 'failed' && sale.refusal === 'stock' ? 'Stock à corriger' : def.label;
  return `<span class="chip ${review ? 'amber' : def.tone}">${esc(label)}</span>`;
}

function showTicket(id) {
  activeTicket = id;
  renderTicket();
  const dlg = $('#ticketDlg');
  if (!dlg.open) dlg.showModal();
}

function renderTicket() {
  const dlg = $('#ticketDlg');
  const sale = state.sales.find((s) => s.id === activeTicket);
  if (!sale) return;
  const change = sale.payments.reduce((sum, p) => sum + p.change, 0);
  dlg.innerHTML = `<div class="stack">
    <div class="row between"><h2 id="ticketTitle">${esc(DOC_TYPES[docType(sale)].label)} ${esc(sale.ticket)}</h2><button type="button" class="icon-btn" data-ticket="close" aria-label="Fermer">${icon('x')}</button></div>
    ${change ? `<div class="change"><span>Monnaie à rendre</span><strong>${fmtF(change)}</strong></div>` : ''}
    <div class="saved">${icon('check')}<span>Enregistré sur ce poste · ${fmtF(sale.totals.ttc)}</span></div>
    <div class="stack" style="gap:6px">${sale.payments.map((p) => `<div class="tender"><span>${esc(paymentLabel(p))}</span><strong class="amount">${fmtF(p.amount)}</strong></div>${p.schedule ? scheduleHtml(p.schedule) : ''}`).join('')}</div>
    ${sale.fromOrder ? `<div class="row between wrap"><span class="small muted">Acomptes déjà versés</span><strong class="amount">${fmtF(sale.depositPaid)}</strong></div>` : ''}
    ${docType(sale) === 'BC' ? `<div class="row between wrap"><span class="small muted">Reste à payer</span><strong class="amount">${fmtF(paymentState(sale.totals.ttc, sale.payments).remaining)}</strong></div>` : ''}
    <div class="row between wrap"><span class="small muted">Sage</span>${saleStatusHtml(sale)}</div>
    ${sale.result ? `<div class="row between wrap"><span class="small muted">Pièce</span><strong class="mono small">${esc(sale.result.piece)}</strong></div>` : '<p class="provisional">La pièce Sage sera créée automatiquement dès que le réseau sera disponible.</p>'}
    <div class="row"><button type="button" class="btn" style="flex:1" data-ticket="print">${icon('printer')}Imprimer</button><button type="button" class="btn primary" style="flex:1" data-ticket="close">Nouvelle vente</button></div>
  </div>`;
}

function printTicket(sale) {
  const pl = (a, b) => `<div class="pl"><span>${esc(a)}</span><span>${esc(b)}</span></div>`;
  $('#printArea').innerHTML = `<h2>HOUSE STORE</h2><p>${esc(DOC_TYPES[docType(sale)].label.toUpperCase())}${state.live ? '' : ' DE DÉMONSTRATION'}</p><hr>${pl(sale.ticket, dateTime(sale.createdAt))}${pl('Vendeur', sale.sellerCode)}${pl('Client', sale.clientName)}<hr>
    ${sale.lines.map((l) => `<div>${esc(l.name)}</div>${pl(`${l.quantity} × ${fmtF(l.unitTtc)}${l.discountPercent ? ` -${l.discountPercent} %` : ''}`, fmtF(l.lineTtc))}`).join('')}<hr>
    ${pl('Total HT', fmtF(sale.totals.ht))}${pl('TGC', fmtF(sale.totals.tgc))}${pl('TOTAL TTC', fmtF(sale.totals.ttc))}<hr>
    ${sale.payments.map((p) => pl(paymentLabel(p), fmtF(p.given)) + (p.schedule || []).map((s) => pl(' ' + frDate(s.date), fmtF(s.amount))).join('')).join('')}${sale.payments.some((p) => p.change) ? pl('Rendu', fmtF(sale.payments.reduce((s, p) => s + p.change, 0))) : ''}${docType(sale) === 'BC' ? pl('Reste à payer', fmtF(paymentState(sale.totals.ttc, sale.payments).remaining)) : ''}${sale.fromOrder ? pl('Acomptes déjà versés', fmtF(sale.depositPaid)) : ''}<hr>
    <p>${sale.result ? 'Pièce ' + esc(sale.result.piece) : 'Pièce Sage en attente'}</p>${state.live ? '' : '<p>Sans valeur commerciale</p>'}`;
  window.print();
}

// ── Synchro ─────────────────────────────────────────────────────────────────
const SCENARIOS = [
  ['normal', 'Fonctionnement normal', 'Sage accepte chaque vente.'],
  ['lost', 'Réponse perdue (une fois)', 'Sage crée la pièce mais la réponse n’arrive pas. La relance retrouve la même pièce, sans doublon.'],
  ['refuse', 'Refus Sage', 'Sage refuse les ventes (article en sommeil). Elles restent conservées. Repassez en normal puis relancez.'],
  ['stock', 'Stock insuffisant dans Sage', 'Sage refuse la facture d’une vente déjà encaissée. Repassez en normal pour simuler la correction du stock, puis relancez.'],
  ['gap', 'Prix modifié dans Sage (une fois)', 'Sage calcule 500 F de plus que le montant encaissé. L’écart est signalé.'],
];

function queueItem(sale) {
  const order = sale.fromOrder ? state.sales.find((s) => s.id === sale.fromOrder) : null;
  const payload = JSON.stringify(buildSagePayload(sale, order), null, 2);
  const stockToFix = sale.status === 'failed' && sale.refusal === 'stock';
  const action = stockToFix ? 'Relancer après correction' : sale.status === 'failed' ? 'Relancer' : sale.status === 'uncertain' ? 'Vérifier le même envoi' : null;
  return `<article class="queue-item">
    <div class="row between wrap"><span><strong class="small">${esc(DOC_TYPES[docType(sale)].label)}</strong> <span class="mono small">${esc(sale.ticket)}</span></span>${saleStatusHtml(sale)}</div>
    <div class="row between wrap small"><span class="muted">${esc(dateTime(sale.createdAt))} · ${esc(sale.clientName)}</span><strong class="amount">${fmtF(sale.totals.ttc)}</strong></div>
    ${sale.result ? `<div class="small">Pièce <b class="mono">${esc(sale.result.piece)}</b>${sale.result.settlement ? ` · règlement <b class="mono">${esc(sale.result.settlement)}</b>` : ''}</div>` : ''}
    ${sale.result?.needsReview && !sale.gap ? `<div class="warn">${icon('alert')} À contrôler dans Sage : le règlement n’a pas pu être imputé automatiquement.</div>` : ''}
    ${sale.gap ? `<div class="warn">${icon('alert')} Écart à contrôler : Sage ${fmtF(sale.result.totalTtc)}, encaissé ${fmtF(sale.totals.ttc)} (différence ${fmtF(sale.gap)}).</div>` : ''}
    ${sale.error ? `<div class="err">${esc(sale.error)}</div>` : ''}
    ${order ? `<div class="small muted">Solde de la commande ${esc(order.ticket)}${order.result ? ` (${esc(order.result.piece)})` : ''}, acomptes ${fmtF(sale.depositPaid)}.${order.status !== 'sent' && sale.status !== 'sent' ? ' Envoi après la création de la commande dans Sage.' : ''}</div>` : ''}
    ${stockToFix ? `<div class="warn">Vente déjà encaissée et conservée sur ce poste, aucune pièce créée. À faire : corriger le stock de ${esc(sale.lines.map((l) => `${l.articleRef} (${l.quantity})`).join(', '))} dans Sage, puis relancer.</div>` : ''}
    ${sale.attempts > 1 ? `<div class="small muted">${sale.attempts} tentatives avec le même identifiant de demande.</div>` : ''}
    ${action ? `<div><button type="button" class="btn sm" data-act="retry" data-id="${esc(sale.id)}"${isOnline() ? '' : ' disabled'}>${icon('refresh')}${action}</button></div>` : ''}
    <details><summary>Données envoyées à Sage</summary><pre>${esc(payload)}</pre></details>
  </article>`;
}

function renderSync() {
  const count = (statuses) => state.sales.filter((s) => statuses.includes(s.status)).length;
  const rows = [...state.sales].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const open = new Set([...view.querySelectorAll('details[open]')].map((d) => d.closest('[data-sale-id]')?.dataset.saleId));
  view.innerHTML = `<div class="columns">
    <section class="stack">
      <div class="kpis">
        <div class="card kpi"><b>${count(['pending', 'sending'])}</b><span>En attente</span></div>
        <div class="card kpi"><b>${count(['sent'])}</b><span>Créées dans Sage</span></div>
        <div class="card kpi"><b>${count(['uncertain'])}</b><span>À vérifier</span></div>
        <div class="card kpi"><b>${count(['failed'])}</b><span>Refusées</span></div>
      </div>
      <button type="button" class="btn primary" data-act="sync"${isOnline() && !state.syncing && unsynced().some((s) => s.status !== 'failed') ? '' : ' disabled'}>${icon('refresh')}Synchroniser maintenant</button>
      ${rows.map((sale) => `<div data-sale-id="${esc(sale.id)}">${queueItem(sale)}</div>`).join('') || '<div class="card empty">Aucune vente. Coupez le réseau, encaissez une ou deux ventes, puis rétablissez-le.</div>'}
    </section>
    <aside class="stack">
      ${state.live ? `<div class="card stack"><span class="lbl">Connexion Sage</span><p class="small">${isOnline() ? '<span class="chip green">Disponible</span>' : `<span class="chip amber">Indisponible</span> ${esc(state.blockedReason)}`}</p><button type="button" class="btn sm" data-act="refresh-catalog"${isOnline() ? '' : ' disabled'}>${icon('refresh')}Actualiser le catalogue</button></div>` : `<div class="card stack">
        <div><span class="lbl">Scénario Sage de la démo</span><p class="small muted">Pour tester les cas difficiles de la synchronisation.</p></div>
        ${SCENARIOS.map(([key, label, help]) => `<label class="scenario"><input type="radio" name="scenario" value="${key}"${key === state.scenario ? ' checked' : ''}><span><b>${esc(label)}</b><span>${esc(help)}</span></span></label>`).join('')}
      </div>`}
      <div class="card stack">
        <span class="lbl">Réouverture sans réseau</span>
        <p class="small">${state.offlineReady ? '<span class="chip green">Active</span> La page se rouvre sans réseau sur ce poste.' : '<span class="chip amber">Inactive</span> Sans HTTPS, les ventes restent conservées mais une page fermée ne se rouvre pas sans réseau.'}</p>
        ${state.live ? '' : `<button type="button" class="btn danger sm" data-act="reset">${icon('trash')}Réinitialiser la démo</button>`}
      </div>
    </aside>
  </div>`;
  open.forEach((id) => { if (id) view.querySelector(`[data-sale-id="${CSS.escape(id)}"] details`)?.setAttribute('open', ''); });
}

// ── Journal ─────────────────────────────────────────────────────────────────
function renderJournal() {
  const today = state.sales.filter((s) => sameDay(s.createdAt)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const invoices = today.filter((s) => docType(s) === 'FA');
  const ca = invoices.reduce((sum, s) => sum + s.totals.ttc, 0);
  // Encaissé réel de la journée : factures et acomptes des commandes.
  const cashed = today.flatMap((s) => s.payments).reduce((sum, p) => sum + p.amount, 0);
  const byMode = Object.keys(MODES).map((mode) => [mode, today.flatMap((s) => s.payments).filter((p) => p.mode === mode).reduce((sum, p) => sum + p.amount, 0)]);
  const pnfTotal = today.flatMap((s) => s.payments).filter((p) => p.installments > 1).reduce((sum, p) => sum + p.amount, 0);
  // Toutes les commandes non facturées, quel que soit le jour : un client revient souvent plus tard.
  const openOrders = state.sales.filter((s) => docType(s) === 'BC' && !state.sales.some((x) => x.fromOrder === s.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  view.innerHTML = `<div class="columns">
    <section class="stack">
      ${openOrders.length ? `<div class="card stack"><span class="lbl">Commandes à solder</span>${openOrders.map((o) => `<div class="row between wrap"><span class="small"><b class="mono">${esc(o.ticket)}</b> · ${esc(o.clientName)}<br><span class="muted">${esc(dateTime(o.createdAt))} · acomptes ${fmtF(orderDeposit(o))} · reste <b class="amount">${fmtF(orderBalance(o))}</b></span></span><button type="button" class="btn sm primary" data-act="balance" data-id="${esc(o.id)}">Encaisser le solde</button></div>`).join('')}</div>` : ''}
      <div class="kpis">
        <div class="card kpi"><b class="amount">${fmtF(cashed)}</b><span>Encaissé aujourd’hui</span></div>
        <div class="card kpi"><b>${invoices.length}</b><span>Factures</span></div>
        <div class="card kpi"><b class="amount">${fmtF(invoices.length ? ca / invoices.length : 0)}</b><span>Panier moyen</span></div>
        <div class="card kpi"><b>${today.filter((s) => docType(s) === 'DEVIS').length}</b><span>Devis</span></div>
        <div class="card kpi"><b>${today.filter((s) => docType(s) === 'BC').length}</b><span>Bons de commande</span></div>
      </div>
      ${today.map((s) => `<article class="queue-item"><div class="row between wrap"><span><strong class="small">${esc(DOC_TYPES[docType(s)].label)}</strong> <span class="mono small">${esc(s.ticket)}</span></span>${saleStatusHtml(s)}</div>
        <div class="row between wrap small"><span class="muted">${esc(time(s.createdAt))} · ${esc(s.sellerCode)} · ${s.lines.length} ligne(s)</span><strong class="amount">${fmtF(s.totals.ttc)}</strong></div>
        <div class="row between wrap small"><span class="muted">${esc(s.payments.map(paymentLabel).join(' + ') || 'Sans règlement')}</span><button type="button" class="btn sm" data-act="open-ticket" data-id="${esc(s.id)}">Voir le ticket</button></div></article>`).join('') || '<div class="card empty">Aucun document aujourd’hui.</div>'}
    </section>
    <aside class="card stack"><span class="lbl">Par mode de règlement</span>
      ${byMode.map(([mode, value]) => `<div class="row between"><span>${icon(mode)} ${esc(MODES[mode].label)}</span><strong class="amount">${fmtF(value)}</strong></div>`).join('')}
      <div class="row between small muted"><span>dont carte en plusieurs fois</span><strong class="amount">${fmtF(pnfTotal)}</strong></div>
    </aside>
  </div>`;
}

function render() {
  renderChrome();
  if (state.tab === 'caisse') renderCaisse();
  else if (state.tab === 'sync') renderSync();
  else renderJournal();
}

// Mise à jour pendant l'envoi : la caisse reste utilisable, on ne touche ni à la recherche ni au panier en cours.
function refreshAfterSync() {
  renderChrome();
  if (state.tab === 'sync') renderSync();
  else if (state.tab === 'journal') renderJournal();
  else renderCatalogue();
  if ($('#ticketDlg').open) renderTicket();
}

function confirmBox({ title, text, okLabel }) {
  const dlg = $('#confirmDlg');
  dlg.innerHTML = `<div class="stack"><h2 id="confirmTitle">${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button type="button" class="btn" style="flex:1" data-c="no">Annuler</button><button type="button" class="btn danger" style="flex:1" data-c="yes">${esc(okLabel)}</button></div></div>`;
  dlg.showModal();
  return new Promise((resolve) => {
    const finish = (answer) => { dlg.removeEventListener('click', onClick); dlg.removeEventListener('cancel', onCancel); resolve(answer); };
    const onClick = (e) => {
      const answer = e.target.closest('[data-c]')?.dataset.c;
      if (!answer) return;
      dlg.close();
      finish(answer === 'yes');
    };
    const onCancel = () => finish(false);
    dlg.addEventListener('click', onClick);
    dlg.addEventListener('cancel', onCancel);
  });
}

// ── Événements ──────────────────────────────────────────────────────────────
view.addEventListener('input', (e) => {
  if (e.target.id === 'articleSearch') { state.query = e.target.value; renderCatalogue(); }
});
view.addEventListener('keydown', (e) => {
  if (e.target.id !== 'articleSearch' || e.key !== 'Enter') return;
  e.preventDefault();
  const q = state.query.trim().toLowerCase();
  const rows = matchingArticles();
  const exact = ARTICLES.find((a) => a.barcode === q || a.ref.toLowerCase() === q) || ARTICLES.find((a) => barcodeMatches(a.barcode, q)) || (rows.length === 1 ? rows[0] : null);
  if (!exact) { if (q) toast('Aucun article unique pour cette recherche.', 'err'); return; }
  addArticle(exact);
  state.query = '';
  e.target.value = '';
  renderCatalogue();
});
view.addEventListener('change', (e) => {
  const t = e.target;
  if (t.name === 'scenario') { state.scenario = t.value; memory.set('scenario', t.value); return; }
  const field = t.dataset.field;
  if (!field) return;
  if (t.dataset.i !== undefined) {
    const line = state.cart.lines[Number(t.dataset.i)];
    if (field === 'quantity') line.quantity = Math.min(9999, Math.max(1, Math.round(Number(t.value)) || 1));
    else line.discountPercent = t.value === '' ? null : Math.min(100, Math.max(0, Number(t.value) || 0));
  } else state.cart[field] = t.value;
  saveCart();
  renderCart();
});
view.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  const i = Number(b.dataset.i);
  if (act === 'add') addArticle(ARTICLES.find((a) => a.ref === b.dataset.ref));
  else if (act === 'family') { state.family = b.dataset.family; renderCatalogue(); }
  else if (act === 'plus' || act === 'minus') { state.cart.lines[i].quantity = Math.max(1, state.cart.lines[i].quantity + (act === 'plus' ? 1 : -1)); saveCart(); renderCart(); }
  else if (act === 'remove') { state.cart.lines.splice(i, 1); saveCart(); renderCart(); }
  else if (act === 'clear') { if (await confirmBox({ title: 'Vider le panier', text: 'Retirer tous les articles de ce panier ?', okLabel: 'Vider' })) { state.cart.lines = []; saveCart(); renderCart(); } }
  else if (act === 'open-cart') { state.cartOpen = true; renderCart(); $('[data-act="close-cart"]')?.focus(); }
  else if (act === 'close-cart') { state.cartOpen = false; renderCart(); }
  else if (act === 'balance') openPayment(state.sales.find((s) => s.id === b.dataset.id));
  else if (act === 'doc-type') { state.cart.type = b.dataset.type; saveCart(); renderCart(); }
  else if (act === 'client-search') {
    const q = $('#clientQuery')?.value.trim() || '';
    if (q.length < 2) { toast('Saisissez au moins 2 caractères.', 'err'); return; }
    try { state.clientResults = await searchClients(q); if (!state.clientResults.length) toast('Aucun client trouvé.', 'err'); }
    catch (error) { toast(error.message, 'err'); }
    renderCart();
  } else if (act === 'client-pick') {
    const client = state.clientResults[i];
    if (!CLIENTS.some((c) => c.code === client.code)) { CLIENTS = [...CLIENTS, client]; memory.set('clients', CLIENTS.filter((c) => !state.catalogClients?.has(c.code))); }
    state.cart.clientCode = client.code;
    state.clientResults = [];
    saveCart();
    renderCart();
  } else if (act === 'refresh-catalog') { await refreshCatalog(); toast('Catalogue actualisé.'); render(); }
  else if (act === 'checkout') {
    if (!state.cart.clientCode || !state.cart.sellerCode) { toast('Choisissez le client et le vendeur Sage.', 'err'); return; }
    if ((state.cart.type || 'FA') === 'DEVIS') createWithoutPayment(); else openPayment();
  }
  else if (act === 'sync') engine.run();
  else if (act === 'retry') {
    const sale = state.sales.find((s) => s.id === b.dataset.id);
    if (sale.status === 'failed') await store.putSale({ ...sale, status: 'pending', error: '' });
    await reload();
    refreshAfterSync();
    engine.run();
  } else if (act === 'open-ticket') showTicket(b.dataset.id);
  else if (act === 'reset') {
    if (!await confirmBox({ title: 'Réinitialiser la démo', text: 'Effacer les ventes et les pièces simulées de ce poste ?', okLabel: 'Réinitialiser' })) return;
    await store.clear();
    state.cart = emptyCart();
    saveCart();
    await reload();
    render();
    toast('Démo réinitialisée.');
  }
});
document.querySelectorAll('.bottomnav [data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; state.cartOpen = false; render(); window.scrollTo(0, 0); }));
$('#netToggle').addEventListener('click', () => {
  state.simulatedOffline = !state.simulatedOffline;
  memory.set('simOffline', state.simulatedOffline);
  refreshAfterSync();
  if (isOnline()) engine.run();
});
$('#payDlg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pay]');
  if (!b || b.disabled) return;
  const act = b.dataset.pay;
  if (act === 'close') { state.pay = null; e.currentTarget.close(); }
  else if (act === 'mode') { state.pay.mode = b.dataset.mode; state.pay.error = ''; renderPayment(); $('#payAmount')?.select(); }
  else if (act === 'pnf') { state.pay.pnfCount = Number(b.dataset.n); state.pay.pnfDates = null; updatePnf(); }
  else if (act === 'note') applyPayment(Number(b.dataset.amount));
  else if (act === 'remove') { state.pay.payments.splice(Number(b.dataset.i), 1); renderPayment(); }
  else if (act === 'validate') validateSale();
});
$('#payDlg').addEventListener('change', (e) => {
  if (e.target.id === 'pnfOn') { state.pay.pnfOn = e.target.checked; updatePnf(); }
  // Pas de nouveau rendu ici : le champ date perdrait le focus pendant la saisie au clavier.
  if (e.target.dataset.pnfDate !== undefined) {
    state.pay.pnfDates = [...document.querySelectorAll('[data-pnf-date]')].map((input) => input.value);
    showPnfDateError();
  }
});
$('#payDlg').addEventListener('input', (e) => { if (e.target.id === 'payAmount') updatePnf(); });
$('#payDlg').addEventListener('submit', (e) => { e.preventDefault(); applyPayment(Number($('#payAmount')?.value)); });
$('#payDlg').addEventListener('cancel', () => { state.pay = null; });
$('#ticketDlg').addEventListener('click', (e) => {
  const act = e.target.closest('[data-ticket]')?.dataset.ticket;
  if (act === 'close') { e.currentTarget.close(); activeTicket = null; if (state.tab === 'caisse') $('#articleSearch')?.focus(); }
  if (act === 'print') printTicket(state.sales.find((s) => s.id === activeTicket));
});
window.addEventListener('online', () => { state.browserOnline = true; refreshAfterSync(); engine.run(); });
window.addEventListener('offline', () => { state.browserOnline = false; refreshAfterSync(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && isOnline()) engine.run(); });
$('#stateStrip').addEventListener('click', async (e) => {
  if (e.target.id !== 'relogin') return;
  await showLogin('Reconnectez-vous pour reprendre l’envoi à Sage.');
  state.authNeeded = false;
  await probe();
});

// Formulaire de connexion : comptes House Insight, comme Magasin. Le mot de passe n'est jamais conservé par la page.
function showLogin(message = '') {
  const dlg = $('#loginDlg');
  dlg.innerHTML = `<form class="stack" id="loginForm"><h2 id="loginTitle">Ouvrir la caisse</h2><p class="small muted">${esc(message || 'Connectez-vous avec votre compte House Insight.')}</p>
    <label><span class="lbl">Identifiant</span><input class="field" id="loginUser" autocomplete="username" autocapitalize="none" required></label>
    <label><span class="lbl">Mot de passe</span><input class="field" id="loginPass" type="password" autocomplete="current-password" required></label>
    <p class="small" id="loginError" role="alert" style="color:var(--red)"></p>
    <button type="submit" class="btn primary block">Ouvrir ma session</button></form>`;
  dlg.showModal();
  $('#loginUser').focus();
  return new Promise((resolve) => {
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await login($('#loginUser').value, $('#loginPass').value);
        dlg.close();
        dlg.innerHTML = '';
        resolve();
      } catch (error) { $('#loginError').textContent = error.message; }
    });
  });
}

function applyCatalog(data) {
  ARTICLES = data.articles;
  SELLERS = data.sellers;
  DEPOT = data.depot.code;
  catalogAt = data.generatedAt;
  FAMILIES = ['Tout', ...new Set(ARTICLES.map((a) => a.family))];
  state.catalogClients = new Set(data.clients.map((c) => c.code));
  const extra = memory.get('clients', []).filter((c) => !state.catalogClients.has(c.code));
  CLIENTS = [...data.clients, ...extra];
}

async function refreshCatalog() {
  const data = await readBootstrap();
  await store.putMeta('catalog', data);
  applyCatalog(data);
  if (state.tab === 'caisse') renderCatalogue();
}

// Connecteur disponible ? À chaque retour, la file repart ; le catalogue est actualisé au plus toutes les 5 minutes.
async function probe() {
  const status = await readStatus();
  const wasOnline = isOnline();
  state.authNeeded = !!status.auth;
  state.connectorOk = !!status.ok;
  state.blockedReason = status.ok ? '' : status.error || '';
  refreshAfterSync();
  if (!isOnline()) return;
  if (!wasOnline || !engine.running) engine.run();
  if (!catalogAt || Date.now() - Date.parse(catalogAt) > 5 * 60_000) refreshCatalog().catch((error) => console.warn('[encaissement] catalogue :', error.message));
}

// Choix du mode. La démo n'est possible que si le serveur le dit, ou sur demande explicite (?demo).
async function resolveMode() {
  if (new URLSearchParams(location.search).has('demo')) return null;
  let session = await readSession();
  const remembered = () => { try { return JSON.parse(localStorage.getItem('encaissement:live:session')); } catch { return null; } };
  if (session.kind === 'demo') return null;
  while (session.kind === 'login' || session.kind === 'forbidden') {
    await showLogin(session.kind === 'forbidden' ? session.error : '');
    session = await readSession();
  }
  if (session.kind === 'live') {
    const { kind, configured, ...live } = session;
    try { localStorage.setItem('encaissement:live:session', JSON.stringify(live)); } catch { /* navigation privée */ }
    return live;
  }
  const known = remembered();
  if (known) return known;
  if (session.kind === 'unknown') return null;
  throw new Error('Première ouverture sur ce poste : une connexion au serveur est nécessaire.');
}

async function registerOfflineCache() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  try {
    await navigator.serviceWorker.register('./sw.js', { scope: './' });
    await navigator.serviceWorker.ready;
    state.offlineReady = true;
    if (state.tab === 'sync') renderSync();
  } catch (error) { console.warn('[encaissement] réouverture sans réseau indisponible :', error.message); }
}

async function start() {
  document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
  try {
    state.live = await resolveMode();
    if (state.live) {
      memoryPrefix = `encaissement:live:${state.live.database}:`;
      store = await createStore('house-encaissement-' + state.live.database.toLowerCase());
      const cached = await store.getMeta('catalog');
      if (cached) applyCatalog(cached);
      else {
        applyCatalog(await readBootstrap().then(async (data) => { await store.putMeta('catalog', data); return data; }));
      }
      state.cart = memory.get('cart', null) || emptyCart();
      state.simulatedOffline = false;
    } else {
      store = await createStore();
    }
  } catch (error) {
    view.innerHTML = `<div class="card" role="alert"><b>Caisse indisponible sur ce poste.</b><p class="small" style="margin-top:6px">${esc(error.message)} N’encaissez pas sur ce poste tant que ce message s’affiche : les ventes ne seraient pas conservées.</p></div>`;
    return;
  }
  navigator.storage?.persist?.().catch(() => {});
  const sage = state.live ? liveSage : createMockSage({
    store, isOnline,
    getScenario: () => state.scenario,
    clearScenario: () => { state.scenario = 'normal'; memory.set('scenario', 'normal'); },
  });
  engine = createSyncEngine({
    store, sage, isOnline,
    // Plusieurs onglets ouverts : un seul envoie à la fois.
    lock: (fn) => (navigator.locks ? navigator.locks.request('encaissement-sync-' + (state.live?.database || 'demo'), fn) : fn()),
    onChange: async ({ syncing }) => { state.syncing = syncing; await reload(); refreshAfterSync(); },
    onBlocked: (error) => { state.blockedReason = error.message; if (error.auth) state.authNeeded = true; else state.connectorOk = false; },
  });
  await reload();
  render();
  registerOfflineCache();
  if (state.live) {
    await probe();
    setInterval(probe, 20_000);
  } else {
    if (isOnline()) engine.run();
    setInterval(() => { if (isOnline() && !engine.running) engine.run(); }, 30_000);
  }
}

start();
