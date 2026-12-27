// Point des encaissements envoyé à heures fixes (12 h et 18 h par défaut, heure de Nouméa).
// - notification push sur les téléphones abonnés (administrateurs et gérants par défaut) ;
// - le même résumé est servi à House Insight (GET /api/cash-digest) qui l'affiche en popup.
// Réglages dans <dataDir>/cash-digest-config.json : { "enabled": true, "times": ["12:00","18:00"],
// "timezone": "Pacific/Noumea", "roles": ["admin","gerant"] }. État des créneaux envoyés : cash-digest-state.json.
import fs from 'node:fs';
import path from 'node:path';

export const CASH_DIGEST_DEFAULT_TIMES = ['12:00', '18:00'];
// Rôles des comptes prévenus sur téléphone (identifiants de rôle de access.js) ; les administrateurs le sont toujours.
export const CASH_DIGEST_DEFAULT_ROLES = ['admin', 'gerant'];
export const cashDigestRecipient = (who, roles = CASH_DIGEST_DEFAULT_ROLES) => !!who
  && (roles.includes(who.role) || !!who.permissions?.has?.('admin'));
// Un créneau manqué (serveur arrêté, Sage injoignable) est rattrapé dans l'heure, pas au-delà.
export const CASH_DIGEST_STALE_MINUTES = 60;

const hhmmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function sanitizeCashDigestConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const times = Array.isArray(src.times) ? [...new Set(src.times.map(String).filter((t) => hhmmRe.test(t)))].sort() : CASH_DIGEST_DEFAULT_TIMES;
  return {
    enabled: src.enabled !== false,
    times,
    timezone: String(src.timezone || 'Pacific/Noumea'),
    roles: Array.isArray(src.roles) ? [...new Set(src.roles.map((r) => String(r || '').trim()).filter(Boolean))] : CASH_DIGEST_DEFAULT_ROLES,
  };
}

// Date (AAAA-MM-JJ) et heure (HH:MM) courantes dans le fuseau donné.
export function nowInTimeZone(timeZone, date = new Date()) {
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]));
  } catch {
    if (timeZone === 'Pacific/Noumea') throw new Error('Fuseau horaire indisponible.');
    return nowInTimeZone('Pacific/Noumea', date);
  }
  return { daySql: `${parts.year}-${parts.month}-${parts.day}`, hhmm: `${parts.hour}:${parts.minute}` };
}

// Dernier créneau du jour arrivé, pas encore traité et pas trop ancien ; '' sinon.
export function dueCashDigestSlot({ times, daySql, hhmm, sent = {} }) {
  const now = toMinutes(hhmm);
  const due = times.filter((t) => toMinutes(t) <= now && now - toMinutes(t) <= CASH_DIGEST_STALE_MINUTES && !sent[`${daySql}|${t}`]);
  return due.length ? due[due.length - 1] : '';
}

// Page ouverte en touchant la notification : House Insight, qui affiche le popup de ce créneau et de ce jour.
export const cashDigestUrl = (daySql, slot) => `/app/?cash-digest=${encodeURIComponent(slot)}&day=${daySql}`;

const formatXpf = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ')} F`;

// Encaissé la semaine précédente à la même heure (hhmm), d'après la courbe horaire. Sans heure (jour
// passé) ou sans courbe : la journée entière. La courbe est par tranche d'une heure : à partir de la
// demie, la tranche en cours est comptée.
export function weekAgoAtTime(dayCash, hhmm = '') {
  const full = Number(dayCash?.weekAgo?.totalAmount) || 0;
  if (!hhmmRe.test(hhmm) || !Array.isArray(dayCash?.hourly) || !dayCash.hourly.length) return { amount: full, sameTime: false };
  const endHour = Math.round(toMinutes(hhmm) / 60);
  const before = dayCash.hourly.filter((h) => Number(h.hour) < endHour);
  return { amount: before.length ? Number(before[before.length - 1].weekAgoCumulative) || 0 : 0, sameTime: true };
}

