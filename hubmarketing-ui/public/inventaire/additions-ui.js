// Ajouts de quantité côté direction : règles d'affichage et de validation partagées par l'onglet Direction
// de la page Magasin (direction-mobile.js) et le back office bureau (direction.js).
//  - Ligne « sage »    : Appliquer (entrée de stock par SageStockApi), Saisi dans Sage ou Ignorer ; décision obligatoire si alerte.
//  - Ligne « manual »  : article à gamme, entrée à saisir dans Sage par coloris puis « Saisi dans Sage », ou Ignorer.
//  - Ligne « blocked » : sans PU HT ; Saisi dans Sage, Ignorer, ou renseigner le prix d'achat dans Sage puis Actualiser.
// « Saisi dans Sage » permet d'ajouter malgré les alertes : la direction fait l'entrée elle-même dans Sage.
import { api, esc, fmtF, fmtQty, frDate, modal, confirmBox, toast } from './common.js';

export const ADD_STATUS_TONE = { submitted: 'amber', partial: 'amber', validated: 'green', rejected: 'red', cancelled: '' };
const CHOICES = {
  sage: [['apply', 'Appliquer'], ['manual', 'Saisi dans Sage'], ['skip', 'Ignorer']],
  manual: [['manual', 'Saisi dans Sage'], ['skip', 'Ignorer']],
  blocked: [['manual', 'Saisi dans Sage'], ['skip', 'Ignorer']],
};
// Le service d'ajustement n'est nécessaire que pour les lignes « Appliquer » encore possibles.
export const needsSageService = (review) => review.rows.some((r) => r.mode === 'sage');
export const sageUnavailableText = (database) => `Sur ${database}, House Insight ne peut pas ajouter le stock dans Sage tout seul : faites l’entrée dans Sage puis choisissez « Saisi dans Sage », ou « Ignorer ».`;

export function createAdditionDecisions() {
  let decisions = {};
  const of = (r) => decisions[r.key] || (r.mode === 'sage' && !r.needsDecision ? 'apply' : '');
  return {
    reset() { decisions = {}; },
    set(key, v) { decisions[key] = v; },
    of,
    undecided: (review) => review.rows.filter((r) => r.mode === 'sage' && !of(r)),
    chosen: (review) => review.rows.filter((r) => r.mode !== 'done' && of(r)),
    apply: (review) => review.rows.filter((r) => r.mode === 'sage' && of(r) === 'apply'),
    payload: (review) => Object.fromEntries(review.rows.filter((r) => r.mode !== 'done' && of(r)).map((r) => [r.key, of(r)])),
  };
}

// Boutons de décision d'une ligne ; attr = attribut data-* écouté par la page (data-dir ou data-act).
export function decisionButtons(r, d, attr) {
  const choices = CHOICES[r.mode];
  if (!choices) return '';
  return `<div class="decide" role="group" aria-label="Décision ${esc(r.ref)}">${choices.map(([v, label]) => `<button ${attr}="add-decide" data-key="${esc(r.key)}" data-v="${v}" class="${v === 'skip' ? 'skip' : 'apply'} ${d === v ? 'on' : ''}">${label}</button>`).join('')}</div>`;
}

export const modeLabel = (r) => ({
  sage: `<b>${fmtQty(r.stockNow)} → ${fmtQty(r.target)}</b>`,
  manual: 'Saisie Sage par coloris',
  blocked: '<span style="color:var(--red)">PU HT manquant</span>',
  done: r.done?.how === 'skip' ? 'Ignoré' : r.done?.how === 'manual' ? 'Saisi dans Sage ✓' : `${fmtQty(r.done?.sentQty)} ✓`,
}[r.mode] || '');

