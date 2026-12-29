import { icon } from './vendor/icons.js';
import { api, esc, fmtF, frDateTime, toast, openScanner, confirmBox } from './common.js';

export function createSalesTab({ view, me }) {
  const key = 'magasin:sale:v1:' + me.username;
  let saved; try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* panier absent ou illisible : on repart à vide */ }
  const empty = () => ({ type: 'DEVIS', client: null, sellerCode: '', note: '', lines: [], document: null });
  const state = { ...empty(), ...saved, sellers: [], clients: [], articles: [], history: [], status: null, busy: false, error: '', active: false };
  let request = 0;
  const persist = () => {
    try { localStorage.setItem(key, JSON.stringify({ type: state.type, client: state.client, sellerCode: state.sellerCode, note: state.note, lines: state.lines, document: state.document })); }
    catch { toast('Le navigateur ne peut pas conserver le panier.', 'err'); }
    const badge = document.getElementById('saleBadge');
    if (badge) { const count = state.lines.reduce((n,l) => n + (Number(l.quantity) || 0), 0); badge.hidden = !count; badge.textContent = count > 99 ? '99+' : String(count); }
  };
  const changed = () => { state.document = null; state.error = ''; persist(); };
  const options = (selected) => me.depots.map(d => '<option ' + (d === selected ? 'selected' : '') + ' value="' + esc(d) + '">' + esc(d) + '</option>').join('');
  const statusLabel = { draft: 'Brouillon', sending: 'À vérifier', sent: 'Créé dans Sage', uncertain: 'À vérifier dans Sage', failed: 'Envoi refusé' };
  const locked = () => state.document && ['sent', 'uncertain', 'sending'].includes(state.document.status);
  // Article à gamme : coloris scanné et son stock par dépôt, sinon le nombre de coloris.
  const saleColoris = (a) => {
    if (!a.gammes?.length) return '';
    const g = a.scan && a.gammes.find(x => x.no === a.scan.gammeNo);
    if (!g) return '<span class="sale-coloris">' + a.gammes.length + ' coloris</span>';
    return '<span class="sale-coloris on">Coloris ' + esc(g.label) + ' · ' +
      Object.entries(g.stocks || {}).map(([d, q]) => esc(d) + ' ' + (Number(q) || 0)).join(' · ') + '</span>';
  };
  function render() {
    if (!state.active) return;
    const doc = state.document;
    const block = locked() ? ' disabled' : '';
    const rows = state.lines.map((l, i) => '<article class="sale-cart-item"><div class="row between" style="align-items:flex-start"><div class="grow"><span class="tag">' + esc(l.articleRef) + '</span><h3>' + esc(l.name || l.articleRef) + '</h3><select class="sale-depot" aria-label="Dépôt de cet article" data-sale-field="depotCode" data-i="' + i + '"' + block + '>' + options(l.depotCode) + '</select></div><button class="icon-btn" data-sale="remove" data-i="' + i + '" aria-label="Retirer cet article"' + block + '>' + icon('trash-2', 15) + '</button></div>' +
      '<div class="sale-line-controls"><label>Remise (%)<input type="number" min="0" max="100" step="any" aria-label="Remise de cet article" placeholder="Sage" value="' + esc(l.discountPercent ?? '') + '" data-sale-field="discountPercent" data-i="' + i + '"' + block + '></label>' +
      '<div class="sale-qty"><button data-sale="minus" data-i="' + i + '" aria-label="Diminuer la quantité"' + block + '>−</button><input type="number" min="0.01" max="100000" step="any" aria-label="Quantité de cet article" value="' + esc(l.quantity) + '" data-sale-field="quantity" data-i="' + i + '"' + block + '><button data-sale="plus" data-i="' + i + '" aria-label="Augmenter la quantité"' + block + '>+</button></div></div></article>').join('');
    view.innerHTML = '<section class="stack"><div class="sale-title"><h2>' + icon('file-plus-2', 20) + 'Saisie de Vente</h2>' +
      (state.status?.ok ? '<span class="sale-badge">' + icon('zap', 11) + 'Sage 100 disponible</span>' : '<span class="chip amber">Brouillon</span>') + '</div>' +
      (state.error ? '<div class="card warn" role="alert">' + esc(state.error) + '</div>' : '') +
      (state.status && !state.status.ok ? '<div class="card warn small">' + esc(state.status.error) + ' Vous pouvez enregistrer un brouillon.</div>' : '') +
      '<fieldset class="sale-fields stack" style="border:0;padding:0;margin:0" ' + (state.busy ? 'disabled' : '') + '>' +
      '<div class="card stack"><div class="sale-section-heading"><label class="lbl" for="saleClientQuery">Client destinataire</label>' + icon('user', 16) + '</div>' +
      (state.client ? '<div class="sale-client-picked">' + icon('user-check', 18) + '<div><b>' + esc(state.client.code + ' - ' + state.client.name) + '</b><span>Client sélectionné dans Sage</span></div></div>' : '') +
      '<div class="row"><input class="field grow" id="saleClientQuery" placeholder="Rechercher un client Sage…" aria-label="Nom ou code client"' + block + '><button class="btn soft square" data-sale="clients" aria-label="Rechercher un client"' + block + '>' + icon('search') + '</button></div>' +
      state.clients.map((c, i) => '<button class="sale-choice" data-sale="client" data-i="' + i + '"' + block + '><b>' + esc(c.code + ' - ' + c.name) + '</b><span>' + esc(c.city || '') + '</span></button>').join('') +
      '</div><div class="card stack"><span class="lbl">Type de pièce</span><div class="sale-type-grid">' +
      [['DEVIS', 'Devis Commercial', 'file-text'], ['BC', 'Bon de Commande', 'shopping-cart']].map(([t, label, glyph]) =>
        '<button class="sale-type' + (state.type === t ? ' on' : '') + '" data-sale="type" data-type="' + t + '" aria-pressed="' + (state.type === t) + '"' + block + '>' + icon(glyph, 15) + label + '</button>').join('') +
      '</div><label class="sale-vendor"><span style="display:block;margin-bottom:5px">Vendeur de la transaction :</span><select data-sale-field="sellerCode" aria-label="Vendeur Sage"' + block + '><option value="">Choisir le vendeur Sage</option>' +
      state.sellers.map(s => '<option value="' + esc(s.code) + '"' + (s.code === state.sellerCode ? ' selected' : '') + '>' + esc(s.code) + '</option>').join('') + '</select></label>' +
      '<label><span class="lbl">Référence / note</span><input class="field" maxlength="17" placeholder="17 caractères maximum" aria-label="Note du document" value="' + esc(state.note) + '" data-sale-field="note"' + block + '></label></div>' +
      '<div class="sale-section-heading"><h3>Articles sélectionnés</h3><button class="btn danger sm" data-sale="clear"' + block + '>' + icon('trash-2', 12) + 'Vider</button></div>' +
      '<div class="row"><input class="field grow" id="saleArticleQuery" placeholder="Réf, désignation, code barre…" aria-label="Rechercher un article de vente"' + block + '><button class="btn soft square" data-sale="articles" aria-label="Chercher un article"' + block + '>' + icon('search') + '</button><button class="btn primary square" data-sale="scan" aria-label="Scanner un article"' + block + '>' + icon('qr-code', 22) + '</button></div>' +
      state.articles.map((a, i) => '<button class="sale-choice" data-sale="article" data-i="' + i + '"' + block + '><b>' + esc(a.name) + '</b><span>' + esc(a.ref) + ' · ' + fmtF(a.priceTtc) + (a.priceIsTtc ? ' TTC catalogue' : ' HT catalogue') + '</span>' + saleColoris(a) + '</button>').join('') +
      (rows || '<div class="sale-cart-empty">' + icon('shopping-cart', 32) + '<p>Aucun article dans le panier</p>' + (me.hiddenTabs?.includes('stock') ? '' : '<button class="btn soft sm" data-sale="catalogue" style="color:#008f4c;margin-top:5px">Accéder au catalogue</button>') + '</div>') +
      '<p class="sale-note">Une remise vide conserve les conditions du client dans Sage. Les prix, la TGC et les totaux sont calculés par Sage lors de la création.</p>' +
      (doc ? '<div class="' + (doc.status === 'sent' ? 'sale-receipt' : 'card') + '"><b>' + icon(doc.status === 'sent' ? 'check-circle-2' : 'clock', 15) + ' ' + esc(statusLabel[doc.status] || doc.status) + '</b>' +
        (doc.result ? '<p style="margin-top:6px">Pièce Sage : <strong>' + esc(doc.result.piece) + '</strong></p>' : '') +
        (doc.error ? '<p class="error">' + esc(doc.error) + '</p>' : '') + '<p class="sale-note" style="margin-top:6px">Demande ' + esc(doc.id) + '</p></div>' : '') +
      '<button class="btn soft block" data-sale="save"' + (locked() || !state.lines.length ? ' disabled' : '') + '>' + icon('file-check-2', 16) + 'Enregistrer le brouillon</button>' +
      '<div class="sale-total">' + (doc?.result
        ? '<div class="total-row"><span>Total HT :</span><strong>' + fmtF(doc.result.totalHt) + '</strong></div><div class="total-row"><span>TGC :</span><strong>' + fmtF(doc.result.totalTtc - doc.result.totalHt) + '</strong></div><div class="total-row grand-total"><span>Total TTC :</span><strong>' + fmtF(doc.result.totalTtc) + '</strong></div>'
        : '<p class="pending-totals">La numérotation et les totaux définitifs seront retournés par Sage.</p>') +
      '<button class="btn primary" data-sale="send"' + ((!doc && !state.lines.length) || doc?.status === 'sent' || !state.status?.ok || !me.permissions.includes('sales.send') ? ' disabled' : '') + (me.permissions.includes('sales.send') ? '' : ' title="Votre compte enregistre les brouillons sans les transmettre à Sage."') + '>' + icon('send', 16) +
      (state.busy ? 'Traitement…' : doc && ['uncertain', 'sending'].includes(doc.status) ? 'Vérifier le même envoi' : 'Transmettre directement à Sage 100') + '</button></div></fieldset>' +
      '<div class="row between"><button class="btn soft sm" data-sale="new">' + icon('file-plus-2', 15) + 'Nouveau document</button><span class="sale-note">' + state.history.length + ' document(s) enregistré(s)</span></div></section>';
  }
  async function refresh() {
    try {
      const [sellers, history, status] = await Promise.all([api('/sales/sellers'), api('/sales/documents'), api('/sales/status')]);
      state.sellers = sellers.rows; state.history = history.rows; state.status = status;
      if (state.document?.id) state.document = await api('/sales/documents/' + state.document.id);
      persist();
    } catch (e) { state.error = e.message; }
    render();
  }
  function add(a, chosenDepot, qty = 1) {
    // Sans choix : Magenta, qui donne aussi la numérotation Sage du document (souche du dépôt de la 1re ligne).
    const depotCode = chosenDepot || me.depots.find(d => /MAGENTA/i.test(d)) || me.depots.find(d => Number(a.stocks?.[d]) > 0) || me.depots[0] || '';
    const quantity = Number(qty) > 0 ? Number(qty) : 1;
    const row = state.lines.find(l => l.articleRef === a.ref && l.depotCode === depotCode);
    if (row) row.quantity = Number(row.quantity) + quantity;
    else state.lines.push({ articleRef: a.ref, name: a.name, quantity, depotCode, discountPercent: null });
    state.articles = []; changed(); render(); toast('Article ajouté au document.');
  }
  async function searchArticles(q, scan = false) {
    const token = ++request;
    const j = await api('/articles?q=' + encodeURIComponent(q));
    if (token !== request || !state.active) return;
    const exact = j.rows.find(a => a.ref.toUpperCase() === q.toUpperCase() || a.barcode === q || a.scan);
    if (scan && (exact || j.rows.length === 1)) add(exact || j.rows[0]);
    else { state.articles = j.rows; if (!j.rows.length) toast('Aucun article trouvé.', 'err'); render(); }
  }
  view.addEventListener('change', e => {
    if (!state.active || locked() || state.busy) return;
    const t = e.target; const field = t.dataset.saleField;
    if (!field) return;
    const i = t.dataset.i;
    if (i !== undefined) state.lines[Number(i)][field] = ['quantity', 'discountPercent'].includes(field) ? (field === 'discountPercent' && t.value === '' ? null : Number(t.value)) : t.value;
    else state[field] = t.value;
    changed(); render();
  });
  view.addEventListener('keydown', e => {
    if (!state.active || e.key !== 'Enter') return;
    if (e.target.id === 'saleClientQuery' || e.target.id === 'saleArticleQuery') {
      e.preventDefault();
      view.querySelector('[data-sale="' + (e.target.id === 'saleClientQuery' ? 'clients' : 'articles') + '"]')?.click();
    }
  });
  view.addEventListener('click', async e => {
    if (!state.active || state.busy) return;
    const b = e.target.closest('[data-sale]'); if (!b || b.disabled) return;
    const act = b.dataset.sale; const i = Number(b.dataset.i);
    try {
      if (act === 'catalogue') { document.querySelector('[data-tab="stock"]').click(); }
      else if (act === 'type') { state.type = b.dataset.type; changed(); render(); }
      else if (act === 'plus' || act === 'minus') { state.lines[i].quantity = Math.max(.01, Number(state.lines[i].quantity) + (act === 'plus' ? 1 : -1)); changed(); render(); }
      else if (act === 'clear') { if (state.lines.length && await confirmBox({ title: 'Vider le panier', html: '<p>Retirer tous les articles de ce panier ?</p>', okLabel: 'Vider' })) { state.lines = []; changed(); render(); } }
      else if (act === 'new') {
        if (state.lines.length && !await confirmBox({ title: 'Nouveau document', html: state.document && ['uncertain', 'sending'].includes(state.document.status) ? '<p>Un envoi reste à vérifier dans Sage. Contrôlez-le avant de recréer une pièce pour éviter un doublon.</p>' : '<p>Commencer un nouveau panier ? Les brouillons enregistrés restent dans la liste des documents.</p>', okLabel: 'Nouveau document' })) return;
        Object.assign(state, empty()); persist(); render();
      } else if (act === 'clients') {
        const q = view.querySelector('#saleClientQuery').value.trim();
        if (q.length < 2) return toast('Saisissez au moins 2 caractères.', 'err');
        const j = await api('/sales/clients?q=' + encodeURIComponent(q)); state.clients = j.rows;
        if (!j.rows.length) toast('Aucun client trouvé.', 'err');
        render();
      } else if (act === 'client') { state.client = state.clients[i]; state.clients = []; changed(); render(); }
      else if (act === 'articles') await searchArticles(view.querySelector('#saleArticleQuery').value.trim());
      else if (act === 'scan') openScanner({ title: 'Ajouter au document de vente', onCode: code => searchArticles(code, true) });
      else if (act === 'article') add(state.articles[i]);
      else if (act === 'remove') { state.lines.splice(i, 1); changed(); render(); }
      else if (act === 'open') {
        const d = await api('/sales/documents/' + b.dataset.id);
        Object.assign(state, { type: d.type, client: { code: d.clientCode, name: d.clientCode }, sellerCode: d.sellerCode, note: d.note, lines: d.lines, document: d, articles: [], clients: [] }); persist(); render();
      } else if (act === 'save') {
        if (!state.client || !state.sellerCode) return toast('Choisissez le client et le vendeur Sage.', 'err');
        state.busy = true; render();
        try {
          state.document = await api('/sales/documents', { method: 'POST', body: { type: state.type, clientCode: state.client.code, sellerCode: state.sellerCode, note: state.note, lines: state.lines } });
          persist(); toast('Brouillon enregistré.'); await refresh();
        } finally { state.busy = false; render(); }
      } else if (act === 'send') {
        if (!state.document && (!state.client || !state.sellerCode)) return toast('Choisissez le client et le vendeur Sage.', 'err');
        if (!await confirmBox({ title: 'Transmission Sage', html: '<p>' + esc((state.type === 'BC' ? 'Bon de commande' : 'Devis') + ' · ' + state.client.code) + '</p><p>' + state.lines.length + ' ligne(s). Sage attribuera le numéro et calculera les taxes et totaux.</p>', okLabel: 'Confirmer l’envoi' })) return;
        state.busy = true; render();
        try {
          // Envoi en un clic : le brouillon est d'abord enregistré (identifiant unique de la demande, conservé
          // sur le poste), puis envoyé avec ce même identifiant. Une relance après coupure réutilise cet
          // identifiant : Sage renvoie la même pièce au lieu d'en créer une deuxième.
          if (!state.document) {
            state.document = await api('/sales/documents', { method: 'POST', body: { type: state.type, clientCode: state.client.code, sellerCode: state.sellerCode, note: state.note, lines: state.lines } });
            persist();
          }
          state.document = await api('/sales/documents/' + state.document.id + '/send', { method: 'POST', body: {} });
          persist(); toast('Document créé dans Sage : ' + state.document.result.piece); await refresh();
        } catch (error) {
          state.error = error.message;
          if (state.document) state.document = await api('/sales/documents/' + state.document.id).catch(() => state.document);
          persist(); await refresh();
        } finally { state.busy = false; render(); }
      }
    } catch (error) { state.busy = false; state.error = error.message; render(); }
  });
  persist();
  return {
    async openDocument(id) {
      const d = await api("/sales/documents/" + encodeURIComponent(id));
      Object.assign(state, { type:d.type, client:{code:d.clientCode,name:d.clientCode}, sellerCode:d.sellerCode, note:d.note, lines:d.lines, document:d, articles:[], clients:[] }); persist();
    },
    async historyHtml() {
      const { rows } = await api("/sales/documents");
      return rows.length ? rows.map(d => '<button class="sale-choice" data-act="sale-open" data-id="' + esc(d.id) + '"><b>' + icon(d.status === "sent" ? "file-check-2" : "clock",16) + " " + esc((d.type === "BC" ? "Bon de commande" : "Devis") + " · " + (d.result?.piece || d.clientCode)) + '</b><span>' + esc(statusLabel[d.status] || d.status) + " · " + esc(frDateTime(d.createdAt)) + "</span></button>").join("") : '<div class="empty">Aucun document de vente enregistré.</div>';
    },
    open() { state.active = true; render(); refresh(); },
    close() { state.active = false; request++; },
    addFromStock(article, depotCode, qty = 1) { if (locked()) { toast('Commencez un nouveau document avant d’ajouter un article.', 'err'); return; } add(article, depotCode, qty); const button = document.getElementById('btnSale'); if (button && !matchMedia('(prefers-reduced-motion: reduce)').matches) button.animate([{transform:'scale(1)'},{transform:'scale(1.2)'},{transform:'scale(1)'}], {duration:300}); },
    render,
  };
}
