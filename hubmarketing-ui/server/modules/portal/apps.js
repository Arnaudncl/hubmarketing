// Portail http://house/ : une tuile par outil, filtrée par les droits du compte House Insight
// (mêmes rôles que Campagnes et Inventaire, voir campaigns/access.js).
import crypto from 'node:crypto';
import { canAccessApp } from '../campaigns/applications.js';

const has = (who, perm) => !!who?.permissions?.has?.(perm);

export const PORTAL_APPS = [
  {
    id: 'campagnes', label: 'Campagnes', icon: 'fa-bullhorn', color: '#ea580c',
    description: 'Promotions et étiquettes',
    href: '/campagne', allowed: (who) => canAccessApp(who, 'campaigns'),
  },
  {
    id: 'inventaire', label: 'House Store', icon: 'fa-clipboard-check', color: '#00a859',
    description: 'Stock, devis, commandes',
    href: '/inventaire', allowed: (who) => canAccessApp(who, 'store'),
  },
  {
    id: 'inventaire-direction', label: 'Inventaire', icon: 'fa-scale-balanced', color: '#2563eb',
    description: 'Compter, demander, valider',
    href: '/inventaire/direction', allowed: (who) => canAccessApp(who, 'inventory'),
  },
  {
    id: 'house-insight', label: 'Insight', icon: 'fa-chart-pie', color: '#7c3aed',
    description: 'Ventes, stock, clients',
    // Application complète (prix d'achat, marges) : pas pour l'équipe de vente.
    href: '/app/', allowed: (who) => canAccessApp(who, 'insight'),
  },
  {
    id: 'articles', label: 'Articles', icon: 'fa-box-open', color: '#d52678',
    description: 'Fiches et import PDF',
    href: '/articles/', allowed: (who) => canAccessApp(who, 'articles'),
  },
  {
    id: 'hflow', label: 'Retrait', icon: 'fa-truck-ramp-box', color: '#0f766e',
    description: 'Préparer et remettre les commandes',
    // Passe par un ticket de connexion (voir createTicketStore) : H-Flow est sur une autre adresse.
    href: '/api/portal/open/hflow', allowed: (who) => canAccessApp(who, 'hflow'),
  },
  {
    id: 'hsocial', label: 'Lagora', icon: 'fa-share-nodes', color: '#c7017f',
    description: 'Réseaux sociaux et publicités',
    // Autre adresse (port 4320 / 4321 en https) : la redirection suit le protocole de la page.
    href: '/api/portal/open/hsocial', allowed: (who) => canAccessApp(who, 'hsocial'),
  },
];

// Ordre des tuiles (la première est la plus grande) : l'ordre commun, sauf pour les rôles de FIRST_BY_ROLE,
// qui commencent par leurs propres outils.
const ORDER = ['inventaire', 'hflow', 'inventaire-direction', 'hsocial', 'articles', 'campagnes', 'house-insight'];
const FIRST_BY_ROLE = { gerant: ['house-insight'] };
const orderFor = (role) => [...new Set([...(FIRST_BY_ROLE[role] || []), ...ORDER])];

export const appsFor = (who) => PORTAL_APPS.filter((a) => a.allowed(who))
  .sort((a, b) => { const order = orderFor(who?.role); return order.indexOf(a.id) - order.indexOf(b.id); })
  .map(({ allowed, ...a }) => a.id === 'inventaire-direction' && !['inventory.request', 'inventory.validate', 'inventory.recount', 'inventory.cancel', 'inventory.reject'].some((p) => has(who, p)) ? { ...a, label: 'Inventaires magasin', href: '/inventaire?tab=inventaires' } : a);

// Tickets de connexion H-Flow : usage unique, courte durée, gardés en mémoire.
// H-Flow les échange auprès de House Insight depuis la même machine (127.0.0.1).
export function createTicketStore({ ttlMs = 60_000, now = () => Date.now() } = {}) {
  const tickets = new Map();
  const purge = () => { for (const [t, v] of tickets) if (v.exp <= now()) tickets.delete(t); };
  return {
    issue(payload) {
      purge();
      const t = crypto.randomBytes(32).toString('base64url');
      tickets.set(t, { ...payload, exp: now() + ttlMs });
      return t;
    },
    consume(t) {
      const key = String(t || '');
      const v = tickets.get(key);
      tickets.delete(key);
      if (!v || v.exp <= now()) return null;
      const { exp, ...payload } = v;
      return payload;
    },
  };
}
