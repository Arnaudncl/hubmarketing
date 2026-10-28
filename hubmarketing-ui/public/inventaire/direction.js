// Back office direction (/inventaire/direction) :
//  - Demande d'inventaire : dépôt + catégorie(s) (familles Sage), fournisseur(s) principal(aux) ou références.
//  - Contrôle d'un comptage : écart, stock Sage actuel, ventes et achats par référence, alertes.
//  - Validation vers Sage (droit inventory.validate) : les lignes avec alerte doivent être tranchées une à une.
//  - Ajouts de quantité des vendeurs (AJ-…) : rapport achats/ventes, PU HT manquant, coloris, entrée de stock Sage.
import {
  api, esc, fmtF, fmtInt, fmtQty, signed, frDate, frDateTime, toast, ensureSession, logout, modal, confirmBox, $,
} from './common.js';
import { ADD_STATUS_TONE, createAdditionDecisions, decisionButtons, modeLabel, controlText, validateAddition, rejectAddition, needsSageService, sageUnavailableText } from './additions-ui.js';

const state = {
  me: null,
  list: [],
  additions: [],
  addReview: null,
  filter: 'todo',
  selected: null, // id de l'inventaire affiché
  review: null,
  decisions: {},
  rowFilter: 'gaps',
  rowQuery: '',
  recount: new Set(),
  sage: null,
  form: null,
  refData: { families: null, suppliers: null },
};
const main = $('#main');
const addDec = createAdditionDecisions();
const can = (p) => state.me?.permissions.includes(p);
const STATUS_TONE = { open: 'blue', submitted: 'amber', validated: 'green', partial: 'amber', rejected: 'red', cancelled: '' };
const chip = (s, label) => `<span class="chip ${STATUS_TONE[s] ?? ''}">${esc(label || s)}</span>`;
const scopeLabel = (inv) => {
  const t = state.me?.scopeTypes?.[inv.scope?.type] || '';
  if (inv.scope?.type === 'free') return t;
  const vals = (inv.scope?.labels?.length ? inv.scope.labels : inv.scope?.values || []);
  return `${t} · ${vals.slice(0, 4).join(', ')}${vals.length > 4 ? ` +${vals.length - 4}` : ''}`;
};
const DOC_TYPES = { '0-3': 'BL', '0-6': 'Facture', '0-7': 'Facture compta.', '3-30': 'Ticket caisse', '1-12': 'Commande', '1-13': 'BL achat', '1-16': 'Facture achat', '1-17': 'Facture achat' };

$('#btnLogout').addEventListener('click', logout);
$('#btnNew').addEventListener('click', () => openForm());
$('#statusFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  state.filter = b.dataset.f;
  document.querySelectorAll('#statusFilter button').forEach((x) => x.classList.toggle('on', x === b));
  renderList();
});

// ── Liste des inventaires ────────────────────────────────────────────────────
async function refreshList() {
  try {
    const [inv, add] = await Promise.all([api('/'), api('/additions').catch(() => ({ rows: state.additions }))]);
    state.list = inv.rows;
    state.additions = add.rows;
  } catch (e) { toast(e.message, 'err'); }
  renderList();
}
function renderList() {
  const groups = { todo: ['submitted', 'partial'], open: ['open'], done: ['validated', 'rejected', 'cancelled'] };
  // Inventaires et ajouts de quantité dans la même liste, du plus récent au plus ancien.
  const all = [...state.list, ...state.additions].sort((a, b) => String(b.submittedAt || b.createdAt).localeCompare(String(a.submittedAt || a.createdAt)));
  const rows = all.filter((r) => groups[state.filter].includes(r.status));
  document.querySelectorAll('#statusFilter button').forEach((b) => {
    const n = all.filter((r) => groups[b.dataset.f].includes(r.status)).length;
    b.textContent = `${{ todo: 'À traiter', open: 'En cours', done: 'Clos' }[b.dataset.f]}${n ? ` (${n})` : ''}`;
  });
  $('#list').innerHTML = rows.length ? rows.map((inv) => (inv.kind === 'addition' ? `
    <button class="inv${inv.id === state.selected ? ' on' : ''}" data-id="${esc(inv.id)}" data-kind="addition">
      <div class="row between"><span class="tag">${esc(inv.number)}</span><span class="chip ${ADD_STATUS_TONE[inv.status] ?? ''}">${esc(inv.statusLabel)}</span></div>
      <div style="font-weight:600;margin-top:4px" class="ellipsis">${esc(inv.depot)} · Ajout de quantité${/TEST/.test(inv.database) ? ` · <span style="color:#b45309">${esc(inv.database)}</span>` : ''}${inv.noPu ? ` · <span style="color:var(--red)">${inv.noPu} sans PU HT</span>` : ''}</div>
      <div class="muted small">${inv.lines} article(s) · +${fmtQty(inv.qty)} · par ${esc(inv.createdBy)}</div>
      <div class="muted small">${frDateTime(inv.createdAt)}</div>
    </button>` : `
    <button class="inv${inv.id === state.selected ? ' on' : ''}" data-id="${esc(inv.id)}">
      <div class="row between"><span class="tag">${esc(inv.number)}</span>${chip(inv.status, inv.statusLabel)}</div>
      <div style="font-weight:600;margin-top:4px" class="ellipsis">${esc(inv.depot)} · ${esc(scopeLabel(inv))}</div>
      <div class="muted small">${inv.counted}/${inv.lines} compté(s)${inv.submittedBy ? ` · envoyé par ${esc(inv.submittedBy)}` : ` · ${esc(inv.createdBy)}`}</div>
      <div class="muted small">${frDateTime(inv.submittedAt || inv.createdAt)}</div>
    </button>`)).join('') : '<div class="empty small"><i class="fa-regular fa-folder-open"></i>Aucun inventaire.</div>';
}
$('#list').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]');
  if (b) (b.dataset.kind === 'addition' ? openAddReview(b.dataset.id) : openReview(b.dataset.id));
});

