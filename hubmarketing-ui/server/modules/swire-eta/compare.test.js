import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRefs, compareOrder, sharedRefRemarks } from './compare.js';

test('extractRefs : BL/booking avant conteneur, types de conteneur et doublons écartés', () => {
  assert.deepEqual(extractRefs(['JSSU1443420', '40HCTNB1', ' CN08208000 ', 'CN08208000', '', null]), [
    { value: 'CN08208000', kind: 'shipment' },
    { value: 'JSSU1443420', kind: 'container' },
  ]);
  assert.deepEqual(extractRefs(['CN1CRO077327']), [{ value: 'CN1CRO077327', kind: 'shipment' }]);
  assert.deepEqual(extractRefs(['40HCTNB1', 'à voir']), []);
});

const found = (date, kind = 'ESTIMATED') => ({ outcome: 'found', status: 'IN TRANSIT', headerEta: date, arrival: { date, kind, vessel: 'V' } });

test('compareOrder : identique, un jour d\'écart (fuseau inconnu) et vrai écart', () => {
  assert.equal(compareOrder('2026-11-05', found('2026-11-05')).result, 'IDENTIQUE');
  assert.equal(compareOrder('2026-11-05', found('2026-11-06')).result, 'A_1_JOUR');
  const e = compareOrder('2027-01-15', found('2027-01-10'));
  assert.equal(e.result, 'ECART');
  assert.equal(e.diffDays, -5);
});

test('compareOrder : arrivée non datée, jamais comparée à la date d\'en-tête', () => {
  const c = compareOrder('2027-01-05', { outcome: 'found', headerEta: '2026-12-07', arrival: { date: null } });
  assert.equal(c.result, 'ARRIVEE_NON_DATEE');
  assert.equal(c.diffDays, null);
  assert.equal(compareOrder('2027-01-05', { outcome: 'found', headerEta: '2026-12-07', arrival: null }).result, 'ARRIVEE_NON_DATEE');
});

test('compareOrder : sans référence, introuvable, erreur, Sage sans date', () => {
  assert.equal(compareOrder('2026-11-05', null).result, 'SANS_REFERENCE');
  assert.equal(compareOrder('2026-11-05', { outcome: 'not_found' }).result, 'INTROUVABLE');
  assert.equal(compareOrder('2026-11-05', { outcome: 'pending' }).result, 'ERREUR');
  assert.equal(compareOrder(null, found('2026-11-05')).result, 'SAGE_SANS_DATE');
});

test('sharedRefRemarks : signale les pièces qui partagent une référence', () => {
  const m = sharedRefRemarks([
    { piece: 'A', refs: [{ value: 'R1' }] },
    { piece: 'B', refs: [{ value: 'R1' }, { value: 'R2' }] },
    { piece: 'C', refs: [{ value: 'R3' }] },
  ]);
  assert.deepEqual(m.get('A'), ['B']);
  assert.deepEqual(m.get('B'), ['A']);
  assert.equal(m.has('C'), false);
});
