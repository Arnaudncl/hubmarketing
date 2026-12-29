// Visite guidée de House Store (/inventaire). Moteur : /portail/tour.js.
// Les étapes dont le bouton n'existe pas pour le compte (Vente, Transfert, Direction…) sont sautées.
(() => {
  const $ = (s) => document.querySelector(s);
  const shown = (el) => !!el && !el.hidden && el.getBoundingClientRect().width > 0;
  // Ouvre un onglet du bas seulement s'il est visible pour ce compte et pas déjà ouvert.
  const tab = (name) => () => {
    const b = $(`.bottomnav button[data-tab="${name}"]`);
    if (shown(b) && !b.classList.contains('on')) b.click();
  };
  let startTab = null;

  const register = () => window.hiTour.register('store', {
    title: 'House Store',
    invite: 'Stock, vente, étiquettes, inventaires : découvrez l’essentiel en une minute.',
    // Prête : l'application est chargée et le compte connecté (pas l'écran de connexion).
    ready: () => shown($('.bottomnav')) && !$('#lgPass') && !/Connexion/.test($('#who')?.textContent || ''),
    onEnd: () => {
      const b = startTab && $(`.bottomnav button[data-tab="${startTab}"]`);
      if (shown(b) && !b.classList.contains('on')) b.click();
      startTab = null;
    },
    steps: [
      {
        title: 'Bienvenue dans House Store',
        text: 'Cette visite vous montre les boutons principaux : <b>Suivant</b> pour avancer, <b>Précédent</b> pour revenir, <b>×</b> ou Échap pour quitter.\nVous pouvez la relancer à tout moment avec le bouton <b>?</b> en haut.',
        before: () => { if (!startTab) startTab = $('.bottomnav button.on')?.dataset.tab || 'stock'; },
      },
      {
        target: '.bottomnav',
        title: 'Les onglets',
        text: 'En bas sur téléphone, à gauche sur ordinateur : <b>Stock</b>, <b>Vente</b>, <b>Étiquettes</b>, <b>Inventaire</b>, <b>Suivi Docs</b>… selon les droits de votre compte. Touchez un onglet pour changer d’écran.',
      },
      {
        target: '#navMore',
        title: 'Plus d’onglets',
        text: 'Sur téléphone, les onglets qui ne tiennent pas dans la barre sont rangés ici. Touchez <b>Plus</b> pour les voir.',
      },
      {
        target: '#q',
        before: tab('stock'),
        title: 'Chercher un article',
        text: 'Tapez une <b>référence</b>, une partie de la <b>désignation</b> ou un <b>code-barres</b>. Les résultats viennent de Sage en direct.',
      },
      {
        target: '[data-act="scan-stock"]',
        before: tab('stock'),
        title: 'Scanner avec la caméra',
        text: 'Sur téléphone ou tablette, ce bouton ouvre la caméra : visez le code-barres de l’étiquette, l’article s’affiche tout seul.',
      },
      {
        target: '#stockFamilies',
        before: tab('stock'),
        title: 'Filtrer par famille',
        text: 'Ces pastilles limitent la liste à une famille d’articles. <b>Tous</b> les réaffiche.',
      },
      {
        target: '#stockDepot',
        before: tab('stock'),
        title: 'Dépôt actif',
        text: 'Choisissez le dépôt qui vous intéresse : il sert de dépôt par défaut pour ajouter un article à la vente.\nCochez <b>En stock</b> à côté pour masquer les articles en rupture.',
      },
      {
        target: '#results .item',
        before: tab('stock'),
        title: 'La fiche article',
        text: 'Pour chaque article : la <b>référence</b>, le <b>prix TTC</b> (barré en rouge s’il y a une promotion) et le <b>stock par dépôt</b>. Un chiffre grisé = rupture dans ce dépôt.\nPour un article à gamme, le détail par <b>coloris</b> s’affiche aussi.',
      },
      {
        target: '#results .item [data-act="add-label"]',
        before: tab('stock'),
        title: 'Imprimer une étiquette',
        text: 'Ajoute l’article au <b>panier d’impression</b>. Choisissez le coloris si l’article en a, puis le nombre d’étiquettes : <b>tout le stock</b> du dépôt ou la quantité de votre choix.',
      },
      {
        target: '#results .item .stock-add',
        before: tab('stock'),
        title: 'Ajouter à la vente',
        text: 'Réglez la quantité avec <b>−</b> / <b>+</b>, puis <b>Ajouter</b> : l’article part dans le panier de vente, avec le dépôt choisi juste au-dessus.',
      },
      {
        target: '#fabSearch',
        title: 'La loupe, partout',
        text: 'Ce bouton rond reste visible sur tous les onglets : il ouvre une recherche rapide d’article sans quitter l’écran en cours.',
      },
      {
        target: '#btnLabels',
        title: 'Le panier d’impression',
        text: 'L’imprimante montre les articles en attente d’étiquette. Touchez-la pour en retirer un, tout effacer, ou ouvrir l’onglet <b>Étiquettes</b> avec <b>Imprimer</b>.',
      },
      {
        target: '#lq',
        before: tab('etiquettes'),
        title: 'Étiquettes : ajouter un article',
        text: 'Tapez une référence, une désignation ou un code-barres, ou scannez avec le bouton à côté.\nPour un article à gamme, scannez le code du <b>coloris</b> ou choisissez-le quand il est demandé : l’étiquette porte le nom du coloris et son propre code-barres.\n<b>Charger une campagne</b> ajoute d’un coup tous ses articles remisés, aux prix de la campagne.',
      },
      {
        target: '.seg-formats',
        before: tab('etiquettes'),
        title: 'Choisir le format',
        text: '<b>Gondole</b>, <b>Réglette</b>, <b>Affiche</b> ou <b>Code-barres</b>. En planche A4, chaque article de la liste peut aussi avoir son propre format.',
      },
      {
        target: '.seg:has([data-act="lmode"])',
        before: tab('etiquettes'),
        title: 'Où imprimer',
        text: '<b>Planche A4</b> pour une feuille à découper, <b>Imprimante étiquettes</b> pour un rouleau.\nLe format Code-barres part toujours sur l’imprimante <b>Godex</b> du magasin.',
      },
      {
        // Liste vide : la bulle se place sur le message « Cherchez un article ».
        target: '.content .item, .content .empty',
        before: tab('etiquettes'),
        title: 'La liste d’étiquettes',
        text: 'Chaque article ajouté apparaît ici : réglez le nombre d’étiquettes avec <b>−</b> / <b>+</b>.\n<b>Dégriffé / Expo</b> applique une remise en % ou en francs et affiche « Dégriffé » ou « Modèle d’expo » sur l’étiquette. Les promotions Sage en cours sont appliquées automatiquement.',
      },
      {
        target: '.print-bar, .content .empty',
        before: tab('etiquettes'),
        title: 'Vérifier et imprimer',
        text: 'Quand la liste contient des articles, le bouton <b>Imprimer</b> apparaît en bas. Pour les codes-barres, <b>Aperçu Godex</b> montre les étiquettes et permet de choisir le prix en cours, le prix standard ou sans prix.\nLes étiquettes envoyées à la Godex sortent ensuite de la liste.',
      },
      {
        target: '#btnSale',
        title: 'Le panier de vente',
        text: 'Le petit chiffre indique le nombre d’articles dans le panier. Touchez pour ouvrir la saisie de vente.',
      },
      {
        target: '#saleClientQuery',
        before: tab('vente'),
        title: 'Vente : le client',
        text: 'Cherchez le client Sage par son <b>nom</b> ou son <b>code</b>, puis touchez-le dans la liste pour le sélectionner.',
      },
      {
        target: '.sale-type-grid',
        before: tab('vente'),
        title: 'Devis ou bon de commande',
        text: 'Choisissez le type de pièce à créer dans Sage : <b>Devis Commercial</b> ou <b>Bon de Commande</b>.',
      },
      {
        target: '[data-sale-field="sellerCode"]',
        before: tab('vente'),
        title: 'Le vendeur',
        text: 'Indiquez le vendeur Sage de la transaction : il apparaîtra sur la pièce.',
      },
      {
        target: '#saleArticleQuery',
        before: tab('vente'),
        title: 'Ajouter des articles ici aussi',
        text: 'Vous pouvez aussi chercher ou scanner un article directement depuis la vente. Une remise laissée vide garde les conditions du client dans Sage.\nEn bas : <b>Enregistrer le brouillon</b> pour reprendre plus tard, ou créer la pièce dans Sage.',
      },
      {
        target: '.bottomnav button[data-tab="inventaires"]',
        title: 'Inventaire',
        text: 'Les <b>demandes d’inventaire de la direction</b> arrivent ici. Vous pouvez aussi faire un <b>comptage libre</b> d’un rayon ou signaler une <b>quantité trouvée en plus</b>.\nLa direction valide toujours avant que le stock Sage change.',
      },
      {
        target: '#btnInventory',
        title: 'La cloche',
        text: 'Un chiffre sur la cloche = des inventaires à compter. Touchez-la pour y aller directement.',
      },
      {
        target: '#navDock',
        title: 'Transfert',
        text: 'Les transferts de marchandise entre dépôts : préparation et réception au quai.',
      },
      {
        target: '.bottomnav button[data-tab="suivi"]',
        title: 'Suivi Docs',
        text: 'L’historique de vos <b>devis et bons de commande</b>, de vos ajouts de quantité et des inventaires, avec leur état dans Sage.',
      },
      {
        target: '#navDirection',
        title: 'Direction',
        text: 'Réservé à la direction : demander des inventaires et valider les comptages avant leur passage dans Sage.',
      },
      {
        target: '.hi-sw-btn',
        title: 'Changer d’outil',
        text: 'Ce bouton ouvre la liste des autres outils House Store auxquels votre compte a accès.',
      },
      {
        target: '[data-tour-start]',
        title: 'C’est terminé !',
        text: 'Retrouvez cette visite à tout moment avec ce bouton <b>?</b>. Bonne vente !',
      },
    ],
  });

  if (window.hiTour) register();
  else addEventListener('DOMContentLoaded', () => window.hiTour && register());
})();
