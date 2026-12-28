// Onglet DOCK de House Store : transferts d'articles entre dépôts (Normandie ↔ Magenta…).
// Préparateur : crée le bon, scanne ce qu'il charge, expédie. Récepteur : scanne ce qu'il décharge.
// Quand tout correspond, « Valider le transfert » crée le Mouvement de transfert Sage (API /api/dock, serveur).
import { esc, fmtQty, frDateTime, toast, beep, openScanner, confirmBox, modal } from './common.js';

async function dockApi(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/dock${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(json.error || `Erreur ${res.status}`); e.body = json; e.status = res.status; throw e; }
  return json;
}

const STATUS_CHIP = { preparing: 'blue', in_transit: 'amber', receiving: 'amber', sending: 'dark', done: 'green', uncertain: 'red', cancelled: '' };
const STATE = {
  ok: { label: 'Conforme', cls: 'ok', icon: 'fa-circle-check' },
  pending: { label: 'À recevoir', cls: 'pending', icon: 'fa-clock-rotate-left' },
  missing: { label: 'Manquant', cls: 'missing', icon: 'fa-triangle-exclamation' },
  extra: { label: 'En trop', cls: 'extra', icon: 'fa-triangle-exclamation' },
  unexpected: { label: 'Non prévu', cls: 'extra', icon: 'fa-xmark' },
};
const STEPS = ['Préparation', 'Transit', 'Réception', 'Sage'];
const stepIndex = (s) => ({ preparing: 0, in_transit: 1, receiving: 2, sending: 3, uncertain: 3, done: 3 }[s] ?? 0);
const cap = (s) => String(s || '').charAt(0) + String(s || '').slice(1).toLowerCase();

