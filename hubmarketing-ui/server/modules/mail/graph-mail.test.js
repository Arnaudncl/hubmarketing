import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { readGraphMailConfig, createGraphMailSender, createMailTransport } from './graph-mail.js';
import { createCampaignsRouter } from '../campaigns/router.js';
import { createAccessStore, DEFAULT_ROLES } from '../campaigns/access.js';

const env = { MS_GRAPH_TENANT_ID: 't', MS_GRAPH_CLIENT_ID: 'c', MS_GRAPH_CLIENT_SECRET: 's', MS_GRAPH_CALENDAR_USER: 'cal@h.nc' };
const mail = { to: 'chef@h.nc', subject: 'Sujet', text: 'x', html: '<p>x</p>' };

test('réglages : boîte du calendrier par défaut, remplaçable, désactivé sans secret', () => {
  assert.equal(readGraphMailConfig(env).user, 'cal@h.nc');
  assert.equal(readGraphMailConfig({ ...env, MS_GRAPH_MAIL_USER: 'alertes@h.nc' }).user, 'alertes@h.nc');
  assert.equal(createGraphMailSender(readGraphMailConfig({})), null);
});

test('Microsoft 365 : jeton d’application, message envoyé, jeton renouvelé après un refus', async () => {
  let tokens = 0; let allowed = false; const posts = [];
  const send = createGraphMailSender(readGraphMailConfig(env), async (url, options) => {
    if (url.includes('login.microsoftonline.com')) { tokens += 1; return new Response(JSON.stringify({ access_token: `jeton${tokens}`, expires_in: 3600 })); }
    if (!allowed) return new Response(JSON.stringify({ error: { message: 'Access is denied' } }), { status: 403 });
    posts.push({ url, auth: options.headers.Authorization, body: JSON.parse(options.body) });
    return new Response(null, { status: 202 });
  });
  await assert.rejects(send(mail), /Mail\.Send/);
  allowed = true;
  await send(mail);
  assert.equal(tokens, 2);
  assert.equal(posts[0].url, 'https://graph.microsoft.com/v1.0/users/cal%40h.nc/sendMail');
  assert.equal(posts[0].auth, 'Bearer jeton2');
  assert.equal(posts[0].body.message.toRecipients[0].emailAddress.address, 'chef@h.nc');
  assert.equal(posts[0].body.saveToSentItems, false);
});

test('secours SMTP : seulement s’il est réglé, jamais après un délai dépassé', async () => {
  let smtp = 0;
  const make = (error, ready) => createMailTransport({ graphSend: error === undefined ? null : async () => { if (error) throw error; }, smtpSend: async () => { smtp += 1; }, smtpReady: () => ready });
  assert.equal(await make(null, true)(mail), 'microsoft365');
  assert.equal(smtp, 0);
  assert.equal(await make(new Error('refus'), true)(mail), 'smtp');
  await assert.rejects(make(new Error('refus'), false)(mail), /refus/);
  await assert.rejects(make(Object.assign(new Error('délai'), { name: 'TimeoutError' }), true)(mail), /délai/);
  assert.equal(smtp, 1);
  await assert.rejects(make(undefined, false)(mail), /configuré/);
});

test('API email de test : administrateur seulement, adresse enregistrée du compte', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-test-'));
  createAccessStore({ dataDir: dir }).save({ roles: DEFAULT_ROLES, users: [
    { username: 'boss', role: 'admin' }, { username: 'anna', role: 'vendeur', email: 'anna@h.nc' }] }, 't');
  const router = createCampaignsRouter({ dataDir: dir, resolveSession: (req) => ({ username: req.headers['x-user'], mode: 'password' }), runReportingQuery: async () => [], isReportingEnabled: () => false });
  const sent = []; router.sendTestMail = async (m) => { if (m.to === 'anna@h.nc') { sent.push(m); return 'microsoft365'; } throw new Error('?'); };
  const server = express().use(router).listen(0);
  const call = (user, target) => fetch(`http://127.0.0.1:${server.address().port}/admin/users/${target}/test-mail`, { method: 'POST', headers: { 'x-user': user } });
  try {
    assert.equal((await call('anna', 'anna')).status, 403);
    assert.equal((await call('boss', 'boss')).status, 400);
    const ok = await call('boss', 'anna');
    assert.deepEqual(await ok.json(), { ok: true, to: 'anna@h.nc', via: 'microsoft365' });
    assert.equal(sent.length, 1);
    router.sendTestMail = async () => { throw new Error('refusé'); };
    const ko = await call('boss', 'anna');
    assert.equal(ko.status, 502);
    assert.match((await ko.json()).error, /refusé/);
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
