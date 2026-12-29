// Droits d'accès à la page Campagnes et journal d'activité.
// - Rôles = ensembles de permissions, modifiables par l'administrateur (fichier access.json).
// - Utilisateurs = comptes Windows (nom court, ex. "amat.arnaud") rattachés à un rôle.
// - CAMPAIGNS_ADMINS (server.env) : comptes toujours administrateurs (évite de se retrouver bloqué).
// - Le serveur lui-même (loopback / IP de service) est administrateur.
import fs from 'node:fs';
import { applicationFlags, effectiveApplications, legacyApplications, HFlowRoles, canAccessApp, portalOrder } from './applications.js';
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
// Code PIN : 4 ou 6 chiffres, saisi au pavé numérique avec l'identifiant (connexion House Insight, portail)
// ou seul au pavé du quai H-Flow, ce qui impose qu'il soit unique entre tous les comptes.
export const PIN_PATTERN = /^(\d{4}|\d{6})$/;
// Hachage d'un compte H-Flow ("<sel hex>:<hachage hex>", scrypt 64 octets, sel passé en texte)
// converti au format House Insight : le même mot de passe ou code reste valable après la reprise.
export function convertHFlowHash(stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!/^[0-9a-f]+$/i.test(salt || '') || !/^[0-9a-f]{128}$/i.test(hash || '')) return '';
  return `scrypt$${Buffer.from(salt, 'utf8').toString('base64')}$${Buffer.from(hash, 'hex').toString('base64')}`;
}
// Identifiant House Insight tiré d'un nom de compte H-Flow ("Jean Dupont" -> "jean.dupont").
export const usernameFromHFlow = (name) => String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().trim().replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '').slice(0, 60);
// Rôle créé à la reprise des comptes H-Flow : H-Flow seulement, profil quai par défaut.
export const HFLOW_ONLY_ROLE = 'hflow';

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

