// Messagerie interne (/api/campaigns/chat) : canal général, messages privés, fil par campagne,
// pièces jointes, temps réel par Server-Sent Events. Mêmes comptes et même session que la page Campagnes.
// Stockage (dossier de données du serveur central) :
//   chat/conversations/<id>.jsonl  un message JSON par ligne (ajout seul)
//   chat/reads.json                { utilisateur: { conversation: date ISO de dernière lecture } }
//   chat/files/<uuid>              pièces jointes + chat/files/<uuid>.json (nom, type, conversation)
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';

export const CHAT_FILE_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_TEXT_MAX = 4000;
const HEARTBEAT_MS = 20_000;
const FILE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv', txt: 'text/plain', zip: 'application/zip', mp4: 'video/mp4',
};

// ── Conversations ────────────────────────────────────────────────────────────
// general | dm-<a>--<b> (identifiants triés) | campaign-<uuid>
export function dmId(a, b) {
  return `dm-${[a, b].sort().join('--')}`;
}
export function parseConvId(id) {
  const s = String(id || '');
  if (s === 'general') return { kind: 'general' };
  const dm = s.match(/^dm-([a-z0-9._-]+)--([a-z0-9._-]+)$/);
  if (dm && dm[1] < dm[2]) return { kind: 'dm', users: [dm[1], dm[2]] };
  const camp = s.match(/^campaign-([0-9a-f-]{36})$/);
  if (camp) return { kind: 'campaign', campaignId: camp[1] };
  return null;
}
export function canAccessConv(conv, username) {
  if (!conv) return false;
  return conv.kind !== 'dm' || conv.users.includes(username);
}

// @mimsy, @mimsy.l, @charles-henri, @Charles-Henri.B, @tous / @all
const fold = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export function extractMentions(text, members) {
  const tokens = [...fold(text).matchAll(/@([a-z0-9._-]+)/g)].map((m) => m[1].replace(/[.]+$/, ''));
  if (!tokens.length) return [];
  if (tokens.some((t) => t === 'tous' || t === 'all' || t === 'everyone')) return members.map((m) => m.username);
  const out = new Set();
  for (const m of members) {
    const names = new Set([m.username, m.username.split('.')[0], fold(m.displayName).replace(/\s+/g, '-'), fold(m.displayName).split(/\s+/)[0]]);
    if (tokens.some((t) => t && names.has(t))) out.add(m.username);
  }
  return [...out];
}

