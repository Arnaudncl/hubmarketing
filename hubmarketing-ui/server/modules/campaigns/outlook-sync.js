// Synchronisation bidirectionnelle campagnes <-> calendrier Outlook (Microsoft Graph).
//
// Configuration (.env du serveur) :
//   MS_GRAPH_TENANT_ID, MS_GRAPH_CLIENT_ID, MS_GRAPH_CLIENT_SECRET  : application Entra ID
//     avec la permission applicative Calendars.ReadWrite (consentement administrateur).
//   MS_GRAPH_CALENDAR_USER  : boîte qui porte le planning (ex. arnaud@house-store.com).
//   MS_GRAPH_CALENDAR_NAME  : nom du calendrier dédié (défaut "Planning marketing") ; créé s'il n'existe pas.
//   MS_GRAPH_TIMEZONE       : fuseau Windows (défaut "Central Pacific Standard Time" = Nouméa, UTC+11).
//   MS_GRAPH_SYNC_INTERVAL_MIN : intervalle de synchro automatique (défaut 5, 0 = désactivé).
//
// Règles :
// - Chaque campagne <-> un événement "journée entière" (début -> fin incluse).
// - Le lien est porté par une propriété étendue de l'événement (id de campagne) + eventId côté campagne.
// - Modifié d'un seul côté depuis la dernière synchro -> on propage ; des deux côtés -> le plus récent gagne.
// - Un événement du calendrier sans campagne -> importé en campagne "brouillon".
// - Un événement lié supprimé dans Outlook -> la campagne est conservée et marquée (jamais supprimée).
// - Une campagne supprimée dans House Insight -> son événement est supprimé.

import process from 'node:process';