// Contrôle achats/ventes d'une ligne, en une phrase.
export const controlText = (r, reportingEnabled) => (reportingEnabled
  ? `Achats ${fmtQty(r.purchasesAll)} − ventes ${fmtQty(r.salesAll)} = ${fmtQty(r.expected)} · stock tous dépôts ${fmtQty(r.stockAll)} → ${fmtQty(r.afterAll)}${r.lastPurchase ? ` · dernier achat ${frDate(r.lastPurchase)}` : ''}`
  : 'Achats et ventes indisponibles (reporting)');

// Récapitulatif puis envoi ; renvoie true si la validation a été faite.
export async function validateAddition({ review, dec, sage }) {
  const add = review.addition;
  const apply = dec.apply(review);
  const chosen = dec.chosen(review);
  const manual = chosen.filter((r) => dec.of(r) === 'manual');
  const skip = chosen.filter((r) => dec.of(r) === 'skip');
  const value = apply.reduce((s, r) => s + r.value, 0);
  const ok = await confirmBox({
    title: 'Traiter l’ajout de quantité',
    html: `${apply.length ? `<div class="card warn small" style="margin-bottom:12px"><i class="fa-solid fa-triangle-exclamation"></i> Action réelle dans Sage, base <b>${esc(sage?.database || '')}</b> : une entrée de stock par article, dépôt <b>${esc(add.depot)}</b>.</div>` : ''}
      <p style="margin:0 0 8px"><b>${apply.length}</b> entrée(s) Sage (${fmtF(value)} au PU HT)${manual.length ? ` · ${manual.length} saisie(s) faite(s) dans Sage` : ''}${skip.length ? ` · ${skip.length} ignorée(s)` : ''}</p>
      ${apply.map((r) => `<div class="doc-row"><span class="mono">${esc(r.ref)}</span><span class="ellipsis">${esc(r.name)}</span><span class="mono">${fmtQty(r.stockNow)} → <b>${fmtQty(r.target)}</b></span><b class="mono pos">+${fmtQty(r.qty)}</b></div>`).join('')}
      <p class="muted small" style="margin:10px 0 0">Quantité envoyée = stock Sage au moment de l'envoi + quantité ajoutée.</p>`,
    okLabel: apply.length ? `Ajuster ${apply.length} article(s) dans Sage` : 'Enregistrer',
  });
  if (!ok) return false;
  const wait = modal({ title: 'Traitement en cours', body: '<div class="empty"><p>Envoi à Sage… Ne fermez pas la page.</p></div>' });
  try {
    const out = await api(`/additions/${add.id}/validate`, { method: 'POST', body: { decisions: dec.payload(review) } });
    wait.close();
    const failed = out.results.filter((r) => !r.ok);
    modal({
      title: out.statusLabel,
      body: `<p style="margin-top:0"><b>${out.results.length - failed.length}</b> entrée(s) passée(s) dans Sage${out.manual.length ? `, ${out.manual.length} saisie(s) manuelle(s)` : ''}${out.skipped.length ? `, ${out.skipped.length} ignorée(s)` : ''}.</p>
        ${failed.length ? `<div class="card warn small"><b>${failed.length} refus de Sage</b> : relancez après correction (les articles passés ne sont pas renvoyés).${failed.map((f) => `<div><span class="mono">${esc(f.ref)}</span> : ${esc(f.error)}</div>`).join('')}</div>` : ''}`,
    });
    return true;
  } catch (e) {
    wait.close();
    toast(e.message, 'err');
    return false;
  }
}

export async function rejectAddition(id) {
  const ok = await confirmBox({ title: 'Rejeter l’ajout de quantité', html: '<p style="margin-top:0">Aucune modification du stock Sage. Le vendeur voit le rejet et le motif.</p><label class="lbl" for="ajReason">Motif</label><input id="ajReason" class="field">', okLabel: 'Rejeter', okClass: 'danger' });
  if (!ok) return false;
  try {
    await api(`/additions/${id}/cancel`, { method: 'POST', body: { reject: true, reason: document.getElementById('ajReason')?.value || '' } });
    toast('Ajout rejeté.');
    return true;
  } catch (e) { toast(e.message, 'err'); return false; }
}