export function createDockTab({ view }) {
  const state = { active: false, me: null, list: [], loading: false, error: '', current: null, stock: {}, busy: false, showDone: false, filter: '', q: '', from: (() => { try { return localStorage.getItem('dock.from') || ''; } catch { return ''; } })() };
  let timer = null;

  const load = async () => {
    try {
      if (!state.me) state.me = await dockApi('/me');
      if (state.current) {
        const fresh = await dockApi(`/transfers/${state.current.transfer.id}`);
        if (!state.busy) state.current = fresh;
      } else {
        state.list = (await dockApi(`/transfers${state.showDone ? '?all=1' : ''}`)).transfers;
      }
      state.error = '';
    } catch (e) { state.error = e.message; }
    state.loading = false;
    render();
  };

  // ── Rendu ─────────────────────────────────────────────────────────────────
  // Le champ de scan n'est jamais recréé tant que le bon reste scannable : une douchette qui envoie
  // plusieurs codes à la suite ne perd aucun caractère pendant le rafraîchissement de la liste.
  function render() {
    if (!state.active) return;
    if (!state.current) { view.innerHTML = listHtml(); return; }
    const { transfer: t, actions: a } = state.current;
    const canScan = a.prepare || a.receive;
    const key = `${t.id}:${canScan ? 'scan' : 'view'}`;
    let shell = view.querySelector('[data-dock-shell]');
    const fresh = shell?.dataset.dockShell !== key;
    if (fresh) {
      view.innerHTML = `<section class="stack dock" data-dock-shell="${esc(key)}">
        <div class="row between"><button class="btn soft sm" data-dock="back"><i class="fa-solid fa-arrow-left"></i> Transferts</button><span data-dock-mode></span></div>
        <div data-dock-top class="stack"></div>
        ${canScan ? `<form class="dock-scanbar" data-dock-form="scan">
          <input id="dockScan" class="field" placeholder="Scanner ou saisir une référence" autocomplete="off" autocapitalize="characters" enterkeyhint="done" aria-label="Code article">
          <button type="button" class="btn soft square" data-dock="camera" aria-label="Scanner avec la caméra"><i class="fa-solid fa-barcode"></i></button>
          <button class="btn primary square" aria-label="Ajouter l’article saisi"><i class="fa-solid fa-plus"></i></button>
        </form>` : ''}
        <div data-dock-body class="stack"></div>
      </section>`;
      shell = view.querySelector('[data-dock-shell]');
    }
    const parts = detailParts();
    shell.querySelector('[data-dock-mode]').innerHTML = modeChip();
    shell.querySelector('[data-dock-top]').innerHTML = parts.top;
    shell.querySelector('[data-dock-body]').innerHTML = parts.body;
    if (fresh && canScan) shell.querySelector('#dockScan')?.focus({ preventScroll: true });
  }

  const modeChip = () => !state.me ? '' : state.me.mode === 'demo'
    ? '<span class="chip amber" title="Aucune écriture dans Sage">Démo</span>'
    : state.me.mode === 'test'
      ? `<span class="chip amber" title="Pièces et stocks de la base de test, pas de la production">Test ${esc(state.me.database)}</span>`
      : `<span class="chip green">Sage ${esc(state.me.database)}</span>`;

  function card(t) {
    const progress = ['receiving', 'in_transit'].includes(t.status) ? ` · reçu ${fmtQty(t.totalReceived)}/${fmtQty(t.totalSent)}` : ` · ${fmtQty(t.totalSent)} unité(s)`;
    return `<button class="dock-card" data-dock="open" data-id="${esc(t.id)}">
      <div class="row between"><b>${esc(t.number)}</b><span class="chip ${STATUS_CHIP[t.status] || ''}">${esc(t.statusLabel)}</span></div>
      <div class="dock-route">${esc(cap(t.from))} <span class="dock-arrow">→</span> ${esc(cap(t.to))}</div>
      <div class="muted small">${t.articles} article(s)${progress}${t.piece ? ` · <b>${esc(t.piece)}</b>` : ''} · ${esc(frDateTime(t.shippedAt || t.createdAt))}</div>
    </button>`;
  }

  // Filtres de la liste : un onglet par étape, « À réceptionner » en tête (bons expédiés).
  const FILTERS = [
    { key: 'receive', title: 'À réceptionner', fn: (t) => ['in_transit', 'receiving'].includes(t.status), icon: 'fa-truck-ramp-box' },
    { key: 'prepare', title: 'En préparation', fn: (t) => t.status === 'preparing', icon: 'fa-box-open' },
    { key: 'check', title: 'À vérifier', fn: (t) => ['sending', 'uncertain'].includes(t.status), icon: 'fa-circle-exclamation' },
    { key: 'done', title: 'Terminés', fn: (t) => ['done', 'cancelled'].includes(t.status), icon: 'fa-circle-check' },
  ];
  const currentFilter = () => {
    if (state.filter) return FILTERS.find((f) => f.key === state.filter);
    return FILTERS.find((f) => f.key !== 'done' && state.list.some(f.fn)) || FILTERS[0];
  };
  function listRowsHtml() {
    const f = currentFilter();
    const q = state.q.trim().toUpperCase().replace(/\s+/g, '');
    const rows = state.list.filter(f.fn).filter((t) => !q || [t.number, t.piece, t.from, t.to, t.reference].some((v) => String(v || '').toUpperCase().replace(/\s+/g, '').includes(q)));
    if (state.loading && !state.list.length) return '<div class="empty"><i class="fa-solid fa-spinner fa-spin"></i>Chargement…</div>';
    if (!rows.length) return `<div class="empty"><i class="fa-solid ${f.icon}"></i>${q ? 'Aucun bon ne correspond.' : `Aucun bon ${f.title.toLowerCase()}.`}</div>`;
    return `<h3 class="dock-group"><i class="fa-solid ${f.icon}"></i> ${f.title} <span class="muted">(${rows.length})</span></h3>${rows.map(card).join('')}`;
  }

  function listHtml() {
    const depots = state.me?.depots || [];
    // Dépôt de départ retenu sur l'appareil (un préparateur part presque toujours du même dépôt).
    // Par défaut le premier dépôt (Normandie). Le couple principal = les deux premiers dépôts (Normandie ⇄ Magenta) :
    // depuis l'un, le gros bouton va vers l'autre ; les autres dépôts (Expo MA, Dégriffés…) restent en boutons secondaires.
    const from = depots.includes(state.from) ? state.from : (depots[0] || '');
    const [a, b] = depots;
    const partner = from === a ? b : from === b ? a : a;
    const dests = [partner, ...depots.filter((d) => d !== from && d !== partner)].filter((d) => d && d !== from);
    const dis = state.busy ? ' disabled' : '';
    const cur = currentFilter();
    const tabs = FILTERS.map((f) => {
      const n = state.list.filter(f.fn).length;
      return `<button class="dock-filter${f.key === cur.key ? ' on' : ''}" data-dock="filter" data-filter="${f.key}"><i class="fa-solid ${f.icon}"></i> ${f.title}${f.key !== 'done' || state.showDone ? ` <span class="dock-count">${n}</span>` : ''}</button>`;
    }).join('');
    const body = `<div class="dock-filters" role="tablist">${tabs}</div>
      <input class="field" type="search" data-dock-search placeholder="Rechercher : DK-2026-…, MT…, dépôt" value="${esc(state.q)}" autocomplete="off">
      <div data-dock-list>${listRowsHtml()}</div>`;
    return `<section class="stack dock">
      <div class="row between"><h2 class="dock-title"><i class="fa-solid fa-truck-ramp-box"></i> DOCK · Transferts</h2>${modeChip()}</div>
      ${state.error ? `<div class="card warn" role="alert">${esc(state.error)}</div>` : ''}
      ${state.me && !state.me.canCreate ? '' : `<div class="card stack">
        <span class="lbl">Nouveau transfert · dépôt de départ</span>
        <div class="dock-filters">${depots.map((d) => `<button class="dock-filter${d === from ? ' on' : ''}" data-dock="from" data-depot="${esc(d)}"><i class="fa-solid fa-warehouse"></i> ${esc(cap(d))}</button>`).join('')}</div>
        ${from ? `<div class="dock-quick">${dests.slice(0, 1).map((to) => `<button class="btn primary" data-dock="new" data-from="${esc(from)}" data-to="${esc(to)}"${dis}><i class="fa-solid fa-truck-ramp-box"></i> Transférer vers ${esc(cap(to))}</button>`).join('')}</div>
          ${dests.length > 1 ? `<span class="lbl">Autre destination</span><div class="dock-quick">${dests.slice(1).map((to) => `<button class="btn soft" data-dock="new" data-from="${esc(from)}" data-to="${esc(to)}"${dis}>Vers ${esc(cap(to))}</button>`).join('')}</div>` : ''}`
          : '<p class="muted small">Choisissez le dépôt d’où partent les articles.</p>'}
      </div>`}
      ${body}
    </section>`;
  }

  function lineHtml(r, t, a) {
    const preparing = t.status === 'preparing';
    const st = STATE[r.state] || STATE.pending;
    const stock = state.stock[r.ref]?.[t.from];
    const short = preparing && stock !== undefined && r.sent > stock;
    const editable = a.prepare || a.receive;
    const qty = preparing ? r.sent : r.received;
    return `<article class="dock-line ${preparing ? '' : st.cls}">
      <div class="grow"><span class="tag">${esc(r.ref)}</span> <b>${esc(r.name || '')}</b>
        ${preparing ? (stock !== undefined ? `<div class="small ${short ? 'dock-warn' : 'muted'}">Stock ${esc(cap(t.from))} : ${fmtQty(stock)}${short ? ' — insuffisant' : ''}</div>` : '')
          : `<div class="small dock-state"><i class="fa-solid ${st.icon}"></i> ${t.status === 'done' && r.state === 'missing' && r.received === 0 ? 'Non reçu' : st.label}${r.diff && r.state !== 'pending' && r.state !== 'unexpected' ? ` (${r.diff > 0 ? '+' : ''}${fmtQty(r.diff)})` : ''}${t.status === 'done' && r.state === 'missing' ? ` · reste à ${esc(cap(t.from))}` : ''}</div>`}
      </div>
      ${preparing ? '' : `<div class="dock-qty"><span class="muted small">Envoyé</span><b>${fmtQty(r.sent)}</b></div>`}
      <div class="dock-qty"><span class="muted small">${preparing ? 'Quantité' : 'Reçu'}</span>
        ${editable ? `<button class="dock-num" data-dock="qty" data-ref="${esc(r.ref)}" aria-label="Modifier la quantité de ${esc(r.ref)}">${fmtQty(qty)}</button>` : `<b>${fmtQty(qty)}</b>`}
      </div>
      ${editable ? `<div class="dock-pm"><button data-dock="minus" data-ref="${esc(r.ref)}" aria-label="Retirer 1 ${esc(r.ref)}"${qty <= 0 ? ' disabled' : ''}>−</button><button data-dock="plus" data-ref="${esc(r.ref)}" aria-label="Ajouter 1 ${esc(r.ref)}">+</button></div>` : ''}
    </article>`;
  }

  function detailParts() {
    const { transfer: t, compare: c, actions: a } = state.current;
    const step = stepIndex(t.status);
    const canScan = a.prepare || a.receive;
    const order = { missing: 0, extra: 0, unexpected: 0, pending: 1, ok: 2 };
    const rows = t.status === 'preparing' ? c.rows : [...c.rows].sort((x, y) => order[x.state] - order[y.state]);
    const dis = state.busy ? ' disabled' : '';
    const banner = t.status === 'done'
      ? `<div class="dock-done"><i class="fa-solid fa-circle-check"></i><div><b>${esc(t.piece)}</b><span>Mouvement de transfert créé${t.forced ? ' sur les quantités reçues' : ''}</span></div></div>`
      : t.status === 'uncertain' ? `<div class="card warn" role="alert"><b>Résultat Sage à vérifier.</b> ${esc(t.sageError || '')}${t.piece ? ` Pièce : <b>${esc(t.piece)}</b>.` : ''} Ne recréez pas le transfert à la main avant vérification.</div>`
      : t.status === 'sending' ? '<div class="card warn"><i class="fa-solid fa-spinner fa-spin"></i> Envoi à Sage en cours…</div>'
      : t.status === 'cancelled' ? '<div class="card warn">Bon annulé.</div>'
      : t.sageError ? `<div class="card warn" role="alert">Dernier refus Sage : ${esc(t.sageError)}</div>` : '';
    const hint = !canScan ? '' : t.status === 'preparing' ? `Scannez chaque article chargé au départ de ${esc(cap(t.from))}.`
      : a.receive ? `Scannez chaque article déchargé à ${esc(cap(t.to))}.` : '';
    const buttons = [
      a.ship && `<button class="btn primary block" data-dock="ship"${dis}><i class="fa-solid fa-paper-plane"></i> Expédier vers ${esc(cap(t.to))}</button>`,
      a.validate && `<button class="btn primary block" data-dock="validate"${dis}><i class="fa-solid fa-file-circle-check"></i> Valider le transfert</button>`,
      a.force && `<button class="btn amber block" data-dock="force"${dis}><i class="fa-solid fa-scale-balanced"></i> Valider sur les quantités reçues</button>`,
      a.retry && t.status === 'uncertain' && `<button class="btn amber block" data-dock="retry"${dis}><i class="fa-solid fa-clock-rotate-left"></i> Relancer la vérification Sage</button>`,
      a.reopen && `<button class="btn soft block" data-dock="reopen"${dis}>Rouvrir en préparation</button>`,
      a.cancel && `<button class="btn danger block" data-dock="cancel"${dis}>Annuler le bon</button>`,
    ].filter(Boolean).join('');
    const gaps = c.missing + c.extra + c.unexpected;
    const top = `<div class="card stack">
        <div class="row between"><h2 class="dock-title">${esc(t.number)}</h2><span class="chip ${STATUS_CHIP[t.status] || ''}">${esc(t.statusLabel)}</span></div>
        <div class="dock-route big">${esc(cap(t.from))} <span class="dock-arrow">→</span> ${esc(cap(t.to))}</div>
        <ol class="dock-steps">${STEPS.map((label, i) => `<li class="${i < step || t.status === 'done' ? 'done' : i === step ? 'on' : ''}">${label}</li>`).join('')}</ol>
        <div class="muted small">Créé par ${esc(t.createdBy)} · ${esc(frDateTime(t.createdAt))}${t.shippedBy ? ` · expédié par ${esc(t.shippedBy)}` : ''}${t.receivedBy ? ` · reçu par ${esc(t.receivedBy)}` : ''}</div>
      </div>${banner}`;
    const body = `${canScan ? `<div class="muted small">${hint}</div>` : ''}
      ${t.status !== 'preparing' && t.lines.length ? `<div class="dock-kpis">
          <div><b>${c.ok}</b><span>conformes</span></div><div><b>${c.pending}</b><span>à recevoir</span></div>
          <div class="${gaps ? 'warn' : ''}"><b>${gaps}</b><span>écarts</span></div><div><b>${fmtQty(c.totalReceived)}/${fmtQty(c.totalSent)}</b><span>unités</span></div>
        </div>` : ''}
      <div class="stack">${rows.length ? rows.map((r) => lineHtml(r, t, a)).join('') : '<div class="empty"><i class="fa-solid fa-barcode"></i>Aucun article scanné.</div>'}</div>
      ${t.status === 'receiving' && !c.matches && !a.force ? '<div class="muted small">Le transfert pourra être validé quand toutes les lignes seront conformes. En cas d’écart réel, la direction peut valider sur les quantités reçues.</div>' : ''}
      <div class="stack dock-actions">${buttons}</div>`;
    return { top, body };
  }

  // ── Actions ───────────────────────────────────────────────────────────────
  const act = async (fn, okMsg) => {
    state.busy = true; render();
    try { const data = await fn(); if (data?.transfer) state.current = data; if (okMsg) toast(okMsg(data)); }
    catch (e) {
      if (e.body?.transfer) state.current = { transfer: e.body.transfer, compare: e.body.compare, actions: e.body.actions };
      toast(e.message, 'err');
    } finally { state.busy = false; render(); }
  };

  // Scans traités un par un, dans l'ordre d'arrivée (douchette rapide).
  let scanQueue = Promise.resolve();
  const scanCode = (raw) => { scanQueue = scanQueue.then(() => scanOne(raw)); return scanQueue; };
  async function scanOne(raw) {
    const code = String(raw || '').trim().toUpperCase();
    if (!code || !state.current) return;
    const t = state.current.transfer;
    const known = t.lines.find((l) => l.ref === code); // déjà sur le bon : pas de recherche Sage
    try {
      let ref = known?.ref; let name = known?.name;
      if (!known) {
        const art = await dockApi(`/article?code=${encodeURIComponent(code)}`);
        if (art.blocked) { beep(false); toast(`${art.ref} : ${art.blocked}`, 'err'); return; }
        ref = art.ref; name = art.name;
        state.stock[art.ref] = art.stock;
      }
      state.current = await dockApi(`/transfers/${t.id}/scan`, { method: 'POST', body: { ref, name, delta: 1 } });
      render();
      beep(true);
      const line = state.current.transfer.lines.find((l) => l.ref === ref);
      if (line && t.status !== 'preparing' && line.sent === 0) toast(`${ref} n’était pas prévu sur ce bon.`, 'err');
    } catch (e) { beep(false); toast(e.message, 'err'); }
  }

  function askQuantity(ref) {
    const t = state.current.transfer;
    const line = t.lines.find((l) => l.ref === ref);
    const side = t.status === 'preparing' ? 'sent' : 'received';
    const m = modal({
      title: `${esc(ref)} · ${side === 'sent' ? 'quantité envoyée' : 'quantité reçue'}`,
      body: `<p class="muted">${esc(line?.name || '')}</p><input id="dockQty" class="field" type="number" inputmode="decimal" min="0" step="any" value="${esc(line?.[side] ?? 0)}" aria-label="Quantité">`,
      foot: '<button class="btn soft" data-close>Annuler</button><button class="btn primary" data-ok>Enregistrer</button>',
    });
    const input = m.el.querySelector('#dockQty');
    input.select();
    const ok = () => { const v = Number(input.value); m.close(); act(() => dockApi(`/transfers/${t.id}/scan`, { method: 'POST', body: { ref, delta: v, set: true } })); };
    m.el.querySelector('[data-ok]').addEventListener('click', ok);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
  }

  const create = (from, to) => act(() => dockApi('/transfers', { method: 'POST', body: { from, to } }), (d) => `${d.transfer.number} créé.`);

  // Recherche : seule la liste est redessinée, le champ garde le focus.
  view.addEventListener('input', (e) => {
    if (!state.active || !e.target.matches('[data-dock-search]')) return;
    state.q = e.target.value;
    const list = view.querySelector('[data-dock-list]');
    if (list) list.innerHTML = listRowsHtml();
  });

  view.addEventListener('submit', (e) => {
    if (!state.active || !e.target.matches('[data-dock-form="scan"]')) return;
    e.preventDefault();
    const input = e.target.querySelector('#dockScan');
    const code = input.value; input.value = '';
    scanCode(code);
  });

  view.addEventListener('click', async (e) => {
    if (!state.active) return;
    const b = e.target.closest('[data-dock]');
    if (!b || b.disabled) return;
    const what = b.dataset.dock;
    const t = state.current?.transfer;
    if (what === 'open') { try { state.current = await dockApi(`/transfers/${b.dataset.id}`); render(); } catch (err) { toast(err.message, 'err'); } }
    else if (what === 'back') { state.current = null; state.stock = {}; render(); load(); }
    else if (what === 'new') create(b.dataset.from, b.dataset.to);
    else if (what === 'from') {
      state.from = b.dataset.depot;
      try { localStorage.setItem('dock.from', state.from); } catch { /* stockage indisponible */ }
      render();
    }
    else if (what === 'filter') {
      state.filter = b.dataset.filter;
      // L'historique complet n'est chargé qu'à l'ouverture de « Terminés ».
      if (state.filter === 'done' && !state.showDone) { state.showDone = true; load(); } else render();
    }
    else if (what === 'camera') openScanner({ title: t.status === 'preparing' ? 'Préparation' : 'Réception', continuous: true, onCode: (code) => scanCode(code) });
    else if (what === 'qty') askQuantity(b.dataset.ref);
    else if (what === 'plus' || what === 'minus') act(() => dockApi(`/transfers/${t.id}/scan`, { method: 'POST', body: { ref: b.dataset.ref, delta: what === 'plus' ? 1 : -1 } }));
    else if (what === 'ship') {
      const units = t.lines.reduce((s, l) => s + l.sent, 0);
      if (await confirmBox({ title: 'Expédier le bon', html: `<p><b>${t.lines.length}</b> article(s), <b>${fmtQty(units)}</b> unité(s) vers <b>${esc(cap(t.to))}</b>.</p><p class="muted">Le bon ne pourra plus être modifié au départ. Rien n’est encore écrit dans Sage.</p>`, okLabel: 'Expédier' }))
        act(() => dockApi(`/transfers/${t.id}/ship`, { method: 'POST', body: {} }), () => 'Bon expédié : le dépôt de destination est prévenu.');
    } else if (what === 'validate' || what === 'force' || what === 'retry') {
      const force = what === 'force';
      const html = what === 'retry' ? '<p>Le serveur renvoie la même demande à Sage : si la pièce existe déjà, elle est simplement retrouvée.</p>'
        : `<p>Créer le <b>mouvement de transfert</b> ${esc(cap(t.from))} → ${esc(cap(t.to))} dans Sage ${esc(state.me?.database || '')}${force ? ' <b>sur les quantités reçues</b> (écarts acceptés)' : ''} ?</p>`;
      if (await confirmBox({ title: what === 'retry' ? 'Relancer Sage' : 'Valider le transfert', html, okLabel: what === 'retry' ? 'Relancer' : 'Créer le transfert', okClass: force ? 'amber' : 'primary' }))
        act(() => dockApi(`/transfers/${t.id}/validate`, { method: 'POST', body: { force } }), (d) => `Transfert ${d.transfer.piece} créé.`);
    } else if (what === 'reopen') {
      if (await confirmBox({ title: 'Rouvrir le bon', html: '<p>Le bon revient en préparation et les quantités reçues sont remises à zéro.</p>', okLabel: 'Rouvrir', okClass: 'amber' }))
        act(() => dockApi(`/transfers/${t.id}/reopen`, { method: 'POST', body: {} }));
    } else if (what === 'cancel') {
      if (await confirmBox({ title: 'Annuler le bon', html: '<p>Le bon sera annulé. Aucun transfert ne sera créé dans Sage.</p>', okLabel: 'Annuler le bon', okClass: 'danger' }))
        act(() => dockApi(`/transfers/${t.id}/cancel`, { method: 'POST', body: {} }), () => 'Bon annulé.');
    }
  });

  return {
    open() {
      state.active = true; state.loading = true; render(); load();
      clearInterval(timer);
      // L'autre dépôt travaille sur le même bon : rafraîchissement régulier.
      timer = setInterval(() => { if (state.active && !document.hidden && !state.busy && !document.querySelector('.overlay')) load(); }, 15000);
    },
    close() { state.active = false; clearInterval(timer); },
    render,
  };
}
