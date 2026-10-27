# Création d’articles HOUSE — Sage natif

Application autonome : `http://House/articles/`, via sa tuile du portail et le sélecteur d’outils. Connexion et accès applicatif `articles` communs au portail. Les droits sont revérifiés à chaque demande.

## Utilisation

Le module se suit en cinq étapes affichées en haut de page (étape ouverte surlignée, étapes terminées cochées, prochaine étape « À faire ») : 1 Import, 2 Fiches, 3 Vérification Sage, 4 Création, 5 Bon de commande.

- Les articles sont créés en « PV TTC » (indicateur Sage AR_PrixTTC), sans prix de vente saisi, comme le catalogue existant, et cochés « Publier sur le site marchand » (AR_Publie) ; les deux sont relus après création.
- Le catalogue Sage est déduit de la famille : catalogue le plus fréquent des articles de cette famille dans la base (MEUBUR → MEUBLE › BUREAU). Il reste modifiable ligne par ligne ; un article déjà présent garde son catalogue Sage.
- Étape 5 : bon de commande d’achat Sage (type 12, numérotation habituelle FIBC…) pour toutes les lignes présentes dans Sage, créées ou déjà existantes, avec la quantité et le prix USD de la proforma. Fournisseur, dépôt (par défaut celui du dernier bon de commande) et acheteur choisis dans les listes Sage. Création par les Objets Métiers, confirmation saisie de HOUSE, reçu persistant, aucun renvoi automatique ; « Consulter le dernier bon de commande » lit le reçu sans rien envoyer. Le dernier bon de commande appartient à la base où il a été créé : un bon HOUSE_TEST ne bloque jamais le brouillon HOUSE. « Lignes à commander » propose aussi l’historique des 20 dernières créations du compte dans la base (date, fournisseur, articles, montant, bons déjà passés) : le bon de commande reprend alors les articles créés et relus de cette création, avec leur quantité et leur prix ; un nouveau bon reste possible même si un bon a déjà été passé depuis cette création. Le bon est relu en SQL (type, fournisseur, lignes, quantité).

