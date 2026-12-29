// Portail http://house/ : une tuile par outil, filtrée par les droits du compte House Insight
// (mêmes rôles que Campagnes et Inventaire, voir campaigns/access.js).
import crypto from 'node:crypto';
import { canAccessApp, portalOrder } from '../campaigns/applications.js';
import { tabHidden } from '../campaigns/access.js';

const has = (who, perm) => !!who?.permissions?.has?.(perm);

export const PORTAL_APPS = [
  {
    id: 'campagnes', label: 'Campagnes', icon: 'fa-bullhorn', color: '#ea580c',
    description: 'Promotions et remises',
    href: '/campagne', app: 'campaigns',
  },
  {
    id: 'inventaire', label: 'House Store', icon: 'fa-clipboard-check', color: '#00a859',
    description: 'Stock, devis, commandes',
    href: '/inventaire', app: 'store',
  },
  {
    id: 'inventaire-direction', label: 'Inventaire', icon: 'fa-scale-balanced', color: '#2563eb',
    description: 'Compter, demander, valider',
    href: '/inventaire/direction', app: 'inventory',
  },
  {
    id: 'house-insight', label: 'Insight', icon: 'fa-chart-pie', color: '#7c3aed',
    description: 'Ventes, stock, clients',
    // Application complète (prix d'achat, marges) : pas pour l'équipe de vente.
    href: '/app/', app: 'insight',
  },
  {
    id: 'articles', label: 'Articles', icon: 'fa-box-open', color: '#d52678',
    description: 'Fiches et import PDF',
    href: '/articles/', app: 'articles',
  },
  {
    id: 'hflow', label: 'Retrait', icon: 'fa-truck-ramp-box', color: '#0f766e',
    description: 'Préparer et remettre les commandes',
    // Passe par un ticket de connexion (voir createTicketStore) : H-Flow est sur une autre adresse.
    href: '/api/portal/open/hflow', app: 'hflow',
  },
  {
    id: 'hsocial', label: 'Lagora', icon: 'fa-share-nodes', color: '#c7017f',
    description: 'Réseaux sociaux et publicités',
    // Autre adresse (port 4320 / 4321 en https) : la redirection suit le protocole de la page.
    href: '/api/portal/open/hsocial', app: 'hsocial',
  },
  {
    id: 'cadran', label: 'Cadran', icon: 'fa-chart-simple', color: '#2699d6',
    description: 'Rapports et tableaux de bord Sage',
    // Autre adresse (port 4330 / 4331 en https), comme Lagora.
    href: '/api/portal/open/cadran', app: 'cadran',
  },
];

// Tuiles autorisées, dans l'ordre choisi pour le rôle (voir portalOrder).
const orderOf = (who) => portalOrder(who?.role, who?.portalOrder);
const DIRECTION = ['inventory.request', 'inventory.validate', 'inventory.recount', 'inventory.cancel', 'inventory.reject'];
const isDirection = (who) => DIRECTION.some((p) => has(who, p));
// Tuile « Inventaires magasin » : retirée quand l'onglet Inventaire est masqué pour le rôle.
export const appsFor = (who) => PORTAL_APPS.filter((a) => canAccessApp(who, a.app) && !(a.id === 'inventaire-direction' && !isDirection(who) && tabHidden(who, 'inventory')))
  .sort((a, b) => orderOf(who).indexOf(a.app) - orderOf(who).indexOf(b.app))
  .map(({ app, ...a }) => a.id === 'inventaire-direction' && !isDirection(who) ? { ...a, label: 'Inventaires magasin', href: '/inventaire?tab=inventaires' } : a);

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
