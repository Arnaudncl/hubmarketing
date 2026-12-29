import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResults, buildTreasury, canDetail, classifyAccount, createReads, loadEntries, nextRead, readOnTime } from './finance.js';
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