const PROP_ID ='String {00020329-0000-0000-C000-000000000046} Name HouseInsightCampaignId';
const WINDOW_PAST_DAYS = 180;
const WINDOW_FUTURE_DAYS = 550;

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (ymdStr, n) => {
  const d = new Date(`${ymdStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
};

export function readOutlookConfig(env = process.env) {
  const cfg = {
    tenantId: String(env.MS_GRAPH_TENANT_ID || '').trim(),
    clientId: String(env.MS_GRAPH_CLIENT_ID || '').trim(),
    clientSecret: String(env.MS_GRAPH_CLIENT_SECRET || '').trim(),
    user: String(env.MS_GRAPH_CALENDAR_USER || '').trim(),
    calendarName: String(env.MS_GRAPH_CALENDAR_NAME || 'Planning marketing').trim(),
    timeZone: String(env.MS_GRAPH_TIMEZONE || 'Central Pacific Standard Time').trim(),
    intervalMin: Math.max(0, Number(env.MS_GRAPH_SYNC_INTERVAL_MIN ?? 5) || 0),
  };
  cfg.enabled = !!(cfg.tenantId && cfg.clientId && cfg.clientSecret && cfg.user);
  return cfg;
}

const STATUS_LABELS = { draft: 'Brouillon', validated: 'Validée', published: 'Publiée', done: 'Terminée' };

// Campagne -> corps d'événement Graph (journée entière, fin exclusive = lendemain de la date de fin).
export function campaignToEvent(campaign, timeZone) {
  const products = Array.isArray(campaign.items) ? campaign.items.length : 0;
  const lines = [
    `Campagne House Insight — ${STATUS_LABELS[campaign.status] || campaign.status}`,
    `${products} produit${products > 1 ? 's' : ''}`,
  ];
  if (campaign.notes) lines.push('', campaign.notes);
  return {
    subject: campaign.name,
    isAllDay: true,
    showAs: 'free',
    start: { dateTime: `${campaign.startDate}T00:00:00`, timeZone },
    end: { dateTime: `${addDays(campaign.endDate, 1)}T00:00:00`, timeZone },
    body: { contentType: 'text', content: lines.join('\n') },
    singleValueExtendedProperties: [{ id: PROP_ID, value: campaign.id }],
  };
}

// Événement Graph (dates déjà exprimées dans le fuseau demandé via Prefer) -> champs de campagne.
export function eventToCampaignFields(event) {
  const startDate = String(event?.start?.dateTime || '').slice(0, 10);
  const endRaw = String(event?.end?.dateTime || '').slice(0, 10);
  let endDate = endRaw;
  // Fin exclusive : un événement journée entière, ou qui se termine pile à minuit, finit la veille.
  const endsAtMidnight = /T00:00:00/.test(String(event?.end?.dateTime || ''));
  if ((event?.isAllDay || endsAtMidnight) && endRaw > startDate) endDate = addDays(endRaw, -1);
  if (!endDate || endDate < startDate) endDate = startDate;
  return { name: String(event?.subject || '').trim() || 'Campagne sans nom', startDate, endDate };
}

const linkedCampaignId = (event) =>
  (event?.singleValueExtendedProperties || []).find((p) => p?.id?.toLowerCase() === PROP_ID.toLowerCase())?.value || '';

// Décide quoi faire pour une campagne et son événement. Fonction pure (testée).
export function decideSync(campaign, event) {
  const link = campaign.outlook || null;
  if (!event) {
    if (link?.eventId) return link.missing ? 'none' : 'mark-missing';
    return 'push-create';
  }
  if (!link?.lastSyncedAt) return 'link';
  const localChanged = String(campaign.updatedAt || '') > String(link.lastSyncedAt || '');
  const remoteChanged = !!event.changeKey && event.changeKey !== link.changeKey;
  if (localChanged && remoteChanged) {
    return String(event.lastModifiedDateTime || '') > String(campaign.updatedAt || '') ? 'pull' : 'push-update';
  }
  if (remoteChanged) return 'pull';
  if (localChanged) return 'push-update';
  return 'none';
}

export function createGraphClient(cfg, fetchImpl = fetch) {
  let token = null;
  let tokenExp = 0;
  const getToken = async () => {
    if (token && Date.now() < tokenExp - 60_000) return token;
    const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials',
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Connexion Microsoft refusée (${res.status}) : ${json?.error_description || json?.error || 'erreur inconnue'}`);
    token = json.access_token;
    tokenExp = Date.now() + Number(json.expires_in || 3600) * 1000;
    return token;
  };
  const call = async (method, url, body) => {
    const full = url.startsWith('http') ? url : `https://graph.microsoft.com/v1.0${url}`;
    const res = await fetchImpl(full, {
      method,
      headers: {
        Authorization: `Bearer ${await getToken()}`,
        'Content-Type': 'application/json',
        Prefer: cfg.prefer || `outlook.timezone="${cfg.timeZone}"`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 204) return null;
    const json = await res.json().catch(() => ({}));
    if (res.status === 404 && method === 'DELETE') return null;
    if (!res.ok) {
      const err = new Error(`Microsoft Graph ${res.status} : ${json?.error?.message || 'erreur inconnue'}`);
      err.status = res.status;
      throw err;
    }
    return json;
  };
  return { call };
}

export function createOutlookSync({ store, cfg, graph, log = console }) {
  const userPath = `/users/${encodeURIComponent(cfg.user)}`;
  let calendarId = '';
  let running = null;
  let lastRun = { at: null, ok: null, summary: null, error: null };

  const ensureCalendar = async () => {
    if (calendarId) return calendarId;
    const list = await graph.call('GET', `${userPath}/calendars?$select=id,name&$top=100`);
    const found = (list?.value || []).find((c) => String(c.name).trim().toLowerCase() === cfg.calendarName.toLowerCase());
    calendarId = found?.id || (await graph.call('POST', `${userPath}/calendars`, { name: cfg.calendarName })).id;
    return calendarId;
  };

  const listEvents = async () => {
    const calId = await ensureCalendar();
    const today = ymd(new Date());
    const qs = new URLSearchParams({
      startDateTime: `${addDays(today, -WINDOW_PAST_DAYS)}T00:00:00`,
      endDateTime: `${addDays(today, WINDOW_FUTURE_DAYS)}T00:00:00`,
      $select: 'id,subject,start,end,isAllDay,changeKey,lastModifiedDateTime',
      $expand: `singleValueExtendedProperties($filter=id eq '${PROP_ID}')`,
      $top: '200',
    });
    const events = [];
    let url = `${userPath}/calendars/${encodeURIComponent(calId)}/calendarView?${qs}`;
    while (url) {
      const page = await graph.call('GET', url);
      events.push(...(page?.value || []));
      url = page?.['@odata.nextLink'] || '';
    }
    return events;
  };

  const linkFromEvent = (event) => ({
    eventId: event.id,
    changeKey: event.changeKey,
    lastSyncedAt: new Date().toISOString(),
    missing: false,
  });

  const pushCreate = async (campaign) => {
    const calId = await ensureCalendar();
    const event = await graph.call('POST', `${userPath}/calendars/${encodeURIComponent(calId)}/events`, campaignToEvent(campaign, cfg.timeZone));
    return store.patchInternal(campaign.id, { outlook: linkFromEvent(event) });
  };
  const pushUpdate = async (campaign) => {
    const event = await graph.call('PATCH', `${userPath}/events/${encodeURIComponent(campaign.outlook.eventId)}`, campaignToEvent(campaign, cfg.timeZone));
    return store.patchInternal(campaign.id, { outlook: linkFromEvent(event) });
  };

  const syncAll = async () => {
    const summary = { pushedNew: 0, pushedUpdates: 0, pulled: 0, imported: 0, missing: 0 };
    const events = await listEvents();
    const byId = new Map(events.map((e) => [e.id, e]));
    const byCampaign = new Map(events.filter(linkedCampaignId).map((e) => [linkedCampaignId(e), e]));
    const windowStart = addDays(ymd(new Date()), -WINDOW_PAST_DAYS);
    const usedEventIds = new Set();

    for (const campaign of store.list()) {
      const event = byId.get(campaign.outlook?.eventId) || byCampaign.get(campaign.id) || null;
      if (event) usedEventIds.add(event.id);
      // Hors de la fenêtre lue : on ne peut pas savoir si l'événement existe encore.
      if (!event && campaign.endDate < windowStart) continue;
      const action = decideSync(campaign, event);
      if (action === 'push-create') { await pushCreate(campaign); summary.pushedNew++; }
      else if (action === 'push-update') { await pushUpdate(campaign); summary.pushedUpdates++; }
      else if (action === 'link') {
        store.patchInternal(campaign.id, { outlook: linkFromEvent(event) });
      } else if (action === 'pull') {
        const fields = eventToCampaignFields(event);
        const res = store.update(campaign.id, fields, 'Outlook');
        if (res.campaign) {
          store.patchInternal(campaign.id, { outlook: { ...linkFromEvent(event), lastSyncedAt: res.campaign.updatedAt } });
          summary.pulled++;
        }
      } else if (action === 'mark-missing') {
        store.patchInternal(campaign.id, { outlook: { ...campaign.outlook, missing: true } });
        summary.missing++;
      }
    }

    for (const event of events) {
      if (usedEventIds.has(event.id)) continue;
      const linkedId = linkedCampaignId(event);
      if (linkedId && store.get(linkedId)) continue;
      const created = store.create({ ...eventToCampaignFields(event), status: 'draft', notes: '', items: [] }, 'Outlook');
      // Pose le lien sur l'événement pour ne pas le réimporter.
      const patched = await graph.call('PATCH', `${userPath}/events/${encodeURIComponent(event.id)}`, {
        singleValueExtendedProperties: [{ id: PROP_ID, value: created.id }],
      });
      store.patchInternal(created.id, { outlook: { ...linkFromEvent(patched || event), lastSyncedAt: created.updatedAt } });
      summary.imported++;
    }
    return summary;
  };

  const run = () => {
    if (!running) {
      running = syncAll()
        .then((summary) => { lastRun = { at: new Date().toISOString(), ok: true, summary, error: null }; return lastRun; })
        .catch((e) => {
          log.error?.('[campaigns] synchro Outlook :', e?.message || e);
          lastRun = { at: new Date().toISOString(), ok: false, summary: null, error: String(e?.message || e) };
          return lastRun;
        })
        .finally(() => { running = null; });
    }
    return running;
  };

  // Propagation immédiate après une modification dans House Insight (sans attendre la synchro périodique).
  const pushOne = async (campaignId) => {
    try {
      const campaign = store.get(campaignId);
      if (!campaign) return;
      if (campaign.outlook?.eventId && !campaign.outlook.missing) await pushUpdate(campaign);
      else if (!campaign.outlook?.eventId) await pushCreate(campaign);
    } catch (e) {
      log.error?.('[campaigns] envoi Outlook :', e?.message || e);
    }
  };
  const deleteOne = async (campaign) => {
    try {
      if (campaign?.outlook?.eventId) await graph.call('DELETE', `${userPath}/events/${encodeURIComponent(campaign.outlook.eventId)}`);
    } catch (e) {
      log.error?.('[campaigns] suppression Outlook :', e?.message || e);
    }
  };

  let timer = null;
  const start = () => {
    if (timer || !cfg.intervalMin) return;
    timer = setInterval(run, cfg.intervalMin * 60_000);
    timer.unref?.();
    setTimeout(run, 15_000).unref?.();
  };

  return { run, pushOne, deleteOne, start, status: () => ({ ...lastRun, running: !!running }) };
}
