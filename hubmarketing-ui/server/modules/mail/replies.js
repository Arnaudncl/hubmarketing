// Réponses aux emails de la messagerie : on répond à l'email reçu, le texte est publié dans la conversation.
//  - L'objet de chaque email porte une référence aléatoire [HI-…] liée à un compte et à une conversation.
//  - Une réponse n'est acceptée que si elle porte une référence valide ET vient de l'adresse enregistrée du compte.
//  - Lecture de la boîte d'envoi par Microsoft Graph (permission d'application Mail.Read), objets [HI- seulement ;
//    rien n'est modifié dans la boîte. Messages déjà traités : <dataDir>/chat/mail-replies.json.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';

const DAY = 86_400_000;
const REF_TTL_MS = 30 * DAY;
const LOOKBACK_MS = 3 * DAY;
export const ALERT_HEADER = 'x-house-insight-alert';
export const REPLY_MARKER = '— Répondez au-dessus de cette ligne —';
export const subjectRef = (ref) => `[HI-${ref}]`;
const REF_PATTERN = /\[HI-([0-9a-f]{20})\]/;

export function createReplyStore({ dataDir, now = () => Date.now() }) {
  const file = path.join(dataDir, 'chat', 'mail-replies.json');
  let data = { refs: {}, seen: {} };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (e) { if (e?.code !== 'ENOENT') console.warn(`[mail] ${file} illisible : ${e.message}`); }
  const save = () => {
    const t = now();
    data.refs = Object.fromEntries(Object.entries(data.refs).filter(([, r]) => t - r.at < REF_TTL_MS));
    data.seen = Object.fromEntries(Object.entries(data.seen).filter(([, at]) => t - at < LOOKBACK_MS + DAY));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    // Une référence par compte et conversation, prolongée à chaque email.
    issue(user, conv) {
      const found = Object.entries(data.refs).find(([, r]) => r.user === user && r.conv === conv && now() - r.at < REF_TTL_MS);
      const ref = found?.[0] || crypto.randomBytes(10).toString('hex');
      data.refs[ref] = { user, conv, at: now() };
      save();
      return ref;
    },
    resolve(ref) { const r = data.refs[ref]; return r && now() - r.at < REF_TTL_MS ? r : null; },
    seen: (id) => !!data.seen[id],
    markSeen(id) { data.seen[id] = now(); save(); },
  };
}

