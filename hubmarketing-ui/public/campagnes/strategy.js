// Stratégie marketing et budget (étape 5) : module ES pur, testé côté Node.

// Budget réservé aux canaux numériques.
export const CHANNELS = [
  { key: 'meta', label: 'Meta Ads (Facebook / Instagram sponsorisé)' },
  { key: 'google', label: 'Google Ads (Search, Shopping, YouTube)' },
  { key: 'tiktok', label: 'TikTok Ads' },
  { key: 'influence', label: 'Influence / créateurs de contenu' },
  { key: 'newsletter', label: 'Newsletter / SMS' },
  { key: 'reserve', label: 'Réserve (boost des publications qui marchent)' },
];

export const OBJECTIVES = {
  destockage: { label: 'Déstockage', split: { meta: 50, google: 20, tiktok: 10, influence: 0, newsletter: 10, reserve: 10 } },
  trafic: { label: 'Trafic en magasin', split: { meta: 50, google: 15, tiktok: 10, influence: 5, newsletter: 10, reserve: 10 } },
  notoriete: { label: 'Notoriété / image', split: { meta: 40, google: 10, tiktok: 20, influence: 20, newsletter: 0, reserve: 10 } },
  ca: { label: 'Chiffre d’affaires', split: { meta: 45, google: 30, tiktok: 5, influence: 0, newsletter: 10, reserve: 10 } },
};

const ROUND = 1000; // montants arrondis au millier de francs

// Répartit le budget selon l'objectif ; la réserve absorbe l'arrondi pour que le total soit exact.
export function allocate(budget, objective = 'destockage', previous = []) {
  const split = (OBJECTIVES[objective] || OBJECTIVES.destockage).split;
  const prev = new Map(previous.map((c) => [c.key, c]));
  const out = CHANNELS.map(({ key }) => ({
    key,
    planned: Math.round(((budget || 0) * (split[key] || 0)) / 100 / ROUND) * ROUND,
    spent: prev.get(key)?.spent || 0,
    notes: prev.get(key)?.notes || '',
  }));
  const diff = (budget || 0) - out.reduce((a, c) => a + c.planned, 0);
  out.find((c) => c.key === 'reserve').planned += diff;
  return out;
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shift = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };

// Temps forts calculés d'après les dates de la campagne.
export function defaultPhases(startDate, endDate) {
  const [y1, m1, d1] = startDate.split('-').map(Number);
  const [y2, m2, d2] = endDate.split('-').map(Number);
  const days = Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86_400_000);
  const phases = [
    { label: 'Teaser', date: shift(startDate, -3), actions: 'Story « bientôt », visuel mystère, annonce newsletter.' },
    { label: 'Lancement', date: startDate, actions: 'Publication des visuels produits, sponsorisation Meta et Google, newsletter de lancement.' },
  ];
  if (days >= 6) phases.push({ label: 'Relance', date: shift(startDate, Math.floor(days / 2)), actions: 'Focus sur les meilleures ventes, nouvelle sponsorisation, rappel des prix.' });
  if (days >= 3) phases.push({ label: 'Dernière chance', date: shift(endDate, -2), actions: '« Plus que 2 jours », stories compte à rebours, relance newsletter / SMS.' });
  return phases;
}

export function strategyTotals(strategy, potentialTtc = 0) {
  const planned = (strategy?.channels || []).reduce((a, c) => a + (c.planned || 0), 0);
  const spent = (strategy?.channels || []).reduce((a, c) => a + (c.spent || 0), 0);
  const budget = strategy?.budget || 0;
  const ca = strategy?.caTarget || potentialTtc || 0;
  return {
    budget, planned, spent,
    remaining: budget - spent,
    overPlanned: planned > budget,
    overSpent: spent > budget,
    shareOfCa: ca > 0 && budget > 0 ? (budget / ca) * 100 : null, // budget en % du CA visé
    roi: budget > 0 && ca > 0 ? ca / budget : null, // CA visé par franc investi
  };
}

