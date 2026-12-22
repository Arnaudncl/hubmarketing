// Notifications push des applis web installées sur smartphone (Magasin, portail).
// Clés VAPID créées au premier démarrage dans <dataDir>/push/vapid.json (à ne pas régénérer : les abonnements
// existants deviendraient invalides) ; abonnements dans <dataDir>/push/subscriptions.json, un par appareil.
// Les destinataires sont choisis au moment de l'envoi d'après les droits actuels du compte (accessFor).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import express from 'express';
import webpush from 'web-push';

const MAX_SUBSCRIPTIONS = 2000;
const SEND_TIMEOUT_MS = 20_000;

export function createPushService({ dataDir, subject = 'mailto:arnaud@house-store.com', identify, accessFor, log = () => {} }) {
  const dir = path.join(dataDir, 'push');
  const keyFile = path.join(dir, 'vapid.json');
  const subFile = path.join(dir, 'subscriptions.json');
  const writeJson = (file, data) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8');
    fs.renameSync(tmp, file);
  };
  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e?.code === 'ENOENT') return fallback; throw e; }
  };

  let keys = readJson(keyFile, null);
  if (!keys?.publicKey || !keys?.privateKey) {
    keys = webpush.generateVAPIDKeys();
    writeJson(keyFile, keys);
  }
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);

  const subscriptions = () => (readJson(subFile, { items: [] }).items || []);
  const saveSubscriptions = (items) => writeJson(subFile, { items: items.slice(-MAX_SUBSCRIPTIONS) });
  const validSubscription = (s) => s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.keys?.p256dh && s.keys?.auth;

  // match(who) -> true pour les comptes à prévenir ; exclude = nom du compte à l'origine de l'action.
  // payload : { title, body, url, tag }. N'échoue jamais : une notification perdue ne doit pas bloquer l'action métier.
  // -> { sent : appareils servis, users : comptes servis, failedUsers : comptes avec un appareil en échec }
  async function deliver(match, payload, { exclude = '' } = {}) {
    const items = subscriptions();
    const dead = new Set();
    const users = new Set();
    const failedUsers = new Set();
    let sent = 0;
    await Promise.all(items.map(async (s) => {
      if (exclude && s.username === exclude) return;
      let who;
      try { who = accessFor(s.username); } catch { who = null; }
      if (!who || !match(who)) return;
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: 24 * 3600, timeout: SEND_TIMEOUT_MS });
        sent += 1;
        users.add(s.username);
      } catch (e) {
        failedUsers.add(s.username);
        // 404/410 : abonnement expiré ou révoqué par le téléphone.
        if (e?.statusCode === 404 || e?.statusCode === 410) dead.add(s.endpoint);
        else console.warn(`[push] envoi refusé (${s.username}) : ${e?.statusCode || ''} ${e?.body || e?.message || e}`);
      }
    }));
    if (dead.size) saveSubscriptions(subscriptions().filter((s) => !dead.has(s.endpoint)));
    return { sent, users: [...users], failedUsers: [...failedUsers] };
  }
  const notify = async (...args) => (await deliver(...args)).sent;
  // Appareils abonnés, sans les clés d'envoi.
  const devices = () => subscriptions().map((s) => ({ username: s.username, mobile: /Mobile|Android|iPhone|iPad/i.test(s.ua || ''), at: s.at }));
  const notifySafe = (...args) => { notify(...args).catch((e) => console.warn(`[push] ${e?.message || e}`)); };

  const router = express.Router();
  router.use(express.json({ limit: '32kb' }));
  router.get('/key', (_req, res) => res.json({ publicKey: keys.publicKey }));
  router.use((req, res, next) => {
    const { who, username, status, code, error } = identify(req);
    if (status) return res.status(status).json({ code, error });
    if (!who) return res.status(403).json({ error: 'Compte inconnu.' });
    req.pushUser = who.username || username;
    next();
  });
  router.post('/subscribe', (req, res) => {
    const s = req.body?.subscription;
    if (!validSubscription(s)) return res.status(400).json({ error: 'Abonnement invalide.' });
    const items = subscriptions().filter((x) => x.endpoint !== s.endpoint);
    items.push({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth }, username: req.pushUser, ua: String(req.headers['user-agent'] || '').slice(0, 200), at: new Date().toISOString() });
    saveSubscriptions(items);
    log({ user: req.pushUser, action: 'Notifications activées sur un appareil' });
    res.json({ ok: true });
  });
  router.post('/unsubscribe', (req, res) => {
    const endpoint = String(req.body?.endpoint || '');
    saveSubscriptions(subscriptions().filter((x) => !(x.endpoint === endpoint && x.username === req.pushUser)));
    res.json({ ok: true });
  });
  // Essai depuis l'appareil : seuls les appareils du compte connecté reçoivent la notification.
  router.post('/test', async (req, res) => {
    const me = req.pushUser;
    const sent = await notify((who) => who.username === me, { title: 'House Store', body: 'Les notifications fonctionnent sur cet appareil.', url: '/portail/', tag: 'test' });
    res.json({ ok: true, sent });
  });

  return { router, notify: notifySafe, deliver, devices, publicKey: keys.publicKey };
}