// group / item / action : présentation de l'écran des rôles (une ligne par élément, une case par action).
// label : libellé complet, pour les écrans qui affichent une simple liste.
const perm = (key, group, item, action, label = `${group} · ${item} : ${action.toLowerCase()}`) => ({ key, group, item, action, label });
// House Store : une section par onglet. Le droit « Voir » d'un onglet porte le nom de sa section.
const house = (key, section, item, action) => ({ ...perm(key, 'House Store', item, action, `House Store · ${section === item ? section : `${section} · ${item}`} : ${action.toLowerCase()}`), section });
export const PERMISSIONS = [
  perm('view', 'Campagnes', 'Campagnes', 'Voir'),
  perm('planning.create', 'Campagnes', 'Campagnes', 'Créer'),
  perm('planning.edit', 'Campagnes', 'Campagnes', 'Modifier'),
  perm('planning.delete', 'Campagnes', 'Campagnes', 'Supprimer'),
  perm('products.edit', 'Campagnes', 'Produits', 'Ajouter'),
  perm('products.remove', 'Campagnes', 'Produits', 'Retirer'),
  perm('discounts.edit', 'Campagnes', 'Remises', 'Saisir et modifier'),
  perm('promotions.apply', 'Campagnes', 'Promotions Sage et PrestaShop', 'Créer'),
  perm('creation.ai', 'Campagnes', 'Création IA', 'Utiliser'),
  perm('visuals.create', 'Campagnes', 'Visuels', 'Déposer'),
  perm('visuals.edit', 'Campagnes', 'Visuels', 'Modifier'),
  perm('visuals.delete', 'Campagnes', 'Visuels', 'Supprimer'),
  perm('publish', 'Campagnes', 'Stratégie et budget', 'Modifier'),
  perm('outlook.sync', 'Campagnes', 'Synchronisation Outlook', 'Lancer'),
  house('stock.view', 'Stock', 'Stock', 'Voir'),
  house('sales.create', 'Vente', 'Devis et bons de commande', 'Créer'),
  house('sales.send', 'Vente', 'Devis et bons de commande', 'Transmettre à Sage'),
  house('sales.checkout', 'Vente', 'Caisse', 'Encaisser'),
  house('labels.view', 'Étiquettes', 'Étiquettes', 'Voir'),
  house('labels.print', 'Étiquettes', 'Étiquettes promo et PLV', 'Imprimer'),
  house('inventory.view', 'Inventaire', 'Inventaire', 'Voir'),
  house('inventory.count', 'Inventaire', 'Comptages', 'Compter et envoyer'),
  house('inventory.uncount', 'Inventaire', 'Comptages', 'Retirer une ligne'),
  house('inventory.additions', 'Inventaire', 'Ajouts de stock', 'Proposer'),
  house('dock.view', 'Transfert', 'Transfert', 'Voir'),
  house('dock.create', 'Transfert', 'Bons de transfert', 'Créer'),
  house('dock.scan', 'Transfert', 'Bons de transfert', 'Scanner'),
  house('dock.ship', 'Transfert', 'Bons de transfert', 'Expédier'),
  house('dock.validate', 'Transfert', 'Bons de transfert', 'Valider dans Sage'),
  house('dock.cancel', 'Transfert', 'Bons de transfert', 'Annuler avant expédition'),
  house('dock.reopen', 'Transfert', 'Bons déjà expédiés', 'Rouvrir'),
  house('dock.recall', 'Transfert', 'Bons déjà expédiés', 'Annuler'),
  house('dock.force', 'Transfert', 'Bons déjà expédiés', 'Forcer un écart, relancer Sage'),
  house('docs.view', 'Suivi Docs', 'Suivi Docs', 'Voir'),
  house('inventory.request', 'Direction', 'Demandes d’inventaire', 'Créer'),
  house('inventory.recount', 'Direction', 'Demandes d’inventaire', 'Renvoyer en recomptage'),
  house('inventory.cancel', 'Direction', 'Demandes d’inventaire', 'Annuler'),
  house('inventory.validate', 'Direction', 'Écarts et ajouts', 'Valider et ajuster Sage'),
  house('inventory.reject', 'Direction', 'Écarts et ajouts', 'Rejeter'),
  { key: 'hflow', label: 'Ancien droit H-Flow (les accès sont désormais gérés dans Applications)' },
  perm('insight.prices', 'House Insight', 'Prix Sage et PrestaShop', 'Modifier'),
  perm('insight.products.view', 'House Insight', 'Fiches produits PrestaShop', 'Voir le détail'),
  perm('insight.products.sync', 'House Insight', 'Fiches produits PrestaShop', 'Créer et synchroniser'),
  perm('insight.products.edit', 'House Insight', 'Fiches produits PrestaShop', 'Modifier'),
  perm('insight.products.publish', 'House Insight', 'Fiches produits PrestaShop', 'Publier'),
  perm('insight.products.delete', 'House Insight', 'Fiches produits PrestaShop', 'Supprimer'),
  perm('insight.photos.add', 'House Insight', 'Photos', 'Ajouter'),
  perm('insight.photos.delete', 'House Insight', 'Photos', 'Supprimer'),
  perm('insight.combinations.create', 'House Insight', 'Déclinaisons', 'Créer'),
  perm('insight.combinations.edit', 'House Insight', 'Déclinaisons', 'Modifier'),
  perm('insight.combinations.delete', 'House Insight', 'Déclinaisons', 'Supprimer'),
  perm('insight.categories.active', 'House Insight', 'Catégories PrestaShop', 'Activer ou désactiver'),
  perm('insight.categories.delete', 'House Insight', 'Catégories PrestaShop', 'Supprimer'),
  perm('insight.promotions.create', 'House Insight', 'Promotions Sage', 'Créer'),
  perm('insight.promotions.add', 'House Insight', 'Promotions Sage', 'Ajouter des articles'),
  perm('insight.promotions.remove', 'House Insight', 'Promotions Sage', 'Retirer des articles'),
  perm('insight.exclusions', 'House Insight', 'Exclusions de rupture', 'Modifier'),
  perm('insight.report.config', 'House Insight', 'Rapport d’encaissement', 'Régler'),
  perm('insight.report.send', 'House Insight', 'Rapport d’encaissement', 'Envoyer'),
  // Hors préfixe « insight. » : ce droit n'est donné automatiquement à aucun rôle, l'administrateur le coche.
  perm('finance.view', 'House Insight', 'Gestion (comptabilité, trésorerie)', 'Voir'),
  // Lagora : un droit par menu (voir LAGORA_MENUS dans applications.js). Lagora masque le menu et refuse ses données.
  perm('lagora.home', 'Lagora', 'Accueil', 'Voir'),
  perm('lagora.calendar', 'Lagora', 'Calendrier', 'Voir'),
  perm('lagora.studio', 'Lagora', 'Studio', 'Voir'),
  perm('lagora.campaign', 'Lagora', 'Campagne', 'Voir'),
  perm('lagora.ads', 'Lagora', 'Publicités', 'Voir'),
  perm('lagora.ideas', 'Lagora', 'Idées', 'Voir'),
  perm('articles.prepare', 'Création d’articles', 'Articles Sage', 'Préparer'),
  perm('articles.create', 'Création d’articles', 'Articles Sage', 'Créer dans Sage'),
  perm('articles.order.prepare', 'Création d’articles', 'Commandes fournisseurs', 'Préparer'),
  perm('articles.order.create', 'Création d’articles', 'Commandes fournisseurs', 'Créer dans Sage'),
  perm('admin', 'Administration', 'Comptes, rôles, tableau de bord et système', 'Gérer', 'Administration (droits, tableau de bord, système)'),
];
// Droits détachés d'un droit plus large : à la première lecture d'un ancien fichier, un rôle reçoit le
// nouveau droit s'il avait l'un des droits d'origine. Aucun compte ne gagne ni ne perd de possibilité.
export const SPLIT_FROM = {
  'planning.create': ['planning.edit'],
  'planning.delete': ['planning.edit'],
  'products.remove': ['products.edit'],
  'visuals.create': ['publish'],
  'visuals.edit': ['publish'],
  'visuals.delete': ['publish'],
  'sales.send': ['sales.create'],
  'sales.checkout': ['sales.create'],
  'inventory.uncount': ['inventory.count'],
  'inventory.additions': ['inventory.count'],
  'inventory.recount': ['inventory.request', 'inventory.validate'],
  'inventory.cancel': ['inventory.request'],
  'inventory.reject': ['inventory.validate'],
};
const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
// Droits existant avant l'ajout de l'inventaire : un fichier de droits enregistré sans liste
// « knownPermissions » ne connaissait que ceux-là (voir sanitizeAccess).
const LEGACY_PERMISSION_KEYS = ['view', 'planning.edit', 'products.edit', 'discounts.edit', 'promotions.apply', 'creation.ai', 'publish', 'outlook.sync', 'labels.print', 'admin'];

