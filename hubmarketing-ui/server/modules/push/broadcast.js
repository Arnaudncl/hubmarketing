// Messages envoyés à la main par un administrateur (Administration > Notifications) aux appareils abonnés.
// GET / : comptes actifs et leurs appareils, rôles, pages proposées, historique ; POST /send : envoi.
// Historique dans <dataDir>/push/broadcasts.json.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import express from 'express';

export const TITLE_MAX = 80;
export const BODY_MAX = 300;
const HISTORY_MAX = 100;
// Page ouverte en touchant la notification : liste fermée, jamais une adresse libre.
export const BROADCAST_PAGES = [
  { key: 'portal', label: 'Portail', url: '/portail/' },
  { key: 'store', label: 'House Store', url: '/inventaire/' },
  { key: 'insight', label: 'House Insight', url: '/app/' },
  { key: 'campaigns', label: 'Campagnes', url: '/campagne' },
];

// -> { title, body, page, target } ou { error }
export function parseBroadcast(raw, { usernames = [], roles = [] } = {}) {
  const title = String(raw?.title ?? '').trim();
  const body = String(raw?.body ?? '').trim();
  if (!title) return { error: 'Saisissez un titre.' };
  if (title.length > TITLE_MAX) return { error: `Titre trop long (${TITLE_MAX} caractères au plus).` };
  if (!body) return { error: 'Saisissez un message.' };
  if (body.length > BODY_MAX) return { error: `Message trop long (${BODY_MAX} caractères au plus).` };
  const page = BROADCAST_PAGES.find((p) => p.key === raw?.page);
  if (!page) return { error: 'Choisissez la page à ouvrir.' };
  const kind = raw?.target?.kind;
  const values = [...new Set((Array.isArray(raw?.target?.values) ? raw.target.values : []).map(String))];
  if (kind === 'all') return { title, body, page, target: { kind, values: [] } };
  if (kind !== 'roles' && kind !== 'users') return { error: 'Choisissez les destinataires.' };
  if (!values.length) return { error: 'Choisissez au moins un destinataire.' };
  const known = new Set(kind === 'roles' ? roles : usernames);
  // Compte ou rôle supprimé entre-temps : on refuse plutôt que d'envoyer à une partie seulement.
  if (values.some((v) => !known.has(v))) return { error: 'La liste des destinataires a changé. Actualisez la page.' };
  return { title, body, page, target: { kind, values } };
}

// people() -> comptes actifs [{ username, displayName, role, roleLabel }] ; push = service push (devices, deliver).
export function createBroadcastRouter({ dataDir, push, identify, people, log = () => {} }) {
  const file = path.join(dataDir, 'push', 'broadcasts.json');
  const history = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).items || []; } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  };
  const addHistory = (entry) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items: [entry, ...history()].slice(0, HISTORY_MAX) }, null, 1), 'utf8');
    fs.renameSync(tmp, file);
  };

  const router = express.Router();
  router.use(express.json({ limit: '32kb' }));
  router.use((req, res, next) => {
    const { who, username, status, code, error } = identify(req);
    if (status) return res.status(status).json({ code, error });
    if (!who?.permissions?.has('admin')) return res.status(403).json({ error: 'Réservé aux administrateurs.' });
    req.sender = who.displayName || who.username || username;
    next();
  });

  router.get('/', (_req, res) => {
    const devices = push.devices();
    const list = people().map((p) => {
      const mine = devices.filter((d) => d.username === p.username);
      return { ...p, phones: mine.filter((d) => d.mobile).length, computers: mine.filter((d) => !d.mobile).length };
    });
    const roles = [...new Map(list.map((p) => [p.role, p.roleLabel])).entries()].map(([id, label]) => ({ id, label }));
    res.json({ ok: true, people: list, roles, pages: BROADCAST_PAGES.map(({ key, label }) => ({ key, label })), limits: { title: TITLE_MAX, body: BODY_MAX }, history: history() });
  });

  router.post('/send', async (req, res) => {
    const all = people();
    const msg = parseBroadcast(req.body, { usernames: all.map((p) => p.username), roles: all.map((p) => p.role) });
    if (msg.error) return res.status(400).json({ error: msg.error });
    const { kind, values } = msg.target;
    const chosen = all.filter((p) => kind === 'all' || values.includes(kind === 'roles' ? p.role : p.username));
    const names = new Set(chosen.map((p) => p.username));
    const nameOf = (username) => chosen.find((p) => p.username === username)?.displayName || username;
    const subscribed = new Set(push.devices().map((d) => d.username));
    if (!chosen.some((p) => subscribed.has(p.username))) return res.status(409).json({ error: 'Aucun de ces comptes n’a activé les notifications.' });
    const id = crypto.randomUUID();
    try {
      const out = await push.deliver((who) => names.has(who.username), { title: msg.title, body: msg.body, url: msg.page.url, tag: `message-${id}` });
      const entry = {
        id, at: new Date().toISOString(), by: req.sender, title: msg.title, body: msg.body, page: msg.page.label,
        target: kind === 'all' ? 'Tout le monde' : [...new Set(chosen.map((p) => (kind === 'roles' ? p.roleLabel : nameOf(p.username))))].join(', '),
        devices: out.sent,
        reached: out.users.map(nameOf),
        failed: out.failedUsers.filter((u) => !out.users.includes(u)).map(nameOf),
        notSubscribed: chosen.filter((p) => !subscribed.has(p.username)).map((p) => nameOf(p.username)),
      };
      // Déjà parti : un historique non enregistré ne doit pas inviter à renvoyer.
      try { addHistory(entry); } catch (e) { console.warn(`[push] historique non enregistré : ${e?.message || e}`); }
      log({ user: req.sender, action: 'Notification envoyée', detail: `${msg.title} · ${entry.target} · ${out.sent} appareil(s)` });
      res.json({ ok: true, result: entry });
    } catch (e) {
      res.status(500).json({ error: `Envoi impossible : ${e?.message || e}` });
    }
  });
  return router;
}
