import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const DATA_DIR = path.resolve(config.dataDir);
const USERS_FILE = path.join(DATA_DIR, 'users.json');

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Roles des comptes nominatifs.
// - "dock" : magasinier, se connecte sur la tablette avec son code personnel seul (qui l'identifie,
//   donc unique parmi les comptes dock) ; prepare et remet les commandes.
// - "vendeur" : consulte le tableau du quai et deplace les commandes entre colonnes, sans acces aux
//   actions de preparation/remise ni au back-office.
export const USER_ROLES = ['admin', 'vendeur', 'dock'];

// Code personnel dock : chiffres uniquement (saisie au pave numerique de la tablette).
export const DOCK_CODE_PATTERN = /^\d{4}$/;

function readUsers() {
  ensureDir();
  if (!fs.existsSync(USERS_FILE)) return [];
  try {
    // Comptes crees avant l'ajout des roles : tous admin.
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')).map((u) => ({ ...u, role: u.role || 'admin' }));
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

// Le code seul identifie le magasinier : deux comptes dock ne peuvent pas partager le meme code.
function assertDockCodeAvailable(users, code) {
  if (!DOCK_CODE_PATTERN.test(String(code || ''))) {
    throw new Error('Le code personnel doit contenir exactement 4 chiffres');
  }
  if (users.some((u) => u.role === 'dock' && verifyPassword(String(code), u.passwordHash))) {
    throw new Error('Ce code est deja utilise par un autre magasinier');
  }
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
    role: 'admin',
    createdAt: new Date().toISOString(),
  });
  writeUsers(users);
  console.log(`[H-Flow] Compte admin initial cree : ${username}`);
}

// Sessions en memoire (process) : perdues si le serveur redemarre, ce qui est acceptable pour
// un usage interne (il suffit de se reconnecter) et evite d'avoir a gerer un store persistant.
const sessions = new Map();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h, une journee de travail

function createSession(role, username = null, {houseManaged=false} = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { role, username, houseManaged, expiresAt: Date.now() + SESSION_TTL_MS });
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

export const auth = {
  createSession,
  getSession,
  destroySession,
  bootstrapAdminIfNeeded,

  // Retrouve le magasinier a partir de son seul code personnel (null si aucun ne correspond).
  findDockUserByCode(code) {
    const value = String(code || '');
    if (!DOCK_CODE_PATTERN.test(value)) return null;
    return readUsers().find((u) => u.role === 'dock' && verifyPassword(value, u.passwordHash)) || null;
  },

  // depot : DE_No Sage du depot ou travaille le magasinier (stock affiche en priorite), ou null.
  listUsersSafe() {
    return readUsers().map(({ id, username, role, depot, createdAt }) => ({ id, username, role, depot: depot ?? null, createdAt }));
  },

  setUserDepot(id, depot) {
    const users = readUsers();
    const user = users.find((u) => u.id === id);
    if (!user) throw new Error('Utilisateur introuvable');
    user.depot = depot === null || depot === '' || depot === undefined ? null : Number(depot);
    writeUsers(users);
    return { id: user.id, depot: user.depot };
  },

  findUserByUsername(username) {
    const target = String(username || '').toLowerCase();
    return readUsers().find((u) => u.username.toLowerCase() === target);
  },

  verifyPassword,

  createUser(username, password, role = 'admin', depot = null) {
    const clean = String(username || '').trim();
    if (!clean) throw new Error("Nom d'utilisateur requis");
    if (!USER_ROLES.includes(role)) throw new Error('Role inconnu');
    const users = readUsers();
    if (users.some((u) => u.username.toLowerCase() === clean.toLowerCase())) {
      throw new Error("Ce nom d'utilisateur existe deja");
    }
    if (role === 'dock') assertDockCodeAvailable(users, password);
    const user = {
      id: crypto.randomUUID(),
      username: clean,
      passwordHash: hashPassword(password),
      role,
      depot: depot === null || depot === '' || depot === undefined ? null : Number(depot),
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    writeUsers(users);
    return { id: user.id, username: user.username, role: user.role, depot: user.depot, createdAt: user.createdAt };
  },

  updateUserPassword(id, password) {
    const users = readUsers();
    const user = users.find((u) => u.id === id);
    if (!user) throw new Error('Utilisateur introuvable');
    if (user.role === 'dock') assertDockCodeAvailable(users.filter((u) => u.id !== id), password);
    user.passwordHash = hashPassword(password);
    writeUsers(users);
  },

  deleteUser(id) {
    const users = readUsers();
    const target = users.find((u) => u.id === id);
    if (!target) throw new Error('Utilisateur introuvable');
    if (target.role === 'admin' && users.filter((u) => u.role === 'admin').length <= 1) {
      throw new Error('Impossible de supprimer le dernier compte admin');
    }
    writeUsers(users.filter((u) => u.id !== id));
  },
};
