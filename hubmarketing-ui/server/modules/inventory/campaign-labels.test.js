import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createInventoryRouter } from './router.js';
import { mergeCampaign, isUpcoming, isOver } from '../../../public/inventaire/campaign-labels.js';

const campaign = { id: 'c1', name: 'Soldes', startDate: '2027-01-05', endDate: '2027-01-31' };
const rows = [
  { ref: 'A1', name: 'Canapé', priceTtc: 100000, remisePct: 30, discountedTtc: 70000 },
  { ref: 'B2', name: 'Lampe', priceTtc: 5000, remisePct: 0, discountedTtc: 5000 },
];

test('charger une campagne : articles remisés, sans doublon ni quantité perdue', () => {
  const deg = { ref: 'A1', qty: 1, priceTtc: 100000, degriffe: { mode: 'pct', value: 50 } };
  const first = mergeCampaign([deg], { campaign, labels: rows });
  assert.deepEqual([first.added, first.updated, first.labels.length], [1, 0, 2]);
  assert.equal(first.labels[0], deg);
  assert.equal(first.labels[1].discountedTtc, 70000);
  first.labels[1].qty = 4;
  const again = mergeCampaign(first.labels, { campaign, labels: rows });
  assert.deepEqual([again.added, again.updated, again.labels.length, again.labels[1].qty], [0, 1, 2, 4]);
  const all = mergeCampaign([], { campaign, labels: rows }, { onlyPromo: false });
  assert.equal(all.labels[1].campaign, undefined); // non remisé : prix Sage du jour
  assert.ok(isUpcoming(campaign, '2027-01-04') && !isUpcoming(campaign, '2027-01-05'));
  assert.ok(!isOver(campaign, '2027-01-31') && isOver(campaign, '2027-02-01'));
});

test('Godex : prix relu dans la campagne, refus si elle n’est plus disponible', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'godex-campagne-'));
  let sent = '';
  const app = express();
  app.use(createInventoryRouter({
    dataDir: dir, identify: () => ({ who: { username: 'v', permissions: new Set(['labels.print']) } }),
    runQuery: async () => [{ ref: 'A1', name: 'CANAPE', price: 100000 }], runReportingQuery: async () => [], isReportingEnabled: () => false,
    labelPrinter: { host: 'test' }, sendToPrinter: async ({ data }) => { sent = data; },
    campaignLabelPrices: async (id) => (id === 'c1' ? { campaign, prices: new Map(rows.map((r) => [r.ref, r])) } : null),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const print = (line) => fetch(`http://127.0.0.1:${server.address().port}/labels/godex`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: [{ ref: 'A1', qty: 1, ...line }] }) });
  assert.equal((await print({ campaignId: 'c1' })).status, 200);
  assert.ok(sent.includes('70 000') && sent.includes('PROMO -30%'), sent);
  assert.equal((await print({ campaignId: 'c1', standard: true })).status, 200);
  assert.ok(sent.includes('100 000') && !sent.includes('PROMO'), sent);
  assert.equal((await print({})).status, 200);
  assert.ok(sent.includes('100 000'), sent);
  sent = '';
  assert.equal((await print({ campaignId: 'fini' })).status, 409);
  assert.equal(sent, '');
});
