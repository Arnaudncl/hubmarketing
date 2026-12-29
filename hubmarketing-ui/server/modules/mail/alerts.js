// Emails d'alerte aux comptes House Insight qui ont une adresse (réglage administrateur, fiche du compte) :
//  - demande d'ajout de stock : envoyée tout de suite à la direction, avec le détail des lignes ;
//  - messagerie : message resté non lu pendant delayMs, un email par conversation ; on peut y répondre (replies.js).
// Chaque email contient le contenu et un lien qui ouvre la demande ou la conversation dans l'application.
// Un message n'est envoyé qu'une fois (<dataDir>/chat/mailed.json) et jamais s'il a été lu ou supprimé entre-temps.
import fs from 'node:fs';
import path from 'node:path';
import { contextLabel } from '../campaigns/chat.js';
import { REPLY_MARKER, subjectRef } from './replies.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MINUTE = 60_000;
const MAX_AGE_MS = 24 * 60 * MINUTE; // au-delà, plus d'email (ex. adresse ajoutée après coup, panne SMTP longue)
const RETRY_MS = 10 * MINUTE;
const MAX_PER_CONV = 20;

const button = (url, label) => `<p style="margin:18px 0"><a href="${esc(url)}" style="background:#231F20;color:#FBBA00;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:700">${esc(label)}</a></p>`;
const layout = (title, inner, footer = 'Email automatique de House Insight, ne pas y répondre : utilisez le lien.') => `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#231F20;max-width:640px"><h2 style="font-size:18px">${esc(title)}</h2>${inner}<p style="color:#64748b;font-size:12px">${esc(footer)}</p></div>`;

export function buildAdditionMail(add, { appUrl }) {
  const url = `${appUrl}/inventaire/?addition=${encodeURIComponent(add.id)}`;
  const qty = add.lines.reduce((s, l) => s + l.qty, 0);
  const title = `Ajout de stock à valider · ${add.number}`;
  const intro = `${add.createdBy} demande l'ajout de ${qty} unité(s) sur ${add.lines.length} article(s) · dépôt ${add.depot}${add.database ? ` · base ${add.database}` : ''}`;
  const label = (l) => `${l.name || ''}${l.gammeLabel ? ` · ${l.gammeLabel}` : ''}`;
  const extra = (l) => [l.note, l.puHt > 0 ? '' : 'sans PU HT'].filter(Boolean).join(' · ');
  const cell = 'style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:left"';
  return {
    subject: title,
    text: [intro, add.comment && `Commentaire : ${add.comment}`, '',
      ...add.lines.map((l) => `- ${l.ref} ${label(l)} : +${l.qty}${extra(l) ? ` (${extra(l)})` : ''}`), '', `Ouvrir la demande : ${url}`]
      .filter((x) => x !== undefined && x !== false && x !== null).join('\n'),
    html: layout(title, `<p>${esc(intro)}</p>${add.comment ? `<p><b>Commentaire :</b> ${esc(add.comment)}</p>` : ''}
      <table style="border-collapse:collapse;width:100%"><tr><th ${cell}>Référence</th><th ${cell}>Article</th><th ${cell}>Quantité</th><th ${cell}>Note</th></tr>
      ${add.lines.map((l) => `<tr><td ${cell}>${esc(l.ref)}</td><td ${cell}>${esc(label(l))}</td><td ${cell}><b>+${esc(l.qty)}</b></td><td ${cell}>${esc(extra(l))}</td></tr>`).join('')}</table>
      ${button(url, 'Ouvrir la demande dans l’espace Direction')}`),
  };
}

export function buildTestMail({ appUrl }) {
  const body = 'Les emails d’alerte fonctionnent pour ce compte. Une vraie alerte ouvre directement la conversation ou la demande d’ajout de stock concernée.';
  return { subject: 'House Insight · email de test', text: `${body}\n\nOuvrir la messagerie : ${appUrl}/chat/`, html: layout('Email de test', `<p>${body}</p>${button(`${appUrl}/chat/`, 'Ouvrir la messagerie')}`) };
}

