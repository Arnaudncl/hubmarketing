# Accès aux applications et rôles

Dans House Insight > Profils > Comptes et profils :
1. Ouvrir « Rôles et accès aux applications ».
2. Créer un rôle ou dupliquer un rôle existant.
3. Choisir Portail, Campagnes, Magasin, Inventaire, House Insight et H-Flow.
4. Vérifier les « Actions autorisées » (vente Sage, comptage, demandes, validation, administration…).
5. Attribuer le rôle à chaque compte. Les sélecteurs « Accès aux applications » du compte permettent d’hériter, autoriser ou refuser individuellement.
6. Enregistrer. Les sessions relisent les droits côté serveur ; les tuiles seules ne déterminent pas l’autorisation.

Activer Inventaire sur un nouveau rôle ajoute le droit de comptage s’il n’a aucun droit d’inventaire. Activer Campagnes ajoute le droit de consultation. Les opérations Magasin (transmission Sage, étiquettes) se choisissent dans les actions autorisées. Les rôles administrateurs gardent tous les accès. Un rôle utilisé ne peut pas être supprimé ; réattribuer ses comptes d’abord.

Les accès historiques sont migrés à partir des anciens droits. Les anciens écrans de gestion préservent les nouveaux accès et les exceptions individuelles. Les comptes et mots de passe existants sont conservés.

Pour H-Flow, choisir également le profil vendeur, quai/préparation ou administrateur. Le déploiement House Insight doit précéder l’activation des sources deploy/hflow-access ; le redémarrage de H-Flow reste nécessaire. Les comptes autonomes H-Flow sans correspondance House Insight restent administrés dans H-Flow.

## Vérifications du 23/10/2026

- 86 tests serveur : réussis.
- Compilation Vite : réussie (avertissement de taille des bundles déjà présents).
- Edge : création d’un rôle, attribution à un compte, exception individuelle, sauvegarde API et rechargement ; bureau et mobile sans débordement.
- Magasin : navigation, panier, brouillon, transmission simulée, suivi et mouvements réduits sur mobile/bureau.
- Création native dans HOUSE_TEST : devis NMDE000393 et commande NMBC001067, dépôt NO, article 120014, quantité 1, remise 5 % sur la commande. Rejeu idempotent et relecture native des pièces réussis. Aucune écriture dans HOUSE.
- Instance Sage de test arrêtée. Aucun déploiement ni redémarrage du service H-Flow réalisé pour cette livraison.
- Limite : les articles à gammes exigeant une déclinaison ne sont pas encore proposés avec choix de gamme dans Vente. Sage refuse ces lignes sans créer la pièce dans le scénario testé.

## Livraison active 1.0.171

Le 23/10/2026 à 15:08 (Nouméa), House Insight 1.0.171 a été installé par son agent sur PCARNAUD2. Le connecteur Sage et H-Flow ont été mis à jour puis redémarrés via leurs tâches existantes. Le connecteur annonce salesVersion=1 et Magasin confirme ok=true ; la base habituelle HOUSE a été conservée. Les sauvegardes sont dans Server-H01/house-insight/backups/applications-1.0.171-20261023-150742. L’agent de déploiement original a été restauré après cette opération unique.

Le serveur actif H-Flow est dans C:/Users/amat.arnaud/Documents/H-FLOW, avec PORT=80, et diffère de la copie aa_disk/H-FLOW. deploy/hflow-active contient les fichiers livrés adaptés à cette version, qui conservent la console, les courriels, les codes quai et les fonctions existantes. Le profil vendeur y donne une consultation ; les écritures restent réservées au quai et aux administrateurs. Le connecteur Sage livré a été recompilé depuis les sources de ce serveur avec ajout de SalesDocumentsController, sans remplacement de sa configuration.

Vérifications après redémarrage : http://house/ affiche le portail sans redirection ; /inventaire sert Magasin et Vente ; https://192.168.20.64:4443/portail répond 200 ; /api/health H-Flow répond ok ; la route SSO refuse un ticket invalide avec 401. Aucune pièce Sage n’a été créée dans HOUSE pendant ce déploiement.
