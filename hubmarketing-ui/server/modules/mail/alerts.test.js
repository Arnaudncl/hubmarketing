import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAdditionMail, buildChatMail, createAlertMailer } from './alerts.js';
import { createAccessStore, DEFAULT_ROLES, cleanEmail } from '../campaigns/access.js';

const appUrl = 'https://app.test';
const add = {
  id: 'id-1', number: 'AJ-1', depot: 'MAGENTA', database: 'HOUSE', createdBy: 'Vendeur', comment: 'Reçu <hier>',
  lines: [{ ref: 'M1', name: 'Fauteuil', gammeLabel: 'BLANC', qty: 2, note: 'carton', puHt: 0 }, { ref: 'M2', name: 'Table', qty: 1, puHt: 9876 }],
};

test('email d’ajout : contenu, lien, HTML échappé, prix d’achat absent', () => {
  const m = buildAdditionMail(add, { appUrl });
  assert.match(m.text, /M1 Fauteuil · BLANC : \+2 \(carton · sans PU HT\)/);
  assert.match(m.text, /https:\/\/app\.test\/inventaire\/\?addition=id-1/);
  assert.match(m.html, /Reçu &lt;hier&gt;/);
  assert.doesNotMatch(m.text + m.html, /9876/);
});

test('ajout : envoyé aux seuls comptes concernés, un échec n’arrête pas les suivants', async () => {
  const who = (username, perm) => ({ who: { username, permissions: new Set([perm]) }, email: `${username}@h.nc` });
  const sent = []; const logs = [];
  const mailer = createAlertMailer({
    appUrl, log: (e) => logs.push(e), recipients: () => [who('panne', 'v'), who('chef', 'v'), who('vendeur', 'x'), who('auteur', 'v')],
    send: async (m) => { if (m.to.startsWith('panne')) throw new Error('refusé'); sent.push(m.to); },
  });
  assert.equal(await mailer.addition(add, (w) => w.permissions.has('v'), { exclude: 'auteur' }), 1);
  assert.deepEqual(sent, ['chef@h.nc']);
  assert.equal(logs.length, 1);
});

test('adresse du compte : validée, gardée si l’écran ne la renvoie pas, effaçable', () => {
  assert.equal(cleanEmail(' Jean@House.nc '), 'jean@house.nc');
  assert.equal(cleanEmail('a@b.nc, c@d.nc'), '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-access-'));
  try {
    const access = createAccessStore({ dataDir: dir });
    const save = (extra) => access.save({ roles: DEFAULT_ROLES, users: [{ username: 'jean', role: 'gerant', ...extra }] }, 't').users[0].email;
    assert.equal(save({ email: 'jean@house.nc' }), 'jean@house.nc');
    assert.equal(save({}), 'jean@house.nc');
    assert.equal(save({ email: '' }), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('messagerie : délai, regroupement, lu, confidentialité, une seule fois, reprise après échec', async () => {
  const { createCampaignsRouter } = await import('../campaigns/router.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-chat-'));
  try {
    createAccessStore({ dataDir: dir }).save({ roles: DEFAULT_ROLES, users: [
      { username: 'a', displayName: 'Anna', role: 'gerant', email: 'a@h.nc' }, { username: 'b', displayName: 'Bob', role: 'gerant', email: 'b@h.nc' },
      { username: 'c', role: 'gerant', email: 'c@h.nc' }, { username: 'sans', role: 'gerant' }, { username: 'off', role: 'gerant', email: 'off@h.nc', active: false },
    ] }, 't');
    const t0 = Date.parse('2026-12-17T01:00:00.000Z');
    const at = (min) => new Date(t0 + min * 60_000).toISOString();
    const conv = path.join(dir, 'chat', 'conversations');
    fs.mkdirSync(conv, { recursive: true });
    const write = (id, list) => fs.writeFileSync(path.join(conv, `${id}.jsonl`), list.map((m) => JSON.stringify({ id: m.text, conv: id, fromName: 'Anna', from: 'a', ...m })).join('\n'));
    write('dm-a--b', [{ at: at(-60 * 30), text: 'trop vieux' }, { at: at(0), text: 'privé <1>' }, { at: at(3), text: 'privé 2' }]);
    write('general', [{ at: at(0), text: 'pour tous' }, { at: at(1), text: '@c regarde', mentions: ['c'] }]);
    write('dm-a--c', [{ at: at(0), text: 'déjà lu' }]);
    fs.writeFileSync(path.join(dir, 'chat', 'reads.json'), JSON.stringify({ c: { 'dm-a--c': at(2) } }));
    let clock = t0 + 4 * 60_000; let down = false; const sent = [];
    const make = () => createCampaignsRouter({ dataDir: dir, runReportingQuery: async () => [], isReportingEnabled: () => false })
      .createChatMailer({ appUrl, now: () => clock, send: async (m) => { if (down) throw new Error('SMTP'); sent.push(m); } });
    let mailer = make();
    assert.equal(await mailer.sweep(), 0); // moins de 5 minutes
    clock = t0 + 7 * 60_000; down = true;
    assert.equal(await mailer.sweep(), 0);
    down = false;
    assert.equal(await mailer.sweep(), 0); // nouvel essai après 10 minutes
    clock += 10 * 60_000;
    assert.equal(await mailer.sweep(), 2);
    const b = sent.find((m) => m.to === 'b@h.nc'); const c = sent.find((m) => m.to === 'c@h.nc');
    assert.match(b.text, /privé <1>[\s\S]*privé 2/);
    assert.match(b.html, /privé &lt;1&gt;/);
    assert.match(b.text, /https:\/\/app\.test\/chat\/\?conv=dm-a--b/);
    assert.doesNotMatch(b.text, /trop vieux|pour tous/);
    assert.match(c.text, /@c regarde/);
    assert.doesNotMatch(c.text, /privé|déjà lu|pour tous/);
    mailer = make(); // redémarrage du serveur
    assert.equal(await mailer.sweep(), 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('messagerie : la page commentée est rappelée dans l’email', () => {
  const message = { at: '2026-12-17T01:00:00.000Z', from: 'a', fromName: 'Anna', text: 'Ajouter la marge', context: { app: 'Insight', section: 'Gestion <1>' } };
  const m = buildChatMail([{ id: 'dm-a--b', title: 'Anna', messages: [message] }], { appUrl });
  assert.match(m.text, /À propos de : Insight › Gestion <1>\nAjouter la marge/);
  assert.match(m.html, /À propos de : Insight › Gestion &lt;1&gt;/);
  const plain = buildChatMail([{ id: 'dm-a--b', title: 'Anna', messages: [{ ...message, context: undefined }] }], { appUrl });
  assert.doesNotMatch(plain.text + plain.html, /À propos de/);
});
