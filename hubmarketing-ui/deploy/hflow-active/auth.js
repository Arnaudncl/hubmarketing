import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const DATA_DIR = path.resolve(config.dataDir);
const USERS_FILE = path.join(DATA_DIR, 'users.json');

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readUsers() {
  ensureDir();
  if (!fs.existsSync(USERS_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function writeUsers(users) {
  ensureDir();
  const tmp = `${USERS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(users, null, 2), 'utf8');
  fs.renameSync(tmp, USERS_FILE);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(check, 'hex');
  // Comparaison a temps constant pour eviter de laisser fuir des infos via le timing.
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bootstrapAdminIfNeeded() {
  const users = readUsers();
  if (users.length > 0) return;
  const { username, password } = config.adminBootstrap;
  if (!username || !password) {
    console.warn(
      '[H-Flow] Aucun compte admin configure. Definissez ADMIN_BOOTSTRAP_USERNAME et ' +
      'ADMIN_BOOTSTRAP_PASSWORD dans server/.env puis redemarrez pour creer le premier compte.'
    );
    return;
  }
  users.push({
    id: crypto.randomUUID(),
    username,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
  });
  writeUsers(users);
  console.log(`[H-Flow] Compte admin initial cree : ${username}`);
}

// Sessions en memoire (process) : perdues si le serveur redemarre, ce qui est acceptable pour
// un usage interne (il suffit de se reconnecter) et evite d'avoir a gerer un store persistant.
const sessions = new Map();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h, une journee de travail

function createSession(role, username = null, userId = null, {houseManaged=false} = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { role, username, userId, houseManaged, expiresAt: Date.now() + SESSION_TTL_MS });
  return token;
}

function getSession(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session;
}

function destroySession(token) {
  sessions.delete(token);
}

// Roles : "admin" (back-office, identifiant + mot de passe) et "dock" (docker, nom + code PIN).
// Les comptes crees avant l'ajout des roles sont des admins.
const roleOf = (u) => (u.role === 'dock' ? 'dock' : 'admin');
const PIN_RE = /^\d{4,6}$/;

// Anti essais en serie (un PIN de 4 chiffres se devine vite) : 5 echecs -> blocage 5 minutes.
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60 * 1000;
const failures = new Map();

function lockedFor(key) {
  const f = failures.get(key);
  if (!f?.lockedUntil) return 0;
  const left = f.lockedUntil - Date.now();
  if (left <= 0) { failures.delete(key); return 0; }
  return left;
}

function recordFailure(key) {
  const f = failures.get(key) || { count: 0, lockedUntil: 0 };
  f.count += 1;
  if (f.count >= MAX_FAILURES) { f.lockedUntil = Date.now() + LOCK_MS; f.count = 0; }
  failures.set(key, f);
}

function lockError(key) {
  const left = lockedFor(key);
  return left ? `Trop d'essais : reessayez dans ${Math.ceil(left / 60000)} min` : null;
}

// Le docker est identifie par son seul code PIN : deux dockers ne peuvent pas avoir le meme, et
// un PIN ne peut pas etre egal au code quai partage.
function dockUsersWithPin(pin, users = readUsers()) {
  return users.filter((u) => roleOf(u) === 'dock' && verifyPassword(String(pin || ''), u.passwordHash));
}

function ensurePinUnique(pin, exceptId = null, users = readUsers()) {
  if (config.dockAccessCode && String(pin) === config.dockAccessCode) {
    throw new Error('Ce code PIN est reserve (code quai partage) : choisissez-en un autre');
  }
  if (dockUsersWithPin(pin, users).some((u) => u.id !== exceptId)) {
    throw new Error('Ce code PIN est deja utilise par un autre docker : choisissez-en un autre');
  }
}

function validateSecret(role, secret) {
  if (role === 'dock') {
    if (!PIN_RE.test(String(secret || ''))) throw new Error('Le code PIN doit contenir 4 a 6 chiffres');
  } else if (String(secret || '').length < 6) {
    throw new Error('Le mot de passe doit contenir au moins 6 caracteres');
  }
}

export const auth = {
  createSession,
  getSession,
  destroySession,
  bootstrapAdminIfNeeded,

  // Connexion quai par code seul : le PIN identifie le docker ; a defaut, le code quai partage
  // (secours). Anti essais en serie par tablette (adresse IP).
  checkDockPin(pin, clientKey = '') {
    const key = `pin:${clientKey}`;
    const locked = lockError(key);
    if (locked) return { ok: false, error: locked };
    const code = String(pin || '');
    const matches = code ? dockUsersWithPin(code) : [];
    if (matches.length > 1) {
      // PINs identiques crees avant le controle d'unicite : impossible de savoir qui c'est.
      return { ok: false, error: "Ce code PIN est commun a plusieurs dockers : demandez a l'admin de le changer" };
    }
    if (matches.length === 1) {
      failures.delete(key);
      return { ok: true, user: matches[0] };
    }
    if (config.dockAccessCode && code === config.dockAccessCode) {
      failures.delete(key);
      return { ok: true, user: null };
    }
    recordFailure(key);
    return { ok: false, error: 'Code incorrect' };
  },

  listUsersSafe() {
    return readUsers().map((u) => ({ id: u.id, username: u.username, role: roleOf(u), createdAt: u.createdAt }));
  },

  // Connexion back-office : comptes admin uniquement (un PIN docker n'ouvre pas le back-office).
  findUserByUsername(username) {
    const target = String(username || '').toLowerCase();
    return readUsers().find((u) => u.username.toLowerCase() === target && roleOf(u) === 'admin');
  },

  verifyPassword,

  createUser(username, password, role = 'admin') {
    const clean = String(username || '').trim();
    if (!clean) throw new Error("Nom d'utilisateur requis");
    const r = role === 'dock' ? 'dock' : 'admin';
    validateSecret(r, password);
    const users = readUsers();
    if (users.some((u) => u.username.toLowerCase() === clean.toLowerCase())) {
      throw new Error("Ce nom d'utilisateur existe deja");
    }
    if (r === 'dock') ensurePinUnique(password, null, users);
    const user = {
      id: crypto.randomUUID(),
      username: clean,
      role: r,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    writeUsers(users);
    return { id: user.id, username: user.username, role: user.role, createdAt: user.createdAt };
  },

  renameUser(id, username) {
    const clean = String(username || '').trim();
    if (!clean) throw new Error("Nom d'utilisateur requis");
    const users = readUsers();
    const user = users.find((u) => u.id === id);
    if (!user) throw new Error('Utilisateur introuvable');
    if (users.some((u) => u.id !== id && u.username.toLowerCase() === clean.toLowerCase())) {
      throw new Error("Ce nom d'utilisateur existe deja");
    }
    user.username = clean;
    writeUsers(users);
    return { id: user.id, username: user.username, role: roleOf(user) };
  },

  updateUserPassword(id, password) {
    const users = readUsers();
    const user = users.find((u) => u.id === id);
    if (!user) throw new Error('Utilisateur introuvable');
    validateSecret(roleOf(user), password);
    if (roleOf(user) === 'dock') ensurePinUnique(password, id, users);
    user.passwordHash = hashPassword(password);
    writeUsers(users);
  },

  deleteUser(id) {
    const users = readUsers();
    const target = users.find((u) => u.id === id);
    if (!target) throw new Error('Utilisateur introuvable');
    if (roleOf(target) === 'admin' && users.filter((u) => roleOf(u) === 'admin').length <= 1) {
      throw new Error('Impossible de supprimer le dernier compte admin');
    }
    writeUsers(users.filter((u) => u.id !== id));
  },
};
