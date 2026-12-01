// Encaissement hors ligne : logique sans interface (totaux, règlements, file d'envoi, Sage simulé).
// Principe repris de Magasin (server/modules/sales) : chaque vente reçoit un identifiant de demande unique,
// conservé sur le poste et réutilisé à chaque relance. Sage renvoie alors la même pièce au lieu d'en créer une autre.

export const MODES = {
  especes: { label: 'Espèces', reference: false },
  carte: { label: 'Carte', reference: 'N° d’autorisation TPE' },
  cheque: { label: 'Chèque', reference: 'N° de chèque' },
  virement: { label: 'Virement', reference: 'Référence du virement' },
};

export const STATUS = {
  pending: { label: 'En attente de réseau', tone: 'amber' },
  sending: { label: 'Envoi en cours', tone: 'blue' },
  sent: { label: 'Créé dans Sage', tone: 'green' },
  uncertain: { label: 'À vérifier', tone: 'amber' },
  failed: { label: 'Refusé par Sage', tone: 'red' },
};

// Seule la facture est soldée et sort du stock. La commande accepte un acompte facultatif, le devis aucun règlement.
export const DOC_TYPES = {
  FA: { label: 'Facture', action: 'Encaisser', prefix: 'FA' },
  DEVIS: { label: 'Devis', action: 'Créer le devis', prefix: 'DE' },
  BC: { label: 'Bon de commande', action: 'Créer le bon de commande', prefix: 'BC' },
};
export const docType = (sale) => sale.type || 'FA';

const QUEUED = ['pending', 'sending', 'uncertain'];

export const fmtF = (value) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(Number(value) || 0)) + ' F';

export function newRequestId(cryptoImpl = globalThis.crypto) {
  // crypto.randomUUID n'existe qu'en HTTPS ou sur localhost : le poste peut être servi en http://house.
  if (cryptoImpl?.randomUUID) return cryptoImpl.randomUUID();
  const b = cryptoImpl.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function lineTotal(line) {
  const discount = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
  return Math.round(Number(line.unitTtc) * Number(line.quantity) * (1 - discount / 100));
}

export function cartTotals(lines) {
  const byRate = new Map();
  let ttc = 0;
  for (const line of lines) {
    const total = lineTotal(line);
    ttc += total;
    byRate.set(line.rate, (byRate.get(line.rate) || 0) + total);
  }
  let ht = 0;
  for (const [rate, total] of byRate) ht += Math.round(total / (1 + rate / 100));
  return { ht, tgc: ttc - ht, ttc };
}

export function paymentState(total, payments) {
  const paid = payments.reduce((sum, p) => sum + p.amount, 0);
  return { paid, remaining: Math.max(0, total - paid), change: payments.reduce((sum, p) => sum + (p.change || 0), 0) };
}

export const PNF_OPTIONS = [2, 3, 4];

// Date locale : toISOString décalerait d'un jour en Nouvelle-Calédonie (UTC+11).
export const localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// Échéances mensuelles en francs entiers : la première reprend l'arrondi. Le 31 janvier donne le 28 février, pas le 3 mars.
// Les dates saisies par le vendeur (dates) remplacent les dates mensuelles proposées.
export function installmentSchedule(amount, count, start = new Date(), dates = null) {
  const base = Math.floor(amount / count);
  return Array.from({ length: count }, (_, i) => {
    const lastDay = new Date(start.getFullYear(), start.getMonth() + i + 1, 0).getDate();
    const date = new Date(start.getFullYear(), start.getMonth() + i, Math.min(start.getDate(), lastDay));
    return { date: dates?.[i] ?? localDate(date), amount: i === 0 ? amount - base * (count - 1) : base };
  });
}

export function scheduleDatesError(dates, now = new Date()) {
  if (dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d || ''))) return 'Renseignez la date de chaque échéance.';
  if (dates[0] < localDate(now)) return 'Une échéance ne peut pas être antérieure au jour de la vente.';
  if (dates.some((d, i) => i > 0 && d <= dates[i - 1])) return 'Chaque échéance doit être postérieure à la précédente.';
  return '';
}