const fmt = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} F`;
const fr = (d) => (d ? d.split('-').reverse().join('/') : '');

export function buildStrategyPrompt({ campaign, strategy, products = [] }) {
  const label = (k) => CHANNELS.find((c) => c.key === k)?.label || k;
  return [
    'Tu es responsable marketing du magasin de meubles et de décoration House à Nouméa (Nouvelle-Calédonie, site house-store.com).',
    `Construis le plan média détaillé de la campagne « ${campaign.name} », du ${fr(campaign.startDate)} au ${fr(campaign.endDate)}.`,
    `Objectif : ${(OBJECTIVES[strategy.objective] || OBJECTIVES.destockage).label}. Budget total : ${fmt(strategy.budget)} (montants en francs CFP, « F »).${strategy.caTarget ? ` CA visé : ${fmt(strategy.caTarget)}.` : ''}`,
    '',
    ...((strategy.channels || []).some((c) => c.planned > 0)
      ? ['Répartition actuelle du budget (point de départ : corrige-la si une autre répartition est plus efficace, en justifiant) :',
        ...strategy.channels.filter((c) => c.planned > 0).map((c) => `- ${label(c.key)} : ${fmt(c.planned)}${c.notes ? ` (${c.notes})` : ''}`)]
      : [`Propose toi-même la répartition du budget entre ces canaux numériques : ${CHANNELS.map((c) => c.label).join(', ')}.`]),
    '',
    'Temps forts :',
    ...(strategy.phases || []).map((p) => `- ${p.label}${p.date ? ` (${fr(p.date)})` : ''} : ${p.actions}`),
    '',
    'Produits mis en avant (prix exacts, à ne pas modifier) :',
    ...products.map((p) => `- ${p.name} : ${p.remisePct > 0 ? `${fmt(p.discountedTtc)} au lieu de ${fmt(p.priceTtc)} (-${p.remisePct} %)` : fmt(p.priceTtc)}`),
    '',
    'Le budget est uniquement numérique (réseaux sociaux, Google, influence, newsletter / SMS).',
    'Donne : 1) le calendrier jour par jour (canal, action, message, budget du jour) ; 2) pour Meta Ads et TikTok Ads : audiences locales (Nouméa et Grand Nouméa), formats, durée et budget par ensemble de publicités ; 3) les messages clés par temps fort ; 4) les indicateurs à suivre et les seuils pour ajuster le budget en cours de campagne.',
    '',
    `Termine ta réponse par ce bloc JSON (montants entiers en francs, total = budget, dates AAAA-MM-JJ, canaux parmi : ${CHANNELS.map((c) => c.key).join(', ')}) :`,
    '```json',
    '{ "budget": 0, "canaux": [ { "canal": "meta", "montant": 0, "notes": "ciblage, format" } ], "temps_forts": [ { "nom": "Lancement", "date": "AAAA-MM-JJ", "actions": "..." } ] }',
    '```',
  ].join('\n');
}

const norm = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const CHANNEL_WORDS = [
  ['meta', ['meta', 'facebook', 'instagram']],
  ['google', ['google', 'youtube', 'search', 'shopping']],
  ['tiktok', ['tiktok', 'tik tok']],
  ['influence', ['influen', 'createur', 'ugc']],
  ['newsletter', ['newsletter', 'sms', 'mail']],
  ['reserve', ['reserve', 'imprevu', 'boost']],
];
export function channelKeyOf(name) {
  const n = norm(name);
  return CHANNEL_WORDS.find(([, words]) => words.some((w) => n.includes(w)))?.[0] || null;
}
const amount = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d,.-]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
const isoDate = (v) => {
  const s = String(v ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};

// Lit le bloc JSON final d'une stratégie rédigée par une IA (ChatGPT, Claude, Gemini…).
// Renvoie { budget, channels (planned + notes par canal connu), phases, ignored } ou { error }.
export function parseAiStrategy(text) {
  const src = String(text || '');
  const blocks = [...src.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  const candidates = blocks.length ? blocks.reverse() : [src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1)];
  let data = null;
  for (const c of candidates) {
    try { const d = JSON.parse(c.trim()); if (d && typeof d === 'object') { data = d; break; } } catch { /* bloc suivant */ }
  }
  if (!data) return { error: 'Aucun bloc JSON lisible : demandez à l’IA de terminer par le bloc JSON de la consigne.' };
  const rawChannels = data.canaux || data.channels || [];
  const byKey = new Map();
  const ignored = [];
  for (const c of Array.isArray(rawChannels) ? rawChannels : []) {
    const name = c?.canal ?? c?.channel ?? c?.nom ?? c?.key ?? '';
    const key = channelKeyOf(name);
    const value = amount(c?.montant ?? c?.budget ?? c?.planned ?? c?.amount);
    if (!key) { if (value > 0 || name) ignored.push(String(name)); continue; }
    const prev = byKey.get(key) || { planned: 0, notes: [] };
    prev.planned += value;
    if (c?.notes || c?.ciblage) prev.notes.push(String(c.notes || c.ciblage));
    byKey.set(key, prev);
  }
  const channels = CHANNELS.map(({ key }) => ({ key, planned: byKey.get(key)?.planned || 0, notes: (byKey.get(key)?.notes || []).join(' · ').slice(0, 500) }));
  const rawPhases = data.temps_forts || data.tempsForts || data.phases || [];
  const phases = (Array.isArray(rawPhases) ? rawPhases : []).slice(0, 12).map((p) => ({
    label: String(p?.nom ?? p?.label ?? p?.name ?? 'Temps fort').slice(0, 60),
    date: isoDate(p?.date),
    actions: String(Array.isArray(p?.actions) ? p.actions.join(' ; ') : (p?.actions ?? p?.description ?? '')).slice(0, 1000),
  }));
  const planned = channels.reduce((a, c) => a + c.planned, 0);
  return { budget: amount(data.budget ?? data.budget_total) || planned, channels, phases, ignored };
}
