// Onglet « Direction » de la page Magasin (présentation de la maquette mobile).
//  - Liste des inventaires à régulariser envoyés par les vendeurs.
//  - Écran « Écarts » : chaque changement (théorique → compté, stock Sage actuel → quantité envoyée,
//    ventes et achats, alertes) est visible et tranché AVANT le bouton « Approuver & Ajuster Sage 100 ».
//  - Ajouts de quantité des vendeurs : contrôle achats/ventes, PU HT manquant, coloris, puis entrée de stock Sage.
// Mêmes contrôles et même API que le back office bureau (/inventaire/direction).
import { icon } from './vendor/icons.js';
import { api, esc, fmtF, fmtQty, signed, frDate, frDateTime, toast, modal, confirmBox } from './common.js';
import { createAdditionDecisions, decisionButtons, modeLabel, controlText, validateAddition, rejectAddition, needsSageService, sageUnavailableText } from './additions-ui.js';

const DOC_TYPES = { '0-3': 'BL', '0-6': 'Facture', '0-7': 'Facture compta.', '3-30': 'Ticket caisse', '1-12': 'Commande', '1-13': 'BL achat', '1-16': 'Facture achat', '1-17': 'Facture achat' };

export function createDirectionTab({ view, me, scopeLabel, onChange = () => {} }) {
  const can = (p) => me.permissions.includes(p);
  const st = { list: [], additions: [], addReview: null, loading: false, error: '', sage: null, review: null, decisions: {}, filter: 'gaps', recount: new Set(), active: false };
  const addDec = createAdditionDecisions();
  const sageReady = () => !!(st.sage?.ok && !st.sage.mismatch && !st.sage.scoped);
  const decisionOf = (r) => st.decisions[r.ref] || (r.needsDecision ? '' : 'apply');
  const applyRows = () => st.review.rows.filter((r) => r.pushable && decisionOf(r) === 'apply');
  const undecided = () => st.review.rows.filter((r) => r.pushable && !decisionOf(r));

  async function open() {
    st.active = true;
    st.review = null;
    st.addReview = null;
    st.loading = true;
    render();
    try {
      const [{ rows }, sage, additions] = await Promise.all([api('/'), api('/sage-status').catch((e) => ({ ok: false, error: e.message })), api('/additions').catch(() => ({ rows: [] }))]);
      st.list = rows;
      st.additions = additions.rows;
      st.sage = sage;
      st.error = '';
    } catch (e) { st.error = e.message; }
    st.loading = false;
    // Lien d'un email : la demande d'ajout s'ouvre dès que l'onglet est chargé.
    const wanted = st.wanted;
    st.wanted = '';
    if (st.active && wanted && !st.error) { openAddReview(wanted); return; }
    if (st.active) render();
  }
  const close = () => { st.active = false; };
  const pending = () => st.list.filter((i) => ['submitted', 'partial'].includes(i.status));
  const pendingAdditions = () => st.additions.filter((a) => ['submitted', 'partial'].includes(a.status));
  const render = () => (st.addReview ? renderAddReview() : st.review ? renderReview() : renderList());

  // ── Liste « Inventaires à régulariser » ────────────────────────────────────
  function renderList() {
    const rows = pending();
    const counting = st.list.filter((i) => i.status === 'open');
    view.innerHTML = `<section class="stack">
      <div class="bo-hero">
        <div class="row between"><h2>${icon('shield-check', 20)} Validation Direction</h2><span class="hero-badge">Contrôle Stocks Sage</span></div>
        <p>Validation obligatoire des saisies d'inventaire vendeurs avant ajustement dans la base Sage 100.</p>
      </div>
      ${sageBanner()}
      <div class="row between" style="padding-top:4px"><h3 class="lbl" style="margin:0">Inventaires à régulariser</h3><span class="count-badge">${rows.length} en attente</span></div>
      ${st.error ? `<div class="empty">${icon('alert-triangle', 26)}<p>${esc(st.error)}</p></div>` : ''}
      ${st.loading ? '<div class="empty"><p>Chargement…</p></div>' : ''}
      ${!st.loading && !st.error && !rows.length ? `<div class="empty">${icon('check-circle-2', 30)}<p style="font-weight:600;color:#475569">Aucun inventaire en attente</p><p class="small">Tous les comptages vendeurs ont été traités.</p></div>` : ''}
      ${rows.map((inv) => `<article class="bo-card">
        <div class="row wrap" style="gap:6px"><span class="mono" style="font-weight:700;font-size:12px">${esc(inv.number)}</span><span class="inv-chip">Inventaire (${esc(inv.depot)})</span>${inv.status === 'partial' ? '<span class="chip amber">Validé en partie</span>' : ''}</div>
        <p class="bo-scope">${esc(scopeLabel(inv))}</p>
        <p class="bo-meta">Saisi par : <b>${esc(inv.submittedBy || inv.createdBy)}</b> • ${frDateTime(inv.submittedAt || inv.createdAt)} · ${inv.counted}/${inv.lines} compté(s)</p>
        <div class="bo-actions">
          ${can('inventory.reject') && inv.status === 'submitted' ? `<button class="btn danger" data-dir="reject" data-id="${esc(inv.id)}">${icon('x', 15)} Rejeter</button>` : ''}
          <button class="btn primary" data-dir="review" data-id="${esc(inv.id)}">${icon('search', 15)} Voir les écarts</button>
        </div>
      </article>`).join('')}
      ${additionsSection()}
      ${counting.length ? `<h3 class="lbl" style="margin-top:10px">En cours de comptage chez les vendeurs</h3>${counting.map((inv) => `<div class="bo-mini"><span class="mono">${esc(inv.number)}</span><span class="grow ellipsis">${esc(inv.depot)} · ${esc(scopeLabel(inv))}</span><span class="mono small">${inv.counted}/${inv.lines}</span></div>`).join('')}` : ''}
      ${can('inventory.request') ? `<a class="btn soft block" href="/inventaire/direction">${icon('file-plus-2', 15)} Demander un inventaire (vue bureau)</a>` : ''}
    </section>`;
  }
  function additionsSection() {
    const rows = pendingAdditions();
    return `<div class="row between" style="padding-top:4px"><h3 class="lbl" style="margin:0">Ajouts de quantité à contrôler</h3><span class="count-badge">${rows.length} en attente</span></div>
      ${!st.loading && !rows.length ? '<p class="muted small" style="margin:0">Aucun ajout de quantité en attente.</p>' : ''}
      ${rows.map((a) => `<article class="bo-card">
        <div class="row wrap" style="gap:6px"><span class="mono" style="font-weight:700;font-size:12px">${esc(a.number)}</span><span class="inv-chip">Ajout (${esc(a.depot)})</span>${/TEST/.test(a.database) ? `<span class="chip amber">${esc(a.database)}</span>` : ''}${a.noPu ? `<span class="chip red">${a.noPu} sans PU HT</span>` : ''}${a.status === 'partial' ? '<span class="chip amber">Traité en partie</span>' : ''}</div>
        <p class="bo-scope">${a.lines} article(s) · +${fmtQty(a.qty)}${a.gamme ? ` · ${a.gamme} à coloris` : ''}${a.comment ? ` · ${esc(a.comment)}` : ''}</p>
        <p class="bo-meta">Saisi par : <b>${esc(a.createdBy)}</b> • ${frDateTime(a.createdAt)}</p>
        <div class="bo-actions">
          ${can('inventory.reject') && a.status === 'submitted' ? `<button class="btn danger" data-dir="add-reject" data-id="${esc(a.id)}">${icon('x', 15)} Rejeter</button>` : ''}
          <button class="btn primary" data-dir="add-review" data-id="${esc(a.id)}">${icon('search', 15)} Contrôler</button>
        </div>
      </article>`).join('')}`;
  }

  // ── Rapport d'un ajout de quantité ─────────────────────────────────────────
  async function openAddReview(id) {
    if (st.addReview?.addition?.id !== id) addDec.reset();
    view.innerHTML = '<div class="empty"><p>Contrôle en cours : stock Sage, PU HT, achats et ventes…</p></div>';
    try {
      st.addReview = await api(`/additions/${id}/review`);
      if (st.active) { renderAddReview(); window.scrollTo(0, 0); }
    } catch (e) { toast(e.message, 'err'); st.addReview = null; if (st.active) renderList(); }
  }
  function renderAddReview() {
    const rv = st.addReview;
    const { addition: add, totals } = rv;
    const editable = ['submitted', 'partial'].includes(add.status);
    const und = addDec.undecided(rv).length;
    const apply = addDec.apply(rv);
    const chosen = addDec.chosen(rv);
    // Le service d'ajustement doit écrire dans la base de l'ajout (HOUSE ou HOUSE_TEST).
    const sageOk = !!(rv.sage?.ok && !rv.sage.mismatch);
    view.innerHTML = `<section class="stack review">
      <button class="btn soft sm" data-dir="back" style="align-self:flex-start">← Validation Direction</button>
      <div class="bo-hero">
        <div class="row between"><span class="mono" style="font-weight:700">${esc(add.number)}</span><span class="hero-badge">${esc(add.statusLabel)}</span></div>
        <h2 style="margin-top:6px">Ajout de quantité · ${esc(add.database)} · ${esc(add.depot)}</h2>
        <p>Saisi par ${esc(add.createdBy)} le ${frDateTime(add.createdAt)}${add.comment ? ` · ${esc(add.comment)}` : ''}</p>
      </div>
      <div class="kpi-grid">
        <div><span>Articles</span><b>${totals.lines}</b></div>
        <div><span>Quantité ajoutée</span><b class="pos">+${fmtQty(totals.qty)}</b></div>
        <div><span>Valeur au PU HT</span><b>${fmtF(totals.value)}</b></div>
        <div><span>Sans PU HT</span><b class="${totals.noPu ? 'neg' : ''}">${totals.noPu}</b></div>
      </div>
      ${editable && can('inventory.validate') && !sageOk && needsSageService(rv) ? `<div class="inv-alert">${icon('alert-triangle', 18)}<div><b>Ajout automatique impossible sur ${esc(add.database)}</b><p>${esc(sageUnavailableText(add.database))}</p></div></div>` : ''}
      ${totals.noPu ? `<div class="inv-alert">${icon('alert-triangle', 18)}<div><b>${totals.noPu} article(s) sans PU HT</b><p>Renseignez le prix d'achat dans la fiche article Sage puis actualisez, ou ignorez la ligne.</p></div></div>` : ''}
      <button class="btn soft sm" data-dir="add-refresh" style="align-self:flex-end">${icon('history', 14)} Actualiser</button>
      ${rv.rows.map((r) => addLineCard(r, editable)).join('')}
      ${editable ? `<div class="dark-footer">
        <div class="row between small"><span>Entrées Sage prêtes</span><b class="mono">${apply.length}</b></div>
        ${und ? `<div class="row between small" style="color:#fcd34d"><span>Alertes à trancher</span><b class="mono">${und}</b></div>` : ''}
        ${can('inventory.validate') ? `<button class="btn primary block" data-dir="add-approve" ${(apply.length && !sageOk) || und || !chosen.length ? 'disabled' : ''}>${icon('check', 15)} Valider & Ajuster Sage 100</button>
          <p class="footer-hint">${apply.length && !sageOk ? 'Service d’ajustement Sage indisponible.' : und ? 'Tranchez chaque ligne en alerte (Appliquer ou Ignorer).' : !chosen.length ? 'Aucune ligne à traiter.' : 'Les lignes sans décision restent en attente.'}</p>` : '<p class="footer-hint">Validation réservée à la direction.</p>'}
      </div>` : ''}
    </section>`;
  }
  function addLineCard(r, editable) {
    const d = addDec.of(r);
    return `<article class="item review-line${r.mode === 'sage' && !d ? ' need' : ''}">
      <div class="row between" style="align-items:flex-start">
        <div class="grow"><div class="row wrap" style="gap:5px"><span class="tag">${esc(r.ref)}</span>${r.gammeLabel ? `<span class="chip blue">Coloris ${esc(r.gammeLabel)}</span>` : ''}</div><h3>${esc(r.name)}</h3><p class="muted small" style="margin:2px 0 0">${esc(r.family)}${r.note ? ` · ${esc(r.note)}` : ''}</p></div>
        <span class="gap-badge pos">+${fmtQty(r.qty)}</span>
      </div>
      <div class="change-grid">
        <div><span>À la saisie</span><b>${fmtQty(r.gammeLabel ? (r.gammeStockAtEntry ?? 0) : r.stockAtEntry)}</b></div>
        <div><span>Sage actuel</span><b>${fmtQty(r.gammeLabel ? (r.gammeStockNow ?? 0) : r.stockNow)}</b></div>
        <div><span>PU HT</span><b>${r.puHt > 0 ? fmtF(r.puHt) : '—'}</b></div>
        <div class="send"><span>→ Sage</span><b>${modeLabel(r)}</b></div>
      </div>
      <div class="activity"><span>${esc(controlText(r, st.addReview.reportingEnabled))}</span><button class="link-btn" data-dir="docs" data-ref="${esc(r.ref)}">Voir les ventes et achats</button></div>
      ${r.alerts.length ? `<div class="alerts">${r.alerts.map((a) => `<div class="alert-line ${a.level}">${esc(a.text)}</div>`).join('')}</div>` : ''}
      ${editable && r.mode !== 'done' ? `<div class="line-actions">${decisionButtons(r, d, 'data-dir')}<span></span></div>` : ''}
    </article>`;
  }

  function sageBanner() {
    if (!can('inventory.validate') || !st.sage || sageReady()) return '';
    const why = st.sage.mismatch ? `le service écrit dans ${st.sage.database} alors que House Insight lit ${st.sage.readDatabase}`
      : st.sage.scoped ? `base ${st.sage.scoped} ouverte en consultation` : (st.sage.error || 'service injoignable');
    return `<div class="inv-alert">${icon('alert-triangle', 18)}<div><b>Ajustement Sage indisponible</b><p>${esc(why)}. Vous pouvez contrôler les écarts, mais pas valider.</p></div></div>`;
  }

  // ── Écran des écarts (avant validation) ────────────────────────────────────
  async function openReview(id) {
    if (st.review?.inventory?.id !== id) { st.decisions = {}; st.recount = new Set(); st.filter = 'gaps'; }
    view.innerHTML = '<div class="empty"><p>Contrôle en cours : stock Sage, ventes et achats…</p></div>';
    try {
      st.review = await api(`/${id}/review`);
      if (st.active) { renderReview(); window.scrollTo(0, 0); }
    } catch (e) { toast(e.message, 'err'); st.review = null; if (st.active) renderList(); }
  }
  function filtered() {
    const rows = st.review.rows;
    if (st.filter === 'gaps') return rows.filter((r) => r.gap !== 0 || r.alerts.some((a) => a.level !== 'info'));
    if (st.filter === 'decide') return rows.filter((r) => r.pushable && !decisionOf(r));
    if (st.filter === 'notcounted') return rows.filter((r) => r.counted === null);
    return rows;
  }
  function renderReview() {
    const { inventory: inv, totals } = st.review;
    const validatable = ['submitted', 'partial'].includes(inv.status);
    const und = undecided().length;
    const apply = applyRows();
    const rows = filtered();
    view.innerHTML = `<section class="stack review">
      <button class="btn soft sm" data-dir="back" style="align-self:flex-start">← Inventaires à régulariser</button>
      <div class="bo-hero">
        <div class="row between"><span class="mono" style="font-weight:700">${esc(inv.number)}</span><span class="hero-badge">${esc(inv.statusLabel)}</span></div>
        <h2 style="margin-top:6px">${esc(inv.depot)} · ${esc(scopeLabel(inv))}</h2>
        <p>Envoyé par ${esc(inv.submittedBy || '—')} le ${frDateTime(inv.submittedAt)}${inv.note ? ` · ${esc(inv.note)}` : ''}</p>
      </div>
      <div class="kpi-grid">
        <div><span>Comptés</span><b>${totals.counted}/${totals.lines}</b></div>
        <div><span>Lignes en écart</span><b>${totals.withGap}</b></div>
        <div><span>Surplus / manquants</span><b><em class="pos">+${fmtQty(totals.plusQty)}</em> / <em class="neg">${fmtQty(totals.minusQty)}</em></b></div>
        <div><span>Valeur des écarts</span><b class="${totals.gapValue < 0 ? 'neg' : 'pos'}">${fmtF(totals.gapValue)}</b></div>
      </div>
      ${sageBanner()}
      <div class="stock-filters">${[['gaps', `Écarts (${totals.withGap})`], ['decide', `À trancher (${und})`], ['notcounted', `Non comptés (${totals.lines - totals.counted})`], ['all', `Tout (${totals.lines})`]]
        .map(([k, l]) => `<button data-dir="filter" data-v="${k}" class="${st.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${rows.length ? rows.map((r) => lineCard(r, validatable)).join('') : `<div class="empty">${icon('check-circle-2', 26)}<p>Aucune ligne pour ce filtre.</p></div>`}
      ${validatable ? `<div class="dark-footer">
        <div class="row between small"><span>Ajustements Sage prêts</span><b class="mono">${apply.length}</b></div>
        ${und ? `<div class="row between small" style="color:#fcd34d"><span>Alertes à trancher</span><b class="mono">${und}</b></div>` : ''}
        ${st.recount.size ? `<button class="btn soft block" data-dir="recount">${icon('history', 15)} Renvoyer ${st.recount.size} article(s) en recomptage</button>` : ''}
        ${can('inventory.validate') ? `<button class="btn primary block" data-dir="approve" ${!sageReady() || und || !apply.length ? 'disabled' : ''}>${icon('check', 15)} Approuver & Ajuster Sage 100</button>
          <p class="footer-hint">${!sageReady() ? 'Service d’ajustement Sage indisponible.' : und ? 'Tranchez chaque ligne en alerte (Appliquer ou Ignorer) pour pouvoir valider.' : !apply.length ? 'Aucun écart à envoyer.' : 'Un récapitulatif vous sera montré avant l’envoi.'}</p>` : '<p class="footer-hint">Validation réservée à la direction.</p>'}
      </div>` : ''}
    </section>`;
  }
  function lineCard(r, validatable) {
    const d = decisionOf(r);
    const gapCls = r.gap > 0 ? 'pos' : r.gap < 0 ? 'neg' : 'zero';
    const notCounted = r.counted === null;
    return `<article class="item review-line${r.pushable && !d ? ' need' : ''}">
      <div class="row between" style="align-items:flex-start">
        <div class="grow"><span class="tag">${esc(r.ref)}</span><h3>${esc(r.name)}</h3><p class="muted small" style="margin:2px 0 0">${esc([r.family, r.supplier].filter(Boolean).join(' · '))}</p></div>
        <span class="gap-badge ${notCounted ? 'zero' : gapCls}">${notCounted ? 'Non compté' : `Écart ${signed(r.gap)}`}</span>
      </div>
      <div class="change-grid">
        <div><span>Théorique</span><b>${r.theoAtCount === null ? '—' : fmtQty(r.theoAtCount)}</b></div>
        <div><span>Compté</span><b>${notCounted ? '—' : fmtQty(r.counted)}</b></div>
        <div><span>Sage actuel</span><b>${fmtQty(r.stockNow)}</b></div>
        <div class="send"><span>→ Sage</span><b>${r.pushable ? fmtQty(r.target) : r.push?.ok ? `${fmtQty(r.push.sentQty)} ✓` : '—'}</b></div>
      </div>
      <div class="activity">
        <span>Ventes 90 j : <b>${fmtQty(r.sales90)}</b> dépôt / ${fmtQty(r.salesAll90)} total${r.salesSince ? ` · ${fmtQty(r.salesSince)} depuis le comptage` : ''}</span>
        <span>Achats 90 j : <b>${fmtQty(r.purchases90)}</b>${r.lastPurchase ? ` · dernier le ${frDate(r.lastPurchase)}` : ''}</span>
        <button class="link-btn" data-dir="docs" data-ref="${esc(r.ref)}">Voir les ventes et achats</button>
      </div>
      ${r.alerts.length ? `<div class="alerts">${r.alerts.map((a) => `<div class="alert-line ${a.level}">${esc(a.text)}</div>`).join('')}</div>` : ''}
      ${validatable && (r.pushable || (!notCounted && !r.push?.ok)) ? `<div class="line-actions">
        ${r.pushable ? `<div class="decide"><button data-dir="decide" data-ref="${esc(r.ref)}" data-v="apply" class="apply ${d === 'apply' ? 'on' : ''}">Appliquer</button><button data-dir="decide" data-ref="${esc(r.ref)}" data-v="skip" class="skip ${d === 'skip' ? 'on' : ''}">Ignorer</button></div>` : '<span></span>'}
        ${can('inventory.recount') ? `<button class="btn soft sm${st.recount.has(r.ref) ? ' on-recount' : ''}" data-dir="toggle-recount" data-ref="${esc(r.ref)}">${st.recount.has(r.ref) ? 'À recompter ✓' : 'Recompter'}</button>` : ''}
      </div>` : ''}
    </article>`;
  }

  async function showDocs(ref) {
    const m = modal({ title: `<span class="mono">${esc(ref)}</span> · ventes et achats`, body: '<div class="empty"><p>Chargement…</p></div>' });
    try {
      const { sales, purchases } = await api(`/articles/${encodeURIComponent(ref)}/documents`);
      const list = (rows, title) => `<h3 class="lbl" style="margin:12px 0 6px">${title}</h3>${rows.length ? rows.slice(0, 15).map((x) => `<div class="doc-row"><span>${frDate(x.date)}</span><span class="mono">${esc(x.piece)}</span><span>${esc(DOC_TYPES[`${x.domain}-${x.type}`] || `Type ${x.type}`)} · ${esc(x.depot)}</span><b class="mono">${fmtQty(x.qty)}</b></div>`).join('') : '<p class="muted small">Aucun document.</p>'}`;
      m.el.querySelector('.modal-body').innerHTML = list(sales, 'Dernières ventes') + list(purchases, 'Derniers achats');
    } catch (e) { m.el.querySelector('.modal-body').innerHTML = `<p>${esc(e.message)}</p>`; }
  }

  async function approve() {
    const inv = st.review.inventory;
    const apply = applyRows();
    const skip = st.review.rows.filter((r) => r.pushable && decisionOf(r) === 'skip');
    const plus = apply.reduce((s, r) => s + (r.gap > 0 ? r.gap : 0), 0);
    const minus = apply.reduce((s, r) => s + (r.gap < 0 ? r.gap : 0), 0);
    const value = apply.reduce((s, r) => s + r.gapValue, 0);
    const ok = await confirmBox({
      title: 'Approuver & Ajuster Sage 100',
      html: `<div class="inv-alert" style="margin-bottom:12px">${icon('alert-triangle', 18)}<div><b>Modification réelle du stock Sage</b><p>Base ${esc(st.sage.database)} · dépôt ${esc(inv.depot)} · un mouvement d'entrée ou de sortie par article.</p></div></div>
        <p style="margin:0 0 8px"><b>${apply.length}</b> ajustement(s) · entrées <b>+${fmtQty(plus)}</b> · sorties <b>${fmtQty(minus)}</b> · ${fmtF(value)}${skip.length ? ` · ${skip.length} ignoré(s)` : ''}</p>
        ${apply.map((r) => `<div class="doc-row"><span class="mono">${esc(r.ref)}</span><span class="ellipsis">${esc(r.name)}</span><span class="mono">${fmtQty(r.stockNow)} → <b>${fmtQty(r.target)}</b></span><b class="mono ${r.gap > 0 ? 'pos' : 'neg'}">${signed(r.gap)}</b></div>`).join('')}`,
      okLabel: `Ajuster ${apply.length} article(s)`,
    });
    if (!ok) return;
    const wait = modal({ title: 'Ajustement Sage en cours', body: `<div class="empty"><p>Envoi de ${apply.length} ajustement(s)… Ne fermez pas la page.</p></div>` });
    try {
      const decisions = Object.fromEntries(st.review.rows.filter((r) => r.pushable).map((r) => [r.ref, decisionOf(r)]));
      const out = await api(`/${inv.id}/validate`, { method: 'POST', body: { decisions } });
      wait.close();
      const failed = out.results.filter((r) => !r.ok);
      modal({
        title: out.status === 'validated' ? 'Inventaire validé' : 'Inventaire validé en partie',
        body: `<p style="margin-top:0"><b>${out.results.length - failed.length}</b> ajustement(s) passé(s) dans Sage${out.skipped.length ? `, ${out.skipped.length} ignoré(s)` : ''}.</p>${failed.length ? `<div class="inv-alert">${icon('alert-triangle', 18)}<div><b>${failed.length} refus de Sage</b>${failed.map((f) => `<p>${esc(f.ref)} : ${esc(f.error)}</p>`).join('')}<p>Relancez la validation : les articles déjà passés ne sont pas renvoyés.</p></div></div>` : ''}`,
      });
      onChange();
      await openReview(inv.id);
    } catch (e) {
      wait.close();
      toast(e.message, 'err');
      if (e.body?.undecided) { st.filter = 'decide'; renderReview(); }
    }
  }

  async function reject(id) {
    const ok = await confirmBox({ title: 'Rejeter l’inventaire', html: '<p style="margin-top:0">Le comptage est rejeté : aucun ajustement Sage.</p><label class="lbl" for="rjReason">Motif</label><input id="rjReason" class="field">', okLabel: 'Rejeter', okClass: 'danger' });
    if (!ok) return;
    try {
      await api(`/${id}/cancel`, { method: 'POST', body: { reject: true, reason: document.getElementById('rjReason')?.value || '' } });
      toast('Inventaire rejeté.');
      onChange();
      open();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function recount() {
    const refs = [...st.recount];
    const ok = await confirmBox({ title: 'Renvoyer en recomptage', html: `<p style="margin-top:0">${refs.length} article(s) remis à zéro, l'inventaire repart chez les vendeurs.</p><label class="lbl" for="rcNote">Consigne</label><input id="rcNote" class="field" placeholder="ex. Vérifier la réserve">`, okLabel: 'Renvoyer', okClass: 'amber' });
    if (!ok) return;
    try {
      await api(`/${st.review.inventory.id}/recount`, { method: 'POST', body: { refs, note: document.getElementById('rcNote')?.value || '' } });
      toast('Inventaire renvoyé en recomptage.');
      onChange();
      open();
    } catch (e) { toast(e.message, 'err'); }
  }

  // Clics de l'onglet (délégation sur la vue partagée, attributs data-dir).
  view.addEventListener('click', (e) => {
    if (!st.active) return;
    const b = e.target.closest('[data-dir]');
    if (!b) return;
    const { dir, id, ref, v } = b.dataset;
    if (dir === 'review') openReview(id);
    else if (dir === 'add-review') openAddReview(id);
    else if (dir === 'add-refresh') openAddReview(st.addReview.addition.id);
    else if (dir === 'add-decide') { addDec.set(b.dataset.key, v); renderAddReview(); }
    else if (dir === 'add-reject') rejectAddition(id).then((ok) => { if (ok) { onChange(); open(); } });
    else if (dir === 'add-approve') validateAddition({ review: st.addReview, dec: addDec, sage: st.addReview.sage }).then((ok) => { if (ok) { onChange(); openAddReview(st.addReview.addition.id); } });
    else if (dir === 'reject') reject(id);
    else if (dir === 'back') open();
    else if (dir === 'filter') { st.filter = v; renderReview(); }
    else if (dir === 'decide') { st.decisions[ref] = v; renderReview(); }
    else if (dir === 'toggle-recount') { if (st.recount.has(ref)) st.recount.delete(ref); else st.recount.add(ref); renderReview(); }
    else if (dir === 'docs') showDocs(ref);
    else if (dir === 'approve') approve();
    else if (dir === 'recount') recount();
  });

  return { open, close, render, openAdditionNext: (id) => { st.wanted = id; } };
}
