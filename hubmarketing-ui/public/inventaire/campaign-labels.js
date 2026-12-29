// Étiquettes d'une campagne validée (onglet Étiquettes de House Store) : la liste se remplit avec ses articles,
// aux prix de la campagne, même avant le début de la promotion Sage.
const BASE = '/api/campaigns/labels/campaigns';
async function call(path = '', opts = {}) {
  let res;
  try { res = await fetch(BASE + path, { credentials: 'same-origin', cache: 'no-store', ...opts }); }
  catch { throw new Error('Serveur injoignable : la campagne ne peut pas être chargée hors ligne.'); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `Erreur ${res.status}`), { status: res.status });
  return json;
}
export const listCampaigns = async () => (await call()).campaigns || [];
export const readCampaign = (id) => call(`/${encodeURIComponent(id)}`);
export const logCampaignPrint = (id, count) => call(`/${encodeURIComponent(id)}/printed`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ count }),
});

export const todayYmd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const isUpcoming = (campaign, today = todayYmd()) => !!campaign && campaign.startDate > today;
export const isOver = (campaign, today = todayYmd()) => !!campaign && campaign.endDate < today;

// Prix de la campagne sur une ligne. Déstockage effacé : c'est la remise de la campagne qui est annoncée.
export const withCampaignPrice = (line, campaign, row) => ({
  ...line, campaign, priceTtc: row.priceTtc, remisePct: row.remisePct, discountedTtc: row.discountedTtc, clearance: false,
});

// Ajoute les articles de la campagne à la liste, sans doublon : une ligne déjà présente garde sa quantité et
// prend le prix de la campagne. Lignes dégriffées inchangées (remise propre à l'exemplaire).
// Article non remisé (onlyPromo = false) : prix Sage du jour, relu à l'impression.
export function mergeCampaign(labels, { campaign, labels: rows = [] }, { onlyPromo = true } = {}) {
  const out = [...labels];
  let added = 0;
  let updated = 0;
  for (const row of rows) {
    const promo = row.remisePct > 0;
    if (!promo && onlyPromo) continue;
    const at = out.flatMap((l, i) => (l.ref === row.ref && !l.degriffe ? [i] : []));
    if (at.length) {
      if (promo) { for (const i of at) out[i] = withCampaignPrice(out[i], campaign, row); updated += 1; }
      continue;
    }
    const line = { ref: row.ref, name: row.name, family: '', qty: 1, priceTtc: row.priceTtc, remisePct: 0, discountedTtc: row.priceTtc, clearance: false };
    out.push(promo ? withCampaignPrice(line, campaign, row) : line);
    added += 1;
  }
  return { labels: out, added, updated };
}