1. HOUSE_TEST est sélectionnée à chaque ouverture. Chaque base conserve son propre brouillon.
2. Créer les fiches ou importer un document fournisseur (PDF contenant du texte, Excel ou CSV). L’import ouvre le **mapping manuel** : choisir la ligne d’en-tête puis, pour chaque champ (référence fournisseur, désignations, famille, code-barres, dimensions, matière, quantité, prix USD), la colonne du document ou « Ignorer ». L’aperçu surligne les colonnes associées et compte les articles importés. Le mapping est mémorisé par compte pour les documents ayant les mêmes en-têtes. Pour un PDF, « Détection automatique » reste disponible. Les CSV sont lus en UTF-8, sinon en Windows-1252 ; les décimales françaises (10,5) sont acceptées.
3. Les références article sont numériques, sans préfixe : à l’ouverture et à chaque changement de base, le module lit la base choisie et numérote les fiches à partir de la plus grande référence numérique existante + 1, puis +1 par ligne, dans l’ordre du tableau. Une référence saisie à la main est conservée ; vidée, elle reprend la numérotation. Les anciens brouillons HOUSE-000001 sont renumérotés automatiquement.
4. Chaque ligne peut être déplacée (flèches ↑ ↓ ou glisser-déposer par la poignée) et une ligne vide peut être insérée sous n’importe quelle fiche (« + »). La numérotation suit le nouvel ordre. Compléter les désignations, familles, quantités et prix ; valider les fiches. « Excel du brouillon (tout) » exporte toutes les fiches, validées ou non (feuille Brouillon) ; le fichier, complété dans Excel sans renommer les en-têtes, se réimporte par la zone d’import : colonnes reconnues automatiquement, lignes sans référence fournisseur conservées, fiches à valider de nouveau, références renumérotées +1 sauf si « Référence article (conserver) » est associée.
   Vérification dans la base : à l’ouverture, à chaque import ou modification de référence fournisseur (et par « Vérifier les références fournisseurs dans Sage »), une référence fournisseur déjà présente dans F_ARTFOURNISS reprend la référence article, la désignation, la famille, le code-barres et les informations libres de Sage ; la fiche est verrouillée et n’est jamais recréée.
   Propositions : « Proposer des désignations » (ou la baguette d’une ligne) propose trois noms au style du catalogue (majuscules, sans accents, 69 caractères, exemples réels de la famille) via l’assistant du serveur, sinon des propositions locales. Les familles sont proposées sous le champ Famille vide d’après les articles de la base dont la désignation contient les mêmes mots, le premier mot pesant le plus (BUREAU → MEUBUR).
   Informations libres Sage (hors stocks Normandie et Magenta) : DOUANE, TAXE, UNITE PAR COLIS (10 caractères), NB COLIS, Longueur, Profondeur Largeur, Hauteur, Temps de montage, Coloris (69 caractères) et CBM (nombre). Associables dans le mapping, affichables dans le tableau, exportées, écrites à la création puis relues.
   Total : la fenêtre de mapping affiche le total des lignes (quantité × prix) et le total repéré dans le document ; le champ « Total proforma » du brouillon (prérempli à l’import) affiche l’écart au centime. Le total est lu sur une ligne « Total », sinon sous la colonne « Montant ligne USD (proforma) » (montant seul sous la dernière ligne article, comme la proforma GDX), sinon par la somme de cette colonne. Avec cette colonne associée, chaque ligne est rapprochée : quantité × prix ≠ montant proforma est signalé sur la ligne et dans la carte des totaux, avec les lignes absentes de la proforma ; « Afficher ces lignes » ou le filtre « Écart avec la proforma » les isole. La ligne d’en-tête retenue est celle qui reconnaît le plus de colonnes (les remarques fournisseur ne comptent pas).
   Jauge : pendant chaque opération Sage (lecture de la base, contrôle, création, bon de commande), une jauge affiche le pourcentage réel envoyé par le pont (connexion, références lues, article ou ligne en cours) et la durée écoulée.
5. Choisir le fournisseur (« Charger les données Sage » relit la base si nécessaire). Les prix de ce module sont en USD ; la devise USD doit exister dans Sage.
6. Cliquer sur « Contrôler avant création ». Le pont Sage conserve les références du brouillon lorsqu’elles sont libres ; une référence déjà prise est remplacée par la suivante disponible (+1), visible dans la prévisualisation. Les références fournisseurs ou codes-barres déjà présents sont signalés et bloquent le lot ; aucun article existant n’est modifié.
7. Contrôler la liste et confirmer. Pour HOUSE, saisir exactement HOUSE. Seules les fiches validées non encore créées sont envoyées. Les articles confirmés sont verrouillés dans le brouillon et affichent leur référence Sage réelle.

L’opération crée la fiche et le tarif fournisseur via les Objets Métiers, puis relit les valeurs enregistrées. Elle ne crée aucune commande ni mouvement de stock. Le prix fournisseur est enregistré en USD ; aucun prix d’achat local n’est calculé par le module. Les valeurs locales restent déterminées par les réglages Sage.

