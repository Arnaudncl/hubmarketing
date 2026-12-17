// Envoi des emails d'alerte par Microsoft 365 (Microsoft Graph), avec le jeton de l'application Entra ID déjà
// utilisée par le calendrier Outlook (MS_GRAPH_*). Permission applicative requise : Mail.Send.
//   MS_GRAPH_MAIL_USER : boîte d'envoi (défaut : MS_GRAPH_CALENDAR_USER).
//   MS_GRAPH_MAIL_REPLIES=1 : réponses par email publiées dans la messagerie (replies.js) ; permission Mail.Read en plus.
import process from 'node:process';
import { ALERT_HEADER } from './replies.js';
import { readOutlookConfig, createGraphClient } from '../campaigns/outlook-sync.js';

export function readGraphMailConfig(env = process.env) {
  const cfg = readOutlookConfig(env);
  const user = String(env.MS_GRAPH_MAIL_USER || '').trim() || cfg.user;
  return { ...cfg, user, enabled: !!(cfg.tenantId && cfg.clientId && cfg.clientSecret && user), replies: env.MS_GRAPH_MAIL_REPLIES === '1', prefer: 'outlook.body-content-type="text"' };
}

// -> send({ to, subject, html }) ou null si Microsoft 365 n'est pas configuré.
export function createGraphMailSender(cfg, fetchImpl = fetch) {
  if (!cfg.enabled) return null;
  let graph = createGraphClient(cfg, fetchImpl);
  return async ({ to, subject, html, replyTo }) => {
    try {
      await graph.call('POST', `/users/${encodeURIComponent(cfg.user)}/sendMail`, {
        message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: [{ emailAddress: { address: to } }],
          ...(replyTo ? { replyTo: [{ emailAddress: { address: replyTo } }] } : {}),
          // Reconnaît nos propres alertes et évite les réponses d'absence.
          internetMessageHeaders: [{ name: ALERT_HEADER, value: '1' }, { name: 'X-Auto-Response-Suppress', value: 'All' }] },
        // Les messages privés des autres ne doivent pas s'accumuler dans « Éléments envoyés » de cette boîte.
        saveToSentItems: false,
      });
    } catch (e) {
      if (e?.status !== 401 && e?.status !== 403) throw e;
      // Le jeton garde les droits du moment où il a été émis : on en demandera un neuf au prochain envoi.
      graph = createGraphClient(cfg, fetchImpl);
      throw new Error(`Microsoft 365 refuse l’envoi depuis ${cfg.user} : vérifiez la permission d’application Mail.Send et le consentement administrateur (${e.message})`, { cause: e });
    }
  };
}

// Microsoft 365 d'abord, SMTP en secours s'il est réglé. Après un délai dépassé l'email est peut-être déjà parti :
// pas de second envoi. -> 'microsoft365' | 'smtp'
export function createMailTransport({ graphSend, smtpSend, smtpReady }) {
  return async (mail) => {
    if (graphSend) {
      try { await graphSend(mail); return 'microsoft365'; } catch (e) {
        if (e?.name === 'TimeoutError' || !smtpReady()) throw e;
        console.warn(`[mail] Microsoft 365 : ${e.message} ; envoi par SMTP.`);
      }
    } else if (!smtpReady()) throw new Error('Aucun envoi d’email configuré (Microsoft 365 ou SMTP).');
    await smtpSend(mail);
    return 'smtp';
  };
}