// Droits des applications qui n'avaient que l'accès oui / non : à la première lecture d'un ancien fichier,
// un rôle reçoit ceux des applications qu'il ouvre (lui-même, ou l'un de ses comptes par exception).
const DOCK_MANAGER = ['dock.reopen', 'dock.recall', 'dock.force'];
const appOfPermission = (p) => (p.startsWith('insight.') ? 'insight' : p.startsWith('articles.') ? 'articles' : p.startsWith('lagora.') ? 'hsocial' : p.startsWith('dock.') || ['stock.view', 'labels.view'].includes(p) ? 'store' : p === 'inventory.view' ? 'inventory' : p === 'docs.view' ? 'house' : '');
// Onglets de House Store qu'un rôle peut masquer (droit « Voir » décoché). Les droits d'action du rôle sont
// gardés : ils reprennent effet quand l'onglet est rouvert. Contrôlé par les routes de chaque module.
const TAB_RIGHTS = { stock: 'stock.view', labels: 'labels.view', inventory: 'inventory.view', dock: 'dock.view', docs: 'docs.view' };
const hiddenTabsOf = (permissions) => (permissions.includes('admin') ? []
  : Object.keys(TAB_RIGHTS).filter((tab) => !permissions.includes(TAB_RIGHTS[tab])));
export const tabHidden = (who, tab) => !!who?.hiddenTabs?.includes(tab);

