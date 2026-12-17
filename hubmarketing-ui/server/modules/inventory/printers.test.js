import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizePrintersConfig, createPrintersStore, sanitizeSheetHtml, buildPrintJob, parseIppStatus } from './printers.js';

test('imprimantes : réglage nettoyé, comptes reliés à une imprimante existante', () => {
  const { config, errors } = sanitizePrintersConfig({
    printers: [{ name: 'Canon magasin', host: '192.168.21.20', paper: 'A4' }, { name: '', host: '' }],
    assignments: { Mumu: 'canon-magasin', vente: 'canon-magasin', alain: 'inconnue' },
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(config.printers, [{ id: 'canon-magasin', name: 'Canon magasin', host: '192.168.21.20', port: 443, paper: 'A4' }]);
  assert.deepEqual(config.assignments, { mumu: 'canon-magasin', vente: 'canon-magasin' });
  assert.match(sanitizePrintersConfig({ printers: [{ name: 'X', host: 'http://evil/;rm' }] }).errors[0], /Adresse invalide/);
});

test('imprimantes : enregistrées sur disque et retrouvées par compte', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'printers-'));
  const store = createPrintersStore({ dataDir });
  assert.equal(store.forUser('mumu'), null);
  await store.save({ printers: [{ name: 'Canon', host: '192.168.21.20' }], assignments: { mumu: 'canon' } });
  const again = createPrintersStore({ dataDir });
  assert.equal(again.forUser('MUMU').host, '192.168.21.20');
  assert.equal(again.forUser('henri'), null);
});

test('planche : seules les images intégrées sont gardées', () => {
  const html = sanitizeSheetHtml('<!doctype html><img src="data:image/png;base64,AAA"><img src="file:///C:/secret.txt"><img src="http://x/y.png"><link rel="stylesheet" href="http://x"><div style="background:url(http://x/a.png)"></div>');
  assert.ok(html.includes('data:image/png;base64,AAA'));
  assert.ok(!html.includes('secret') && !html.includes('http://x'));
  assert.throws(() => sanitizeSheetHtml('<p>pas une page</p>'), /invalide/);
});

test('IPP : travail PDF en A4, taille réelle, statut de réponse', () => {
  const job = buildPrintJob({ uri: 'ipps://192.168.21.20/ipp/print', pdf: Buffer.from('%PDF-1.4'), paper: 'A4' });
  assert.equal(job.readUInt16BE(2), 0x0002);
  const text = job.toString('latin1');
  for (const s of ['application/pdf', 'iso_a4_210x297mm', 'print-scaling', 'none']) assert.ok(text.includes(s), s);
  assert.ok(text.endsWith('%PDF-1.4'));
  assert.deepEqual(parseIppStatus(Buffer.from([1, 1, 0, 1, 0, 0, 0, 1])), { ok: true, status: 1 });
  assert.equal(parseIppStatus(Buffer.from([1, 1, 4, 0, 0, 0, 0, 1])).ok, false);
});
