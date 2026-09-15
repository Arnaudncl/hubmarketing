# Changelog

Toutes les modifications notables du projet House Insight (hubmarketing-ui) sont consignées ici.

Format inspiré de [Keep a Changelog](https://keepachangelog.com/fr/1.0.0/).

## [Non publié]

### 2026-08-05

#### Ajouté
- **Fiabilisation du supervisor** (`server/supervisor.js`) :
  - Auto-redémarrage du backend et de l'UI en cas de crash (plafonné à 5 tentatives / 5 min pour éviter une boucle infinie).
  - Détection des blocages réels (processus vivant mais ne répondant plus en HTTP) via un health-check périodique (toutes les 20s), avec redémarrage forcé après 3 échecs consécutifs.
  - Démarrage automatique du backend + UI au lancement du supervisor (`SUPERVISOR_AUTOSTART`, activé par défaut).
  - Logs de crash dédiés : `logs/api-supervised-{out,err}.log` et `logs/ui-supervised-{out,err}.log`.
  - Exposition des diagnostics (dernière erreur, nombre de tentatives, auto-restart désactivé) dans `/api/supervisor/status` et dans l'interface de contrôle (`Supervisor-Control-GUI` / page web du supervisor) — corrige le cas où la console affichait "UI + BACKEND EN LIGNE" alors que le backend était en fait planté.
- **Création automatique de fiche PrestaShop** depuis le modal "Sans description" : génère la description IA puis crée directement la fiche produit sur PrestaShop (bouton "Créer sur PrestaShop", en masse ou ligne par ligne) pour les produits issus de Sage jamais créés sur Presta.
- **Filtres et sélection multiple** dans le modal "Sans description" : filtres par stock, statut publié, statut "description générée", plus cases à cocher (sélection individuelle + tout sélectionner).
- **Persistance des descriptions générées par IA** dans le localStorage, pour qu'elles survivent à un rechargement de page.
- **Deep-link commande d'achat → fiche produit** : clic sur "Ouvrir" dans le dashboard ouvre directement le bon document d'achat (au lieu d'un document au hasard) ; clic sur la désignation d'une ligne ouvre la fiche article correspondante.

#### Corrigé
- Corruption mojibake (double encodage UTF-8) dans `src/App.jsx` empêchant la compilation Vite/Babel.
- Erreur HTTP 500 sur le portail de connexion.
- `Supervisor-Control-GUI.ps1` : erreur de syntaxe PowerShell (`||` invalide) faisant planter le script.
- Filtre "Nouveau" toujours à 0 : la date de première réception en stock (`firstArrivalAt`) remontait parfois la valeur sentinelle SQL Server `1753-01-01` (date minimale du type DATETIME) au lieu de `NULL`, faussant le calcul. La requête `/api/sage/first-arrivals` encapsule maintenant chaque colonne de date avec `NULLIF(..., '1753-01-01')`.
- KPI "Sans description" : les fiches issues de Sage mais jamais créées sur PrestaShop sont maintenant comptées comme "sans description".
- Bouton "Envoyer la sélection vers PrestaShop" : ne faisait plus rien silencieusement quand la sélection contenait uniquement des produits non créés sur Presta ; affiche maintenant un message explicite et calcule correctement le nombre d'éléments éligibles.
- Bug de réconciliation React (clés dupliquées) provoquant l'affichage de lignes obsolètes dans le tableau des commandes.
- Condition de course sur le deep-link commande d'achat qui réinitialisait la sélection avant la fin du chargement des données.

### Antérieur (non daté précisément)
- Mise en place initiale de l'application (React/Vite + backend Express connecté à Sage/SQL Server et PrestaShop), du supervisor et de la console de pilotage.

---

## Comment mettre à jour ce fichier

- Ajouter une nouvelle entrée sous `[Non publié]` avec la date du jour dès qu'un changement notable est livré (fonctionnalité, correctif, changement de comportement).
- Regrouper par catégorie : **Ajouté**, **Modifié**, **Corrigé**, **Supprimé**, **Sécurité**.
- Rester concis : une ligne par changement, orientée "quoi" + "pourquoi" si non évident.
