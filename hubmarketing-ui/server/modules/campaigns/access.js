// Droits d'accès à la page Campagnes et journal d'activité.
// - Rôles = ensembles de permissions, modifiables par l'administrateur (fichier access.json).
// - Utilisateurs = comptes Windows (nom court, ex. "amat.arnaud") rattachés à un rôle.
// - CAMPAIGNS_ADMINS (server.env) : comptes toujours administrateurs (évite de se retrouver bloqué).
// - Le serveur lui-même (loopback / IP de service) est administrateur.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';

// ── Comptes House Insight (identifiant + mot de passe gérés par l'administrateur) ──
export const PASSWORD_MIN_LENGTH = 8;
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(password, stored) {
  const [algo, saltB64, hashB64] = String(stored || '').split('$');
  if (algo !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}
// Jeton de session signé (HMAC) : "<base64url(payload)>.<signature>"
export function signSession(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}
export function verifySession(token, secret, now = Date.now()) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return payload?.exp > now ? payload : null;
  } catch { return null; }
}

export const PERMISSIONS = [
  { key: 'view', label: 'Voir les campagnes' },
  { key: 'planning.edit', label: 'Étape 1 · créer, modifier, supprimer des campagnes' },
  { key: 'products.edit', label: 'Étape 2 · sélectionner les produits' },
  { key: 'discounts.edit', label: 'Étape 3 · saisir les remises' },
  { key: 'promotions.apply', label: 'Étape 3 · créer les promotions Sage et PrestaShop' },
  { key: 'creation.ai', label: 'Étape 4 · création IA' },
  { key: 'publish', label: 'Étape 5 · diffusion et reporting' },
  { key: 'outlook.sync', label: 'Lancer la synchronisation Outlook' },
  { key: 'admin', label: 'Administration (droits, tableau de bord)' },
];
const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

export const DEFAULT_ROLES = {
  admin: { label: 'Administrateur', permissions: [...PERMISSION_KEYS] },
  gerant: { label: 'Gérant', permissions: ['view', 'planning.edit', 'products.edit', 'discounts.edit', 'outlook.sync'] },
  lecture: { label: 'Lecture seule', permissions: ['view'] },
};

const ACTIVITY_MAX = 2000;
const str = (v, max = 80) => String(v ?? '').trim().slice(0, max);
// "HOUSE\amat.arnaud" ou "amat.arnaud@house-store.com" -> "amat.arnaud"
export const normalizeUser = (v) => str(v, 120).toLowerCase().replace(/\//g, '\\').split('\\').pop().split('@')[0];

export function sanitizeAccess(raw) {
  const roles = {};
  const srcRoles = raw?.roles && typeof raw.roles === 'object' ? raw.roles : {};
  for (const [id, r] of Object.entries(srcRoles)) {
    const key = str(id, 30).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!key) continue;
    roles[key] = {
      label: str(r?.label, 60) || key,
      permissions: [...new Set((Array.isArray(r?.permissions) ? r.permissions : []).filter((p) => PERMISSION_KEYS.includes(p)))],
    };
  }
  // Le rôle admin garde toujours toutes les permissions ; le rôle lecture existe toujours.
  roles.admin = { label: roles.admin?.label || DEFAULT_ROLES.admin.label, permissions: [...PERMISSION_KEYS] };
  if (!roles.lecture) roles.lecture = { ...DEFAULT_ROLES.lecture };
  const seen = new Set();
  const users = [];
  for (const u of Array.isArray(raw?.users) ? raw.users : []) {
    const username = normalizeUser(u?.username);
    if (!username || seen.has(username)) continue;
    seen.add(username);
    const role = roles[str(u?.role, 30)] ? str(u.role, 30) : 'lecture';
    const auth = u?.auth === 'local' ? 'local' : 'windows';
    const user = { username, displayName: str(u?.displayName, 80), role, active: u?.active !== false, auth };
    if (auth === 'local' && typeof u?.passwordHash === 'string' && u.passwordHash.startsWith('scrypt$')) user.passwordHash = u.passwordHash;
    users.push(user);
  }
  return { roles, users };
}

