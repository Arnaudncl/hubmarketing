import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { replyText, createReplyStore, createReplyReader, subjectRef, REPLY_MARKER, ALERT_HEADER } from './replies.js';
import { createCampaignsRouter } from '../campaigns/router.js';
import { createAccessStore, DEFAULT_ROLES } from '../campaigns/access.js';

test('texte de la réponse : email cité et mentions du téléphone retirés', () => {
  for (const tail of [
    `\n\nLe jeu. 17 déc. 2026 à 14:00, House <a@h.nc>\na écrit :\n\n> ${REPLY_MARKER}\n> ancien`,
    `\n\nDe : Arnaud <a@h.nc>\nEnvoyé : jeudi 17 décembre 2026\nÀ : Bob\nObjet : Messagerie\n\n${REPLY_MARKER}\nancien`,
    '\n\nEnvoyé de mon iPhone', '\n\n-- \nBob', '\n\nOn Thu, Dec 17, 2026 House <a@h.nc> wrote:\n> ancien', '',
  ]) assert.equal(replyText(`Oui, je m’en occupe.\r\nDemain matin.${tail}`), 'Oui, je m’en occupe.\nDemain matin.');
  assert.equal(replyText('Le stock est bon.\nDe : rien'), 'Le stock est bon.\nDe : rien');
});

test('réponse par email : publiée une fois, au bon endroit, par la bonne personne', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-reply-'));
  try {
    createAccessStore({ dataDir: dir }).save({ roles: DEFAULT_ROLES, users: [
      { username: 'a', displayName: 'Anna', role: 'vendeur', email: 'a@h.nc' }, { username: 'b', displayName: 'Bob', role: 'gerant', email: 'b@h.nc' }] }, 't');
    const conv = path.join(dir, 'chat', 'conversations');
    fs.mkdirSync(conv, { recursive: true });
    const old = new Date(Date.now() - 600_000).toISOString();
    fs.writeFileSync(path.join(conv, 'dm-a--b.jsonl'), `${JSON.stringify({ id: 'm1', conv: 'dm-a--b', at: old, from: 'a', fromName: 'Anna', text: 'Dispo ?', attachments: [] })}\n`);
    const router = createCampaignsRouter({ dataDir: dir, runReportingQuery: async () => [], isReportingEnabled: () => false });
    const store = createReplyStore({ dataDir: dir });
    const mails = [];
    await router.createChatMailer({ appUrl: 'https://app.test', replyRef: store.issue, replyTo: 'alertes@h.nc', send: async (m) => { mails.push(m); } }).sweep();
    assert.equal(mails.length, 1);
    assert.equal(mails[0].replyTo, 'alertes@h.nc');
    const subject = `RE: ${mails[0].subject}`;
    const ref = store.issue('b', 'dm-a--b');
    assert.ok(subject.includes(subjectRef(ref)));

    const inbox = []; const notices = []; const logs = [];
    const add = (id, { from = 'b@h.nc', text = 'Oui', headers = { 'In-Reply-To': '<x>' }, subj = subject } = {}) => inbox.push({
      id, internetMessageId: `<${id}>`, subject: subj, receivedDateTime: new Date().toISOString(), from: { emailAddress: { address: from } },
      uniqueBody: { content: text }, hasAttachments: false, internetMessageHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })) });
    const make = (st = store) => createReplyReader({
      mailbox: 'alertes@h.nc', store: st, log: (e) => logs.push(e.detail), notice: async (to) => { notices.push(to); },
      makeGraph: () => ({ call: async (_m, url) => { const id = /\/messages\/([^?]+)/.exec(url)?.[1]; return id ? inbox.find((x) => x.id === decodeURIComponent(id)) : { value: inbox }; } }),
      account: (u) => router.mailRecipients().find((r) => r.who.username === u) || null, post: router.postChatAs });
    add('ok', { from: 'B@h.nc', text: 'Oui, demain' });
    add('intrus', { from: 'pirate@x.com', text: 'PIRATE' });
    add('autre-compte', { from: 'a@h.nc', text: 'PIRATE' });
    add('usurpe', { text: 'PIRATE', headers: { 'In-Reply-To': '<x>', 'Authentication-Results': 'spf=fail; dmarc=fail action=none' } });
    add('faux-ref', { text: 'PIRATE', subj: `RE: ${subjectRef('0'.repeat(20))}` });
    add('alerte', { text: 'PIRATE', headers: { [ALERT_HEADER]: '1', 'In-Reply-To': '<x>' } });
    add('original', { text: 'PIRATE', headers: {} });
    add('absence', { text: 'PIRATE', headers: { 'In-Reply-To': '<x>', 'Auto-Submitted': 'auto-replied' } });
    add('vide', { text: '' });
    assert.equal(await make().poll(), 1);
    assert.deepEqual(notices, ['b@h.nc']);
    assert.equal(logs.length, 5);
    const read = () => fs.readFileSync(path.join(conv, 'dm-a--b.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(read().map((m) => [m.from, m.text]), [['a', 'Dispo ?'], ['b', 'Oui, demain']]);
    assert.equal(await make(createReplyStore({ dataDir: dir })).poll(), 0); // redémarrage : rien n'est publié deux fois
    assert.equal(read().length, 2);
    assert.match(router.postChatAs({ ...router.accessFor('a') }, 'dm-b--c', 'x').error, /introuvable/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('lecture refusée : inscrite une seule fois au journal, nouveau jeton demandé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-deny-'));
  let clients = 0; const logs = [];
  const reader = createReplyReader({ mailbox: 'x@h.nc', store: createReplyStore({ dataDir: dir }), account: () => null, post: () => ({}), log: (e) => logs.push(e),
    makeGraph: () => { clients += 1; return { call: async () => { throw Object.assign(new Error('Access is denied'), { status: 403 }); } }; } });
  assert.equal(await reader.poll(), 0);
  await reader.poll();
  assert.equal(clients, 3);
  assert.equal(logs.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