export const DEFAULT_ROLES = {
  admin: { label: 'Administrateur', permissions: [...PERMISSION_KEYS] },
  gerant: { label: 'Gérant', permissions: ['view', 'planning.create', 'planning.edit', 'planning.delete', 'products.edit', 'products.remove', 'discounts.edit', 'outlook.sync', 'labels.print', 'stock.view', 'labels.view', 'inventory.view', 'dock.view', 'docs.view',
    'inventory.count', 'inventory.uncount', 'inventory.additions', 'inventory.request', 'inventory.recount', 'inventory.cancel', 'hflow', 'sales.create', 'sales.send', 'sales.checkout'] },
  vendeur: { label: 'Équipe de vente', permissions: ['view', 'labels.print', 'stock.view', 'labels.view', 'inventory.view', 'dock.view', 'docs.view', 'inventory.count', 'inventory.uncount', 'inventory.additions', 'hflow', 'sales.create', 'sales.send', 'sales.checkout'] },
  lecture: { label: 'Lecture seule', permissions: ['view'] },
};

// Équipe de vente : campagnes aux remises validées uniquement, en consultation,
// sans coût d'achat ni marge (retirés par le serveur, pas seulement masqués à l'écran).
// Défini par les droits et non par le nom du rôle : tout rôle qui a les étiquettes sans aucun droit de
// préparation (période, produits, remises, administration) est traité ainsi, y compris un rôle créé à la main.
export const STORE_ROLE = 'vendeur';
export const PREPARATION_PERMISSIONS = ['planning.create', 'planning.edit', 'planning.delete', 'products.edit', 'products.remove', 'discounts.edit', 'admin'];
export const isStoreRole = (who) => !!who?.permissions?.has?.('labels.print')
  && !PREPARATION_PERMISSIONS.some((p) => who.permissions.has(p));
const HIDDEN_FROM_STORE = ['costHt', 'marginPct', 'discountedMarginPct'];
export const storeVisible = (campaign) => campaign?.status !== 'draft';
export function stripMargins(campaign) {
  if (!campaign) return campaign;
  const rest = { ...campaign };
  delete rest.strategy; // budget marketing : hors périmètre magasin
  return {
    ...rest,
    items: (campaign.items || []).map((i) => {
      if (!i.snapshot) return i;
      const snapshot = { ...i.snapshot };
      HIDDEN_FROM_STORE.forEach((k) => delete snapshot[k]);
      return { ...i, snapshot };
    }),
  };
}

const ACTIVITY_MAX = 2000;
const str = (v, max = 80) => String(v ?? '').trim().slice(0, max);
// "HOUSE\amat.arnaud" ou "amat.arnaud@house-store.com" -> "amat.arnaud"
export const normalizeUser = (v) => str(v, 120).toLowerCase().replace(/\//g, '\\').split('\\').pop().split('@')[0];

// Adresse des emails d'alerte d'un compte ('' = aucun email).
export const cleanEmail = (v) => { const s = str(v, 160).toLowerCase(); return /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/.test(s) ? s : ''; };

// Autres identifiants de connexion d'un compte (ex. "arnaud" pour "amat.arnaud") : l'identifiant
// principal reste celui de l'historique, des messages et de la connexion Windows de secours.
export const ALIASES_MAX = 5;
const ALIAS_PATTERN = /^[a-z0-9._-]{2,60}$/;
export const cleanAliases = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((a) => normalizeUser(a)).filter((a) => ALIAS_PATTERN.test(a)))].slice(0, ALIASES_MAX);

// Premier conflit d'identifiants entre comptes (alias = identifiant ou alias d'un autre compte), ou ''.
export function aliasConflict(users = []) {
  const owners = new Map();
  for (const u of users) {
    const name = normalizeUser(u?.username);
    if (name) owners.set(name, u);
  }
  for (const u of users) {
    const name = normalizeUser(u?.username);
    for (const alias of cleanAliases(u?.aliases)) {
      if (alias === name) continue;
      const other = owners.get(alias);
      if (other && other !== u) return `L’identifiant « ${alias} » est déjà utilisé par le compte « ${other.displayName || normalizeUser(other.username)} ».`;
      owners.set(alias, u);
    }
  }
  return '';
}

