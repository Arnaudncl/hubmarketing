// Comparaison d'une période avec les mêmes mois de N-1. rowsN1 suit l'ordre de rows ; null = mois absent de l'historique chargé.
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sum = (rows, key) => rows.reduce((s, r) => s + num(r?.[key]), 0);
const change = (now, before) => (before > 0 ? ((now - before) / before) * 100 : null);

// Un seul mois N-1 manquant fausserait le total et l'écart : dans ce cas, pas de comparaison (total 0, écart null).
export function compareN1(rows, rowsN1, key = "sageAmount") {
  const complete = rows.length > 0 && rows.every((_, i) => !!rowsN1[i]);
  const total = sum(rows, key);
  const totalN1 = complete ? sum(rowsN1, key) : 0;
  const disposals = key === "sageAmount" ? sum(rows, "disposalsAmount") : 0;
  const disposalsN1 = key === "sageAmount" && complete ? sum(rowsN1, "disposalsAmount") : 0;
  return {
    complete, total, totalN1, disposals, disposalsN1,
    delta: totalN1 > 0 ? total - totalN1 : null,
    deltaPct: change(total, totalN1),
    // Hors cessions d'immobilisations : null quand il n'y en a pas, l'écart normal suffit.
    deltaPctExDisposals: disposals || disposalsN1 ? change(total - disposals, totalN1 - disposalsN1) : null,
  };
}

// Retire les périodes entamées avant le premier mois chargé : leur total serait partiel.
export function fullPeriods(years, firstMonth, startMonth) {
  const full = years.filter((y) => `${y}-${String(startMonth).padStart(2, "0")}` >= firstMonth);
  return full.length ? full : years;
}
