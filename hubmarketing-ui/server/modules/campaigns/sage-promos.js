// Promotions Sage (F_TARIF / F_TARIFSELECT) de la base active — HOUSE, ou la base de session choisie par
// l'administrateur (ex. EXP_REDSTORE) — présentées comme des campagnes pour le reporting.
// Sage enregistre « sans date » au 01/01/1753 : une promotion sans date de fin est permanente (en cours).

export const localYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00`); d.setDate(d.getDate() + n); return localYmd(d); };
const sqlDay = (col) => `CASE WHEN TRY_CONVERT(datetime, ${col}) IS NULL OR TRY_CONVERT(datetime, ${col}) < '1900-01-01' THEN NULL ELSE CONVERT(char(10), TRY_CONVERT(datetime, ${col}), 23) END`;

export const SAGE_PROMOS_SQL = `
  SELECT
    t.TF_No AS tfNo,
    LTRIM(RTRIM(CAST(t.TF_Intitule AS NVARCHAR(255)))) AS intitule,
    ${sqlDay('t.TF_Debut')} AS debut,
    ${sqlDay('t.TF_Fin')} AS fin,
    TRY_CONVERT(float, t.TF_Remise01REM_Valeur) AS remise,
    UPPER(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64))))) AS ref
  FROM F_TARIF t
  LEFT JOIN F_TARIFSELECT s ON s.TF_No = t.TF_No
  WHERE ISNULL(LTRIM(RTRIM(CAST(t.TF_Intitule AS NVARCHAR(255)))), '') <> ''
`;

// Articles vendus avec une remise sur la période (promotion Sage ou remise saisie sur la ligne),
// remise moyenne pondérée par les quantités. Mêmes ventes que le reporting (factures/tickets + commandes en cours).
export function buildDiscountedRefsSql({ table, dateColumn, filterSql, orderTypes = '1, 2, 3' }) {
  const refExpr = 'UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))';
  const qty = 'ABS(ISNULL(TRY_CONVERT(float, l.DL_Qte), 0))';
  const rem = 'TRY_CONVERT(float, l.DL_Remise01REM_Valeur)';
  return `
    SELECT ${refExpr} AS ref,
      SUM(${rem} * ${qty}) / NULLIF(SUM(${qty}), 0) AS remisePct
    FROM ${table} l
    WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
      AND l.${dateColumn} >= @from AND l.${dateColumn} < DATEADD(day, 1, @to)
      AND ${rem} > 0
      AND ((${filterSql}) OR (l.DO_Domaine = 0 AND l.DO_Type IN (${orderTypes})))
    GROUP BY ${refExpr}`;
}

// Campagne « virtuelle » des ventes remisées : articles et remise moyenne calculés sur la période demandée.
export function discountedCampaign({ refs = [], promos = [], from, to }) {
  const promoOf = new Map();
  for (const p of promos) for (const ref of p.refs) if (!promoOf.has(ref)) promoOf.set(ref, p);
  const used = new Map();
  for (const r of refs) { const p = promoOf.get(r.ref); if (p) used.set(p.tfNo, p); }
  return {
    id: 'sage-discounted',
    name: 'Ventes remisées (toutes)',
    startDate: from,
    endDate: to,
    status: 'validated',
    items: refs.map((r) => ({ ref: r.ref, name: '', remisePct: Math.round((Number(r.remisePct) || 0) * 10) / 10 })),
    promotions: [...used.values()].map((p) => ({ intitule: p.name, promoId: p.tfNo, refs: p.refs.filter((x) => refs.some((r) => r.ref === x)), created: true })),
  };
}

const dayOf = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);

// Une ligne SQL par article de promotion -> une promotion par TF_No, en cours d'abord.
export function groupSagePromos(rows = [], today = localYmd(new Date())) {
  const byNo = new Map();
  for (const r of rows) {
    const no = Number(r?.tfNo);
    if (!no) continue;
    let p = byNo.get(no);
    if (!p) {
      p = { id: `sage-${no}`, tfNo: no, name: String(r.intitule || '').trim() || `Promo #${no}`, startDate: dayOf(r.debut), endDate: dayOf(r.fin), remisePct: Number(r.remise) || 0, refs: [] };
      byNo.set(no, p);
    }
    const ref = String(r.ref || '').trim().toUpperCase();
    if (ref && !p.refs.includes(ref)) p.refs.push(ref);
  }
  const rank = { en_cours: 0, a_venir: 1, terminee: 2 };
  return [...byNo.values()]
    .map((p) => ({ ...p, status: p.startDate && p.startDate > today ? 'a_venir' : p.endDate && p.endDate < today ? 'terminee' : 'en_cours' }))
    .sort((a, b) => rank[a.status] - rank[b.status] || String(b.endDate || '9999').localeCompare(String(a.endDate || '9999')) || a.name.localeCompare(b.name, 'fr'));
}

// Articles en déstockage : promotion Sage sans date de fin, déjà commencée ou sans date de début
// (les promos « DESTOCKAGE » de Sage n'ont souvent ni l'une ni l'autre ; les promotions datées ont une fin).
export function clearanceRefs(promos = [], today = localYmd(new Date())) {
  const out = new Set();
  for (const p of promos) {
    if (p && !p.endDate && (!p.startDate || p.startDate <= today)) for (const ref of p.refs || []) out.add(String(ref).toUpperCase());
  }
  return out;
}

// Campagne « virtuelle » pour assembleReport : une promotion (sage-<TF_No>) ou toutes celles en cours (sage-all).
// Sans date de début (promo permanente) : les defaultDays derniers jours.
export function sagePromoCampaign(promos = [], key = '', today = localYmd(new Date()), defaultDays = 90) {
  const all = key === 'sage-all';
  const list = all ? promos.filter((p) => p.status === 'en_cours') : promos.filter((p) => p.id === key);
  if (!all && !list.length) return null;
  const items = [];
  const seen = new Set();
  for (const p of list) {
    for (const ref of p.refs) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      items.push({ ref, name: '', remisePct: p.remisePct });
    }
  }
  const one = all ? null : list[0];
  const upcoming = !!(one?.startDate && one.startDate > today);
  const endDate = one?.endDate && one.endDate < today ? one.endDate : today;
  let startDate = one?.startDate || addDays(endDate, -(defaultDays - 1));
  if (startDate > endDate) startDate = endDate;
  return {
    id: key,
    name: one ? one.name : 'Toutes les promotions en cours',
    startDate: upcoming ? one.startDate : startDate,
    endDate: upcoming ? (one.endDate || one.startDate) : endDate,
    status: 'validated',
    items,
    promotions: list.map((p) => ({ intitule: p.name, promoId: p.tfNo, refs: p.refs, created: true })),
  };
}
