// Base Sage choisie par un administrateur pour sa propre session (ex. EXP_REDSTORE).
// - Le choix vit dans un cookie de session du navigateur de l'administrateur : la base globale du
//   serveur (HOUSE) ne change jamais, les autres utilisateurs ne sont pas concernés.
// - Les droits d'administrateur sont revérifiés à chaque requête ; un cookie posé par un autre profil est ignoré.
// - Une autre base que celle par défaut s'ouvre en consultation : les écritures (Sage, PrestaShop, campagnes,
//   synchros, envoi du rapport) sont refusées ; les lectures « reporting » portent sur la base choisie et le
//   cache hors ligne (alimenté depuis HOUSE) n'est ni lu ni écrit.
import { AsyncLocalStorage } from 'node:async_hooks';

export const SAGE_DB_COOKIE = 'hi_sage_db';

const scope = new AsyncLocalStorage();
export const runInSageDbScope = (database, fn) => scope.run({ database }, fn);
// Base de la requête en cours si elle diffère de la base par défaut, sinon ''.
export const scopedSageDatabase = () => scope.getStore()?.database || '';

export function parseAdminDatabases(raw = '', fallback = ['EXP_REDSTORE']) {
  const values = String(raw || '').split(/[,;\r\n]+/).map((v) => v.trim()).filter(Boolean);
  return (values.length ? values : fallback).filter((v) => /^[A-Za-z0-9_.\- ]+$/.test(v));
}

// Nom de base canonique (casse de la liste autorisée) ou '' si le nom n'y figure pas.
export function resolveAllowedDatabase(requested = '', allowed = []) {
  const key = String(requested || '').trim().toLowerCase();
  if (!key) return '';
  return allowed.find((db) => db.toLowerCase() === key) || '';
}

// POST de pure lecture sous /sage et /prestashop (filtres trop longs pour une URL).
const READ_ONLY_POSTS = new Set([
  '/sage/sales-by-refs',
  '/sage/sales-by-refs-segments',
  '/sage/supplier-top-articles',
  '/sage/sales-doc-lines',
  '/prestashop/products-by-ids',
  '/prestashop/sales-by-refs',
]);
// Envoi du rapport e-mail : il partirait avec les chiffres de l'autre base sous l'intitulé habituel.
const WRITE_PREFIXES = [
  '/sage', '/prestashop', '/campaigns', '/system/sync', '/system/offline', '/system/sage-dev',
  '/system/email-report/send-now', '/system/email-report/send-test', '/autopilot', '/supplier-images',
];

// path relatif à /api (req.path dans app.use('/api', ...)).
export function isWriteBlockedInScope(method = 'GET', path = '') {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false;
  const p = String(path || '');
  if (p.startsWith('/campaigns/auth/')) return false;
  if (READ_ONLY_POSTS.has(p)) return false;
  if (/^\/campaigns\/[^/]+\/report\.xlsx$/.test(p)) return false; // export Excel : lecture seule
  return WRITE_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`) || p.startsWith(`${prefix}-`));
}

export const sageDbCookie = (database = '') => (database
  ? `${SAGE_DB_COOKIE}=${encodeURIComponent(database)}; Path=/; HttpOnly; SameSite=Lax`
  : `${SAGE_DB_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