// Identifiant principal correspondant à un identifiant saisi (principal ou alias), ou le nom normalisé tel quel.
export function resolveLoginName(access, raw) {
  const name = normalizeUser(raw);
  if (!name) return '';
  const users = access?.users || [];
  if (users.some((u) => u.username === name)) return name;
  return users.find((u) => (u.aliases || []).includes(name))?.username || name;
}

// Menus de House Insight : liste d'identifiants (ceux de CORE_MODULES dans src/App.jsx), ou undefined si non choisis.
const cleanMenus = (list) => (Array.isArray(list)
  ? [...new Set(list.map((m) => str(m, 40).toLowerCase()).filter((m) => /^[a-z0-9_-]+$/.test(m)))].slice(0, 60) : undefined);

export function sanitizeAccess(raw) {
  const roles = {};
  const srcRoles = raw?.roles && typeof raw.roles === 'object' ? raw.roles : {};
  for (const [id, r] of Object.entries(srcRoles)) {
    const key = str(id, 30).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!key) continue;
    roles[key] = {
      label: str(r?.label, 60) || key,
      applications: applicationFlags(r?.applications),
      hflowRole: HFlowRoles.includes(r?.hflowRole) ? r.hflowRole : 'vendeur',
      permissions: [...new Set((Array.isArray(r?.permissions) ? r.permissions : []).filter((p) => PERMISSION_KEYS.includes(p)))],
    };
    // Menus House Insight du rôle (absent = menus par défaut, côté interface).
    if (Array.isArray(r?.menus)) roles[key].menus = cleanMenus(r.menus);
    roles[key].portalOrder = r?.portalOrder;
  }
  // Droit apparu après le dernier enregistrement : les rôles par défaut (gérant, équipe de vente) le reçoivent
  // une fois. Ensuite la liste est mémorisée et un droit décoché par l'administrateur le reste.
  const known = new Set(Array.isArray(raw?.knownPermissions) ? raw.knownPermissions : LEGACY_PERMISSION_KEYS);
  for (const [id, def] of Object.entries(DEFAULT_ROLES)) {
    if (!roles[id] || id === 'admin') continue;
    const added = def.permissions.filter((p) => !SPLIT_FROM[p] && !known.has(p) && !roles[id].permissions.includes(p));
    roles[id].permissions.push(...added);
  }
  // Droits détachés d'un ancien droit plus large : tous les rôles, y compris ceux créés à la main.
  for (const role of Object.values(roles)) {
    for (const [p, parents] of Object.entries(SPLIT_FROM)) {
      if (!known.has(p) && !role.permissions.includes(p) && parents.some((x) => role.permissions.includes(x))) role.permissions.push(p);
    }
  }
  // Le rôle admin garde toujours toutes les permissions ; les rôles lecture et équipe de vente existent toujours.
  roles.admin = { label: roles.admin?.label || DEFAULT_ROLES.admin.label, permissions: [...PERMISSION_KEYS], portalOrder: roles.admin?.portalOrder };
  if (!roles.lecture) roles.lecture = { ...DEFAULT_ROLES.lecture };
  if (!roles[STORE_ROLE]) roles[STORE_ROLE] = { ...DEFAULT_ROLES[STORE_ROLE] };
  for (const [id, role] of Object.entries(roles)) {
    role.applications = id === 'admin' ? effectiveApplications({ isAdmin: true }) : { ...legacyApplications(role), ...applicationFlags(role.applications) };
    role.hflowRole = id === 'admin' ? 'admin' : (role.hflowRole || 'vendeur');
    role.portalOrder = portalOrder(id, role.portalOrder);
  }
  const rawUsers = Array.isArray(raw?.users) ? raw.users : [];
  for (const [id, role] of Object.entries(roles)) {
    const opens = (app) => (app === 'house' ? opens('store') || opens('inventory') : role.applications[app] || role.permissions.includes('admin')
      || rawUsers.some((u) => (roles[str(u?.role, 30)] ? str(u.role, 30) : 'lecture') === id && u?.applicationOverrides?.[app] === true));
    for (const p of PERMISSION_KEYS) {
      const app = appOfPermission(p);
      if (!app || known.has(p) || role.permissions.includes(p) || !opens(app)) continue;
      // Gestes de la direction au DOCK : réservés jusqu'ici à qui valide les inventaires.
      if (DOCK_MANAGER.includes(p) && !role.permissions.includes('admin') && !(role.permissions.includes('inventory.validate') && opens('inventory'))) continue;
      role.permissions.push(p);
    }
    // Magasin et Inventaire ne font plus qu'une application, House Store. Un rôle qui n'avait que l'une des deux
    // reçoit l'autre avec ses onglets masqués et sans ses droits : ses comptes voient exactement la même chose.
    const { store, inventory } = role.applications;
    const exception = rawUsers.some((u) => str(u?.role, 30) === id && ['store', 'inventory'].some((k) => typeof u?.applicationOverrides?.[k] === 'boolean'));
    if (!known.has('stock.view') && id !== 'admin' && !exception && !!store !== !!inventory) {
      role.permissions = role.permissions.filter((p) => (store ? !p.startsWith('inventory.') : !/^(stock|labels|dock|sales)\./.test(p)));
      Object.assign(role.applications, { store: true, inventory: true });
    }
  }
  const seen = new Set();
  const users = [];
  for (const u of rawUsers) {
    const username = normalizeUser(u?.username);
    if (!username || seen.has(username)) continue;
    seen.add(username);
    const role = roles[str(u?.role, 30)] ? str(u.role, 30) : 'lecture';
    const auth = u?.auth === 'local' ? 'local' : 'windows';
    const user = { username, displayName: str(u?.displayName, 80), role, active: u?.active !== false, auth, applicationOverrides: applicationFlags(u?.applicationOverrides) };
    if (auth === 'local' && typeof u?.passwordHash === 'string' && u.passwordHash.startsWith('scrypt$')) user.passwordHash = u.passwordHash;
    if (auth === 'local' && typeof u?.pinHash === 'string' && u.pinHash.startsWith('scrypt$')) user.pinHash = u.pinHash;
    const email = cleanEmail(u?.email);
    if (email) user.email = email;
    const aliases = cleanAliases(u?.aliases).filter((a) => a !== username);
    if (aliases.length) user.aliases = aliases;
    // Profil H-Flow propre au compte (absent = celui du rôle).
    if (HFlowRoles.includes(u?.hflowRole)) user.hflowRole = u.hflowRole;
    // Menus de l'interface principale visibles pour ce compte (absent = menus du rôle).
    if (Array.isArray(u?.menus)) user.menus = cleanMenus(u.menus);
    users.push(user);
  }
  // Un alias pris par un identifiant principal ou par un compte précédent est retiré (l'enregistrement le refuse avant).
  const taken = new Set(users.map((u) => u.username));
  for (const user of users) {
    if (!user.aliases) continue;
    user.aliases = user.aliases.filter((a) => !taken.has(a));
    user.aliases.forEach((a) => taken.add(a));
    if (!user.aliases.length) delete user.aliases;
  }
  return { roles, users, knownPermissions: [...PERMISSION_KEYS] };
}

