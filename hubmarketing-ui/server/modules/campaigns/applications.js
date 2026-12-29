export const APPLICATIONS = [
  { key: 'portal', label: 'Portail', description: 'Accueil et sélecteur des applications' },
  { key: 'campaigns', label: 'Campagnes', description: 'Planification et promotions' },
  { key: 'store', label: 'House Store', description: 'Stock, vente, étiquettes, inventaires et transferts : les onglets se choisissent dans les droits du rôle' },
  // Même application que House Store (partOf) : pas d'accès à cocher à part, seulement une tuile du portail.
  { key: 'inventory', label: 'Inventaire', description: 'Raccourci du portail vers les inventaires de House Store', partOf: 'store' },
  { key: 'insight', label: 'Insight', description: 'Application complète et menus autorisés' },
  { key: 'articles', label: 'Création d’articles', description: 'Fiches fournisseurs, import PDF et préparation Sage 100' },
  { key: 'hflow', label: 'Retrait', description: 'Quai, préparation et remise des commandes' },
  { key: 'hsocial', label: 'Lagora', description: 'Planning des réseaux sociaux, Studio et publicités' },
  { key: 'cadran', label: 'Cadran', description: 'Rapports et tableaux de bord Sage : ventes, marges, achats, stock et comptabilité' },
];
export const APPLICATION_KEYS = APPLICATIONS.map(a => a.key);
// Ordre des tuiles du portail (la première est la plus grande) : choisi par rôle dans l'écran des rôles,
// sinon l'ordre commun, avec Insight en premier pour les gérants.
const PORTAL_ORDER = ['store', 'hflow', 'inventory', 'hsocial', 'articles', 'campaigns', 'insight', 'cadran'];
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
    // Cadran montre les marges et la comptabilité : jamais ouvert d'office, l'administrateur le coche.
    cadran: false,
  };
}
export function effectiveApplications(who) {
  if (!who) return Object.fromEntries(APPLICATION_KEYS.map(k => [k, false]));
  if (who.isAdmin || who.permissions?.has?.('admin')) return Object.fromEntries(APPLICATION_KEYS.map(k => [k, true]));
  return { ...legacyApplications(who), ...applicationFlags(who.applications) };
}
// Menus de Lagora ouverts par chaque droit : noms des écrans de Lagora (public/lagora.html, data-vue).
export const LAGORA_MENUS = { 'lagora.home': 'ensemble', 'lagora.calendar': 'calendrier', 'lagora.studio': 'studio', 'lagora.campaign': 'campagne', 'lagora.ads': 'publicites', 'lagora.ideas': 'idees' };
export function lagoraMenus(who) {
  const rights = new Set(who?.permissions || []); // Set (resolveAccess) ou liste (router.profileFor)
  const all = who?.isAdmin || rights.has('admin');
  return Object.keys(LAGORA_MENUS).filter((p) => all || rights.has(p)).map((p) => LAGORA_MENUS[p]);
}
export const canAccessApp = (who, key) => !!effectiveApplications(who)[key];