// ── Stockage ────────────────────────────────────────────────────────────────
export function createChatStore({ dataDir }) {
  const root = path.join(dataDir, 'chat');
  const convDir = path.join(root, 'conversations');
  const filesDir = path.join(root, 'files');
  const readsFile = path.join(root, 'reads.json');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(filesDir, { recursive: true });
  const convFile = (id) => path.join(convDir, `${id}.jsonl`);
  const cache = new Map(); // id -> messages[] (lus une fois, puis tenus à jour en mémoire)

  const load = (id) => {
    if (cache.has(id)) return cache.get(id);
    let list = [];
    try {
      list = fs.readFileSync(convFile(id), 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    cache.set(id, list);
    return list;
  };
  let reads = {};
  try { reads = JSON.parse(fs.readFileSync(readsFile, 'utf8')) || {}; } catch { reads = {}; }
  const saveReads = () => {
    const tmp = `${readsFile}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(reads), 'utf8');
    fs.renameSync(tmp, readsFile);
  };

  return {
    conversationIds() {
      return fs.readdirSync(convDir).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6));
    },
    messages(id, { before = '', limit = 50 } = {}) {
      const all = load(id);
      const upto = before ? all.filter((m) => m.at < before) : all;
      return upto.slice(-Math.min(Math.max(Number(limit) || 50, 1), 200));
    },
    last(id) {
      const all = load(id);
      return all[all.length - 1] || null;
    },
    unread(id, username) {
      const since = reads[username]?.[id] || '';
      const fresh = load(id).filter((m) => m.at > since && m.from !== username);
      return { unread: fresh.length, mentions: fresh.filter((m) => m.mentions?.includes(username)).length };
    },
    append(id, message) {
      load(id).push(message);
      fs.appendFileSync(convFile(id), `${JSON.stringify(message)}\n`, 'utf8');
      return message;
    },
    markRead(id, username, at = new Date().toISOString()) {
      reads[username] = { ...(reads[username] || {}), [id]: at };
      saveReads();
      return at;
    },
    saveFile(buf, { name, conv, user }) {
      const ext = (path.extname(String(name || '')).slice(1) || '').toLowerCase();
      const type = FILE_TYPES[ext];
      if (!type) return { error: `Type de fichier non accepté (${Object.keys(FILE_TYPES).join(', ')}).` };
      if (!buf.length) return { error: 'Fichier vide.' };
      if (buf.length > CHAT_FILE_MAX_BYTES) return { error: 'Fichier trop lourd (15 Mo maximum).' };
      const id = crypto.randomUUID();
      const meta = { id, name: path.basename(String(name)).slice(0, 160), type, size: buf.length, conv, user, at: new Date().toISOString() };
      fs.writeFileSync(path.join(filesDir, id), buf);
      fs.writeFileSync(path.join(filesDir, `${id}.json`), JSON.stringify(meta), 'utf8');
      return { file: { id, name: meta.name, type, size: meta.size } };
    },
    fileMeta(id) {
      if (!/^[0-9a-f-]{36}$/.test(String(id))) return null;
      try { return JSON.parse(fs.readFileSync(path.join(filesDir, `${id}.json`), 'utf8')); } catch { return null; }
    },
    filePath: (id) => path.join(filesDir, id),
  };
}

// ── API ─────────────────────────────────────────────────────────────────────
// À monter APRÈS le contrôle d'identité du routeur Campagnes (req.campaignUser).
export function createChatRouter({ store, listMembers, listCampaigns, log = () => {} }) {
  const router = express.Router();
  const clients = new Set(); // { username, res } : un par onglet connecté
  const me = (req) => {
    const username = req.campaignUser.username || 'serveur';
    // En accès local (poste serveur), le nom affiché n'est pas résolu : on le reprend des comptes.
    const displayName = req.campaignUser.displayName
      || listMembers().find((m) => m.username === username)?.displayName || username;
    return { username, displayName };
  };
  const online = () => new Set([...clients].map((c) => c.username));
  const send = (c, event, data) => { try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* client parti */ } };
  const broadcast = (event, data, filter = () => true) => { for (const c of clients) if (filter(c.username)) send(c, event, data); };
  const members = (current) => {
    const list = listMembers();
    if (!list.some((m) => m.username === current.username)) list.push(current);
    return list;
  };
  const convFromReq = (req, res, id) => {
    const user = me(req);
    const conv = parseConvId(id);
    const ok = canAccessConv(conv, user.username)
      && (conv.kind !== 'dm' || conv.users.every((u) => members(user).some((m) => m.username === u)))
      && (conv.kind !== 'campaign' || listCampaigns().some((c) => c.id === conv.campaignId));
    if (!ok) { res.status(404).json({ error: 'Conversation introuvable.' }); return null; }
    return conv;
  };

  router.get('/bootstrap', (req, res) => {
    const user = me(req);
    const all = members(user);
    const on = online();
    const summary = (id, extra) => {
      const last = store.last(id);
      return {
        id, ...extra, ...store.unread(id, user.username),
        last: last ? { at: last.at, fromName: last.fromName, text: last.text || (last.attachments?.length ? 'Pièce jointe' : '') } : null,
      };
    };
    const withMessages = new Set(store.conversationIds());
    const recent = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const campaigns = listCampaigns()
      .filter((c) => c.endDate >= recent || withMessages.has(`campaign-${c.id}`))
      .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)))
      .map((c) => summary(`campaign-${c.id}`, { kind: 'campaign', title: c.name, campaignId: c.id, startDate: c.startDate, endDate: c.endDate }));
    const dms = all.filter((m) => m.username !== user.username)
      .map((m) => summary(dmId(user.username, m.username), { kind: 'dm', title: m.displayName || m.username, with: m.username }));
    res.json({
      me: user,
      members: all.map((m) => ({ ...m, online: on.has(m.username) })),
      conversations: [summary('general', { kind: 'general', title: 'Général' }), ...dms, ...campaigns],
    });
  });

  router.get('/messages', (req, res) => {
    const id = String(req.query.conv || '');
    if (!convFromReq(req, res, id)) return;
    res.json({ messages: store.messages(id, { before: String(req.query.before || ''), limit: req.query.limit }) });
  });

  router.post('/messages', (req, res) => {
    const user = me(req);
    const id = String(req.body?.conv || '');
    const conv = convFromReq(req, res, id);
    if (!conv) return;
    const text = String(req.body?.text || '').replace(/\r/g, '').trim().slice(0, CHAT_TEXT_MAX);
    const attachments = (Array.isArray(req.body?.attachments) ? req.body.attachments : []).slice(0, 10)
      .map((a) => store.fileMeta(a?.id)).filter((f) => f && f.conv === id && f.user === user.username)
      .map(({ id: fid, name, type, size }) => ({ id: fid, name, type, size }));
    if (!text && !attachments.length) return res.status(400).json({ error: 'Message vide.' });
    const message = store.append(id, {
      id: crypto.randomUUID(), conv: id, at: new Date().toISOString(),
      from: user.username, fromName: user.displayName, text, attachments,
      mentions: extractMentions(text, members(user)).filter((u) => u !== user.username),
    });
    store.markRead(id, user.username, message.at);
    const campaign = conv.kind === 'campaign' ? listCampaigns().find((c) => c.id === conv.campaignId) : null;
    const audience = conv.kind === 'dm' ? (u) => conv.users.includes(u) : () => true;
    broadcast('message', { message, convTitle: conv.kind === 'general' ? 'Général' : campaign?.name || '' }, audience);
    if (campaign) log(req, 'Message', campaign, text.slice(0, 80) || 'Pièce jointe');
    res.status(201).json({ message });
  });

  router.post('/read', (req, res) => {
    const user = me(req);
    const id = String(req.body?.conv || '');
    if (!convFromReq(req, res, id)) return;
    const at = store.markRead(id, user.username);
    broadcast('read', { conv: id, at }, (u) => u === user.username);
    res.json({ ok: true, at });
  });

  router.post('/files', express.raw({ type: () => true, limit: CHAT_FILE_MAX_BYTES + 1024 }), (req, res) => {
    const id = String(req.query.conv || '');
    if (!convFromReq(req, res, id)) return;
    let name = '';
    try { name = decodeURIComponent(String(req.get('x-filename') || '')); } catch { name = ''; }
    const result = store.saveFile(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { name, conv: id, user: me(req).username });
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });

  router.get('/files/:id', (req, res) => {
    const meta = store.fileMeta(req.params.id);
    if (!meta || !canAccessConv(parseConvId(meta.conv), me(req).username)) return res.status(404).json({ error: 'Fichier introuvable.' });
    const inline = /^(image\/|video\/|application\/pdf$)/.test(meta.type) && req.query.download !== '1';
    res.setHeader('Content-Type', meta.type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(meta.name)}`);
    res.sendFile(store.filePath(meta.id), { dotfiles: 'allow' });
  });

  // Temps réel : un flux par onglet ouvert (le navigateur se reconnecte seul).
  router.get('/stream', (req, res) => {
    const user = me(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const client = { username: user.username, res };
    const wasOnline = online().has(user.username);
    clients.add(client);
    if (!wasOnline) broadcast('presence', { username: user.username, online: true });
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* fermé */ } }, HEARTBEAT_MS);
    req.on('close', () => {
      clearInterval(beat);
      clients.delete(client);
      if (!online().has(user.username)) broadcast('presence', { username: user.username, online: false });
    });
  });

  return router;
}