export const paymentLabel = (p) => MODES[p.mode].label + (p.installments > 1 ? ` en ${p.installments} fois` : '');

export function addPayment(total, payments, { mode, amount, reference = '', installments = 1, dates = null, now = new Date() }) {
  const def = MODES[mode];
  if (!def) throw new Error('Choisissez un mode de règlement.');
  const given = Number(amount);
  if (!Number.isInteger(given) || given <= 0) throw new Error('Saisissez un montant entier en francs.');
  const { remaining } = paymentState(total, payments);
  if (remaining <= 0) throw new Error('Cette vente est déjà réglée.');
  // Seules les espèces peuvent dépasser le reste dû : la différence est rendue au client.
  if (mode !== 'especes' && given > remaining) throw new Error(`Le montant dépasse le reste dû (${fmtF(remaining)}).`);
  const pnf = installments > 1;
  if (pnf && mode !== 'carte') throw new Error('Le paiement en plusieurs fois est réservé à la carte.');
  if (pnf && !PNF_OPTIONS.includes(installments)) throw new Error('Choisissez un paiement en 2, 3 ou 4 fois.');
  if (pnf && given < installments) throw new Error('Montant trop faible pour ce nombre d’échéances.');
  const applied = Math.min(given, remaining);
  const payment = { mode, amount: applied, given, change: given - applied, reference: String(reference).trim().slice(0, 30) };
  if (!pnf) return [...payments, payment];
  const schedule = installmentSchedule(applied, installments, now, dates);
  const dateError = scheduleDatesError(schedule.map((s) => s.date), now);
  if (dateError) throw new Error(dateError);
  return [...payments, { ...payment, installments, schedule }];
}

export const orderDeposit = (order) => order.payments.reduce((sum, p) => sum + p.amount, 0);
export const orderBalance = (order) => Math.max(0, order.totals.ttc - orderDeposit(order));

export function createSale({ id, type = 'FA', lines, totals, payments = [], clientCode, clientName, sellerCode, depotCode, fromOrder = null, depositPaid = 0, now = new Date() }) {
  if (!DOC_TYPES[type]) throw new Error('Choisissez un type de document.');
  if (!lines.length) throw new Error('Le panier est vide.');
  if (type === 'FA' && paymentState(totals.ttc - depositPaid, payments).remaining > 0) throw new Error('La vente n’est pas entièrement réglée.');
  if (type === 'DEVIS' && payments.length) throw new Error('Un devis ne porte pas de règlement.');
  return {
    id, type, fromOrder, depositPaid, ticket: '', createdAt: now.toISOString(), status: 'pending', attempts: 0, error: '', result: null, syncedAt: null,
    clientCode, clientName, sellerCode, depotCode,
    lines: lines.map((l) => ({ ...l, depotCode, lineTtc: lineTotal(l) })),
    totals, payments,
  };
}

// Même forme que le POST de Magasin (requestId, type, clientCode, sellerCode, note, lines), plus les règlements.
export function buildSagePayload(sale, order = null) {
  return {
    ...(sale.fromOrder ? { orderPiece: order?.result?.piece ?? null, depositPaid: sale.depositPaid } : {}),
    requestId: sale.id,
    database: 'DEMO',
    type: docType(sale),
    clientCode: sale.clientCode,
    sellerCode: sale.sellerCode,
    note: sale.ticket,
    soldAt: localDate(new Date(sale.createdAt)),
    lines: sale.lines.map((l) => ({ articleRef: l.articleRef, depotCode: l.depotCode, quantity: l.quantity, discountPercent: l.discountPercent ?? null })),
    ...(docType(sale) !== 'DEVIS' ? { payments: sale.payments.map((p) => ({ mode: p.mode, amount: p.amount, reference: p.reference, ...(p.installments > 1 ? { installments: p.installments, schedule: p.schedule } : {}) })) } : {}),
    clientTotals: sale.totals,
  };
}

