import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResults, buildTreasury, canDetail, classifyAccount, createReads, loadEntries, nextRead, paidUsdRate, readOnTime } from './finance.js';
import { requiredRight, rightDenied } from './insight-rights.js';
import { DEFAULT_ROLES, PERMISSIONS, sanitizeAccess } from './campaigns/access.js';

const exercise = { from: '2026-07-01', to: '2027-06-30' };
const entry = (month, account, amount) => ({ month, account, label: account, amount });

test('comptes classés : achats de marchandises et impôt hors charges, exceptionnel à part', () => {
  assert.equal(classifyAccount('60720000').kind, 'goods');
  assert.equal(classifyAccount('60370000').kind, 'goods');
  assert.deepEqual(classifyAccount('60611000'), { kind: 'charge', family: 'supplies' });
  assert.deepEqual(classifyAccount('62700000'), { kind: 'charge', family: 'bank' });
  assert.equal(classifyAccount('77520000').kind, 'exceptional');
  assert.equal(classifyAccount('67120000').kind, 'exceptional');
  assert.equal(classifyAccount('69500000'), null);
  assert.equal(classifyAccount('45510000'), null);
});

test('résultat : marge de la gestion commerciale, charges, rémunération tardive estimée', () => {
  const r = buildResults({
    exercise, today: '2026-09-15',
    entries: [
      entry('2026-07', '70700011', -1000), entry('2026-07', '60720000', 900), entry('2026-07', '64110000', 100), entry('2026-07', '61320000', 50), entry('2026-07', '75800000', -10),
      entry('2026-08', '70700011', -500), entry('2026-07', '77520000', -400),
      entry('2025-07', '70700011', -800), entry('2025-07', '64115000', 70), entry('2025-07', '64110000', 90),
    ],
    costs: [{ month: '2026-07', coveredHt: 500, costHt: 200 }, { month: '2025-07', coveredHt: 800, costHt: 400 }],
  });
  const [july, august, september, october] = r.months;
  assert.equal(july.status, 'complete');
  assert.equal(july.current.cost, 400); // 40 % des ventes, et non les 900 d'achats
  assert.equal(july.current.staffEstimate, 70);
  assert.equal(july.current.charges, 220);
  assert.equal(july.current.result, 600 + 10 - 220);
  assert.equal(july.current.exceptional, 400);
  assert.equal(july.previous.result, 400 - 160);
  assert.equal(august.status, 'partial', 'paie absente : mois provisoire');
  assert.equal(august.current.staffEstimate, 0);
  assert.equal(august.current.cost, 200, 'sans coût du mois : taux de l’exercice');
  assert.equal(september.status, 'partial');
  assert.equal(october.status, 'future');
  assert.equal(r.defaultUntil, '2026-07');
  assert.ok(!r.accounts.some((a) => a.code.startsWith('64')), 'aucun compte de paie envoyé');
});

test('trésorerie : soldes de fin de mois remontés depuis le solde actuel, virements internes hors flux', () => {
  const t = buildTreasury({
    today: '2026-12-29',
    balances: [{ account: '51212002', label: 'Banque SGCB', balance: -300, lastEntry: '2026-12-22' }, { account: '51212003', label: 'Devise', balance: 0 }],
    flows: [
      { month: '2026-12', counterpart: '401', inflow: 0, outflow: 100 }, { month: '2026-12', counterpart: '580', inflow: 0, outflow: 50 },
      { month: '2026-11', counterpart: '511', inflow: 80, outflow: 0 }, { month: '2026-11', counterpart: '455', inflow: 0, outflow: 5 },
    ],
    cash: [{ month: '2026-11', amount: 20 }], transit: 50, toBank: 10, loans: [{ account: '164', label: 'Emprunt', balance: -1000, lastRepayment: 300 }], deferred: [],
  });
  assert.equal(t.banks.length, 1);
  assert.equal(t.banks[0].label, 'SGCB');
  const at = (m) => t.months.find((x) => x.month === m);
  assert.equal(t.months.length, 12);
  assert.equal(at('2026-12').balance, -300);
  assert.equal(at('2026-12').outflow, 100);
  assert.deepEqual(at('2026-12').natures, { suppliers: { inflow: 0, outflow: 100 } }); // virement interne exclu
  assert.equal(at('2026-11').inflow, 100, 'espèces des caisses comptées dans les entrées');
  assert.equal(at('2026-11').natures.clients.inflow, 100);
  assert.equal(at('2026-11').balance, -150);
  assert.equal(at('2026-10').balance, -225);
  assert.equal(t.loans[0].monthsLeft, 4);
  assert.ok(!JSON.stringify(t).includes('455'), 'comptes courants d’associés jamais nommés');
});

test('détail refusé pour les salaires et les comptes de bilan', async () => {
  assert.ok(canDetail('61320000') && canDetail('70700011'));
  for (const code of ['64110000', '45510000', '51212002', "61'--", '']) assert.ok(!canDetail(code), code);
  await assert.rejects(loadEntries({ runQuery: () => assert.fail('requête envoyée'), account: '64115000', from: '2026-07-01', to: '2026-07-31' }));
});