// ── Rapport d'un ajout de quantité ───────────────────────────────────────────
async function openAddReview(id) {
  if (state.addReview?.addition?.id !== id) addDec.reset();
  state.selected = id;
  state.form = null;
  state.review = null;
  renderList();
  main.innerHTML = '<div class="empty"><i class="fa-solid fa-spinner fa-spin"></i>Contrôle en cours : stock Sage, PU HT, achats et ventes…</div>';
  try {
    state.addReview = await api(`/additions/${id}/review`);
    renderAddReview();
  } catch (e) {
    main.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(e.message)}</div>`;
  }
}
function renderAddReview() {
  const rv = state.addReview;
  const { addition: add, totals, reportingEnabled } = rv;
  const editable = ['submitted', 'partial'].includes(add.status);
  const und = addDec.undecided(rv).length;
  const apply = addDec.apply(rv);
  const chosen = addDec.chosen(rv);
  // Le service d'ajustement doit écrire dans la base de l'ajout (HOUSE ou HOUSE_TEST).
  const sageOk = !!(rv.sage?.ok && !rv.sage.mismatch);
  main.innerHTML = `<div class="stack">
    <div class="card">
      <div class="row between wrap" style="align-items:flex-start">
        <div class="grow"><div class="row wrap"><span class="tag">${esc(add.number)}</span><span class="chip ${ADD_STATUS_TONE[add.status] ?? ''}">${esc(add.statusLabel)}</span><span class="chip ${/TEST/.test(add.database) ? 'amber' : ''}"><i class="fa-solid fa-database"></i> ${esc(add.database)}</span></div>
          <h2 class="title" style="margin-top:6px">${esc(add.depot)} · Ajout de quantité</h2>
          <div class="muted small">Saisi par <b>${esc(add.createdBy)}</b> le ${frDateTime(add.createdAt)}${add.validatedAt ? ` · traité par ${esc(add.validatedBy)} le ${frDateTime(add.validatedAt)}` : ''}</div>
          ${add.comment ? `<div class="small" style="margin-top:6px"><i class="fa-regular fa-message"></i> ${esc(add.comment)}</div>` : ''}
          ${add.closedReason ? `<div class="small" style="margin-top:6px;color:var(--red)">Motif : ${esc(add.closedReason)}</div>` : ''}
        </div>
        <div class="row wrap no-print"><button class="btn soft sm" data-act="add-refresh"><i class="fa-solid fa-rotate"></i> Actualiser</button></div>
      </div>
    </div>
    <div class="kpis">
      <div class="kpi"><span>Articles</span><b>${fmtInt(totals.lines)}</b></div>
      <div class="kpi"><span>Quantité ajoutée</span><b style="color:#047857">+${fmtQty(totals.qty)}</b></div>
      <div class="kpi"><span>Valeur au PU HT</span><b>${fmtF(totals.value)}</b></div>
      <div class="kpi ${totals.noPu ? 'warn' : ''}"><span>Sans PU HT</span><b>${fmtInt(totals.noPu)}</b></div>
      <div class="kpi ${und ? 'warn' : ''}"><span>Alertes à trancher</span><b>${fmtInt(und)}</b></div>
    </div>
    ${!reportingEnabled ? '<div class="card warn small">Base de reporting indisponible : contrôle achats/ventes non fait.</div>' : ''}
    ${editable && can('inventory.validate') && !sageOk && needsSageService(rv) ? `<div class="card warn small"><i class="fa-solid fa-triangle-exclamation"></i> <b>Ajout automatique impossible sur ${esc(add.database)}</b> : ${esc(sageUnavailableText(add.database))}</div>` : ''}
    ${totals.noPu ? `<div class="card warn small"><i class="fa-solid fa-triangle-exclamation"></i> <b>${totals.noPu} article(s) sans PU HT</b> : renseignez le prix d'achat dans la fiche article Sage puis actualisez, ou ignorez la ligne.</div>` : ''}
    ${totals.manual ? `<div class="card small"><i class="fa-solid fa-palette"></i> ${totals.manual} article(s) à gamme : saisissez l'entrée de stock dans Sage sur le bon coloris, puis choisissez « Saisi dans Sage ».</div>` : ''}
    <div class="tbl-wrap"><table class="tbl"><thead><tr>
      <th>Article</th><th>Coloris</th><th class="num">Ajouté</th><th class="num">Stock à la saisie</th><th class="num">Stock Sage actuel</th><th class="num">PU HT</th>
      <th title="Achats reçus − ventes, tous dépôts, toutes dates">Contrôle achats / ventes</th><th class="num">Valeur</th><th>→ Sage</th><th>Contrôles</th><th>Décision</th>
    </tr></thead><tbody>${rv.rows.map((r) => {
      const d = addDec.of(r);
      return `<tr class="${r.mode === 'sage' && !d ? 'need' : ''}">
        <td style="min-width:200px"><button class="btn soft sm mono" style="padding:3px 7px" data-act="docs" data-ref="${esc(r.ref)}" title="Ventes et achats de l'article">${esc(r.ref)}</button>
          <div style="margin-top:3px">${esc(r.name)}</div><div class="muted small">${esc(r.family)}${r.note ? ` · ${esc(r.note)}` : ''}</div></td>
        <td>${r.gammeLabel ? `<span class="chip blue">${esc(r.gammeLabel)}</span>` : ''}</td>
        <td class="num pos"><b>+${fmtQty(r.qty)}</b></td>
        <td class="num">${fmtQty(r.gammeLabel ? (r.gammeStockAtEntry ?? 0) : r.stockAtEntry)}</td>
        <td class="num">${fmtQty(r.gammeLabel ? (r.gammeStockNow ?? 0) : r.stockNow)}</td>
        <td class="num">${r.puHt > 0 ? `${fmtF(r.puHt)}<div class="muted small">${esc(r.puSource)}</div>` : '<span style="color:var(--red);font-weight:600">Manquant</span>'}</td>
        <td class="small" style="min-width:200px">${esc(controlText(r, reportingEnabled))}</td>
        <td class="num">${r.puHt > 0 ? fmtF(r.value) : ''}</td>
        <td class="small">${modeLabel(r)}</td>
        <td><div class="alerts">${r.alerts.map((a) => `<div class="alert-line ${a.level}">${esc(a.text)}</div>`).join('')}</div></td>
        <td>${editable && r.mode !== 'done' ? decisionButtons(r, d, 'data-act') : ''}</td>
      </tr>`;
    }).join('')}</tbody></table></div>
    <div class="card dark row wrap between no-print">
      <div class="small" style="color:#cbd5e1">${editable ? `<b style="color:#fff">${apply.length}</b> entrée(s) Sage prête(s)${und ? ` · <b style="color:#fcd34d">${und} alerte(s) à trancher</b>` : ''} · les lignes sans décision restent en attente` : esc(add.statusLabel)}</div>
      <div class="row wrap">
        ${add.status === 'submitted' && can('inventory.validate') ? '<button class="btn danger sm" data-act="add-reject"><i class="fa-solid fa-xmark"></i> Rejeter</button>' : ''}
        ${editable && can('inventory.validate') ? `<button class="btn primary" data-act="add-validate" ${(apply.length && !sageOk) || und || !chosen.length ? 'disabled' : ''}><i class="fa-solid fa-check-double"></i> Valider et ajuster Sage</button>` : ''}
      </div>
    </div>
  </div>`;
}

// ── Statut du service d'ajustement Sage ──────────────────────────────────────
async function refreshSage() {
  const pill = $('#sagePill');
  try {
    state.sage = await api('/sage-status');
  } catch (e) { state.sage = { ok: false, error: e.message }; }
  const s = state.sage;
  const ok = sageReady();
  pill.className = `sage-pill ${ok ? 'ok' : 'ko'}`;
  pill.innerHTML = `<i class="fa-solid fa-database"></i> ${ok ? `Ajustements → ${esc(s.database)}` : 'Ajustement Sage indisponible'}`;
  pill.title = ok ? `Service ${s.url} · base ${s.database}` : (s.mismatch ? `Le service écrit dans ${s.database}, House Insight lit ${s.readDatabase}` : s.error || '');
}
const sageReady = () => !!(state.sage?.ok && !state.sage.mismatch && !state.sage.scoped);

// ── Nouvelle demande ─────────────────────────────────────────────────────────
function openForm() {
  state.selected = null;
  renderList();
  state.form = state.form || { depot: state.me.depots[0] || '', type: 'family', values: new Set(), labels: {}, refs: '', includeZero: false, blind: true, dueDate: '', note: '', q: '', preview: null };
  renderForm();
}
async function loadRefData(type) {
  const key = type === 'family' ? 'families' : 'suppliers';
  if (state.refData[key]) return;
  try {
    state.refData[key] = (await api(`/${key}`)).rows;
  } catch (e) { toast(e.message, 'err'); state.refData[key] = []; }
  if (state.form?.type === type) renderPicker();
}
function renderForm() {
  const f = state.form;
  main.innerHTML = `<div class="card stack">
    <h2 class="title"><i class="fa-solid fa-clipboard-list"></i> Demander un inventaire</h2>
    <p class="muted small" style="margin-top:0">Les vendeurs verront la demande sur leur téléphone (page /inventaire) et compteront les articles du périmètre.</p>
    <div class="row wrap" style="align-items:flex-end">
      <div><label class="lbl" for="fDepot">Dépôt</label><select id="fDepot" class="field" style="min-width:180px">${state.me.depots.map((d) => `<option ${d === f.depot ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div>
      <div><label class="lbl">Périmètre</label><div class="seg" role="group" aria-label="Type de périmètre">
        ${[['family', 'fa-layer-group', 'Catégorie'], ['supplier', 'fa-truck', 'Fournisseur'], ['refs', 'fa-barcode', 'Références']].map(([k, ic, l]) => `<button data-act="ftype" data-v="${k}" class="${f.type === k ? 'on' : ''}"><i class="fa-solid ${ic}"></i> ${l}</button>`).join('')}
      </div></div>
    </div>
    <div id="scopeBox"></div>
    <div class="row wrap" style="gap:18px">
      <label class="check"><input type="checkbox" id="fBlind" ${f.blind ? 'checked' : ''}><span><b>Comptage à l’aveugle</b><br><span class="muted small">Le stock Sage n'est pas montré aux vendeurs pendant le comptage.</span></span></label>
      <label class="check"><input type="checkbox" id="fZero" ${f.includeZero ? 'checked' : ''}><span><b>Inclure les articles à stock nul</b><br><span class="muted small">Pour retrouver du stock non enregistré.</span></span></label>
    </div>
    <div class="row wrap">
      <div><label class="lbl" for="fDue">À faire pour le</label><input id="fDue" type="date" class="field" value="${esc(f.dueDate)}"></div>
      <div class="grow"><label class="lbl" for="fNote">Consigne aux vendeurs</label><input id="fNote" class="field" value="${esc(f.note)}" placeholder="ex. Compter aussi la réserve du fond"></div>
    </div>
    <div class="row wrap">
      <button class="btn soft" data-act="preview"><i class="fa-solid fa-eye"></i> Aperçu des articles</button>
      <button class="btn primary" data-act="create"><i class="fa-solid fa-paper-plane"></i> Envoyer la demande aux vendeurs</button>
    </div>
    <div id="previewBox"></div>
  </div>`;
  renderScopeBox();
  renderPreview();
}
function renderScopeBox() {
  const f = state.form;
  const box = $('#scopeBox');
  if (f.type === 'refs') {
    box.innerHTML = `<label class="lbl" for="fRefs">Références (une par ligne, ou séparées par des virgules)</label>
      <textarea id="fRefs" class="field mono" rows="6" placeholder="MOB001&#10;DEC101">${esc(f.refs)}</textarea>`;
    return;
  }
  box.innerHTML = `<div class="row between wrap"><label class="lbl" style="margin:0">${f.type === 'family' ? 'Catégories (familles Sage)' : 'Fournisseurs principaux'} · <span id="selCount">${f.values.size}</span> sélectionné(s)</label>
      <div class="search" style="max-width:280px"><i class="fa-solid fa-magnifying-glass"></i><input id="fQ" class="field" style="padding-top:8px;padding-bottom:8px" placeholder="Filtrer…" value="${esc(f.q)}"></div></div>
    <div class="picker" id="picker" style="margin-top:8px"></div>`;
  $('#fQ').addEventListener('input', (e) => { f.q = e.target.value; renderPicker(); });
  renderPicker();
  loadRefData(f.type);
}
function renderPicker() {
  const f = state.form;
  const box = $('#picker');
  if (!box) return;
  const data = state.refData[f.type === 'family' ? 'families' : 'suppliers'];
  if (!data) { box.innerHTML = '<div class="empty small" style="border:0"><i class="fa-solid fa-spinner fa-spin"></i>Chargement depuis Sage…</div>'; return; }
  const q = f.q.trim().toLowerCase();
  const rows = data.filter((r) => !q || `${r.code} ${r.label}`.toLowerCase().includes(q));
  // Sélection en tête de liste.
  rows.sort((a, b) => Number(f.values.has(b.code)) - Number(f.values.has(a.code)));
  box.innerHTML = rows.slice(0, 400).map((r) => `<label><input type="checkbox" data-code="${esc(r.code)}" data-label="${esc(r.label)}" ${f.values.has(r.code) ? 'checked' : ''}>
    <span class="grow">${esc(r.label || r.code)} <span class="muted small mono">${esc(r.code)}</span></span><span class="chip">${fmtInt(r.articles)} art.</span></label>`).join('')
    || '<div class="empty small" style="border:0">Aucun résultat.</div>';
}
function readForm() {
  const f = state.form;
  f.depot = $('#fDepot').value;
  f.blind = $('#fBlind').checked;
  f.includeZero = $('#fZero').checked;
  f.dueDate = $('#fDue').value;
  f.note = $('#fNote').value;
  if (f.type === 'refs') f.refs = $('#fRefs').value;
  const values = f.type === 'refs' ? f.refs.split(/[\s,;]+/).filter(Boolean) : [...f.values];
  return {
    depot: f.depot, includeZero: f.includeZero, blind: f.blind, dueDate: f.dueDate, note: f.note,
    scope: { type: f.type, values, labels: f.type === 'refs' ? [] : values.map((v) => f.labels[v] || v) },
  };
}
function renderPreview() {
  const p = state.form?.preview;
  const box = $('#previewBox');
  if (!box) return;
  if (!p) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="card ${p.count ? '' : 'warn'}">
    <b>${fmtInt(p.count)} article(s) à compter</b>${p.missing?.length ? ` · <span style="color:var(--red)">${p.missing.length} référence(s) introuvable(s), en sommeil, non suivie(s) ou à stock nul : ${esc(p.missing.slice(0, 15).join(', '))}${p.missing.length > 15 ? '…' : ''}</span>` : ''}
    ${p.sample?.length ? `<div class="tbl-wrap" style="margin-top:10px;max-height:300px"><table class="tbl"><thead><tr><th>Réf.</th><th>Désignation</th><th>Famille</th><th>Fournisseur</th><th class="num">Stock Sage</th></tr></thead><tbody>
      ${p.sample.map((a) => `<tr><td class="mono">${esc(a.ref)}</td><td>${esc(a.name)}</td><td>${esc(a.family || '')}</td><td>${esc(a.supplier || '')}</td><td class="num">${fmtQty(a.stock)}</td></tr>`).join('')}
    </tbody></table></div>${p.count > p.sample.length ? `<p class="muted small" style="margin:6px 0 0">… et ${fmtInt(p.count - p.sample.length)} autre(s).</p>` : ''}` : ''}
  </div>`;
}

// ── Contrôle d'un inventaire ─────────────────────────────────────────────────
async function openReview(id) {
  if (state.review?.inventory?.id !== id) { state.decisions = {}; state.recount = new Set(); state.rowFilter = 'gaps'; state.rowQuery = ''; }
  state.selected = id;
  state.form = null;
  renderList();
  main.innerHTML = '<div class="empty"><i class="fa-solid fa-spinner fa-spin"></i>Contrôle en cours : stock Sage, ventes et achats…</div>';
  try {
    state.review = await api(`/${id}/review`);
    renderReview();
  } catch (e) {
    main.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(e.message)}</div>`;
  }
}
const decisionOf = (r) => state.decisions[r.ref] || (r.needsDecision ? '' : 'apply');
const applyRows = () => state.review.rows.filter((r) => r.pushable && decisionOf(r) === 'apply');
const undecidedRows = () => state.review.rows.filter((r) => r.pushable && !decisionOf(r));

function renderReview() {
  const { inventory: inv, totals, reportingEnabled } = state.review;
  const validatable = ['submitted', 'partial'].includes(inv.status);
  const undecided = undecidedRows().length;
  const apply = applyRows();
  main.innerHTML = `<div class="stack">
    <div class="card">
      <div class="row between wrap" style="align-items:flex-start">
        <div class="grow"><div class="row wrap"><span class="tag">${esc(inv.number)}</span>${chip(inv.status, inv.statusLabel)}${inv.blind ? '<span class="chip"><i class="fa-solid fa-eye-slash"></i> À l’aveugle</span>' : ''}</div>
          <h2 class="title" style="margin-top:6px">${esc(inv.depot)} · ${esc(scopeLabel(inv))}</h2>
          <div class="muted small">Demandé par ${esc(inv.createdBy)} le ${frDateTime(inv.createdAt)}${inv.dueDate ? ` · pour le ${frDate(inv.dueDate)}` : ''}${inv.submittedAt ? ` · envoyé par <b>${esc(inv.submittedBy)}</b> le ${frDateTime(inv.submittedAt)}` : ''}${inv.validatedAt ? ` · validé par ${esc(inv.validatedBy)} le ${frDateTime(inv.validatedAt)}` : ''}</div>
          ${inv.note ? `<div class="small" style="margin-top:6px;white-space:pre-line"><i class="fa-regular fa-message"></i> ${esc(inv.note)}</div>` : ''}
          ${inv.closedReason ? `<div class="small" style="margin-top:6px;color:var(--red)">Motif : ${esc(inv.closedReason)}</div>` : ''}
        </div>
        <div class="row wrap no-print">
          <button class="btn soft sm" data-act="refresh"><i class="fa-solid fa-rotate"></i> Actualiser</button>
          <button class="btn soft sm" data-act="history"><i class="fa-solid fa-list"></i> Historique</button>
          <button class="btn soft sm" data-act="csv"><i class="fa-solid fa-file-csv"></i> Export</button>
        </div>
      </div>
    </div>
    <div class="kpis">
      <div class="kpi"><span>Articles comptés</span><b>${fmtInt(totals.counted)}/${fmtInt(totals.lines)}</b></div>
      <div class="kpi"><span>Lignes avec écart</span><b>${fmtInt(totals.withGap)}</b></div>
      <div class="kpi"><span>Surplus / manquants</span><b><span style="color:#047857">+${fmtQty(totals.plusQty)}</span> / <span style="color:var(--red)">${fmtQty(totals.minusQty)}</span></b></div>
      <div class="kpi"><span>Valeur des écarts (coût)</span><b style="color:${totals.gapValue < 0 ? 'var(--red)' : '#047857'}">${fmtF(totals.gapValue)}</b></div>
      <div class="kpi ${undecided ? 'warn' : ''}"><span>Alertes à trancher</span><b>${fmtInt(undecided)}</b></div>
    </div>
    ${!reportingEnabled ? '<div class="card warn small">Base de reporting indisponible : ventes et achats non affichés.</div>' : ''}
    ${validatable && can('inventory.validate') && !sageReady() ? `<div class="card warn small"><i class="fa-solid fa-triangle-exclamation"></i> Validation impossible : ${esc(state.sage?.mismatch ? `le service d’ajustement écrit dans ${state.sage.database} alors que House Insight lit ${state.sage.readDatabase}.` : state.sage?.scoped ? `base ${state.sage.scoped} ouverte en consultation.` : state.sage?.error || 'service d’ajustement Sage injoignable.')}</div>` : ''}
    <div class="row wrap between no-print">
      <div class="seg" role="group" aria-label="Lignes affichées">
        ${[['gaps', `Écarts (${totals.withGap})`], ['decide', `À trancher (${undecided})`], ['notcounted', `Non comptés (${totals.lines - totals.counted})`], ['all', `Tout (${totals.lines})`]].map(([k, l]) => `<button data-act="rows" data-v="${k}" class="${state.rowFilter === k ? 'on' : ''}">${l}</button>`).join('')}
      </div>
      <div class="search" style="max-width:260px"><i class="fa-solid fa-magnifying-glass"></i><input id="rowQ" class="field" style="padding-top:8px;padding-bottom:8px" placeholder="Réf., désignation…" value="${esc(state.rowQuery)}"></div>
    </div>
    <div class="tbl-wrap"><table class="tbl" id="reviewTbl"></table></div>
    <div class="card dark row wrap between no-print">
      <div class="small" style="color:#cbd5e1">${validatable
        ? `<b style="color:#fff">${apply.length}</b> ajustement(s) Sage prêt(s)${undecided ? ` · <b style="color:#fcd34d">${undecided} alerte(s) à trancher</b>` : ''}${state.recount.size ? ` · ${state.recount.size} article(s) coché(s) pour recomptage` : ''}`
        : esc(inv.statusLabel)}</div>
      <div class="row wrap">
        ${validatable ? `<button class="btn soft sm" data-act="recount" ${state.recount.size ? '' : 'disabled'}><i class="fa-solid fa-rotate-left"></i> Renvoyer en recomptage</button>` : ''}
        ${['open', 'submitted'].includes(inv.status) ? '<button class="btn danger sm" data-act="cancel"><i class="fa-solid fa-ban"></i> Annuler</button>' : ''}
        ${inv.status === 'submitted' && can('inventory.validate') ? '<button class="btn danger sm" data-act="reject"><i class="fa-solid fa-xmark"></i> Rejeter</button>' : ''}
        ${validatable && can('inventory.validate') ? `<button class="btn primary" data-act="validate" ${!sageReady() || undecided || !apply.length ? 'disabled' : ''} title="${undecided ? 'Tranchez d’abord les lignes avec alerte' : ''}"><i class="fa-solid fa-check-double"></i> Valider et ajuster Sage</button>` : ''}
      </div>
    </div>
  </div>`;
  $('#rowQ').addEventListener('input', (e) => { state.rowQuery = e.target.value; renderTable(); });
  renderTable();
}
function filteredRows() {
  const q = state.rowQuery.trim().toUpperCase();
  let rows = state.review.rows;
  if (state.rowFilter === 'gaps') rows = rows.filter((r) => r.gap !== 0 || r.alerts.some((a) => a.level !== 'info'));
  else if (state.rowFilter === 'decide') rows = rows.filter((r) => r.pushable && !decisionOf(r));
  else if (state.rowFilter === 'notcounted') rows = rows.filter((r) => r.counted === null);
  if (q) rows = rows.filter((r) => `${r.ref} ${r.name} ${r.family} ${r.supplier}`.toUpperCase().includes(q));
  return rows;
}
function renderTable() {
  const tbl = $('#reviewTbl');
  if (!tbl) return;
  const validatable = ['submitted', 'partial'].includes(state.review.inventory.status);
  const rows = filteredRows();
  tbl.innerHTML = `<thead><tr>
      ${validatable ? '<th title="Cocher pour renvoyer en recomptage"><i class="fa-solid fa-rotate-left"></i></th>' : ''}
      <th>Article</th><th class="num">Stock au comptage</th><th class="num">Compté</th><th class="num">Écart</th>
      <th class="num">Stock Sage actuel</th><th class="num" title="Mouvement Sage depuis le comptage">Mvt depuis</th><th class="num" title="Quantité envoyée à Sage">→ Sage</th>
      <th class="num" title="Ventes 90 jours : ce dépôt / tous dépôts">Ventes 90 j</th><th class="num" title="Achats reçus 90 jours (ce dépôt)">Achats 90 j</th>
      <th>Dernier achat</th><th class="num">Valeur écart</th><th>Contrôles</th><th>Décision</th>
    </tr></thead><tbody>${rows.length ? rows.map((r) => {
      const d = decisionOf(r);
      const cls = r.gap > 0 ? 'pos' : r.gap < 0 ? 'neg' : '';
      return `<tr class="${r.pushable && !d ? 'need' : ''}">
        ${validatable ? `<td><input type="checkbox" data-recount="${esc(r.ref)}" ${state.recount.has(r.ref) ? 'checked' : ''} ${r.push?.ok ? 'disabled' : ''} aria-label="Recompter ${esc(r.ref)}"></td>` : ''}
        <td style="min-width:220px"><button class="btn soft sm mono" style="padding:3px 7px" data-act="docs" data-ref="${esc(r.ref)}" title="Ventes et achats de l'article">${esc(r.ref)}</button>
          <div style="margin-top:3px">${esc(r.name)}</div><div class="muted small">${esc([r.family, r.supplier].filter(Boolean).join(' · '))}${r.countedBy ? ` · compté par ${esc(r.countedBy)}` : ''}</div></td>
        <td class="num">${r.theoAtCount === null ? '—' : fmtQty(r.theoAtCount)}</td>
        <td class="num"><b>${r.counted === null ? '—' : fmtQty(r.counted)}</b></td>
        <td class="num ${cls}">${r.counted === null ? '' : signed(r.gap)}</td>
        <td class="num">${fmtQty(r.stockNow)}</td>
        <td class="num">${r.movedSinceCount ? signed(r.movedSinceCount) : ''}</td>
        <td class="num">${r.pushable ? `<b>${fmtQty(r.target)}</b>` : r.push?.ok ? `<span class="chip green">${fmtQty(r.push.sentQty)} ✓</span>` : ''}</td>
        <td class="num">${fmtQty(r.sales90)} <span class="muted">/ ${fmtQty(r.salesAll90)}</span></td>
        <td class="num">${fmtQty(r.purchases90)}</td>
        <td class="small">${r.lastPurchase ? frDate(r.lastPurchase) : '—'}</td>
        <td class="num ${cls}">${r.gap ? fmtF(r.gapValue) : ''}</td>
        <td><div class="alerts">${r.alerts.map((a) => `<div class="alert-line ${a.level}">${esc(a.text)}</div>`).join('')}</div></td>
        <td>${r.pushable && validatable ? `<div class="decide" role="group" aria-label="Décision ${esc(r.ref)}">
            <button data-act="decide" data-ref="${esc(r.ref)}" data-v="apply" class="apply ${d === 'apply' ? 'on' : ''}">Appliquer</button>
            <button data-act="decide" data-ref="${esc(r.ref)}" data-v="skip" class="skip ${d === 'skip' ? 'on' : ''}">Ignorer</button></div>` : ''}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="14"><div class="empty" style="border:0">Aucune ligne pour ce filtre.</div></td></tr>`}</tbody>`;
}

// Fiche de contrôle : dernières ventes et réceptions de l'article.
async function showDocs(ref) {
  const r = state.review?.rows.find((x) => x.ref === ref);
  const m = modal({ title: `<span class="mono">${esc(ref)}</span> · ventes et achats`, wide: true, body: '<div class="empty"><i class="fa-solid fa-spinner fa-spin"></i>Chargement…</div>' });
  try {
    const { sales, purchases } = await api(`/articles/${encodeURIComponent(ref)}/documents`);
    const table = (rows, title, icon) => `<div><h3 style="margin:0 0 8px;font-size:14px"><i class="fa-solid ${icon}"></i> ${title}</h3>
      ${rows.length ? `<div class="tbl-wrap" style="max-height:50vh"><table class="tbl"><thead><tr><th>Date</th><th>Pièce</th><th>Type</th><th>Dépôt</th><th>Tiers</th><th class="num">Qté</th></tr></thead><tbody>
      ${rows.map((d) => `<tr><td>${frDate(d.date)}</td><td class="mono">${esc(d.piece)}</td><td>${esc(DOC_TYPES[`${d.domain}-${d.type}`] || `Type ${d.type}`)}</td><td>${esc(d.depot)}</td><td class="small">${esc(d.party)}</td><td class="num">${fmtQty(d.qty)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty small">Aucun document.</div>'}</div>`;
    m.el.querySelector('.modal-body').innerHTML = `
      ${r ? `<div class="kpis" style="margin-bottom:14px">
        <div class="kpi"><span>Stock au comptage</span><b>${r.theoAtCount === null ? '—' : fmtQty(r.theoAtCount)}</b></div>
        <div class="kpi"><span>Compté</span><b>${r.counted === null ? '—' : fmtQty(r.counted)}</b></div>
        <div class="kpi"><span>Stock Sage actuel</span><b>${fmtQty(r.stockNow)}</b></div>
        <div class="kpi"><span>Ventes depuis comptage</span><b>${fmtQty(r.salesSince)}</b></div>
        <div class="kpi"><span>Achats depuis comptage</span><b>${fmtQty(r.purchasesSince)}</b></div>
      </div>` : ''}
      <div class="docs">${table(sales, 'Dernières ventes (tous dépôts)', 'fa-cash-register')}${table(purchases, 'Derniers achats', 'fa-truck')}</div>`;
  } catch (e) {
    m.el.querySelector('.modal-body').innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(e.message)}</div>`;
  }
}

function showHistory() {
  const h = state.review.inventory.history || [];
  modal({
    title: 'Historique',
    body: h.length ? h.map((x) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><b>${esc(x.action)}</b> <span class="muted small">· ${esc(x.by)} · ${frDateTime(x.at)}</span>${x.detail ? `<div class="small">${esc(x.detail)}</div>` : ''}</div>`).join('') : '<div class="empty">Aucun événement.</div>',
  });
}

