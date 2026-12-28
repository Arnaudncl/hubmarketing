export const APPLICATIONS = [
  { key: 'portal', label: 'Portail', description: 'Accueil et sélecteur des applications' },
  { key: 'campaigns', label: 'Campagnes', description: 'Planification et promotions' },
  { key: 'store', label: 'Magasin', description: 'Stock, vente Sage et étiquettes' },
  { key: 'inventory', label: 'Inventaire', description: 'Comptage, demandes et validation selon les droits détaillés' },
  { key: 'insight', label: 'Insight', description: 'Application complète et menus autorisés' },
  { key: 'articles', label: 'Création d’articles', description: 'Fiches fournisseurs, import PDF et préparation Sage 100' },
  { key: 'hflow', label: 'Retrait', description: 'Quai, préparation et remise des commandes' },
  { key: 'hsocial', label: 'Lagora', description: 'Planning des réseaux sociaux, Studio et publicités' },
];
export const APPLICATION_KEYS = APPLICATIONS.map(a => a.key);
// Ordre des tuiles du portail (la première est la plus grande) : choisi par rôle dans l'écran des rôles,
// sinon l'ordre commun, avec Insight en premier pour les gérants.
const PORTAL_ORDER = ['store', 'hflow', 'inventory', 'hsocial', 'articles', 'campaigns', 'insight'];
export function portalOrder(roleId, chosen) {
  const first = Array.isArray(chosen) ? chosen.filter(k => PORTAL_ORDER.includes(k)) : roleId === 'gerant' ? ['insight'] : [];
  return [...new Set([...first, ...PORTAL_ORDER])];
}
export const HFlowRoles = ['vendeur', 'dock', 'admin'];
export const applicationFlags = (raw) => Object.fromEntries(APPLICATION_KEYS
  .filter(k => typeof raw?.[k] === 'boolean').map(k => [k, raw[k]]));
export function legacyApplications(who) {
  const permissions = who?.permissions instanceof Set ? who.permissions : new Set(who?.permissions || []);
  const has = p => permissions.has(p);
  const storeRole = has('labels.print') && !['planning.create','planning.edit','planning.delete','products.edit','products.remove','discounts.edit','admin'].some(has);
  return {
    portal: true, campaigns: has('view'),
    store: ['inventory.count','labels.print','sales.create','sales.checkout'].some(has),
    inventory: [...permissions].some(p => p.startsWith('inventory.')),
    insight: !storeRole, articles: has('products.edit'), hflow: has('hflow'),
    // H-Social : publication et publicités payantes, pour ceux qui préparent le planning.
    hsocial: has('planning.edit'),
  };
}
export function effectiveApplications(who) {
  if (!who) return Object.fromEntries(APPLICATION_KEYS.map(k => [k, false]));
  if (who.isAdmin || who.permissions?.has?.('admin')) return Object.fromEntries(APPLICATION_KEYS.map(k => [k, true]));
  return { ...legacyApplications(who), ...applicationFlags(who.applications) };
}
export const canAccessApp = (who, key) => !!effectiveApplications(who)[key];