test('droit Gestion : exigé en lecture, donné à aucun rôle sauf administrateur', () => {
  for (const p of ['/sage/finance', '/Sage/FINANCE/', '/sage/finance/treasury', '/sage/finance/entries']) {
    assert.deepEqual(requiredRight('GET', p), ['finance.view'], p);
    assert.deepEqual(requiredRight('HEAD', p), ['finance.view'], p);
    assert.ok(rightDenied({ method: 'GET', path: p, profile: { permissions: ['view', 'insight.prices'] } }), p);
    assert.ok(rightDenied({ method: 'GET', path: p }), 'IP de confiance sans compte');
    assert.equal(rightDenied({ method: 'GET', path: p, profile: { permissions: ['finance.view'] } }), '');
    assert.equal(rightDenied({ method: 'GET', path: p, profile: { isAdmin: true } }), '');
    assert.equal(rightDenied({ method: 'GET', path: p, serverLocal: true }), '');
  }
  assert.equal(requiredRight('GET', '/sage/margin'), null);
  const knownPermissions = PERMISSIONS.map((p) => p.key).filter((k) => k !== 'finance.view');
  const { roles } = sanitizeAccess({ knownPermissions, roles: DEFAULT_ROLES, users: [] });
  for (const [id, role] of Object.entries(roles)) assert.equal(role.permissions.includes('finance.view'), id === 'admin', id);
});

test('Sage lu 2 fois par jour, chiffres de la veille au soir le matin', async () => {
  assert.deepEqual(nextRead(new Date(2026, 11, 31, 18, 0)), new Date(2027, 0, 1, 12));
  let now = new Date(2026, 11, 29, 9, 0);
  let count = 0;
  let down = false;
  const reads = createReads(() => now);
  const load = async () => { if (down) throw new Error('Sage'); return { n: ++count }; };
  const tick = readOnTime(() => reads.read('x', load), () => now);
  for (let minute = 9 * 60; minute < 33 * 60; minute += 1) { // personne n'ouvre l'écran
    now = new Date(2026, 11, 29, 0, minute);
    await tick();
  }
  assert.equal(count, 2);
  const morning = await Promise.all([reads.read('x', load), reads.read('x', load)]); // deux postes, le lendemain à 9 h
  assert.equal(count, 2);
  assert.deepEqual(new Date(morning[0].loadedAt), new Date(2026, 11, 29, 18));
  await reads.read('x', load, true); // bouton Actualiser
  assert.equal(count, 3);
  down = true;
  await assert.rejects(reads.read('x', load, true));
  assert.equal((await reads.read('x', load)).n, 3); // lecture ratée : les chiffres précédents restent
  now = new Date(2026, 11, 30, 12, 0);
  await assert.rejects(tick());
  down = false;
  now = new Date(2026, 11, 30, 12, 14);
  await tick();
  assert.equal(count, 3);
  now = new Date(2026, 11, 30, 12, 15);
  await tick();
  assert.equal(count, 4);
});

test('prévisionnel : acompte de 30 %, solde avant l’arrivée, virements rattachés aux commandes', () => {
  const months = ['2026-01', '2026-02', '2026-03'].map((month) => ({ month, counterpart: '511', inflow: 1000, outflow: 0 }));
  const costs = [{ month: '2026-01', counterpart: '401', inflow: 0, outflow: 600 }, { month: '2026-01', counterpart: '164', inflow: 0, outflow: 50 }];
  const order = (piece, supplier, day, delivery, amount) => ({ piece, supplier, day, delivery, amount, usd: 0, rate: 1, currency: 'EUR', foreignAmount: amount / 100 });
  const { forecast: f, months: shown } = buildTreasury({
    today: '2026-12-29', balances: [], flows: [...months, ...costs],
    loans: [{ account: '164', label: 'Emprunt', balance: -1000, lastRepayment: 40 }],
    orders: [
      order('A', 'F1', '2026-11-11', '2027-03-01', 1000), // acompte versé, solde le 8 février
      order('B', 'F1', '2026-12-20', '1753-01-01', 500), // rien de versé, arrivée estimée le 20 mars
      order('C', 'F2', '2026-10-01', '2026-12-30', 100), // entièrement payée
    ],
    payments: [
      { supplier: 'F1', day: '2026-01-10', amount: 200, matched: 1 }, { supplier: 'F1', day: '2026-11-20', amount: 310, matched: 0 },
      { supplier: 'F2', day: '2026-10-02', amount: 30, matched: 0 }, { supplier: 'F2', day: '2026-12-10', amount: 69, matched: 0 },
    ],
    usualOrders: 100,
  });
  assert.equal(shown.length, 12);
  assert.deepEqual(f.months.map((m) => m.month), ['2027-01', '2027-02', '2027-03']);
  const [a, b, c] = ['A', 'B', 'C'].map((piece) => f.orders.find((o) => o.piece === piece));
  assert.deepEqual([a.currency, a.foreign], ['EUR', 10]);
  assert.deepEqual([a.paid, a.deposit, a.balance, a.balanceDay], [310, 0, 690, '2027-02-08']);
  assert.deepEqual([b.paid, b.deposit, b.balance, b.delivery, b.deliveryKnown], [0, 150, 350, '2027-03-20', false]);
  assert.equal(c.rest, 0);
  const [jan, feb] = f.months;
  // Charges courantes : 600 de fournisseurs l'an dernier, moins 200 d'import ; prêt de décembre non saisi compté en janvier.
  assert.deepEqual([jan.inflow, jan.running, jan.deposits, jan.balances, jan.loans, jan.left], [1000, 400, 150, 0, 80, 370]);
  assert.equal(feb.balances, 690 + 350);
  assert.deepEqual(f.months.map((m) => m.future), [30, 30, 100]);
});

test('prévisionnel : dollar au taux réellement payé', () => {
  const pay = (day, amount, label) => ({ day, amount, label });
  const list = [pay('2026-11-26', 1100, 'VIR A 10 USD'), pay('2026-11-12', 1080, 'VIR B 10,00 USD'), pay('2026-10-22', 1070, 'VIR C 10.00 USD'), pay('2026-10-01', 999999, 'VIR D 10 USD'), pay('2026-09-01', 500, 'VIR E')];
  assert.equal(paidUsdRate(list, 100), 108);
  assert.equal(paidUsdRate(list.slice(3), 100), 100, 'trop peu de virements : taux de Sage');
});
