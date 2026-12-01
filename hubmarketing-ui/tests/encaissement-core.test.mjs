import test from 'node:test';
import assert from 'node:assert/strict';
import { addPayment, buildSagePayload, cartTotals, createMockSage, createSale, createSyncEngine, installmentSchedule, newRequestId, orderBalance, orderDeposit, paymentLabel, paymentState } from '../public/encaissement/core.js';

function memoryStore() {
  const sales = new Map(); const pieces = new Map(); let counter = 0;
  return {
    listSales: async () => [...sales.values()],
    putSale: async (s) => { sales.set(s.id, s); },
    getMockPiece: async (id) => pieces.get(id),
    putMockPiece: async (p) => { pieces.set(p.requestId, p); },
    nextMockPiece: async () => ++counter,
    pieces,
    sale: (id) => sales.get(id),
  };
}
const line = { articleRef: 'A', name: 'A', unitTtc: 11100, rate: 11, quantity: 2, discountPercent: null };
const sale = (id, minute = 0) => {
  const totals = cartTotals([line]);
  return { ...createSale({ id, lines: [line], totals, payments: [{ mode: 'carte', amount: totals.ttc, given: totals.ttc, change: 0 }], clientCode: 'C', clientName: 'C', sellerCode: 'V', depotCode: 'D', now: new Date(Date.UTC(2026, 10, 5, 8, minute)) }), ticket: 'T' + id };
};
function setup({ online = true, scenario = 'normal' } = {}) {
  const net = { online, scenario };
  const store = memoryStore();
  const sage = createMockSage({ store, isOnline: () => net.online, getScenario: () => net.scenario, clearScenario: () => { net.scenario = 'normal'; }, wait: async () => {} });
  return { net, store, engine: createSyncEngine({ store, sage, isOnline: () => net.online }) };
}

test('totaux : TGC extraite du TTC, remise appliquée à la ligne', () => {
  assert.deepEqual(cartTotals([line]), { ht: 20000, tgc: 2200, ttc: 22200 });
  assert.equal(cartTotals([{ ...line, discountPercent: 50 }]).ttc, 11100);
  const mixed = cartTotals([line, { ...line, rate: 22, unitTtc: 12200, quantity: 1 }]);
  assert.deepEqual(mixed, { ht: 30000, tgc: 4400, ttc: 34400 });
});

test('règlement : espèces avec monnaie rendue, plusieurs modes, carte plafonnée', () => {
  const cash = addPayment(9000, [], { mode: 'especes', amount: 10000 });
  assert.deepEqual([cash[0].amount, cash[0].change], [9000, 1000]);
  assert.deepEqual(paymentState(9000, cash), { paid: 9000, remaining: 0, change: 1000 });
  const mixed = addPayment(9000, addPayment(9000, [], { mode: 'especes', amount: 4000 }), { mode: 'carte', amount: 5000 });
  assert.equal(paymentState(9000, mixed).remaining, 0);
  assert.throws(() => addPayment(9000, [], { mode: 'carte', amount: 9001 }), /dépasse/);
  assert.throws(() => addPayment(9000, [], { mode: 'especes', amount: 0 }), /entier/);
  assert.throws(() => addPayment(9000, cash, { mode: 'carte', amount: 1 }), /déjà réglée/);
});

test('règlement mixte : 194 000 F avec 100 000 F en carte et 94 500 F en espèces rend 500 F', () => {
  const payments = addPayment(194000, addPayment(194000, [], { mode: 'carte', amount: 100000 }), { mode: 'especes', amount: 94500 });
  assert.deepEqual(paymentState(194000, payments), { paid: 194000, remaining: 0, change: 500 });
  assert.deepEqual(payments.map((p) => p.amount), [100000, 94000]);
});

test('PNF : échéances entières dont la somme tombe juste, fin de mois respectée', () => {
  const schedule = installmentSchedule(100000, 3, new Date(2026, 0, 31));
  assert.deepEqual(schedule, [{ date: '2026-01-31', amount: 33334 }, { date: '2026-02-28', amount: 33333 }, { date: '2026-03-31', amount: 33333 }]);
  assert.equal(installmentSchedule(194001, 4).reduce((sum, s) => sum + s.amount, 0), 194001);
});

