// Droit exigé par chaque écriture de House Insight (/api/...), contrôlé une seule fois dans server/index.js.
// Les lectures (GET, et POST de consultation) restent ouvertes à tout compte qui a l'application.
export const SYSTEM = 'system'; // réservé aux administrateurs, sans case à cocher

// Exception : lectures sensibles, refusées sans le droit, même à une IP de confiance sans compte.
const READS = [[/^\/sage\/finance(\/|$)/, 'finance.view']];
const readRight = (path) => READS.find(([re]) => re.test(path))?.[1] || null;
const cleanPath = (rawPath) => String(rawPath || '').toLowerCase().replace(/\/+$/, '');

const RULES = [
  // Prix
  ['POST', /^\/sage\/bulk-update-prices$/, 'insight.prices'],
  ['POST', /^\/prestashop\/update-(prices|tax-rule-group)$/, 'insight.prices'],
  // Fiches produits
  ['POST', /^\/prestashop\/sync-product$/, 'insight.products.sync'],
  ['POST', /^\/prestashop\/(sync-technical-features|update-descriptions|update-designation|update-category)$/, 'insight.products.edit'],
  ['POST', /^\/prestashop\/update-publication$/, 'insight.products.publish'],
  ['POST', /^\/prestashop\/delete-product$/, 'insight.products.delete'],
  // Photos
  ['POST', /^\/prestashop\/image\/[^/]+$/, 'insight.photos.add'],
  ['DELETE', /^\/prestashop\/image\//, 'insight.photos.delete'],
  ['POST', /^\/supplier-images\/(assign|config)$/, 'insight.photos.add'],
  ['POST', /^\/template-gen\/upload-presta$/, 'insight.photos.add'],
  // Déclinaisons
  ['POST', /^\/prestashop\/combinations$/, 'insight.combinations.create'],
  ['PUT', /^\/prestashop\/combinations\//, 'insight.combinations.edit'],
  ['POST', /^\/prestashop\/combinations\/[^/]+\/set-default$/, 'insight.combinations.edit'],
  ['DELETE', /^\/prestashop\/combinations\//, 'insight.combinations.delete'],
  // Catégories
  ['POST', /^\/prestashop\/category-active$/, 'insight.categories.active'],
  ['POST', /^\/prestashop\/delete-category$/, 'insight.categories.delete'],
  // Promotions Sage (sync-promotion : reporte une promotion, ou le stock d'une fiche, sur PrestaShop)
  ['POST', /^\/sage\/promotions\/create(-batch)?$/, 'insight.promotions.create'],
  ['POST', /^\/sage\/promotions\/add-refs$/, 'insight.promotions.add'],
  ['POST', /^\/sage\/promotions\/remove-refs(-batch)?$/, 'insight.promotions.remove'],
  ['POST', /^\/prestashop\/sync-promotion$/, ['insight.promotions.create', 'insight.promotions.add', 'insight.promotions.remove', 'insight.products.sync']],
  // Ruptures et rapport d'encaissement
  ['POST', /^\/system\/rupture-exclusions$/, 'insight.exclusions'],
  ['POST', /^\/system\/email-report\/(config|template)$/, 'insight.report.config'],
  ['POST', /^\/system\/email-report\/(send-test|send-now)$/, 'insight.report.send'],
  ['POST', /^\/sage\/encaissement-artifact-push-now$/, 'insight.report.send'],
  // Système : ouverts à tous = connexion, choix de base (contrôlé par sa route), actualisation, aperçu du rapport.
  ['*', /^\/system\/(auth\/.*|sage-db\/session|sync\/trigger|email-report\/preview)$/, null],
  ['*', /^\/system\//, SYSTEM],
  ['*', /^\/autopilot\//, SYSTEM],
  ['*', /^\/template-gen\/config$/, SYSTEM],
];

// -> null (rien d'exigé), SYSTEM, ou la liste des droits dont un seul suffit.
// Express ignore la casse et la barre finale : le contrôle aussi, sinon il se contournerait.
export function requiredRight(method, rawPath) {
  const verb = String(method || '').toUpperCase();
  const path = cleanPath(rawPath);
  if (['GET', 'HEAD', 'OPTIONS'].includes(verb)) {
    const read = verb === 'OPTIONS' ? null : readRight(path);
    return read ? [read] : null;
  }
  const rule = RULES.find(([m, re]) => (m === '*' || m === verb) && re.test(path));
  if (!rule || !rule[2]) return null;
  return rule[2] === SYSTEM ? SYSTEM : [].concat(rule[2]);
}

// profile : campaignsRouter.profileFor(...) ; serverLocal : requête du poste serveur lui-même.
// Sans session (IP de service de confiance), les droits d'un compte ne peuvent pas être vérifiés :
// seul le système est alors refusé, sauf depuis le poste serveur.
export function rightDenied({ method, path, profile = null, serverLocal = false }) {
  const right = requiredRight(method, path);
  if (!right || profile?.isAdmin || (!profile && serverLocal)) return '';
  if (right === SYSTEM) return 'Action système réservée aux administrateurs.';
  if (!profile) return readRight(cleanPath(path)) ? 'Comptabilité : connectez-vous avec un compte autorisé.' : '';
  return right.some((r) => profile.permissions?.includes(r)) ? '' : 'Votre rôle ne permet pas cette action. Demandez le droit à l’administrateur.';
}