export function resolveAccess(access, username, { serverLocal = false, envAdmins = [] } = {}) {
  const all = new Set(PERMISSION_KEYS);
  const adminOrder = access.roles?.admin?.portalOrder;
  if (serverLocal) return { username: normalizeUser(username) || 'serveur', role: 'admin', roleLabel: 'Administrateur (poste serveur)', permissions: all, portalOrder: adminOrder };
  const name = normalizeUser(username);
  if (!name) return null;
  if (envAdmins.map(normalizeUser).includes(name)) return { username: name, role: 'admin', roleLabel: 'Administrateur', permissions: all, portalOrder: adminOrder };
  const user = (access.users || []).find((u) => u.username === name && u.active);
  const role = user && access.roles[user.role];
  if (!role) return null;
  return { username: name, displayName: user.displayName, role: user.role, roleLabel: role.label, auth: user.auth, menus: user.menus || null, roleMenus: role.menus || null, permissions: new Set(role.permissions), hiddenTabs: hiddenTabsOf(role.permissions), portalOrder: role.portalOrder,
    applications: { ...role.applications, ...user.applicationOverrides }, hflowRole: role.permissions.includes('admin') ? 'admin' : (user.hflowRole || role.hflowRole || 'vendeur') };
}

// Contrôle d'une modification des produits/remises selon les droits.
// Vue envoyée au navigateur : jamais le hachage du mot de passe.
export function publicAccess(access) {
  return {
    ...access,
    users: (access.users || []).map(({ passwordHash, pinHash, ...u }) => ({ ...u, hasPassword: !!passwordHash, hasPin: !!pinHash })),
  };
}