test('PNF : réservé à la carte, 2 à 4 fois, cumulable avec un autre mode', () => {
  assert.throws(() => addPayment(9000, [], { mode: 'especes', amount: 9000, installments: 3 }), /réservé à la carte/);
  assert.throws(() => addPayment(9000, [], { mode: 'carte', amount: 9000, installments: 5 }), /2, 3 ou 4/);
  assert.throws(() => addPayment(9000, [], { mode: 'carte', amount: 2, installments: 3 }), /trop faible/);
  const payments = addPayment(194000, addPayment(194000, [], { mode: 'carte', amount: 100000, installments: 4 }), { mode: 'especes', amount: 94000 });
  assert.equal(paymentState(194000, payments).remaining, 0);
  assert.equal(paymentLabel(payments[0]), 'Carte en 4 fois');
  const totals = { ht: 174775, tgc: 19225, ttc: 194000 };
  const record = { ...createSale({ id: 'p', lines: [line], totals, payments, clientCode: 'C', clientName: 'C', sellerCode: 'V', depotCode: 'D' }), ticket: 'T' };
  const sent = buildSagePayload(record).payments;
  assert.equal(sent[0].installments, 4);
  assert.equal(sent[0].schedule.length, 4);
  assert.equal(sent[1].installments, undefined);
});

test('PNF : dates modifiables, ni passées ni dans le désordre', () => {
  const now = new Date(2026, 10, 5);
  const pay = (dates) => addPayment(100000, [], { mode: 'carte', amount: 100000, installments: 3, dates, now });
  const dates = ['2026-11-10', '2026-12-20', '2027-02-01'];
  assert.deepEqual(pay(dates)[0].schedule, [{ date: dates[0], amount: 33334 }, { date: dates[1], amount: 33333 }, { date: dates[2], amount: 33333 }]);
  assert.equal(pay(null)[0].schedule[0].date, '2026-11-05');
  assert.throws(() => pay(['2026-11-04', '2026-12-20', '2027-02-01']), /antérieure/);
  assert.throws(() => pay(['2026-12-20', '2026-12-20', '2027-02-01']), /postérieure/);
  assert.throws(() => pay(['2026-11-10', '2026-10-20', '2027-02-01']), /postérieure/);
  assert.throws(() => pay(['2026-11-10', '', '2027-02-01']), /Renseignez/);
});

test('une vente non soldée ne peut pas être créée', () => {
  const totals = cartTotals([line]);
  assert.throws(() => createSale({ id: 'x', lines: [line], totals, payments: [] }), /réglée/);
});

test('hors ligne : rien ne part, les ventes attendent ; au retour, envoi dans l’ordre de caisse', async () => {
  const { net, store, engine } = setup({ online: false });
  await store.putSale(sale('b', 2)); await store.putSale(sale('a', 1));
  await engine.run();
  assert.equal(store.sale('a').status, 'pending');
  assert.equal(store.pieces.size, 0);
  net.online = true;
  await engine.run();
  assert.equal(store.sale('a').result.piece, 'FA-DEMO-000001');
  assert.equal(store.sale('b').result.piece, 'FA-DEMO-000002');
});

test('réponse perdue : la relance réutilise l’identifiant et ne crée pas de doublon', async () => {
  const { store, engine } = setup({ scenario: 'lost' });
  await store.putSale(sale('a', 1)); await store.putSale(sale('b', 2));
  await engine.run();
  assert.equal(store.sale('a').status, 'uncertain');
  assert.equal(store.sale('b').status, 'pending', 'la file s’arrête à la coupure');
  assert.equal(store.pieces.size, 1);
  await engine.run();
  assert.equal(store.sale('a').status, 'sent');
  assert.equal(store.sale('a').result.piece, 'FA-DEMO-000001');
  assert.equal(store.sale('a').attempts, 2);
  assert.equal(store.pieces.size, 2, 'une pièce par vente');
});

test('refus Sage : la vente est conservée, les suivantes passent quand le refus est levé', async () => {
  const { net, store, engine } = setup({ scenario: 'refuse' });
  await store.putSale(sale('a'));
  await engine.run();
  assert.equal(store.sale('a').status, 'failed');
  net.scenario = 'normal';
  await store.putSale(sale('b', 3));
  await engine.run();
  assert.equal(store.sale('a').status, 'failed', 'un refus attend une action du vendeur');
  assert.equal(store.sale('b').status, 'sent');
});

