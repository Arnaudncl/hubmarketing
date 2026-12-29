// Messagerie interne (/api/campaigns/chat) : canal général, messages privés, fil par campagne,
// pièces jointes, temps réel par Server-Sent Events. Mêmes comptes et même session que la page Campagnes.
// Stockage (dossier de données du serveur central) :
//   chat/conversations/<id>.jsonl  un message JSON par ligne (ajout seul)
//   chat/reads.json                { utilisateur: { conversation: date ISO de dernière lecture } }
//   chat/files/<uuid>              pièces jointes + chat/files/<uuid>.json (nom, type, conversation)
// Suppression : l'auteur retire ses messages, un administrateur n'importe lequel ; le fichier de la conversation
// est réécrit sans le message et ses pièces jointes sont effacées. Partie admin : /admin/* (administrateurs).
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

// Page commentée ({ app: 'Insight', section: 'Gestion › Trésorerie' }), envoyée par la bulle : simples libellés affichés.
export function cleanContext(raw) {
  const label = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '');
  const app = label(raw?.app);
  return app ? { app, section: label(raw.section) } : null;
}
export const contextLabel = (c) => [c?.app, c?.section].filter(Boolean).join(' › ');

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
    // Messages des autres non lus, du plus ancien au plus récent (emails d'alerte).
    unreadMessages(id, username) {
      const since = reads[username]?.[id] || '';
      return load(id).filter((m) => m.at > since && m.from !== username);
    },
    append(id, message) {
      load(id).push(message);
      fs.appendFileSync(convFile(id), `${JSON.stringify(message)}\n`, 'utf8');
      return message;
    },
    find(id, messageId) {
      return load(id).find((m) => m.id === messageId) || null;
    },
    // Retire les messages choisis (keep = false) ; réécriture atomique, pièces jointes effacées. -> messages retirés
    removeWhere(id, drop) {
      const all = load(id);
      const removed = all.filter(drop);
      if (!removed.length) return [];
      const kept = all.filter((m) => !drop(m));
      cache.set(id, kept);
      if (kept.length) {
        const tmp = `${convFile(id)}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, kept.map((m) => `${JSON.stringify(m)}\n`).join(''), 'utf8');
        fs.renameSync(tmp, convFile(id));
      } else {
        try { fs.unlinkSync(convFile(id)); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
      }
      for (const m of removed) {
        for (const f of m.attachments || []) {
          if (!/^[0-9a-f-]{36}$/.test(String(f?.id))) continue;
          for (const file of [path.join(filesDir, f.id), path.join(filesDir, `${f.id}.json`)]) {
            try { fs.unlinkSync(file); } catch { /* déjà absent */ }
          }
        }
      }
      return removed;
    },
    stats(id) {
      const all = load(id);
      return {
        count: all.length,
        files: all.reduce((n, m) => n + (m.attachments?.length || 0), 0),
        first: all[0]?.at || '',
        last: all[all.length - 1]?.at || '',
        authors: [...new Set(all.map((m) => m.fromName || m.from))].slice(0, 12),
      };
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
export function createChatRouter({ store, listMembers, listCampaigns, feedbackTo = () => '', isAdmin = () => false, log = () => {}, logChat = () => {} }) {
  const router = express.Router();
  const clients = new Set(); // { username, res } : un par onglet connecté
  const me = (req) => {
    const username = req.campaignUser.username || 'serveur';
    // En accès local (poste serveur), le nom affiché n'est pas résolu : on le reprend des comptes.
    const displayName = req.campaignUser.displayName
      || listMembers().find((m) => m.username === username)?.displayName || username;
    return { username, displayName, isAdmin: !!isAdmin(req) };
  };
  const adminOnly = (req, res, next) => (isAdmin(req) ? next() : res.status(403).json({ error: 'Réservé aux administrateurs.' }));
  const online = () => new Set([...clients].map((c) => c.username));
  const send = (c, event, data) => { try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* client parti */ } };
  const broadcast = (event, data, filter = () => true) => { for (const c of clients) if (filter(c.username, c)) send(c, event, data); };
  // Destinataires du temps réel : participants d'un message privé ; pour une campagne, ceux qui y ont accès.
  const audienceOf = (conv) => {
    if (conv.kind === 'dm') return (u) => conv.users.includes(u);
    if (conv.kind === 'campaign') return (_u, c) => !c?.req || listCampaigns(c.req).some((x) => x.id === conv.campaignId);
    return () => true;
  };
  const convLabel = (id) => {
    const conv = parseConvId(id);
    if (conv?.kind === 'campaign') return `campagne « ${listCampaigns().find((c) => c.id === conv.campaignId)?.name || conv.campaignId} »`;
    return conv?.kind === 'dm' ? `message privé ${conv.users.join(' / ')}` : 'Général';
  };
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
      && (conv.kind !== 'campaign' || listCampaigns(req).some((c) => c.id === conv.campaignId));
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
    const campaigns = listCampaigns(req)
      .filter((c) => c.endDate >= recent || withMessages.has(`campaign-${c.id}`))
      .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)))
      .map((c) => summary(`campaign-${c.id}`, { kind: 'campaign', title: c.name, campaignId: c.id, startDate: c.startDate, endDate: c.endDate }));
    const dms = all.filter((m) => m.username !== user.username)
      .map((m) => summary(dmId(user.username, m.username), { kind: 'dm', title: m.displayName || m.username, with: m.username }));
    // Destinataire des suggestions sur les applications : le bouton de la bulle ouvre un message privé avec lui.
    const target = all.find((m) => m.username === feedbackTo() && m.username !== user.username);
    res.json({
      me: user,
      feedback: target ? { conv: dmId(user.username, target.username), name: target.displayName || target.username } : null,
      members: all.map((m) => ({ ...m, online: on.has(m.username) })),
      conversations: [summary('general', { kind: 'general', title: 'Général' }), ...dms, ...campaigns],
    });
  });

  router.get('/messages', (req, res) => {
    const id = String(req.query.conv || '');
    if (!convFromReq(req, res, id)) return;
    res.json({ messages: store.messages(id, { before: String(req.query.before || ''), limit: req.query.limit }) });
  });

  // Enregistre et diffuse un message (page de messagerie ou réponse par email). -> { message } | { error }
  const publish = (req, id, conv, rawText, rawAttachments = [], rawContext = null) => {
    const user = me(req);
    const text = String(rawText || '').replace(/\r/g, '').trim().slice(0, CHAT_TEXT_MAX);
    const attachments = (Array.isArray(rawAttachments) ? rawAttachments : []).slice(0, 10)
      .map((a) => store.fileMeta(a?.id)).filter((f) => f && f.conv === id && f.user === user.username)
      .map(({ id: fid, name, type, size }) => ({ id: fid, name, type, size }));
    if (!text && !attachments.length) return { error: 'Message vide.' };
    const context = cleanContext(rawContext);
    const message = store.append(id, {
      id: crypto.randomUUID(), conv: id, at: new Date().toISOString(),
      from: user.username, fromName: user.displayName, text, attachments, ...(context ? { context } : {}),
      mentions: extractMentions(text, members(user)).filter((u) => u !== user.username),
    });
    store.markRead(id, user.username, message.at);
    const campaign = conv.kind === 'campaign' ? listCampaigns(req).find((c) => c.id === conv.campaignId) : null;
    const audience = audienceOf(conv);
    broadcast('message', { message, convTitle: conv.kind === 'general' ? 'Général' : campaign?.name || '' }, audience);
    if (campaign) log(req, 'Message', campaign, text.slice(0, 80) || 'Pièce jointe');
    return { message };
  };
  router.post('/messages', (req, res) => {
    const id = String(req.body?.conv || '');
    const conv = convFromReq(req, res, id);
    if (!conv) return;
    const result = publish(req, id, conv, req.body?.text, req.body?.attachments, req.body?.context);
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json(result);
  });
  // Réponse par email : mêmes contrôles d'accès que la page, avec les droits actuels du compte.
  router.postAs = (who, id, text) => {
    const req = { campaignUser: who };
    const refused = { status: () => refused, json: () => refused };
    const conv = convFromReq(req, refused, id);
    if (!conv) return { error: 'conversation introuvable ou accès retiré' };
    const result = publish(req, id, conv, text);
    if (result.message) broadcast('read', { conv: id, at: result.message.at }, (u) => u === who.username);
    return result;
  };

  // Suppression d'un message : son auteur, ou un administrateur.
  router.delete('/messages/:id', (req, res) => {
    const user = me(req);
    const id = String(req.query.conv || req.body?.conv || '');
    const conv = convFromReq(req, res, id);
    if (!conv) return;
    const msg = store.find(id, String(req.params.id));
    if (!msg) return res.status(404).json({ error: 'Message introuvable.' });
    if (msg.from !== user.username && !user.isAdmin) return res.status(403).json({ error: 'Vous ne pouvez supprimer que vos propres messages.' });
    store.removeWhere(id, (m) => m.id === msg.id);
    broadcast('delete', { conv: id, ids: [msg.id] }, audienceOf(conv));
    if (msg.from !== user.username) logChat(req, 'Messagerie : message supprimé', `${convLabel(id)} · de ${msg.fromName || msg.from} · ${String(msg.text || 'pièce jointe').slice(0, 80)}`);
    res.json({ ok: true });
  });

  // ── Administration ─────────────────────────────────────────────────────────
  // Vue d'ensemble : toutes les conversations (messages privés compris, sans leur contenu).
  router.get('/admin/overview', adminOnly, (req, res) => {
    const names = new Map(listMembers().map((m) => [m.username, m.displayName || m.username]));
    const campaigns = new Map(listCampaigns().map((c) => [c.id, c.name]));
    const on = online();
    const conversations = store.conversationIds().map((id) => {
      const conv = parseConvId(id);
      if (!conv) return null;
      const title = conv.kind === 'general' ? 'Général'
        : conv.kind === 'dm' ? conv.users.map((u) => names.get(u) || u).join(' ↔ ')
          : campaigns.get(conv.campaignId) || 'Campagne supprimée';
      return { id, kind: conv.kind, title, ...store.stats(id) };
    }).filter((c) => c && c.count).sort((a, b) => String(b.last).localeCompare(String(a.last)));
    res.json({
      conversations,
      members: listMembers().map((m) => ({ ...m, online: on.has(m.username) })),
      totals: { messages: conversations.reduce((n, c) => n + c.count, 0), files: conversations.reduce((n, c) => n + c.files, 0) },
    });
  });
  // Vider une conversation (tous ses messages et pièces jointes).
  router.post('/admin/clear', adminOnly, (req, res) => {
    const id = String(req.body?.conv || '');
    const conv = parseConvId(id);
    if (!conv) return res.status(404).json({ error: 'Conversation introuvable.' });
    const removed = store.removeWhere(id, () => true);
    if (removed.length) broadcast('delete', { conv: id, ids: removed.map((m) => m.id) }, audienceOf(conv));
    logChat(req, 'Messagerie : conversation vidée', `${convLabel(id)} · ${removed.length} message(s)`);
    res.json({ ok: true, removed: removed.length });
  });
  // Supprimer les messages de plus de N jours, dans toutes les conversations.
  router.post('/admin/purge', adminOnly, (req, res) => {
    const days = Math.floor(Number(req.body?.days));
    if (!Number.isFinite(days) || days < 1 || days > 3650) return res.status(400).json({ error: 'Nombre de jours invalide (1 à 3650).' });
    const before = new Date(Date.now() - days * 86_400_000).toISOString();
    let total = 0;
    for (const id of store.conversationIds()) {
      const conv = parseConvId(id);
      if (!conv) continue;
      const removed = store.removeWhere(id, (m) => m.at < before);
      if (!removed.length) continue;
      total += removed.length;
      broadcast('delete', { conv: id, ids: removed.map((m) => m.id) }, audienceOf(conv));
    }
    logChat(req, 'Messagerie : purge', `messages de plus de ${days} jour(s) · ${total} supprimé(s)`);
    res.json({ ok: true, removed: total });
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
    const fconv = meta && parseConvId(meta.conv);
    const allowed = fconv && canAccessConv(fconv, me(req).username)
      && (fconv.kind !== 'campaign' || listCampaigns(req).some((c) => c.id === fconv.campaignId));
    if (!allowed) return res.status(404).json({ error: 'Fichier introuvable.' });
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
    const client = { username: user.username, res, req };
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
