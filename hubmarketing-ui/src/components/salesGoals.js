// Objectifs commerciaux : chaque mois vise le même mois de N-1, augmenté de la progression choisie.
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export function salesGoals(rows, priorRows, growthPct) {
  const factor = 1 + num(growthPct) / 100;
  const actual = new Map((rows || []).map((r) => [r.yearMonth, num(r.sageAmount)]));
  const months = (priorRows || []).map((r) => {
    const [y, m] = String(r.yearMonth).split("-");
    const yearMonth = `${Number(y) + 1}-${m}`;
    const prior = num(r.sageAmount);
    return { yearMonth, prior, target: prior * factor, actual: actual.has(yearMonth) ? actual.get(yearMonth) : null };
  }).sort((a, b) => a.yearMonth.localeCompare(b.yearMonth));
  const sum = (list, key) => list.reduce((s, x) => s + num(x[key]), 0);
  const elapsed = months.filter((x) => x.actual !== null);
  return {
    months,
    period: { actual: sum(elapsed, "actual"), target: sum(months, "target") },
    toDate: { actual: sum(elapsed, "actual"), target: sum(elapsed, "target") },
    month: elapsed[elapsed.length - 1] || null,
  };
}
