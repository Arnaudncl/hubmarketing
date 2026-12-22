// node --test tests/cash-digest.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  sanitizeCashDigestConfig, nowInTimeZone, dueCashDigestSlot, formatCashDigest, createCashDigest, cashDigestRecipient,
} from '../server/modules/push/cash-digest.js';

const times = ['12:00', '18:00'];

test('configuration par défaut : 12 h et 18 h, heure de Nouméa', () => {
  assert.deepEqual(sanitizeCashDigestConfig(null), { enabled: true, times, timezone: 'Pacific/Noumea', roles: ['admin', 'gerant'] });
  assert.deepEqual(sanitizeCashDigestConfig({ times: ['18:00', 'bad', '12:00', '12:00'] }).times, times);
});

test('heure de Nouméa (UTC+11)', () => {
  assert.deepEqual(nowInTimeZone('Pacific/Noumea', new Date('2026-12-21T01:00:00Z')), { daySql: '2026-12-21', hhmm: '12:00' });
});

test('créneau dû, déjà envoyé ou périmé', () => {
  const daySql = '2026-12-21';
  assert.equal(dueCashDigestSlot({ times, daySql, hhmm: '11:59' }), '');
  assert.equal(dueCashDigestSlot({ times, daySql, hhmm: '12:00' }), '12:00');
  assert.equal(dueCashDigestSlot({ times, daySql, hhmm: '12:40', sent: { '2026-12-21|12:00': 'x' } }), '');
  assert.equal(dueCashDigestSlot({ times, daySql, hhmm: '13:30' }), '');
  assert.equal(dueCashDigestSlot({ times, daySql, hhmm: '18:05' }), '18:00');
});

test('texte du point', () => {
  const d = formatCashDigest({
    day: '2026-12-21', totalAmount: 1234567, regs: 42,
    weekAgo: { totalAmount: 1000000, deltaPct: 23.4567 },
    modes: [{ mode: 'Carte', amount: 900000, regs: 30 }, { mode: 'Espèces', amount: 334567, regs: 12 }],
  }, '12:00');
  assert.equal(d.title, 'Encaissements à 12h : 1 234 567 F');
  assert.match(d.body, /42 règlements · panier moyen 29 394 F/);
  assert.match(d.body, /\+23 % vs même jour/);
  assert.match(d.body, /Carte 900 000 F · Espèces 334 567 F/);
  assert.equal(formatCashDigest({ totalAmount: 0, regs: 0, weekAgo: { deltaPct: null } }).deltaPct, null);
});

test('destinataires : administrateurs et gérants, pas les vendeurs', () => {
  assert.equal(cashDigestRecipient({ role: 'gerant', permissions: new Set(['view']) }), true);
  assert.equal(cashDigestRecipient({ role: 'vendeur', permissions: new Set(['view', 'labels.print']) }), false);
  // Rôle administrateur créé à la main sous un autre nom : reconnu à son droit admin.
  assert.equal(cashDigestRecipient({ role: 'direction', permissions: new Set(['admin']) }), true);
  assert.equal(cashDigestRecipient({ role: 'gerant', permissions: new Set() }, ['admin']), false);
  assert.equal(cashDigestRecipient(null), false);
});

test('envoi une seule fois par créneau, aux administrateurs', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cash-digest-'));
  const sent = [];
  const digest = createCashDigest({
    dataDir,
    now: () => new Date('2026-12-21T07:02:00Z'), // 18:02 à Nouméa
    fetchDayCash: async () => ({ totalAmount: 5000, regs: 2, modes: [] }),
    notify: (match, payload) => { sent.push({ payload, admin: match({ permissions: new Set(['admin']) }), vendeur: match({ permissions: new Set(['view']) }) }); },
  });
  assert.equal(await digest.tick(), '18:00');
  assert.equal(await digest.tick(), '');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].admin, true);
  assert.equal(sent[0].vendeur, false);
  assert.equal(sent[0].payload.title, 'House Insight · Encaissements à 18h : 5 000 F');
  // Toucher la notification ouvre House Insight sur le popup du créneau, pas le portail.
  assert.equal(sent[0].payload.url, '/app/?cash-digest=18%3A00&day=2026-12-21');
  fs.rmSync(dataDir, { recursive: true, force: true });
});
