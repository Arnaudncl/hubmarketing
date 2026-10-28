// Ajouts de quantité côté direction : règles d'affichage et de validation partagées par l'onglet Direction
// de la page Magasin (direction-mobile.js) et le back office bureau (direction.js).
//  - Ligne « sage »    : Ajouter dans Sage (mouvement d'entrée créé par House Insight, coloris compris), Déjà saisi dans Sage
//    ou Ignorer ; décision obligatoire si alerte.
//  - Ligne « blocked » : sans PU HT ou résultat Sage incertain ; Déjà saisi dans Sage, Ignorer, ou renseigner le prix puis Actualiser.
import { api, esc, fmtF, fmtQty, frDate, modal, confirmBox, toast } from './common.js';

export const ADD_STATUS_TONE = { submitted: 'amber', partial: 'amber', validated: 'green', rejected: 'red', cancelled: '' };
const CHOICES = {
  sage: [['apply', 'Ajouter dans Sage'], ['manual', 'Déjà saisi dans Sage'], ['skip', 'Ignorer']],
  blocked: [['manual', 'Déjà saisi dans Sage'], ['skip', 'Ignorer']],
};
// Le service d'ajustement n'est nécessaire que pour les lignes « Appliquer » encore possibles.
export const needsSageService = (review) => review.rows.some((r) => r.mode === 'sage');
export const sageUnavailableText = (database) => `Sur ${database}, House Insight ne peut pas écrire dans Sage depuis ce serveur : faites l’entrée dans Sage puis choisissez « Déjà saisi dans Sage », ou « Ignorer ».`;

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

// Stock du coloris pour un article à gamme, de l'article sinon.
export const modeLabel = (r) => {
  const now = r.gammeLabel ? (r.gammeStockNow ?? 0) : r.stockNow;
  return {
    sage: `<b>${fmtQty(now)} → ${fmtQty(now + r.qty)}</b>`,
    blocked: r.done?.uncertain ? '<span style="color:var(--red)">À vérifier dans Sage</span>' : '<span style="color:var(--red)">PU HT manquant</span>',
    done: r.done?.how === 'skip' ? 'Ignoré' : r.done?.how === 'manual' ? 'Saisi dans Sage ✓' : `Entrée ${esc(r.done?.piece || '')} ✓`,
  }[r.mode] || '';
};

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
    html: `${apply.length ? `<div class="card warn small" style="margin-bottom:12px"><i class="fa-solid fa-triangle-exclamation"></i> Action réelle dans Sage, base <b>${esc(add.database || sage?.database || '')}</b> : un mouvement d'entrée de stock, dépôt <b>${esc(add.depot)}</b>, référence ${esc(add.number)}.</div>` : ''}
      <p style="margin:0 0 8px"><b>${apply.length}</b> entrée(s) Sage (${fmtF(value)} au PU HT)${manual.length ? ` · ${manual.length} saisie(s) faite(s) dans Sage` : ''}${skip.length ? ` · ${skip.length} ignorée(s)` : ''}</p>
      ${apply.map((r) => `<div class="doc-row"><span class="mono">${esc(r.ref)}</span><span class="ellipsis">${esc(r.name)}${r.gammeLabel ? ` · ${esc(r.gammeLabel)}` : ''}</span><span class="mono">${modeLabel(r)}</span><b class="mono pos">+${fmtQty(r.qty)}</b></div>`).join('')}
      <p class="muted small" style="margin:10px 0 0">Les quantités s'ajoutent au stock Sage, valorisées au PU HT ; tout passe dans un seul mouvement.</p>`,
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
      body: `<p style="margin-top:0">${out.results.length && !failed.length ? `Mouvement d'entrée <b>${esc(out.results[0].piece)}</b> créé dans Sage : <b>${out.results.length}</b> ligne(s)` : '<b>0</b> ligne ajoutée dans Sage'}${out.manual.length ? `, ${out.manual.length} déjà saisie(s)` : ''}${out.skipped.length ? `, ${out.skipped.length} ignorée(s)` : ''}.</p>
        ${failed.length ? `<div class="card warn small"><b>${failed[0].uncertain ? 'Résultat Sage incertain' : 'Sage a refusé le mouvement'}</b> : ${esc(failed[0].error)}.<br>${failed[0].uncertain ? `Vérifiez dans Sage le mouvement ${esc(add.number)} avant toute autre action.` : 'Rien n’a été écrit ; corrigez puis relancez.'}</div>` : ''}`,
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