Les références fournisseurs sont normalisées en majuscules, avec une limite de 18 caractères avant écriture. Référence : [documentation officielle de structure Sage 100](https://fr-kb.sage.com/portal/app/portlets/results/viewdocument.jsp?solutionid=230113095648937), F_ARTFOURNISS.

## Isolation et reçus

L’adaptateur x86 ouvre explicitement CompanyDatabaseName=HOUSE_TEST ou HOUSE dans un processus distinct. Il utilise les paramètres de connexion du connecteur installé et ne modifie jamais sa sélection globale. Magasin et H-Flow conservent leur connexion.

La prévisualisation est conservée côté serveur, liée au compte et valable dix minutes. Le contenu envoyé correspond à cette prévisualisation. Un identifiant unique et un reçu persistant empêchent les doubles créations, y compris après rechargement. « Consulter le dernier résultat Sage » permet de récupérer le résultat. Après une coupure ou une erreur partielle, aucun renvoi automatique ; les mêmes références sont bloquées tant que la demande est incertaine. Vérifier la fiche et son tarif dans Sage avant intervention. Le module ne supprime pas automatiquement de fiches métier.

Brouillons : stockage du navigateur, séparé par compte et base. Demandes et reçus : OFFLINE_CACHE_DIR/article-creation/{requests,receipts}. Conserver ces dossiers lors des sauvegardes et mises à jour. Les PDF restent sur le poste.

## Construction et configuration

Exécuter `deploy/article-creation/build-native.ps1` avant la construction de l’installeur. Le paquet embarque le pont autonome .NET x86 dans resources/article-bridge ; aucune modification du service SageStockApi n’est nécessaire.

Le pont identifie la configuration du processus SageStockApi actif. En absence de processus identifiable, il accepte un emplacement connu unique ; une configuration ambiguë est refusée. HOUSE_ARTICLE_SAGE_CONFIG permet de désigner explicitement le fichier de configuration installé. ARTICLE_SAGE_BRIDGE peut remplacer le chemin du programme. Les secrets Sage ne sont jamais envoyés au navigateur. Le fournisseur Sage doit être Hybrid ou ObjetMetier ; le mode simulé est refusé.

## Vérifications

Tests serveur : `node --test server/modules/article-creation/router.test.js server/modules/portal/apps.test.js server/modules/campaigns/applications.test.js`.

Scénario Edge : `PLAYWRIGHT_MODULE=<installation> node tests/articles.browser.mjs`. API de création simulée pour ces tests ; vrai PDF local pour l’extraction, export Excel/CSV, création UI, fiches verrouillées, reçu après rechargement et confirmation HOUSE.

Test natif réel dans HOUSE_TEST : création puis relecture de la référence technique 953052, tarif fournisseur 13,37 USD, rejeu du même identifiant sans nouveau doublon, suppression contrôlée du tarif et de l’article technique. Aucune écriture dans HOUSE. Le contrôle serveur /api/articles/self-test est réservé à une requête loopback directe, sans en-tête de relais, provenant d’un administrateur ; il est limité à HOUSE_TEST et nettoie seulement ses propres références techniques HI-TEST-.

## Publication vérifiée

Le 26 octobre 2026 à 17 h 07 (Nouméa), la version 1.0.179 a été installée sur PCARNAUD2. Le contrôle lancé par l’installeur depuis le serveur a confirmé : création native de l’article technique 953052 dans HOUSE_TEST, désignation française avec accents, tarif 13,37 USD relu, rejeu sans doublon et suppression du tarif et de l’article technique. Reçu technique : 033fb3ad-ba82-414b-8555-6812d9fee13f. Aucune écriture de test dans HOUSE. L’agent et le contrôle natif annoncent tous deux ok=true.

Le 27 octobre 2026, avec le pont recompilé, le contrôle /self-test demande volontairement la référence 953053 (prochaine + 1) : le pont l’a conservée pour la création, la relecture et le rejeu, puis l’article et le tarif techniques ont été supprimés ; HOUSE_TEST est revenue à la prochaine référence 953052. Reçu technique : 8d89a10b-caa0-4dd3-9e23-6af78639aa87. Aucune écriture dans HOUSE.

Le rapport du serveur est conservé dans Server-H01/house-insight/article-creation-1.0.179-status.json. La version 1.0.179 détecte le connecteur actif installé dans le dossier H-Flow ; elle corrige l’emplacement standard supposé par la version 1.0.178. Les treize tests serveur et le scénario Edge passent.