// groups : [{ id, title, messages }] ; replyRef : référence de réponse ('' = réponse par email indisponible)
export function buildChatMail(groups, { appUrl, replyRef = '', timeZone = 'Pacific/Noumea' }) {
  const count = groups.reduce((n, g) => n + g.messages.length, 0);
  const senders = [...new Set(groups.flatMap((g) => g.messages.map((m) => m.fromName || m.from)))];
  const title = count === 1 ? `Message non lu de ${senders[0]}` : `${count} messages non lus (${senders.slice(0, 3).join(', ')}${senders.length > 3 ? '…' : ''})`;
  const when = (at) => new Date(at).toLocaleString('fr-FR', { timeZone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const files = (m) => (m.attachments?.length ? `Pièce jointe : ${m.attachments.map((f) => f.name).join(', ')}` : '');
  const about = (m) => (m.context ? `À propos de : ${contextLabel(m.context)}` : '');
  const parts = groups.map((g) => ({ ...g, url: `${appUrl}/chat/?conv=${encodeURIComponent(g.id)}`, shown: g.messages.slice(-MAX_PER_CONV), hidden: Math.max(0, g.messages.length - MAX_PER_CONV) }));
  const older = (n) => `${n} message(s) plus ancien(s) à lire dans l'application.`;
  return {
    subject: `Messagerie House Store · ${title}${replyRef ? ` ${subjectRef(replyRef)}` : ''}`,
    text: (replyRef ? `${REPLY_MARKER}\n\n` : '') + parts.map((g) => [`== ${g.title} ==`, ...(g.hidden ? [older(g.hidden)] : []),
      ...g.shown.map((m) => `${m.fromName || m.from} (${when(m.at)}) :\n${[about(m), m.text, files(m)].filter(Boolean).join('\n')}`),
      `Ouvrir la conversation : ${g.url}`].join('\n\n')).join('\n\n'),
    html: (replyRef ? `<p style="color:#64748b;font-size:12px">${REPLY_MARKER}</p>` : '') + layout(title, parts.map((g) => `<h3 style="font-size:15px;margin:18px 0 6px">${esc(g.title)}</h3>${g.hidden ? `<p>${esc(older(g.hidden))}</p>` : ''}
      ${g.shown.map((m) => `<div style="border-left:3px solid #FBBA00;padding:4px 12px;margin:8px 0"><b>${esc(m.fromName || m.from)}</b> <span style="color:#64748b">${esc(when(m.at))}</span>
        ${about(m) ? `<div><b>${esc(about(m))}</b></div>` : ''}${m.text ? `<div style="white-space:pre-wrap">${esc(m.text)}</div>` : ''}${files(m) ? `<div><i>${esc(files(m))}</i></div>` : ''}</div>`).join('')}
      ${button(g.url, 'Ouvrir la conversation')}`).join(''), replyRef ? 'Répondez à cet email : votre texte sera publié dans la conversation.' : undefined),
  };
}

// send({ to, subject, text, html }) -> Promise ; recipients() -> [{ who, email }] (comptes actifs avec adresse)
export function createAlertMailer({ send, recipients, appUrl, log = () => {} }) {
  return {
    // Ne bloque jamais l'action métier : un échec est inscrit au journal d'activité.
    async addition(add, match, { exclude = '' } = {}) {
      let sent = 0;
      let list = [];
      try { list = recipients().filter(({ who }) => who.username !== exclude && match(who)); } catch (e) { console.warn(`[mail] destinataires : ${e?.message || e}`); }
      for (const { who, email } of list) {
        try { await send({ to: email, ...buildAdditionMail(add, { appUrl }) }); sent += 1; } catch (e) {
          console.warn(`[mail] ${add.number} -> ${who.username} : ${e?.message || e}`);
          log({ user: 'House Insight', action: 'Email non envoyé', detail: `${add.number} · ${who.username} · ${String(e?.message || e).slice(0, 200)}` });
        }
      }
      return sent;
    },
  };
}

// conversationsFor(who) -> [{ id, kind, title }] : conversations auxquelles la personne a accès.
export function createChatMailer({ dataDir, store, recipients, conversationsFor, send, appUrl, replyRef = () => '', replyTo = '', delayMs = 5 * MINUTE, now = () => Date.now() }) {
  const file = path.join(dataDir, 'chat', 'mailed.json');
  let mailed = {}; // { utilisateur: { conversation: date du dernier message envoyé par email } }
  try { mailed = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { if (e?.code !== 'ENOENT') console.warn(`[mail] ${file} illisible : ${e.message}`); }
  const save = () => {
    const tmp = `${file}.${now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mailed), 'utf8');
    fs.renameSync(tmp, file);
  };
  const retryAt = new Map();
  let running = false;

  async function sweep() {
    if (running) return 0;
    running = true;
    let sent = 0;
    try {
      const t = now();
      const oldest = new Date(t - MAX_AGE_MS).toISOString();
      const due = new Date(t - delayMs).toISOString();
      for (const { who, email } of recipients()) {
        const me = who.username;
        if ((retryAt.get(me) || 0) > t) continue;
        const groups = conversationsFor(who).map((c) => {
          const since = mailed[me]?.[c.id] || '';
          // Canal général : seulement les mentions, comme la pastille et les notifications de la messagerie.
          const messages = store.unreadMessages(c.id, me)
            .filter((m) => m.at > since && m.at > oldest && (c.kind !== 'general' || m.mentions?.includes(me)));
          return { ...c, messages };
        }).filter((g) => g.messages.length);
        // Un email par conversation (une réponse va ainsi au bon endroit). Dès qu'un message a dépassé le délai,
        // l'email reprend tous les non-lus de la conversation (évite un second email juste après).
        for (const g of groups.filter((x) => x.messages[0].at <= due)) {
          try {
            await send({ to: email, ...(replyTo ? { replyTo } : {}), ...buildChatMail([g], { appUrl, replyRef: replyRef(me, g.id) }) });
          } catch (e) {
            retryAt.set(me, t + RETRY_MS);
            console.warn(`[mail] messagerie -> ${me} : ${e?.message || e}`);
            break;
          }
          retryAt.delete(me);
          mailed[me] = { ...(mailed[me] || {}), [g.id]: g.messages.at(-1).at };
          save();
          sent += 1;
        }
      }
    } finally { running = false; }
    return sent;
  }
  return {
    sweep,
    start(everyMs = MINUTE) {
      const timer = setInterval(() => { sweep().catch((e) => console.warn(`[mail] messagerie : ${e?.message || e}`)); }, everyMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