export function resolveAccess(access, username, { serverLocal = false, envAdmins = [] } = {}) {
  const all = new Set(PERMISSION_KEYS);
  if (serverLocal) return { username: normalizeUser(username) || 'serveur', role: 'admin', roleLabel: 'Administrateur (poste serveur)', permissions: all };
  const name = normalizeUser(username);
  if (!name) return null;
  if (envAdmins.map(normalizeUser).includes(name)) return { username: name, role: 'admin', roleLabel: 'Administrateur', permissions: all };
  const user = (access.users || []).find((u) => u.username === name && u.active);
  const role = user && access.roles[user.role];
  if (!role) return null;
  return { username: name, displayName: user.displayName, role: user.role, roleLabel: role.label, auth: user.auth, permissions: new Set(role.permissions) };
}

// Contrôle d'une modification des produits/remises selon les droits.
// Vue envoyée au navigateur : jamais le hachage du mot de passe.
export function publicAccess(access) {
  return {
    ...access,
    users: (access.users || []).map(({ passwordHash, ...u }) => ({ ...u, hasPassword: !!passwordHash })),
  };
}

export function checkItemsChange(before = [], after = [], permissions) {
  const prev = new Map(before.map((i) => [i.ref, Number(i.remisePct) || 0]));
  const next = new Map(after.map((i) => [i.ref, Number(i.remisePct) || 0]));
  const refsChanged = prev.size !== next.size || [...next.keys()].some((r) => !prev.has(r));
  const remiseChanged = [...next.entries()].some(([r, v]) => (prev.has(r) ? prev.get(r) !== v : v !== 0));
  if (refsChanged && !permissions.has('products.edit')) return 'Vous n’avez pas le droit de modifier la sélection de produits.';
  if (remiseChanged && !permissions.has('discounts.edit')) return 'Vous n’avez pas le droit de modifier les remises.';
  return '';
}

export function createAccessStore({ dataDir }) {
  const dir = path.join(dataDir, 'campaigns');
  const accessFile = path.join(dir, 'access.json');
  const activityFile = path.join(dir, 'activity.json');
  const writeJson = (file, data) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };
  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e?.code === 'ENOENT') return fallback; throw e; }
  };
  return {
    get() {
      const raw = readJson(accessFile, null);
      return { ...sanitizeAccess(raw || { roles: DEFAULT_ROLES, users: [] }), updatedAt: raw?.updatedAt || null, updatedBy: raw?.updatedBy || '' };
    },
    // Les mots de passe ne transitent jamais par cette sauvegarde : on reprend les hachages existants.
    save(raw, by) {
      const existing = new Map((this.get().users || []).map((u) => [u.username, u.passwordHash]));
      const incoming = { ...raw, users: (Array.isArray(raw?.users) ? raw.users : []).map((u) => ({ ...u, passwordHash: existing.get(normalizeUser(u?.username)) })) };
      const clean = { ...sanitizeAccess(incoming), updatedAt: new Date().toISOString(), updatedBy: by };
      writeJson(accessFile, clean);
      return clean;
    },
    setPassword(username, password, by) {
      const current = this.get();
      const user = current.users.find((u) => u.username === normalizeUser(username));
      if (!user) return { error: 'Utilisateur introuvable : enregistrez d’abord les droits.' };
      if (user.auth !== 'local') return { error: 'Ce compte se connecte avec Windows : choisissez « Compte House Insight » d’abord.' };
      if (String(password || '').length < PASSWORD_MIN_LENGTH) return { error: `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.` };
      user.passwordHash = hashPassword(password);
      writeJson(accessFile, { ...current, updatedAt: new Date().toISOString(), updatedBy: by });
      return { ok: true };
    },
    log(entry) {
      try {
        const list = readJson(activityFile, []);
        list.unshift({ at: new Date().toISOString(), ...entry });
        writeJson(activityFile, list.slice(0, ACTIVITY_MAX));
      } catch { /* le journal ne doit jamais bloquer une action */ }
    },
    activity(limit = 50) {
      return readJson(activityFile, []).slice(0, limit);
    },
  };
}