const weekdayOf = (day) => (/^\d{4}-\d{2}-\d{2}$/.test(day)
  ? new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`))
  : '');

// Texte du point : titre court + corps lisible sur une notification de téléphone.
export function formatCashDigest(dayCash, slot = '', asOf = '') {
  const total = Number(dayCash?.totalAmount) || 0;
  const regs = Math.max(0, Number(dayCash?.regs) || 0);
  const avg = regs ? total / regs : 0;
  const { amount: weekAgoAmount, sameTime } = weekAgoAtTime(dayCash, asOf);
  const delta = weekAgoAmount > 0 ? ((total - weekAgoAmount) / weekAgoAmount) * 100 : Number.NaN;
  const weekday = weekdayOf(String(dayCash?.day || ''));
  const reference = `${weekday ? `${weekday} dernier` : 'la semaine dernière'}${sameTime ? ' à la même heure' : ''}`;
  const modes = (Array.isArray(dayCash?.modes) ? dayCash.modes : []).slice(0, 5)
    .map((m) => ({ mode: String(m?.mode || ''), amount: Number(m?.amount) || 0, regs: Number(m?.regs) || 0 }));
  const lines = [];
  // La comparaison d'abord : c'est la ligne visible quand le téléphone replie la notification.
  if (Number.isFinite(delta)) lines.push(`${delta >= 0 ? '▲ +' : '▼ '}${Math.round(delta)} % vs ${reference} (${formatXpf(weekAgoAmount)})`);
  lines.push(`${regs} règlement${regs > 1 ? 's' : ''} · panier moyen ${formatXpf(avg)}`);
  if (modes.length) lines.push(modes.slice(0, 3).map((m) => `${m.mode} ${formatXpf(m.amount)}`).join(' · '));
  return {
    title: `Encaissements${slot ? ` à ${slot.replace(/:00$/, 'h').replace(':', 'h')}` : ''} : ${formatXpf(total)}`,
    body: lines.join('\n'),
    slot,
    day: String(dayCash?.day || ''),
    totalAmount: total,
    regs,
    averageAmount: avg,
    deltaPct: Number.isFinite(delta) ? delta : null,
    weekAgoAmount,
    modes,
    lastPaymentAt: String(dayCash?.lastPaymentAt || ''),
    generatedAt: String(dayCash?.generatedAt || new Date().toISOString()),
  };
}

// fetchDayCash(daySql) -> payload de /api/sage/day-cash ; notify(match, payload) -> service push.
export function createCashDigest({ dataDir, fetchDayCash, notify, now = () => new Date() }) {
  const configFile = path.join(dataDir, 'cash-digest-config.json');
  const stateFile = path.join(dataDir, 'cash-digest-state.json');
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const config = () => sanitizeCashDigestConfig(readJson(configFile));
  const state = readJson(stateFile) || {};
  state.sent = state.sent && typeof state.sent === 'object' ? state.sent : {};
  const saveState = () => {
    const keys = Object.keys(state.sent).sort().slice(-60);
    state.sent = Object.fromEntries(keys.map((k) => [k, state.sent[k]]));
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 1), 'utf8');
    } catch (e) { console.warn(`[cash-digest] état non enregistré : ${e?.message || e}`); }
  };

  // day (AAAA-MM-JJ) : notification touchée le lendemain ; jour courant par défaut.
  async function build(slot = '', day = '') {
    const { daySql, hhmm } = nowInTimeZone(config().timezone, now());
    const wanted = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : daySql;
    return formatCashDigest(await fetchDayCash(wanted), slot, wanted === daySql ? hhmm : '');
  }

  let inFlight = false;
  async function tick() {
    const cfg = config();
    if (!cfg.enabled || !cfg.times.length || inFlight) return '';
    const { daySql, hhmm } = nowInTimeZone(cfg.timezone, now());
    const slot = dueCashDigestSlot({ times: cfg.times, daySql, hhmm, sent: state.sent });
    if (!slot) return '';
    inFlight = true;
    try {
      const digest = formatCashDigest(await fetchDayCash(daySql), slot, hhmm);
      await notify((who) => cashDigestRecipient(who, cfg.roles), {
        title: `House Insight · ${digest.title}`,
        body: digest.body,
        url: cashDigestUrl(daySql, slot),
        tag: `cash-digest-${slot}`,
      });
      state.sent[`${daySql}|${slot}`] = new Date().toISOString();
      state.lastError = '';
      console.log(`[cash-digest] ${daySql} ${slot} : ${digest.title}`);
      return slot;
    } catch (e) {
      // Sage injoignable : nouvel essai au tick suivant tant que le créneau n'est pas périmé.
      state.lastError = String(e?.message || e);
      console.warn(`[cash-digest] ${daySql} ${slot} : ${state.lastError}`);
      return '';
    } finally {
      saveState();
      inFlight = false;
    }
  }

  let timer = null;
  return {
    config,
    build,
    tick,
    start(everyMs = 30_000) {
      if (timer) clearInterval(timer);
      timer = setInterval(() => { tick().catch(() => {}); }, everyMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
