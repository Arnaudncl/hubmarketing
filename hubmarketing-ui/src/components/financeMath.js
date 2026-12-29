// Calculs de l'écran Gestion à partir des mois renvoyés par /api/sage/finance.
const FIELDS = ["sales", "cost", "margin", "income", "exceptional", "charges", "staffEstimate", "result"];

// Cumul des mois donnés, pour N ("current") ou N-1 ("previous").
export function sumMonths(months, side) {
  const total = Object.fromEntries(FIELDS.map((f) => [f, 0]));
  total.families = {};
  months.forEach((m) => {
    FIELDS.forEach((f) => { total[f] += m[side][f]; });
    Object.entries(m[side].families).forEach(([id, v]) => { total.families[id] = (total.families[id] || 0) + v; });
  });
  return total;
}

export const change = (now, before) => (before > 0 ? ((now - before) / before) * 100 : null);

// Ventes mensuelles qui couvrent tout juste les charges, au taux de marge de la période.
export function breakEven(total, monthCount) {
  const rate = total.sales > 0 ? total.margin / total.sales : 0;
  return rate > 0 && monthCount > 0 ? Math.max(0, total.charges - total.income) / rate / monthCount : null;
}

// range : [premier mois, dernier mois exclu], en rang dans l'exercice.
const sumRange = (values, range) => values.slice(...range).reduce((a, b) => a + b, 0);
export const accountTotals = (account, range) => {
  const now = sumRange(account.current, range);
  const before = sumRange(account.previous, range);
  return { ...account, now, before, delta: now - before };
};

// Nature de dépense = 3 premiers chiffres du compte : un loyer passé d'un compte à un autre ne crée pas de faux écart.
const NATURES = {
  604: "Études et prestations", 605: "Matériel et équipements", 606: "Énergie, eau et fournitures", 611: "Sous-traitance", 612: "Crédit-bail", 613: "Loyers et locations", 614: "Charges locatives",
  615: "Entretien et réparations", 616: "Assurances", 617: "Études", 618: "Documentation", 621: "Personnel extérieur", 622: "Honoraires et commissions", 623: "Publicité et cadeaux", 624: "Transports", 625: "Déplacements et réceptions",
  626: "Téléphone, internet et courrier", 627: "Frais bancaires", 628: "Cotisations et services divers", 633: "Formation", 635: "Patente et taxes", 651: "Licences et abonnements", 654: "Créances perdues", 658: "Charges de gestion courante",
  661: "Intérêts bancaires", 666: "Pertes de change", 681: "Amortissements et provisions",
};
export function natureMoves(accounts, range) {
  const groups = new Map();
  accounts.filter((a) => a.kind === "charge").forEach((a) => {
    const code = a.code.slice(0, 3);
    const t = accountTotals(a, range);
    const g = groups.get(code) || { code, label: NATURES[code] || a.label, now: 0, before: 0, delta: 0 };
    groups.set(code, { ...g, now: g.now + t.now, before: g.before + t.before, delta: g.delta + t.delta });
  });
  return [...groups.values()].filter((g) => Math.round(g.delta)).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

// Familles presque vides alors qu'elles pesaient l'an dernier : saisie sans doute en retard, pas une économie.
export const lateFamilies = (families, now, before) => families
  .map((f) => ({ ...f, now: now.families[f.id] || 0, before: before.families[f.id] || 0 }))
  .filter((f) => f.before >= 500000 && f.now < f.before * 0.1);

// Graduations rondes couvrant [min, max], zéro compris.
export function ticks(min, max, count = 4) {
  const low = Math.min(0, min);
  const high = Math.max(0, max);
  const raw = (high - low || 1) / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * base).find((s) => s >= raw);
  const list = [];
  for (let v = Math.floor(low / step) * step; v < high + step * 0.999; v += step) list.push(Math.round(v));
  return list;
}