function exportCsv() {
  const { inventory: inv, rows } = state.review;
  const head = ['Référence', 'Désignation', 'Famille', 'Fournisseur', 'Stock au comptage', 'Compté', 'Écart', 'Stock Sage actuel', 'Mouvement depuis comptage', 'Quantité envoyée à Sage', 'Ventes 90j dépôt', 'Ventes 90j tous dépôts', 'Achats 90j', 'Dernier achat', 'Coût unitaire', 'Valeur écart', 'Compté par', 'Contrôles', 'Décision'];
  const cell = (v) => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const num = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
  const lines = rows.map((r) => [r.ref, r.name, r.family, r.supplier, num(r.theoAtCount), num(r.counted), num(r.gap), num(r.stockNow), num(r.movedSinceCount), r.pushable ? num(r.target) : r.push?.ok ? num(r.push.sentQty) : '',
    num(r.sales90), num(r.salesAll90), num(r.purchases90), r.lastPurchase || '', num(r.unitCost), num(r.gapValue), r.countedBy, r.alerts.map((a) => a.text).join(' | '), r.pushable ? decisionOf(r) : ''].map(cell).join(';'));
  const blob = new Blob([`\ufeff${[head.join(';'), ...lines].join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${inv.number}-${inv.depot}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function doValidate() {
  const inv = state.review.inventory;
  const apply = applyRows();
  const skip = state.review.rows.filter((r) => r.pushable && decisionOf(r) === 'skip');
  const plus = apply.reduce((s, r) => s + (r.gap > 0 ? r.gap : 0), 0);
  const minus = apply.reduce((s, r) => s + (r.gap < 0 ? r.gap : 0), 0);
  const value = apply.reduce((s, r) => s + r.gapValue, 0);
  const ok = await confirmBox({
    title: 'Valider et ajuster le stock Sage',
    html: `<div class="card warn small" style="margin-bottom:12px"><i class="fa-solid fa-triangle-exclamation"></i> Action réelle dans Sage, base <b>${esc(state.sage.database)}</b> : un mouvement d'entrée ou de sortie de stock par article, dépôt <b>${esc(inv.depot)}</b>.</div>
      <p style="margin:0 0 6px"><b>${apply.length}</b> ajustement(s) · entrées <b>${signed(plus)}</b> · sorties <b>${fmtQty(minus)}</b> · valeur <b>${fmtF(value)}</b>${skip.length ? ` · ${skip.length} ignoré(s)` : ''}</p>
      <p class="muted small" style="margin:0 0 10px">Chaque article est recalé sur « stock Sage au moment de l'envoi + écart compté » : les ventes et réceptions depuis le comptage sont conservées.</p>
      <div class="tbl-wrap" style="max-height:260px"><table class="tbl"><thead><tr><th>Réf.</th><th class="num">Stock Sage</th><th class="num">Écart</th><th class="num">→ Sage</th></tr></thead><tbody>
      ${apply.map((r) => `<tr><td class="mono">${esc(r.ref)}</td><td class="num">${fmtQty(r.stockNow)}</td><td class="num ${r.gap > 0 ? 'pos' : 'neg'}">${signed(r.gap)}</td><td class="num"><b>${fmtQty(r.target)}</b></td></tr>`).join('')}
      </tbody></table></div>`,
    okLabel: `<i class="fa-solid fa-check-double"></i> Ajuster ${apply.length} article(s) dans Sage`,
  });
  if (!ok) return;
  const wait = modal({ title: 'Ajustement Sage en cours', body: `<div class="empty"><i class="fa-solid fa-spinner fa-spin"></i>Envoi de ${apply.length} ajustement(s) à Sage… Ne fermez pas la page.</div>` });
  try {
    const decisions = Object.fromEntries(state.review.rows.filter((r) => r.pushable).map((r) => [r.ref, decisionOf(r)]));
    const out = await api(`/${inv.id}/validate`, { method: 'POST', body: { decisions } });
    wait.close();
    const failed = out.results.filter((r) => !r.ok);
    modal({
      title: out.status === 'validated' ? 'Inventaire validé' : 'Inventaire validé en partie',
      body: `<p style="margin-top:0"><b>${out.results.length - failed.length}</b> ajustement(s) passé(s) dans Sage${out.skipped.length ? `, ${out.skipped.length} ignoré(s)` : ''}.</p>
        ${failed.length ? `<div class="card warn small"><b>${failed.length} refus de Sage</b> : relancez la validation après correction (les articles déjà passés ne seront pas renvoyés).<ul style="margin:6px 0 0;padding-left:18px">${failed.map((f) => `<li><span class="mono">${esc(f.ref)}</span> : ${esc(f.error)}</li>`).join('')}</ul></div>` : ''}`,
    });
    await refreshList();
    await openReview(inv.id);
  } catch (e) {
    wait.close();
    toast(e.message, 'err');
    if (e.body?.undecided) { state.rowFilter = 'decide'; renderReview(); }
  }
}

async function doRecount() {
  const refs = [...state.recount];
  const ok = await confirmBox({
    title: 'Renvoyer en recomptage',
    html: `<p style="margin-top:0">${refs.length} article(s) seront remis à zéro et l'inventaire rouvert aux vendeurs.</p>
      <label class="lbl" for="rcNote">Consigne</label><input id="rcNote" class="field" placeholder="ex. Vérifier la réserve et l'expo">`,
    okLabel: 'Renvoyer', okClass: 'amber',
  });
  if (!ok) return;
  try {
    await api(`/${state.review.inventory.id}/recount`, { method: 'POST', body: { refs, note: document.getElementById('rcNote')?.value || '' } });
    toast('Inventaire renvoyé en recomptage.');
    state.recount = new Set();
    await refreshList();
    await openReview(state.selected);
  } catch (e) { toast(e.message, 'err'); }
}

async function doClose(reject) {
  const ok = await confirmBox({
    title: reject ? 'Rejeter l’inventaire' : 'Annuler l’inventaire',
    html: `<p style="margin-top:0">${reject ? 'Le comptage est rejeté : aucun ajustement Sage.' : 'La demande est retirée des téléphones des vendeurs.'}</p><label class="lbl" for="clReason">Motif</label><input id="clReason" class="field">`,
    okLabel: reject ? 'Rejeter' : 'Annuler la demande', okClass: 'danger',
  });
  if (!ok) return;
  try {
    await api(`/${state.review.inventory.id}/cancel`, { method: 'POST', body: { reject, reason: document.getElementById('clReason')?.value || '' } });
    await refreshList();
    await openReview(state.selected);
  } catch (e) { toast(e.message, 'err'); }
}

// ── Événements ───────────────────────────────────────────────────────────────
main.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'ftype') { readForm(); state.form.type = b.dataset.v; state.form.values = new Set(); state.form.q = ''; state.form.preview = null; renderForm(); }
  else if (act === 'preview' || act === 'create') {
    const body = readForm();
    b.disabled = true;
    try {
      if (act === 'preview') {
        state.form.preview = await api('/preview', { method: 'POST', body });
        renderPreview();
      } else {
        const inv = await api('/', { method: 'POST', body });
        toast(`Demande ${inv.number} envoyée aux vendeurs (${inv.lines} articles).`);
        state.form = null;
        state.filter = 'open';
        document.querySelectorAll('#statusFilter button').forEach((x) => x.classList.toggle('on', x.dataset.f === 'open'));
        await refreshList();
        openReview(inv.id);
      }
    } catch (err) { toast(err.message, 'err'); } finally { b.disabled = false; }
  } else if (act === 'refresh') { await refreshSage(); openReview(state.selected); }
  else if (act === 'history') showHistory();
  else if (act === 'csv') exportCsv();
  else if (act === 'rows') { state.rowFilter = b.dataset.v; renderReview(); }
  else if (act === 'decide') { state.decisions[b.dataset.ref] = b.dataset.v; renderReview(); }
  else if (act === 'docs') showDocs(b.dataset.ref);
  else if (act === 'add-refresh') { await refreshSage(); openAddReview(state.selected); }
  else if (act === 'add-decide') { addDec.set(b.dataset.key, b.dataset.v); renderAddReview(); }
  else if (act === 'add-reject') { if (await rejectAddition(state.selected)) { await refreshList(); openAddReview(state.selected); } }
  else if (act === 'add-validate') { if (await validateAddition({ review: state.addReview, dec: addDec, sage: state.addReview.sage })) { await refreshList(); openAddReview(state.selected); } }
  else if (act === 'validate') doValidate();
  else if (act === 'recount') doRecount();
  else if (act === 'cancel') doClose(false);
  else if (act === 'reject') doClose(true);
});
main.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('#picker input[type=checkbox]')) {
    const f = state.form;
    if (t.checked) { f.values.add(t.dataset.code); f.labels[t.dataset.code] = t.dataset.label; } else f.values.delete(t.dataset.code);
    $('#selCount').textContent = f.values.size;
    f.preview = null;
    renderPreview();
  } else if (t.dataset.recount) {
    if (t.checked) state.recount.add(t.dataset.recount); else state.recount.delete(t.dataset.recount);
    const btn = main.querySelector('[data-act="recount"]');
    if (btn) btn.disabled = !state.recount.size;
  }
});

// ── Démarrage ────────────────────────────────────────────────────────────────
(async () => {
  try {
    state.me = await ensureSession({ title: 'Inventaires · Direction', subtitle: 'Connectez-vous avec votre compte House Insight (droits Direction).' });
  } catch (e) {
    main.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation"></i>${esc(e.message)}</div>`;
    return;
  }
  $('#who').textContent = `${state.me.displayName || state.me.username} · ${state.me.roleLabel || ''}`;
  if (!can('inventory.request') && !can('inventory.validate')) {
    main.innerHTML = '<div class="empty"><i class="fa-solid fa-lock"></i>Cette page est réservée à la direction. <a href="/inventaire">Ouvrir la page vendeurs</a>.</div>';
    $('#btnNew').hidden = true;
    return;
  }
  if (!can('inventory.request')) $('#btnNew').hidden = true;
  refreshSage();
  await refreshList();
  const first = [...state.list, ...state.additions].find((r) => ['submitted', 'partial'].includes(r.status));
  if (first) (first.kind === 'addition' ? openAddReview(first.id) : openReview(first.id));
  else if (can('inventory.request')) openForm();
  else main.innerHTML = '<div class="empty"><i class="fa-regular fa-circle-check"></i>Aucun inventaire à valider.</div>';
})();