const networkError = () => Object.assign(new Error('Connexion au service Sage interrompue.'), { uncertain: true });

// Sage simulé : uniquement dans le navigateur. Aucune requête ne part vers le connecteur ni vers la base.
export function createMockSage({ store, isOnline, getScenario, clearScenario = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  return {
    async send(payload) {
      await wait(650);
      if (!isOnline()) throw networkError();
      const known = await store.getMockPiece(payload.requestId);
      if (known) { await wait(150); if (!isOnline()) throw networkError(); return known; }
      const scenario = getScenario();
      if (scenario === 'refuse') throw Object.assign(new Error('Sage refuse la pièce : article en sommeil (scénario de démo).'), { refused: true });
      const invoice = payload.type === 'FA';
      if (scenario === 'stock' && invoice) throw Object.assign(new Error('Sage refuse la facture : l’état du stock ne permet pas de créer la ligne (scénario de démo).'), { refused: true, reason: 'stock' });
      const gap = scenario === 'gap' && invoice ? 500 : 0;
      const number = await store.nextMockPiece();
      const totalTtc = payload.clientTotals.ttc + gap;
      const result = {
        requestId: payload.requestId, database: payload.database, piece: DOC_TYPES[payload.type].prefix + '-DEMO-' + String(number).padStart(6, '0'),
        settlement: payload.payments?.length ? 'RG-DEMO-' + String(number).padStart(6, '0') : null, totalTtc,
        totalHt: payload.clientTotals.ht + Math.round(gap / 1.11),
      };
      await store.putMockPiece(result);
      if (gap) clearScenario();
      await wait(150);
      // La pièce existe dans Sage mais le poste ne reçoit pas la réponse : le cas qui crée des doublons sans identifiant.
      if (scenario === 'lost') { clearScenario(); throw networkError(); }
      if (!isOnline()) throw networkError();
      return result;
    },
  };
}

export function createSyncEngine({ store, sage, isOnline, onChange = () => {}, onBlocked = () => {}, lock = (fn) => fn(), now = () => new Date() }) {
  let running = false;
  let again = false;

  async function pass() {
    const queue = (await store.listSales()).filter((s) => QUEUED.includes(s.status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let done = 0;
    for (const sale of queue) {
      if (!isOnline()) return;
      // Le solde a besoin du numéro de la commande : il attend qu'elle soit créée dans Sage.
      const order = sale.fromOrder ? (await store.listSales()).find((s) => s.id === sale.fromOrder) : null;
      if (sale.fromOrder && order?.status !== 'sent') continue;
      const attempt = { ...sale, status: 'sending', attempts: sale.attempts + 1, error: '', refusal: null };
      await store.putSale(attempt);
      await onChange({ syncing: { done, total: queue.length } });
      try {
        const result = await sage.send(buildSagePayload(attempt, order));
        if (!result?.piece || String(result.requestId).toLowerCase() !== sale.id.toLowerCase()) {
          throw Object.assign(new Error('Réponse Sage incomplète : aucun succès confirmé.'), { uncertain: true });
        }
        await store.putSale({ ...attempt, status: 'sent', result, gap: result.totalTtc - attempt.totals.ttc, syncedAt: now().toISOString() });
        done += 1;
      } catch (error) {
        // Rien n'est parti (Sage indisponible, session expirée) : la vente reste telle quelle et la file s'arrête.
        if (error.notSent) { await store.putSale(sale); onBlocked(error); return; }
        await store.putSale({ ...attempt, status: error.refused ? 'failed' : 'uncertain', error: error.message, refusal: error.reason || null });
        // Un refus ne concerne que cette vente. Une coupure stoppe la file : les suivantes échoueraient aussi.
        if (!error.refused) return;
      }
    }
  }

  return {
    get running() { return running; },
    async run() {
      if (running) { again = true; return; }
      running = true;
      try {
        await lock(async () => { do { again = false; await pass(); } while (again); });
      } finally {
        running = false;
        await onChange({ syncing: null });
      }
    },
  };
}
