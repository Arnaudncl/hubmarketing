// Gestion (comptabilité Sage) : charges, produits, résultat estimé et trésorerie. Lecture seule.
// - Date comptable = JM_Date + EC_Jour - 1. EC_Date est la date de SAISIE : ne jamais l'utiliser pour une période.
// - La variation de stock n'est passée qu'en fin d'exercice : le coût des ventes vient de la gestion commerciale.
// - Personnel : total seulement. Comptes courants d'associés (45) : jamais envoyés, ni détaillés.

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const text = (v) => String(v ?? '').trim();

export const FAMILIES = [
  { id: 'staff', label: 'Personnel', match: /^64/ },
  { id: 'rent', label: 'Loyers et locations', match: /^61[2-4]/ },
  { id: 'upkeep', label: 'Entretien et assurances', match: /^61[56]/ },
  { id: 'supplies', label: 'Énergie et fournitures', match: /^60[4-6]/ },
  { id: 'fees', label: 'Honoraires et prestataires', match: /^(61[178]|62[12])/ },
  { id: 'marketing', label: 'Publicité et cadeaux', match: /^623/ },
  { id: 'travel', label: 'Déplacements, télécom et divers', match: /^62[4-68]/ },
  { id: 'bank', label: 'Banque et intérêts', match: /^(627|66)/ },
  { id: 'taxes', label: 'Impôts et taxes', match: /^63/ },
  { id: 'other', label: 'Autres charges de gestion', match: /^65/ },
  { id: 'depreciation', label: 'Amortissements et provisions', match: /^68/ },
];
const STAFF = 'staff';
// Rémunérations passées en une fois en fin d'exercice : estimées d'après N-1 tant qu'elles manquent.
const LATE_STAFF_ACCOUNT = /^64115/;

// -> { kind, family } : sales, goods (coût comptable, non repris), charge, income, exceptional, ou null.
export function classifyAccount(code) {
  const c = text(code);
  if (/^70/.test(c)) return { kind: 'sales' };
  if (/^60[37-9]/.test(c)) return { kind: 'goods' };
  if (/^[67]7/.test(c)) return { kind: 'exceptional' };
  if (/^69/.test(c)) return null; // impôt sur les bénéfices : le résultat affiché est avant impôt
  if (/^7/.test(c)) return { kind: 'income' };
  const family = FAMILIES.find((f) => f.match.test(c));
  if (family) return { kind: 'charge', family: family.id };
  return /^6/.test(c) ? { kind: 'charge', family: 'other' } : null;
}