test('stock insuffisant : vente conservée sans pièce, les autres passent, la relance après correction crée une seule pièce', async () => {
  const { net, store, engine } = setup({ scenario: 'stock' });
  await store.putSale(sale('a', 1));
  await engine.run();
  assert.equal(store.sale('a').status, 'failed');
  assert.equal(store.sale('a').refusal, 'stock');
  assert.equal(store.pieces.size, 0);
  net.scenario = 'normal';
  await store.putSale(sale('b', 2));
  await engine.run();
  assert.equal(store.sale('b').status, 'sent');
  assert.equal(store.sale('a').status, 'failed', 'pas de relance automatique avant la correction');
  await store.putSale({ ...store.sale('a'), status: 'pending', error: '' });
  await engine.run();
  assert.equal(store.sale('a').status, 'sent');
  assert.equal(store.sale('a').refusal, null);
  assert.equal(store.pieces.size, 2);
});

test('devis et commande : sans règlement, forme de Magasin, pièce du bon type', async () => {
  const { store, engine } = setup();
  const totals = cartTotals([line]);
  const make = (id, type, minute) => ({ ...createSale({ id, type, lines: [line], totals, clientCode: 'C', clientName: 'C', sellerCode: 'V', depotCode: 'D', now: new Date(Date.UTC(2026, 10, 5, 8, minute)) }), ticket: 'T' + id });
  await store.putSale(make('d', 'DEVIS', 1)); await store.putSale(make('c', 'BC', 2));
  await engine.run();
  assert.equal(store.sale('d').result.piece, 'DE-DEMO-000001');
  assert.equal(store.sale('c').result.piece, 'BC-DEMO-000002');
  assert.equal(store.sale('d').result.settlement, null);
  assert.equal(buildSagePayload(store.sale('c')).type, 'BC');
  assert.equal('payments' in buildSagePayload(store.sale('d')), false);
  assert.throws(() => createSale({ id: 'x', type: 'FA', lines: [line], totals, payments: [] }), /réglée/);
  assert.throws(() => createSale({ id: 'x', type: 'DEVIS', lines: [line], totals, payments: [{ mode: 'carte', amount: 1 }] }), /ne porte pas/);
  assert.throws(() => createSale({ id: 'x', type: 'AUTRE', lines: [line], totals }), /type de document/);
});

test('acompte sur commande : partiel, mixte et PNF possibles, envoyé à Sage avec la pièce', async () => {
  const { store, engine } = setup();
  const totals = cartTotals([line]);
  let payments = addPayment(totals.ttc, [], { mode: 'carte', amount: 6000, installments: 2 });
  payments = addPayment(totals.ttc, payments, { mode: 'especes', amount: 4000 });
  assert.equal(paymentState(totals.ttc, payments).remaining, 12200);
  const order = { ...createSale({ id: 'o', type: 'BC', lines: [line], totals, payments, clientCode: 'C', clientName: 'C', sellerCode: 'V', depotCode: 'D' }), ticket: 'To' };
  const sent = buildSagePayload(order).payments;
  assert.equal(sent.length, 2);
  assert.equal(sent[0].schedule.length, 2);
  await store.putSale(order);
  await engine.run();
  assert.equal(store.sale('o').result.piece, 'BC-DEMO-000001');
  assert.equal(store.sale('o').result.settlement, 'RG-DEMO-000001');
  assert.equal(store.sale('o').gap, 0);
  assert.throws(() => addPayment(totals.ttc, [], { mode: 'carte', amount: totals.ttc + 1 }), /dépasse/);
});