// Texte écrit par la personne : sans l'email cité ni la mention ajoutée par le téléphone.
export function replyText(raw) {
  let s = String(raw || '').replace(/\r/g, '').replace(/\u00a0/g, ' ');
  const marker = s.indexOf('Répondez au-dessus de cette ligne');
  if (marker >= 0) s = s.slice(0, s.lastIndexOf('\n', marker) + 1);
  const cuts = [
    /^[ \t>]*(Le|On)\s[^\n]{0,200}(\n[^\n]{0,200})?(a écrit|wrote)\s*:\s*$/m,
    /^[ \t>*]*(De|From)\s*:[^\n]*\n(?=[\s\S]{0,400}^[ \t>*]*(Objet|Subject)\s*:)/m,
    /^[ \t]*-{2,}\s*(Message d.origine|Original Message|Message transféré)/mi,
    /^_{8,}\s*$/m,
    /^-- ?$/m,
    /^[ \t]*(Envoyé (de|depuis) mon|Sent from my|Obtenez Outlook pour|Télécharger Outlook pour|Get Outlook for)\b/mi,
  ];
  for (const re of cuts) { const m = re.exec(s); if (m) s = s.slice(0, m.index); }
  // Objet de l'email cité quand « De : » est coupé par le repère.
  s = s.replace(/\n[ \t>*]*(De|From)\s*:[\s\S]*$/, (tail) => (/\n[ \t>*]*(À|A|To|Envoyé|Sent|Objet|Subject)\s*:/.test(tail) ? '' : tail));
  return s.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// makeGraph() -> { call(method, url) } ; account(username) -> { who, email } | null
// post(who, conv, text) -> { ok } | { error } ; notice(email, text) : prévient que la réponse n'est pas passée.
export function createReplyReader({ makeGraph, mailbox, store, account, post, notice = async () => {}, log = () => {}, now = () => Date.now() }) {
  let graph = makeGraph();
  let running = false;
  let lastError = '';
  const box = `/users/${encodeURIComponent(mailbox)}`;

  async function handle(item) {
    const ref = REF_PATTERN.exec(item.subject || '')?.[1];
    if (!ref) return false;
    const m = await graph.call('GET', `${box}/messages/${encodeURIComponent(item.id)}?$select=subject,from,uniqueBody,hasAttachments,internetMessageHeaders`);
    const headers = new Map((m.internetMessageHeaders || []).map((h) => [String(h.name).toLowerCase(), String(h.value || '')]));
    // L'alerte elle-même (boîte d'envoi = destinataire) et les réponses automatiques ne sont pas des réponses.
    if (headers.has(ALERT_HEADER) || !(headers.has('in-reply-to') || headers.has('references'))) return false;
    if (!/^(no)?$/i.test((headers.get('auto-submitted') || '').trim()) || /^\s*(réponse automatique|automatic reply)/i.test(m.subject)) return false;
    const from = String(m.from?.emailAddress?.address || '').toLowerCase();
    const target = store.resolve(ref);
    const to = target && account(target.user);
    const refuse = (why) => { log({ user: 'House Insight', action: 'Réponse par email refusée', detail: `${from} · ${why}`.slice(0, 250) }); return false; };
    if (!target) return refuse('référence inconnue ou expirée');
    if (!to || from !== to.email) return refuse(`l’expéditeur n’est pas l’adresse du compte ${target.user}`);
    if (/\bdmarc=fail\b/i.test(headers.get('authentication-results') || '')) return refuse('expéditeur non authentifié');
    let text = replyText(m.uniqueBody?.content);
    if (text && m.hasAttachments) text += '\n[Pièce jointe restée dans l’email : à envoyer depuis la messagerie]';
    const result = text ? post(to.who, target.conv, text) : { error: m.hasAttachments ? 'les pièces jointes ne sont pas reprises' : 'aucun texte trouvé' };
    if (result.error) {
      refuse(result.error);
      await notice(to.email, result.error).catch((e) => console.warn(`[mail] avis : ${e?.message || e}`));
      return false;
    }
    return true;
  }

  async function poll() {
    if (running) return 0;
    running = true;
    let posted = 0;
    try {
      const since = new Date(now() - LOOKBACK_MS).toISOString();
      let url = `${box}/mailFolders/inbox/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since} and contains(subject,'[HI-')`)}&$select=id,subject,internetMessageId,receivedDateTime&$top=50`;
      const items = [];
      for (let page = 0; url && page < 10; page += 1) {
        const json = await graph.call('GET', url);
        items.push(...(json?.value || []));
        url = json?.['@odata.nextLink'] || '';
      }
      items.sort((a, b) => String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)));
      for (const item of items) {
        const key = item.internetMessageId || item.id;
        if (store.seen(key)) continue;
        if (await handle(item)) posted += 1;
        store.markSeen(key);
      }
      lastError = '';
    } catch (e) {
      // Droit ajouté après l'émission du jeton : nouveau jeton au prochain passage.
      if (e?.status === 401 || e?.status === 403) graph = makeGraph();
      const text = String(e?.message || e);
      if (text !== lastError) {
        console.warn(`[mail] lecture des réponses : ${text}`);
        log({ user: 'House Insight', action: 'Réponses par email illisibles', detail: text.slice(0, 250) });
      }
      lastError = text;
    } finally { running = false; }
    return posted;
  }
  return {
    poll,
    start(everyMs = 60_000) { const timer = setInterval(poll, everyMs); timer.unref?.(); return () => clearInterval(timer); },
  };
}
