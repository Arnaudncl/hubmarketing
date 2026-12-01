// Chevauchements d'articles entre campagnes : un article n'est jamais dans deux promotions à la fois.
//  1. Déstockage prioritaire : un article d'une promotion Sage SANS date de fin (déstockage permanent)
//     est exclu de toute nouvelle campagne.
//  2. Démarques successives (soldes) : sur des périodes qui se chevauchent, la campagne qui commence le
//     plus tard l'emporte. Les articles de la 2e démarque sont retirés de la 1re (liste de la campagne
//     et, si elle est déjà créée, promotion Sage + prix spécifiques PrestaShop). À l'inverse, un article
//     déjà prévu dans une démarque qui commence après la campagne en est exclu.

const up = (v) => String(v || '').trim().toUpperCase();
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
const periodsOverlap = (a, b) => !!(a?.startDate && a?.endDate && b?.startDate && b?.endDate
  && a.startDate <= b.endDate && a.endDate >= b.startDate);

export const OVERLAP_REASONS = {
  destockage: 'Déstockage sans date de fin (prioritaire)',
  later: 'Déjà dans une démarque qui commence plus tard',
  same_start: 'Déjà dans une campagne qui commence le même jour',
};

/**
 * @param campaign  campagne à appliquer ({ id, startDate, endDate, items, promotions })
 * @param campaigns toutes les campagnes enregistrées
 * @param sageRows  lignes Sage (une par article et par promotion) qui chevauchent la période :
 *                  { ref, promoId, intitule, debut, fin } — debut/fin null = sans date
 * @returns {{ excluded: Array, transfers: { campaigns: Array, sage: Array } }}
 */
export function resolveCampaignOverlaps(campaign, { campaigns = [], sageRows = [] } = {}) {
  const refs = new Set((campaign?.items || []).map((i) => up(i.ref)).filter(Boolean));
  const ownPromoIds = new Set((campaign?.promotions || []).filter((p) => p?.promoId).map((p) => Number(p.promoId)));
  const others = (campaigns || []).filter((c) => c && c.id !== campaign?.id && periodsOverlap(c, campaign));

  // Promotion Sage -> campagne qui l'a créée (pour raisonner sur les dates de la campagne).
  const ownerOf = new Map();
  for (const c of others) {
    for (const p of c.promotions || []) if (p?.created && p?.promoId) ownerOf.set(Number(p.promoId), c);
  }

  const excluded = new Map(); // ref -> { ref, reason, label, source }
  const exclude = (ref, reason, source) => {
    const prev = excluded.get(ref);
    if (prev && (prev.reason === 'destockage' || reason !== 'destockage')) return;
    excluded.set(ref, { ref, reason, label: OVERLAP_REASONS[reason], source });
  };
  const fromCampaigns = new Map(); // id -> { id, name, startDate, endDate, refs:Set }
  const fromSage = new Map(); // promoId -> { promoId, intitule, refs:Set, campaignId }
  const addSage = (promoId, intitule, ref, campaignId = null) => {
    if (!fromSage.has(promoId)) fromSage.set(promoId, { promoId, intitule: intitule || '', refs: new Set(), campaignId });
    fromSage.get(promoId).refs.add(ref);
  };
  const addCampaign = (c, ref) => {
    if (!fromCampaigns.has(c.id)) fromCampaigns.set(c.id, { id: c.id, name: c.name || '', startDate: c.startDate, endDate: c.endDate, refs: new Set() });
    fromCampaigns.get(c.id).refs.add(ref);
  };

  // 1. Promotions Sage sur la période.
  for (const row of sageRows || []) {
    const ref = up(row?.ref);
    const promoId = Number(row?.promoId) || 0;
    if (!ref || !refs.has(ref) || !promoId || ownPromoIds.has(promoId)) continue;
    if (!day(row?.fin)) { exclude(ref, 'destockage', { promoId, intitule: row?.intitule || '' }); continue; }
    if (ownerOf.has(promoId)) continue; // traitée avec sa campagne (étape 2)
    const debut = day(row?.debut);
    if (!debut || debut < campaign.startDate) addSage(promoId, row?.intitule, ref);
    else exclude(ref, debut === campaign.startDate ? 'same_start' : 'later', { promoId, intitule: row?.intitule || '' });
  }

  // 2. Autres campagnes dont la période chevauche.
  for (const c of others) {
    const created = (c.promotions || []).filter((p) => p?.created && p?.promoId);
    for (const item of c.items || []) {
      const ref = up(item?.ref);
      if (!refs.has(ref) || excluded.get(ref)?.reason === 'destockage') continue;
      if (c.startDate < campaign.startDate) {
        addCampaign(c, ref);
        for (const p of created) if ((p.refs || []).map(up).includes(ref)) addSage(Number(p.promoId), p.intitule, ref, c.id);
      } else {
        exclude(ref, c.startDate === campaign.startDate ? 'same_start' : 'later', { campaignId: c.id, name: c.name || '' });
      }
    }
  }

  // Un article exclu de cette campagne ne doit pas être retiré ailleurs.
  const keep = (set) => [...set].filter((r) => !excluded.has(r)).sort();
  return {
    excluded: [...excluded.values()].sort((a, b) => a.ref.localeCompare(b.ref)),
    transfers: {
      campaigns: [...fromCampaigns.values()].map((c) => ({ ...c, refs: keep(c.refs) })).filter((c) => c.refs.length),
      sage: [...fromSage.values()].map((p) => ({ ...p, refs: keep(p.refs) })).filter((p) => p.refs.length),
    },
  };
}

// Retire des références d'une campagne (articles et promotions déjà créées).
export function withoutRefs(campaign, refsInput = []) {
  const drop = new Set((refsInput || []).map(up));
  return {
    items: (campaign?.items || []).filter((i) => !drop.has(up(i.ref))),
    promotions: (campaign?.promotions || []).map((p) => ({ ...p, refs: (p.refs || []).filter((r) => !drop.has(up(r))) })),
  };
}