test('solde : facture liée, envoyée après la commande, reste exact et aucun doublon', async () => {
  const { net, store, engine } = setup({ online: false });
  const totals = cartTotals([line]);
  const common = { lines: [line], totals, clientCode: 'C', clientName: 'C', sellerCode: 'V', depotCode: 'D' };
  const order = { ...createSale({ ...common, id: 'o', type: 'BC', payments: addPayment(totals.ttc, [], { mode: 'especes', amount: 2200 }), now: new Date(Date.UTC(2026, 10, 5, 8, 0)) }), ticket: 'To' };
  assert.equal(orderBalance(order), 20000);
  assert.throws(() => createSale({ ...common, id: 'x', fromOrder: 'o', depositPaid: 2200, payments: [{ mode: 'carte', amount: 100 }] }), /réglée/);
  const balance = { ...createSale({ ...common, id: 'b', fromOrder: 'o', depositPaid: orderDeposit(order), payments: addPayment(orderBalance(order), [], { mode: 'carte', amount: 20000 }), now: new Date(Date.UTC(2026, 10, 5, 8, 5)) }), ticket: 'Tb' };
  await store.putSale(balance); await store.putSale(order);
  net.online = true;
  net.scenario = 'refuse';
  await engine.run();
  assert.equal(store.sale('o').status, 'failed');
  assert.equal(store.sale('b').status, 'pending', 'le solde attend la commande');
  assert.equal(store.sale('b').attempts, 0);
  net.scenario = 'normal';
  await store.putSale({ ...store.sale('o'), status: 'pending', error: '' });
  await engine.run();
  assert.equal(store.sale('o').result.piece, 'BC-DEMO-000001');
  assert.equal(store.sale('b').result.piece, 'FA-DEMO-000002');
  assert.equal(buildSagePayload(store.sale('b'), store.sale('o')).orderPiece, 'BC-DEMO-000001');
  assert.equal(buildSagePayload(store.sale('b'), store.sale('o')).depositPaid, 2200);
  assert.equal(store.pieces.size, 2);
});

test('solde nul : commande entièrement payée par acomptes, facture sans nouveau règlement', () => {
  const totals = cartTotals([line]);
  const sale = createSale({ id: 'b', lines: [line], totals, fromOrder: 'o', depositPaid: totals.ttc, payments: [], clientCode: 'C', clientName: 'C', sellerCode: 'V', depotCode: 'D' });
  assert.equal(sale.fromOrder, 'o');
  assert.equal(sale.payments.length, 0);
});

test('Sage indisponible avant l’envoi : la vente reste intacte et la file s’arrête', async () => {
  const store = memoryStore();
  await store.putSale(sale('a', 1)); await store.putSale(sale('b', 2));
  const blocked = [];
  let calls = 0;
  const engine = createSyncEngine({ store, isOnline: () => true, onBlocked: (e) => blocked.push(e.message), sage: { send: async () => { calls += 1; throw Object.assign(new Error('Session expirée'), { notSent: true, auth: true }); } } });
  await engine.run();
  assert.equal(calls, 1);
  assert.equal(store.sale('a').status, 'pending');
  assert.equal(store.sale('a').attempts, 0);
  assert.equal(store.sale('b').status, 'pending');
  assert.deepEqual(blocked, ['Session expirée']);
});

test('date de vente : le jour local, pas le jour UTC', () => {
  const late = sale('a');
  late.createdAt = new Date(2026, 10, 5, 8, 30).toISOString();
  assert.equal(buildSagePayload(late).soldAt, '2026-11-05');
});

test('écart de prix signalé sans bloquer la pièce', async () => {
  const { store, engine } = setup({ scenario: 'gap' });
  await store.putSale(sale('a'));
  await engine.run();
  assert.equal(store.sale('a').status, 'sent');
  assert.equal(store.sale('a').gap, 500);
});

test('une vente restée « sending » après un arrêt du poste est renvoyée avec le même identifiant', async () => {
  const { store, engine } = setup();
  await store.putSale({ ...sale('a'), status: 'sending', attempts: 1 });
  await engine.run();
  assert.equal(store.sale('a').status, 'sent');
  assert.equal(store.sale('a').result.requestId, 'a');
});

test('données envoyées : forme de Magasin + règlements, identifiant sans HTTPS', () => {
  const payload = buildSagePayload(sale('a'));
  assert.equal(payload.requestId, 'a');
  assert.deepEqual(payload.lines[0], { articleRef: 'A', depotCode: 'D', quantity: 2, discountPercent: null });
  assert.equal(payload.payments[0].mode, 'carte');
  assert.ok(payload.note.length <= 17);
  const id = newRequestId({ getRandomValues: (b) => b.fill(7) });
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
