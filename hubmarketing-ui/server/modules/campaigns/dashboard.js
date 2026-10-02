// Tableau de bord administrateur : synthèse des campagnes, promotions, synchro Outlook et activité.
// Les montants viennent des instantanés enregistrés avec chaque produit (prix remisé, stock, marge)
// au moment de la dernière sauvegarde de la campagne.

const MARGIN_ALERT_PCT = 30;
const localYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00`); d.setDate(d.getDate() + n); return localYmd(d); };

export function campaignFigures(c) {
  let potentialTtc = 0, discounted = 0, alerts = 0;
  for (const i of c.items || []) {
    const s = i.snapshot || {};
    if (Number.isFinite(s.discountedTtc) && Number.isFinite(s.stock)) potentialTtc += s.discountedTtc * s.stock;
    if (i.remisePct > 0) {
      discounted++;
      if (Number.isFinite(s.discountedMarginPct) && s.discountedMarginPct < MARGIN_ALERT_PCT) alerts++;
    }
  }
  const promos = c.promotions || [];
  return {
    products: (c.items || []).length,
    discounted,
    alerts,
    potentialTtc: Math.round(potentialTtc),
    promosCreated: promos.filter((p) => p.created).length,
    promosFailed: promos.filter((p) => !p.created).length,
    prestaPending: promos.filter((p) => p.created && !p.prestaOk).length,
  };
}

export function buildDashboard({ campaigns = [], activity = [], access = { users: [], roles: {} }, outlook = {}, today = localYmd(new Date()) }) {
  const in30 = addDays(today, 30);
  const running = campaigns.filter((c) => c.startDate <= today && c.endDate >= today);
  const upcoming = campaigns.filter((c) => c.startDate > today && c.startDate <= in30);
  const active = [...running, ...upcoming];
  const byStatus = { draft: 0, validated: 0, published: 0, done: 0 };
  campaigns.forEach((c) => { byStatus[c.status] = (byStatus[c.status] || 0) + 1; });

  const figures = new Map(campaigns.map((c) => [c.id, campaignFigures(c)]));
  const sum = (list, key) => list.reduce((a, c) => a + figures.get(c.id)[key], 0);

  // À traiter : campagnes proches sans produits / sans remise / sans promotions créées, échecs.
  const todo = [];
  for (const c of [...running, ...campaigns.filter((x) => x.startDate > today && x.startDate <= addDays(today, 45))]) {
    const f = figures.get(c.id);
    const when = c.startDate <= today ? 'en cours' : `démarre le ${c.startDate.split('-').reverse().join('/')}`;
    if (!f.products) todo.push({ campaignId: c.id, name: c.name, level: 'warn', text: `Aucun produit (${when})` });
    else if (!f.discounted) todo.push({ campaignId: c.id, name: c.name, level: 'warn', text: `Aucune remise saisie (${when})` });
    else if (!f.promosCreated && !f.promosFailed) {
      todo.push(c.status === 'validated'
        ? { campaignId: c.id, name: c.name, level: 'warn', text: `Remises validées${c.updatedBy ? ` par ${c.updatedBy}` : ''} : promotions Sage à créer (${when})` }
        : { campaignId: c.id, name: c.name, level: 'info', text: `Promotions Sage à créer (${when})` });
    }
    if (f.promosFailed) todo.push({ campaignId: c.id, name: c.name, level: 'error', text: `${f.promosFailed} promotion(s) en échec` });
    if (f.prestaPending) todo.push({ campaignId: c.id, name: c.name, level: 'warn', text: `${f.prestaPending} synchro PrestaShop à vérifier` });
    if (f.alerts) todo.push({ campaignId: c.id, name: c.name, level: 'warn', text: `${f.alerts} marge(s) remisée(s) sous ${MARGIN_ALERT_PCT} %` });
  }

  return {
    today,
    kpis: {
      total: campaigns.length,
      running: running.length,
      upcoming30: upcoming.length,
      byStatus,
      activeProducts: sum(active, 'products'),
      activePotentialTtc: sum(active, 'potentialTtc'),
      promosCreated: sum(campaigns, 'promosCreated'),
      promosFailed: sum(campaigns, 'promosFailed'),
      marginAlerts: sum(active, 'alerts'),
      users: (access.users || []).filter((u) => u.active).length,
    },
    next: active
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .slice(0, 10)
      .map((c) => ({ id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate, status: c.status, running: c.startDate <= today, ...figures.get(c.id) })),
    todo: todo.slice(0, 20),
    // Campagnes aux remises validées (ou plus loin), pas encore terminées : dossier ZIP disponible.
    folders: campaigns
      .filter((c) => ['validated', 'published'].includes(c.status) && c.endDate >= today && (c.items || []).length)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map((c) => ({ id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate, status: c.status, updatedBy: c.updatedBy || '', ...figures.get(c.id) })),
    outlook,
    activity,
  };
}
