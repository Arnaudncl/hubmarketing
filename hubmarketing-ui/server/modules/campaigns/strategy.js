// Stratégie marketing d'une campagne (étape 5) : budget fixé par l'administrateur, répartition par
// canal (prévu / dépensé), temps forts datés. Enregistrée dans la campagne (campaign.strategy).

export const STRATEGY_CHANNELS = ['meta', 'google', 'tiktok', 'influence', 'newsletter', 'reserve'] // numérique uniquement;
export const STRATEGY_OBJECTIVES = ['destockage', 'trafic', 'notoriete', 'ca'];
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const money = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, 1e10) : 0; };
const text = (v, max) => String(v ?? '').replace(/\r/g, '').slice(0, max);

export function sanitizeStrategy(raw) {
  const channels = [];
  const seen = new Set();
  for (const c of Array.isArray(raw?.channels) ? raw.channels : []) {
    if (!STRATEGY_CHANNELS.includes(c?.key) || seen.has(c.key)) continue;
    seen.add(c.key);
    channels.push({ key: c.key, planned: money(c.planned), spent: money(c.spent), notes: text(c.notes, 500) });
  }
  const phases = (Array.isArray(raw?.phases) ? raw.phases : []).slice(0, 12).map((p) => ({
    label: text(p?.label, 60) || 'Temps fort',
    date: YMD.test(String(p?.date || '')) ? p.date : '',
    actions: text(p?.actions, 1000),
  }));
  return {
    budget: money(raw?.budget),
    objective: STRATEGY_OBJECTIVES.includes(raw?.objective) ? raw.objective : 'destockage',
    caTarget: money(raw?.caTarget),
    channels,
    phases,
    plan: text(raw?.plan, 30000), // stratégie détaillée collée depuis une IA
  };
}