export function checkItemsChange(before = [], after = [], permissions) {
  const prev = new Map(before.map((i) => [i.ref, Number(i.remisePct) || 0]));
  const next = new Map(after.map((i) => [i.ref, Number(i.remisePct) || 0]));
  const added = [...next.keys()].some((r) => !prev.has(r));
  const removed = [...prev.keys()].some((r) => !next.has(r));
  const remiseChanged = [...next.entries()].some(([r, v]) => (prev.has(r) ? prev.get(r) !== v : v !== 0));
  if (added && !permissions.has('products.edit')) return 'Vous n’avez pas le droit d’ajouter des produits.';
  if (removed && !permissions.has('products.remove')) return 'Vous n’avez pas le droit de retirer des produits.';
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
    // Les menus sont repris aussi quand l'écran qui enregistre ne les gère pas (page Campagnes) ;
    // menus: null = le compte revient aux menus de son rôle.
    save(raw, by) {
      const previous = this.get();
      const existing = new Map((previous.users || []).map((u) => [u.username, u]));
      const incoming = {
        ...raw,
        knownPermissions: Array.isArray(raw?.knownPermissions) ? raw.knownPermissions : previous.knownPermissions,
        roles: Object.fromEntries(Object.entries(raw?.roles || {}).map(([id, role]) => [id, { ...role,
          applications: role?.applications ?? previous.roles[id]?.applications,
          hflowRole: role?.hflowRole ?? previous.roles[id]?.hflowRole,
          menus: role?.menus ?? previous.roles[id]?.menus,
          portalOrder: role?.portalOrder ?? previous.roles[id]?.portalOrder,
        }])),
        users: (Array.isArray(raw?.users) ? raw.users : []).map((u) => {
          const prev = existing.get(normalizeUser(u?.username));
          return { ...u, passwordHash: prev?.passwordHash, pinHash: prev?.pinHash, menus: Array.isArray(u?.menus) || u?.menus === null ? u.menus : prev?.menus, email: u?.email ?? prev?.email, aliases: Array.isArray(u?.aliases) ? u.aliases : prev?.aliases,
            applicationOverrides: u?.applicationOverrides && typeof u.applicationOverrides === 'object' ? u.applicationOverrides : prev?.applicationOverrides };
        }),
      };
      const clean = { ...sanitizeAccess(incoming), updatedAt: new Date().toISOString(), updatedBy: by };
      writeJson(accessFile, clean);
      return clean;
    },
    setPassword(username, password, by) {
      const current = this.get();
      const user = current.users.find((u) => u.username === normalizeUser(username));
      if (!user) return { error: 'Utilisateur introuvable : enregistrez d’abord les droits.' };
      if (String(password || '').length < PASSWORD_MIN_LENGTH) return { error: `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.` };
      // Connexion Windows retirée : définir un mot de passe fait du compte un compte House Insight.
      user.auth = 'local';
      user.passwordHash = hashPassword(password);
      writeJson(accessFile, { ...current, updatedAt: new Date().toISOString(), updatedBy: by });
      return { ok: true };
    },
    // Code PIN d'un compte (vide = retiré). Unique entre tous les comptes : le pavé du quai H-Flow
    // identifie la personne par son seul code.
    setPin(username, pin, by) {
      const current = this.get();
      const name = normalizeUser(username);
      const user = current.users.find((u) => u.username === name);
      if (!user) return { error: 'Utilisateur introuvable : enregistrez d’abord le compte.' };
      const value = String(pin ?? '').trim();
      if (!value) {
        delete user.pinHash;
      } else {
        if (!PIN_PATTERN.test(value)) return { error: 'Le code doit contenir exactement 4 ou 6 chiffres.' };
        if (current.users.some((u) => u.username !== name && u.pinHash && verifyPassword(value, u.pinHash))) {
          return { error: 'Ce code est déjà utilisé par un autre compte : choisissez-en un autre.' };
        }
        user.auth = 'local';
        user.pinHash = hashPassword(value);
      }
      writeJson(accessFile, { ...current, updatedAt: new Date().toISOString(), updatedBy: by });
      return { ok: true, hasPin: !!user.pinHash };
    },
    // Compte actif dont le code PIN correspond (pavé du quai H-Flow), ou null.
    findByPin(pin) {
      const value = String(pin ?? '').trim();
      if (!PIN_PATTERN.test(value)) return null;
      return this.get().users.find((u) => u.active && u.pinHash && verifyPassword(value, u.pinHash)) || null;
    },
    // Reprise des comptes H-Flow (contenu de users.json de H-Flow) : aperçu (apply=false) ou import.
    // - compte House Insight déjà existant (même identifiant) : rattaché, rien n'est écrasé ; il reçoit
    //   le code H-Flow s'il n'en a pas, et son profil H-Flow si son rôle n'en donne pas l'accès.
    // - sinon : nouveau compte au rôle « H-Flow » (application H-Flow seule), profil H-Flow du compte,
    //   mot de passe et code personnel repris tels quels (hachages convertis).
    importHFlow(hflowUsers, { apply = false, by = '' } = {}) {
      const current = this.get();
      if (!current.roles[HFLOW_ONLY_ROLE]) {
        current.roles[HFLOW_ONLY_ROLE] = {
          label: 'H-Flow seulement', permissions: [], hflowRole: 'dock',
          applications: Object.fromEntries(Object.keys(effectiveApplications({ isAdmin: true })).map((k) => [k, k === 'hflow'])),
        };
      }
      const report = [];
      for (const raw of Array.isArray(hflowUsers) ? hflowUsers : []) {
        const role = HFlowRoles.includes(raw?.role) ? raw.role : 'admin';
        const username = usernameFromHFlow(raw?.username);
        if (!username) { report.push({ hflowUsername: String(raw?.username || ''), action: 'ignored', reason: 'Nom de compte vide.' }); continue; }
        const password = role === 'dock' ? '' : convertHFlowHash(raw?.passwordHash);
        const pin = convertHFlowHash(role === 'dock' ? raw?.passwordHash : raw?.codeHash);
        const existing = current.users.find((u) => u.username === username);
        const entry = { hflowUsername: String(raw.username), username, hflowRole: role, hasPassword: !!password, hasPin: !!pin };
        if (existing) {
          entry.action = 'linked';
          const who = resolveAccess(current, username);
          entry.alreadyHasHFlow = !!who && canAccessApp(who, 'hflow');
          if (apply) {
            if (pin && !existing.pinHash && existing.auth === 'local') existing.pinHash = pin;
            if (!entry.alreadyHasHFlow) existing.applicationOverrides = { ...(existing.applicationOverrides || {}), hflow: true };
            if (!existing.hflowRole && !(who && who.permissions.has('admin'))) existing.hflowRole = role;
          }
        } else {
          entry.action = 'created';
          if (apply) {
            const user = { username, displayName: String(raw.username).trim().slice(0, 80), role: HFLOW_ONLY_ROLE, active: true, auth: 'local', applicationOverrides: {}, hflowRole: role };
            if (password) user.passwordHash = password;
            if (pin) user.pinHash = pin;
            current.users.push(user);
          }
        }
        report.push(entry);
      }
      if (apply) writeJson(accessFile, { ...current, updatedAt: new Date().toISOString(), updatedBy: by });
      return { report };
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