export const addMonths = (month, count) => {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + count;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
const monthRange = (from, count) => Array.from({ length: count }, (_, i) => addMonths(from, i));

const blankMonth = () => ({ sales: 0, cost: 0, margin: 0, income: 0, exceptional: 0, charges: 0, staffEstimate: 0, result: 0, families: Object.fromEntries(FAMILIES.map((f) => [f.id, 0])) });

// entries : [{ month, account, label, amount (débit - crédit) }] ; costs : [{ month, coveredHt, costHt }].
export function buildResults({ entries, costs, exercise, today }) {
  const currentMonths = monthRange(exercise.from.slice(0, 7), 12);
  const position = new Map();
  currentMonths.forEach((m, i) => { position.set(m, [i, 'current']); position.set(addMonths(m, -12), [i, 'previous']); });
  const months = currentMonths.map((month) => ({ month, status: 'future', current: blankMonth(), previous: blankMonth() }));
  const accounts = new Map();
  const staff = months.map(() => ({ regular: 0, late: 0, previousLate: 0 }));
  let hasPrevious = false;

  (entries || []).forEach((row) => {
    const at = position.get(text(row.month));
    const type = classifyAccount(row.account);
    if (!at || !type) return;
    const [i, side] = at;
    const cell = months[i][side];
    const amount = num(row.amount);
    if (side === 'previous') hasPrevious = true;
    if (type.kind === 'goods') return;
    if (type.kind === 'sales') cell.sales -= amount;
    else if (type.kind === 'income') cell.income -= amount;
    else if (type.kind === 'exceptional') cell.exceptional -= amount;
    else cell.families[type.family] += amount;
    if (type.family === STAFF) {
      const late = LATE_STAFF_ACCOUNT.test(text(row.account));
      if (side === 'previous') { if (late) staff[i].previousLate += amount; } else staff[i][late ? 'late' : 'regular'] += amount;
      return; // jamais de détail par compte pour les salaires
    }
    const code = text(row.account);
    if (!accounts.has(code)) accounts.set(code, { code, label: text(row.label) || code, kind: type.kind, family: type.family || type.kind, current: Array(12).fill(0), previous: Array(12).fill(0) });
    accounts.get(code)[side][i] += type.kind === 'charge' ? amount : -amount;
  });

  // Taux de coût du mois appliqué aux ventes comptables ; à défaut, taux de l'exercice.
  const rates = new Map();
  const yearly = { current: { ht: 0, cost: 0 }, previous: { ht: 0, cost: 0 } };
  (costs || []).forEach((row) => {
    const at = position.get(text(row.month));
    if (!at) return;
    yearly[at[1]].ht += num(row.coveredHt);
    yearly[at[1]].cost += num(row.costHt);
    if (num(row.coveredHt) > 0) rates.set(text(row.month), num(row.costHt) / num(row.coveredHt));
  });

  const thisMonth = today.slice(0, 7);
  months.forEach((row, i) => {
    const booked = staff[i].regular > 0;
    row.status = row.month > thisMonth ? 'future' : row.month < thisMonth && booked && row.current.sales > 0 ? 'complete' : 'partial';
    if (row.status === 'complete' && staff[i].late === 0 && staff[i].previousLate > 0) {
      row.current.staffEstimate = staff[i].previousLate;
      row.current.families[STAFF] += staff[i].previousLate;
    }
    for (const side of ['current', 'previous']) {
      const cell = row[side];
      const month = side === 'current' ? row.month : addMonths(row.month, -12);
      const rate = rates.get(month) ?? (yearly[side].ht > 0 ? yearly[side].cost / yearly[side].ht : 0);
      cell.cost = cell.sales * rate;
      cell.margin = cell.sales - cell.cost;
      cell.charges = Object.values(cell.families).reduce((a, b) => a + b, 0);
      cell.result = cell.margin + cell.income - cell.charges;
    }
  });
  const complete = months.filter((m) => m.status === 'complete');
  return {
    months,
    hasPrevious,
    hasCosts: yearly.current.ht > 0,
    defaultUntil: complete.length ? complete[complete.length - 1].month : (months.find((m) => m.status === 'partial')?.month || months[0].month),
    families: FAMILIES.map(({ id, label }) => ({ id, label })),
    accounts: [...accounts.values()],
  };
}

const NATURES = [
  ['clients', 'Ventes et clients', /^(41|51|53)/],
  ['suppliers', 'Fournisseurs', /^40/],
  ['staff', 'Personnel et cotisations', /^4[23]/],
  ['taxes', 'Taxes (TGC, impôts)', /^44/],
  ['loans', 'Emprunts (capital)', /^16/],
  ['bank', 'Frais et intérêts bancaires', /^(627|66)/],
  ['pending', 'En attente d’affectation', /^47/],
];
export const natureOf = (counterpart) => (NATURES.find(([, , match]) => match.test(text(counterpart))) || ['other'])[0];
const isInternal = (counterpart) => /^(58|512)/.test(text(counterpart));

// Conditions des commandes import : acompte à la commande, livraison 3 mois après si Sage n'a pas de date,
// solde payé environ 3 semaines avant l'arrivée (constaté sur les paiements de 2026).
export const ORDER_TERMS = { deposit: 0.3, leadDays: 90, balanceBeforeDays: 21 };
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5;

// Taux du dollar réellement payé : médiane des derniers virements dont le libellé donne le montant en USD.
export function paidUsdRate(payments, sageRate) {
  const rates = [...(payments || [])].sort((a, b) => text(b.day).localeCompare(text(a.day))).map((p) => {
    const usd = Number((/(\d[\d ]*(?:[.,]\d+)?) ?USD/i.exec(text(p.label))?.[1] || '').replace(/ /g, '').replace(',', '.'));
    return usd > 0 ? num(p.amount) / usd : 0;
  }).filter((rate) => rate > sageRate * 0.8 && rate < sageRate * 1.25).slice(0, 7).sort((a, b) => a - b);
  return rates.length >= 3 ? rates[Math.floor(rates.length / 2)] : sageRate;
}

// Commandes import en cours : ce qui est déjà payé, l'acompte et le solde restants avec leur date.
// orders : [{ piece, day, delivery, supplier, name, usd, currency, rate, amount, foreignAmount }] ; payments : [{ supplier, day, amount, label, matched }].
export function buildOrders({ orders, payments, today }) {
  const sageRate = num((orders || []).find((o) => o.usd && num(o.rate) > 0)?.rate);
  const usdRate = sageRate ? paidUsdRate(payments, sageRate) : 0;
  const list = (orders || []).map((o) => {
    const day = text(o.day);
    const known = text(o.delivery) > '2000';
    return {
      piece: text(o.piece), supplier: text(o.supplier), name: text(o.name) || text(o.supplier), day,
      delivery: known ? text(o.delivery) : addDays(day, ORDER_TERMS.leadDays), deliveryKnown: known,
      currency: text(o.currency), foreign: num(o.foreignAmount),
      amount: num(o.amount) * (o.usd && num(o.rate) > 0 ? usdRate / num(o.rate) : 1), paid: 0,
    };
  }).sort((a, b) => a.day.localeCompare(b.day));
  // Sage ne relie pas un virement à sa commande : un petit montant est l'acompte de la commande la plus proche, le reste solde les plus anciennes.
  (payments || []).filter((p) => !p.matched).sort((a, b) => text(a.day).localeCompare(text(b.day))).forEach((p) => {
    let left = num(p.amount);
    const mine = list.filter((o) => o.supplier === text(p.supplier) && daysBetween(text(p.day), o.day) <= 15);
    const deposit = mine.filter((o) => !o.paid && left <= o.amount * 0.45 && daysBetween(o.day, text(p.day)) <= 45)
      .sort((a, b) => Math.abs(daysBetween(a.day, text(p.day))) - Math.abs(daysBetween(b.day, text(p.day))))[0];
    (deposit ? [deposit] : mine).forEach((o) => {
      const part = Math.min(left, o.amount - o.paid);
      o.paid += part;
      left -= part;
    });
  });
  const later = (day) => (day < today ? today : day);
  return {
    usdRate, sageRate,
    list: list.map((o) => {
      const rest = o.amount - o.paid < o.amount * 0.05 ? 0 : o.amount - o.paid; // écart de change : commande soldée
      const deposit = o.paid ? 0 : o.amount * ORDER_TERMS.deposit;
      const balanceDay = addDays(o.delivery, -ORDER_TERMS.balanceBeforeDays);
      return { ...o, rest, deposit, depositDay: later(o.day), balance: rest - deposit, balanceDay: later(balanceDay), late: rest > 0 && balanceDay < today };
    }),
  };
}

// Prévisionnel sur 3 mois : entrées et charges courantes du même mois de l'an dernier, vraies échéances pour les commandes et les prêts.
// Après le 20, il commence le mois suivant ; ce qui est déjà dû est placé dans le premier mois.
export function buildForecast({ months, loans, orders, payments, usualOrders, today }) {
  const current = today.slice(0, 7);
  const first = Number(today.slice(8, 10)) > 20 ? addMonths(current, 1) : current;
  const { list, usdRate, sageRate } = buildOrders({ orders, payments, today });
  const range = monthRange(first, 3);
  const slot = (day) => (day.slice(0, 7) < first ? first : day.slice(0, 7));
  const importsOf = (month) => (payments || []).filter((p) => text(p.day).startsWith(month)).reduce((s, p) => s + num(p.amount), 0);
  const usual = num(usualOrders);
  const loanDue = (i) => loans.filter((l) => l.monthsLeft > i).reduce((s, l) => s + l.monthly, 0);
  // Échéance du mois en cours pas encore saisie : elle reste à payer.
  const loanLate = first > current ? Math.max(0, loanDue(0) - (months.get(current)?.natures.loans?.outflow || 0)) : 0;
  return {
    usdRate, sageRate, usualOrders: usual, terms: ORDER_TERMS, orders: list,
    months: range.map((month, i) => {
      const before = months.get(addMonths(month, -12)) || { inflow: 0, outflow: 0, natures: {} };
      const loansBefore = before.natures.loans?.outflow || 0;
      const due = (key, day) => list.filter((o) => slot(o[day]) === month).reduce((s, o) => s + o[key], 0);
      const row = {
        month,
        inflow: before.inflow,
        running: Math.max(0, before.outflow - loansBefore - importsOf(before.month || '-')),
        deposits: due('deposit', 'depositDay'),
        balances: due('balance', 'balanceDay') + (month === current ? importsOf(month) : 0),
        loans: loanDue(i) + (i ? 0 : loanLate),
        // Commandes à venir au rythme habituel : acompte chaque mois, solde deux mois après la commande.
        future: usual * ORDER_TERMS.deposit + (i >= 2 ? usual * (1 - ORDER_TERMS.deposit) : 0),
      };
      return { ...row, left: row.inflow - row.running - row.deposits - row.balances - row.loans };
    }),
  };
}

// balances : [{ account, label, balance, lastEntry }] ; flows : [{ month, counterpart, inflow, outflow }] sur les comptes 512.
// cash : [{ month, amount }], espèces sorties des caisses vers la banque. Elles passent par le compte de virements internes, mais viennent des clients.
export function buildTreasury({ balances, flows, cash, transit, toBank, loans, deferred, orders, payments, usualOrders, today }) {
  const banks = (balances || []).map((b) => ({ code: text(b.account), label: text(b.label).replace(/^Banque\s+/i, ''), balance: num(b.balance), lastEntry: text(b.lastEntry) }))
    .filter((b) => Math.round(b.balance) !== 0)
    .sort((a, b) => a.balance - b.balance);
  const total = banks.reduce((s, b) => s + b.balance, 0);
  const list = monthRange(addMonths(today.slice(0, 7), -12), 13); // le 13e mois ne sert qu'au prévisionnel
  const months = new Map(list.map((month) => [month, { month, inflow: 0, outflow: 0, net: 0, balance: 0, natures: {} }]));
  const natures = new Map([...NATURES.map(([id, label]) => [id, { id, label, inflow: 0, outflow: 0 }]), ['other', { id: 'other', label: 'Autres mouvements', inflow: 0, outflow: 0 }]]);
  (flows || []).forEach((f) => {
    const row = months.get(text(f.month));
    if (!row) return;
    row.net += num(f.inflow) - num(f.outflow); // le solde compte aussi les virements internes
    if (isInternal(f.counterpart)) return;
    row.inflow += num(f.inflow);
    row.outflow += num(f.outflow);
    const nature = natures.get(natureOf(f.counterpart));
    const monthly = (row.natures[nature.id] ||= { inflow: 0, outflow: 0 });
    (row.month === list[0] ? [monthly] : [nature, monthly]).forEach((x) => { x.inflow += num(f.inflow); x.outflow += num(f.outflow); });
  });
  (cash || []).forEach((c) => {
    const row = months.get(text(c.month));
    if (!row) return;
    row.inflow += num(c.amount);
    const monthly = (row.natures.clients ||= { inflow: 0, outflow: 0 });
    (row.month === list[0] ? [monthly] : [natures.get('clients'), monthly]).forEach((x) => { x.inflow += num(c.amount); });
  });
  let balance = total;
  for (const month of [...list].reverse()) {
    const row = months.get(month);
    row.balance = balance;
    balance -= row.net;
  }
  const debts = (loans || []).map((l) => {
    const remaining = -num(l.balance);
    const monthly = num(l.lastRepayment);
    return { code: text(l.account), label: text(l.label), remaining, monthly, monthsLeft: monthly > 0 ? Math.ceil(remaining / monthly) : null };
  }).filter((l) => l.remaining > 0).sort((a, b) => b.remaining - a.remaining);
  return {
    banks,
    total,
    transit: num(transit),
    toBank: num(toBank),
    months: [...months.values()].slice(1),
    forecast: buildForecast({ months, loans: debts, orders, payments, usualOrders, today }),
    natures: [...natures.values()].filter((x) => x.inflow || x.outflow),
    loans: debts,
    deferred: (deferred || []).map((d) => ({ month: text(d.month), amount: num(d.amount), count: num(d.count) })),
  };
}

const AMOUNT = 'CASE WHEN e.EC_Sens = 0 THEN e.EC_Montant ELSE -e.EC_Montant END';
const DAY = 'DATEADD(day, e.EC_Jour - 1, e.JM_Date)';
const MONTH = 'CONVERT(char(7), e.JM_Date, 120)';
const MOVEMENT = "e.EC_ANType = 0 AND e.JO_Num <> 'RAN'"; // hors à-nouveaux
const D = (name) => `CONVERT(date, @${name}, 23)`;

// Sage est lu 2 fois par jour, à la mi-journée et en fin de journée (heure du serveur) : le matin, on voit les chiffres de la veille au soir.
export const READ_HOURS = [12, 18];
export function nextRead(now) {
  const at = (day, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour);
  return READ_HOURS.map((hour) => at(0, hour)).find((d) => d > now) || at(1, READ_HOURS[0]);
}

// Mémoire à part : le cache général du serveur est vidé à chaque synchronisation des postes.
export function createReads(clock = () => new Date()) {
  const kept = new Map();
  const running = new Map();
  return {
    clear() { kept.clear(); running.clear(); },
    read(key, load, refresh = false) {
      const now = clock();
      const hit = kept.get(key);
      if (!refresh && hit && new Date(hit.nextReadAt) > now) return Promise.resolve(hit);
      if (running.has(key)) return running.get(key);
      const job = (async () => {
        const value = { loadedAt: now.toISOString(), nextReadAt: nextRead(now).toISOString(), ...(await load()) };
        if (running.get(key) === job) kept.set(key, value); // pas après un clear() : la base a pu changer
        return value;
      })().finally(() => { if (running.get(key) === job) running.delete(key); });
      running.set(key, job);
      return job;
    },
  };
}

// À appeler chaque minute : lance load() à chaque heure de READ_HOURS, nouvel essai 15 minutes après un échec.
export function readOnTime(load, clock = () => new Date()) {
  let due = nextRead(clock());
  return async () => {
    const now = clock();
    if (now < due) return;
    due = new Date(now.getTime() + 15 * 60_000);
    await load();
    due = nextRead(now);
  };
}

export async function loadExercises(runQuery, today) {
  const fields = Array.from({ length: 5 }, (_, i) => `CONVERT(char(10), D_DebutExo0${i + 1}, 23) AS from${i}, CONVERT(char(10), D_FinExo0${i + 1}, 23) AS to${i}`);
  const [row = {}] = await runQuery(`SELECT TOP 1 ${fields.join(', ')} FROM P_DOSSIER`);
  return Array.from({ length: 5 }, (_, i) => ({ from: text(row[`from${i}`]), to: text(row[`to${i}`]) }))
    .filter((x) => x.from > '1900' && x.from <= today)
    .map((x) => ({ key: x.from.slice(0, 4), label: `${x.from.slice(0, 4)}-${x.to.slice(0, 4)}`, ...x }))
    .sort((a, b) => b.from.localeCompare(a.from));
}

export async function loadFinance({ runQuery, tables, exerciseKey, today }) {
  const exercises = await loadExercises(runQuery, today);
  const exercise = exercises.find((x) => x.key === exerciseKey) || exercises[0];
  if (!exercise) throw new Error('Aucun exercice comptable trouvé dans Sage.');
  const params = { from: `${addMonths(exercise.from.slice(0, 7), -12)}-01`, to: exercise.to };
  const [entries, costs, [fresh = {}]] = await Promise.all([
    runQuery(`
      SELECT ${MONTH} AS month, e.CG_Num AS account, MAX(g.CG_Intitule) AS label, SUM(${AMOUNT}) AS amount
      FROM F_ECRITUREC e LEFT JOIN F_COMPTEG g ON g.CG_Num = e.CG_Num
      WHERE (e.CG_Num LIKE '6%' OR e.CG_Num LIKE '7%') AND ${MOVEMENT} AND e.JM_Date >= ${D('from')} AND e.JM_Date <= ${D('to')}
      GROUP BY ${MONTH}, e.CG_Num`, params),
    // Factures, tickets et ventes du jour : le taux de coût reste représentatif du mois en cours.
    runQuery(`
      SELECT c.month, SUM(CASE WHEN c.unitCost IS NULL THEN 0 ELSE c.ht END) AS coveredHt, SUM(ISNULL(c.unitCost, 0) * c.qty) AS costHt
      FROM (
        SELECT CONVERT(char(7), l.DO_Date, 120) AS month, l.DL_MontantHT AS ht, l.DL_Qte AS qty,
               COALESCE(NULLIF(l.DL_PrixRU, 0), NULLIF(l.DL_CMUP, 0), NULLIF(a.AR_PrixAch, 0)) AS unitCost
        FROM ${tables.lines} l LEFT JOIN ${tables.products} a ON a.AR_Ref = l.AR_Ref
        WHERE ((l.DO_Domaine = 0 AND l.DO_Type IN (6, 7)) OR (l.DO_Domaine = 3 AND l.DO_Type = 30))
          AND l.DO_Date >= ${D('from')} AND l.DO_Date <= ${D('to')}
      ) c GROUP BY c.month`, params),
    runQuery(`
      SELECT CONVERT(char(10), MAX(CASE WHEN e.CG_Num LIKE '70%' THEN ${DAY} END), 23) AS sales,
             CONVERT(char(10), MAX(CASE WHEN e.CG_Num LIKE '6[0-3]%' THEN ${DAY} END), 23) AS charges,
             CONVERT(char(7), MAX(CASE WHEN e.CG_Num LIKE '64%' THEN e.JM_Date END), 120) AS staff
      FROM F_ECRITUREC e
      WHERE (e.CG_Num LIKE '6%' OR e.CG_Num LIKE '70%') AND ${MOVEMENT} AND e.JM_Date >= ${D('from')} AND ${DAY} <= ${D('today')}`, { from: exercise.from, today }),
  ]);
  return { exercises, exercise, freshness: { sales: text(fresh.sales), charges: text(fresh.charges), staff: text(fresh.staff) }, ...buildResults({ entries, costs, exercise, today }) };
}

export async function loadTreasury({ runQuery, today }) {
  // Dernier exercice dont les à-nouveaux sont passés : le solde d'un compte se cumule à partir de là.
  const [opening] = await runQuery("SELECT CONVERT(char(10), MAX(e.JM_Date), 23) AS base FROM F_ECRITUREC e WHERE e.EC_ANType <> 0 AND e.CG_Num LIKE '512%'");
  const params = { base: text(opening?.base) || '1900-01-01', today };
  const since = `${addMonths(today.slice(0, 7), -12)}-01`;
  const sinceBase = `e.JM_Date >= ${D('base')} AND ${DAY} <= ${D('today')}`;
  const [balances, flows, [others = {}], loans, deferred, cash, orders, payments, [usual = {}]] = await Promise.all([
    runQuery(`
      SELECT e.CG_Num AS account, MAX(g.CG_Intitule) AS label, SUM(${AMOUNT}) AS balance, CONVERT(char(10), MAX(${DAY}), 23) AS lastEntry
      FROM F_ECRITUREC e LEFT JOIN F_COMPTEG g ON g.CG_Num = e.CG_Num
      WHERE e.CG_Num LIKE '512%' AND ${sinceBase} GROUP BY e.CG_Num`, params),
    // Contrepartie non renseignée : la plus grosse ligne de sens opposé de la même pièce.
    runQuery(`
      SELECT x.month, x.counterpart, SUM(x.inflow) AS inflow, SUM(x.outflow) AS outflow
      FROM (
        SELECT ${MONTH} AS month, LEFT(COALESCE(NULLIF(e.CG_NumCont, ''), o.account, ''), 3) AS counterpart,
               CASE WHEN e.EC_Sens = 0 THEN e.EC_Montant ELSE 0 END AS inflow, CASE WHEN e.EC_Sens = 1 THEN e.EC_Montant ELSE 0 END AS outflow
        FROM F_ECRITUREC e
        OUTER APPLY (
          SELECT TOP 1 p.CG_Num AS account FROM F_ECRITUREC p
          WHERE ISNULL(e.CG_NumCont, '') = '' AND p.JO_Num = e.JO_Num AND p.JM_Date = e.JM_Date AND p.EC_Piece = e.EC_Piece
            AND p.EC_Sens <> e.EC_Sens AND p.CG_Num NOT LIKE '512%'
          ORDER BY p.EC_Montant DESC
        ) o
        WHERE e.CG_Num LIKE '512%' AND ${MOVEMENT} AND e.JM_Date >= ${D('since')} AND ${DAY} <= ${D('today')}
      ) x GROUP BY x.month, x.counterpart`, { since, today }),
    runQuery(`
      SELECT SUM(CASE WHEN e.CG_Num LIKE '58%' THEN ${AMOUNT} ELSE 0 END) AS transit,
             SUM(CASE WHEN e.CG_Num LIKE '511%' OR e.CG_Num LIKE '53%' THEN ${AMOUNT} ELSE 0 END) AS toBank
      FROM F_ECRITUREC e WHERE e.CG_Num LIKE '5%' AND ${sinceBase}`, params),
    runQuery(`
      SELECT s.account, s.label, s.balance,
             (SELECT TOP 1 r.EC_Montant FROM F_ECRITUREC r WHERE r.CG_Num = s.account AND r.EC_Sens = 0 AND r.EC_ANType = 0 AND r.JO_Num <> 'RAN' ORDER BY r.JM_Date DESC, r.EC_Jour DESC) AS lastRepayment
      FROM (
        SELECT e.CG_Num AS account, MAX(g.CG_Intitule) AS label, SUM(${AMOUNT}) AS balance
        FROM F_ECRITUREC e LEFT JOIN F_COMPTEG g ON g.CG_Num = e.CG_Num
        WHERE e.CG_Num LIKE '164%' AND ${sinceBase} GROUP BY e.CG_Num
      ) s`, params),
    // CB et chèques différés déjà enregistrés ; au-delà d'un an, ce sont des erreurs de date.
    runQuery(`
      SELECT CONVERT(char(7), RG_Date, 120) AS month, SUM(RG_Montant) AS amount, COUNT(*) AS count
      FROM F_CREGLEMENT WHERE RG_Type = 0 AND RG_Date > ${D('today')} AND RG_Date < DATEADD(year, 1, ${D('today')})
      GROUP BY CONVERT(char(7), RG_Date, 120) ORDER BY 1`, { today }),
    runQuery(`
      SELECT ${MONTH} AS month, SUM(${AMOUNT}) AS amount
      FROM F_ECRITUREC e JOIN F_JOURNAUX j ON j.JO_Num = e.JO_Num
      WHERE e.CG_Num LIKE '58%' AND j.CG_Num LIKE '53%' AND ${MOVEMENT} AND e.JM_Date >= ${D('since')} AND ${DAY} <= ${D('today')}
      GROUP BY ${MONTH}`, { since, today }),
    // Commandes fournisseurs en devise pas encore réceptionnées.
    runQuery(`
      SELECT e.DO_Piece AS piece, CONVERT(char(10), e.DO_Date, 23) AS day, CONVERT(char(10), e.DO_DateLivr, 23) AS delivery, e.DO_Tiers AS supplier, c.CT_Intitule AS name,
             CASE WHEN d.D_CodeISO = 'USD' THEN 1 ELSE 0 END AS usd, d.D_CodeISO AS currency, e.DO_Cours AS rate, e.DO_TotalHTNet AS amount,
             (SELECT SUM(l.DL_Qte * l.DL_PUDevise) FROM F_DOCLIGNE l WHERE l.DO_Domaine = 1 AND l.DO_Type = e.DO_Type AND l.DO_Piece = e.DO_Piece) AS foreignAmount
      FROM F_DOCENTETE e LEFT JOIN F_COMPTET c ON c.CT_Num = e.DO_Tiers LEFT JOIN P_DEVISE d ON d.cbMarq = e.DO_Devise
      WHERE e.DO_Domaine = 1 AND e.DO_Type IN (11, 12) AND e.DO_Devise > 1 AND e.DO_TotalHTNet > 0`),
    // Paiements bancaires aux fournisseurs import. Un paiement lettré concerne une facture déjà reçue, pas une commande en cours.
    runQuery(`
      SELECT e.CT_Num AS supplier, CONVERT(char(10), ${DAY}, 23) AS day, e.EC_Montant AS amount, e.EC_Intitule AS label, CASE WHEN ISNULL(e.EC_Lettrage, '') = '' THEN 0 ELSE 1 END AS matched
      FROM F_ECRITUREC e JOIN F_JOURNAUX j ON j.JO_Num = e.JO_Num
      WHERE j.CG_Num LIKE '512%' AND e.CG_Num LIKE '40%' AND e.EC_Sens = 0 AND ${MOVEMENT} AND e.JM_Date >= ${D('since')} AND ${DAY} <= ${D('today')}
        AND e.CT_Num IN (SELECT DO_Tiers FROM F_DOCENTETE WHERE DO_Domaine = 1 AND DO_Devise > 1)`, { since, today }),
    // Rythme habituel des commandes import, moyenne sur 12 mois (en cours et déjà reçues).
    runQuery(`
      SELECT SUM(l.DL_MontantHT) / 12 AS amount
      FROM F_DOCLIGNE l JOIN F_DOCENTETE e ON e.DO_Domaine = l.DO_Domaine AND e.DO_Type = l.DO_Type AND e.DO_Piece = l.DO_Piece
      WHERE l.DO_Domaine = 1 AND e.DO_Devise > 1 AND (l.DO_Type IN (11, 12) OR (l.DO_Type IN (16, 17) AND l.DL_PieceBC <> ''))
        AND CASE WHEN l.DO_Type IN (16, 17) THEN l.DL_DateBC ELSE e.DO_Date END >= DATEADD(year, -1, ${D('today')})`, { today }),
  ]);
  return buildTreasury({ balances, flows, cash, transit: others.transit, toBank: others.toBank, loans, deferred, orders, payments, usualOrders: usual.amount, today });
}

// Écritures d'un compte de charge ou de produit : jamais les salaires, ni un compte de bilan.
export const canDetail = (account) => /^[67]\d{2,12}$/.test(account) && !/^64/.test(account);

export async function loadEntries({ runQuery, account, from, to }) {
  if (!canDetail(account)) throw new Error('Détail non disponible pour ce compte.');
  const rows = await runQuery(`
    SELECT TOP 501 CONVERT(char(10), ${DAY}, 23) AS day, e.JO_Num AS journal, e.EC_Piece AS piece, e.EC_Intitule AS label, ${AMOUNT} AS amount
    FROM F_ECRITUREC e
    WHERE e.CG_Num = @account AND ${MOVEMENT} AND e.JM_Date >= ${D('from')} AND ${DAY} <= ${D('to')}
    ORDER BY e.JM_Date DESC, e.EC_Jour DESC, e.EC_No DESC`, { account, from, to });
  const sign = account.startsWith('7') ? -1 : 1;
  return {
    truncated: rows.length > 500,
    rows: rows.slice(0, 500).map((r) => ({ day: text(r.day), journal: text(r.journal), piece: text(r.piece), label: text(r.label), amount: sign * num(r.amount) })),
  };
}
