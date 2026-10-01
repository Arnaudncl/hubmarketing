// Passage campagne -> promotions Sage (+ synchro PrestaShop faite par /api/sage/promotions/create-batch).
// Une promotion Sage porte un seul taux de remise : on crée une promotion par taux distinct.
// Les groupes déjà créés avec succès ne sont jamais recréés (relance possible des seuls échecs).

const SAGE_INTITULE_MAX = 35;
const pctKey = (v) => Math.round(Number(v) * 100) / 100;

export function buildPromotionIntitule(name, remisePct) {
  const suffix = ` -${String(pctKey(remisePct)).replace('.', ',')}%`;
  const base = String(name || 'Campagne').trim().replace(/\s+/g, ' ');
  return `${base.slice(0, SAGE_INTITULE_MAX - suffix.length).trim()}${suffix}`;
}

// Renvoie les promotions à créer (hors groupes déjà créés) et les groupes déjà en place.
export function buildPromotionPlan(campaign) {
  const groups = new Map();
  for (const item of campaign?.items || []) {
    const pct = pctKey(item?.remisePct || 0);
    if (!(pct > 0) || !item?.ref) continue;
    if (!groups.has(pct)) groups.set(pct, []);
    groups.get(pct).push(item.ref);
  }
  const done = new Set(
    (campaign?.promotions || []).filter((p) => p?.created && p?.promoId).map((p) => pctKey(p.remisePct))
  );
  const toCreate = [];
  const alreadyCreated = [];
  for (const [pct, refs] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const promo = {
      intitule: buildPromotionIntitule(campaign.name, pct),
      dateDebut: campaign.startDate,
      dateFin: campaign.endDate,
      remisePct: pct,
      refs,
    };
    (done.has(pct) ? alreadyCreated : toCreate).push(promo);
  }
  return { toCreate, alreadyCreated };
}

// Fusionne les résultats de create-batch dans l'historique de la campagne.
export function mergePromotionResults(previous = [], planned = [], results = [], at = new Date().toISOString()) {
  const byPct = new Map((previous || []).map((p) => [pctKey(p.remisePct), p]));
  planned.forEach((promo, index) => {
    const r = results.find((x) => Number(x?.index) === index) || results[index] || {};
    byPct.set(pctKey(promo.remisePct), {
      remisePct: promo.remisePct,
      intitule: promo.intitule,
      refs: Array.isArray(r.refs) && r.refs.length ? r.refs : promo.refs,
      promoId: r.promoId || null,
      created: !!r.created,
      prestaOk: !!r.syncOk,
      droppedRefs: Array.isArray(r.droppedRefs) ? r.droppedRefs : [],
      blockedRefs: Array.isArray(r.blockedRefs) ? r.blockedRefs : [],
      message: String(r.message || (r.created ? 'Promotion créée.' : 'Création impossible.')),
      at,
    });
  });
  return [...byPct.values()].sort((a, b) => a.remisePct - b.remisePct);
}
