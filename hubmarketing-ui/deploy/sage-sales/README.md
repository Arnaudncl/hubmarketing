# Vente Sage dans Magasin

Le contrôleur joint est la source ajoutée au projet SageStockApi dans Controllers/. Il utilise le processus natif IPMDocument, en mode transactionnel, pour les devis et bons de commande de vente. Aucun INSERT dans F_DOCENTETE/F_DOCLIGNE.

## Livraison

1. Compiler et livrer SageStockApi avec SalesDocumentsController.cs, en conservant sa configuration existante. Le dossier data/sales-requests à côté du service doit être inscriptible et conservé lors des mises à jour : il porte les reçus contre les doubles envois.
2. Déployer House Insight en entier (serveur et pages publiques), pas seulement son interface React.
3. Depuis le serveur, vérifier GET http://127.0.0.1:5300/api/sage/sales/status : ok=true, salesVersion=1 et database identique à House Insight. SAGE_SALES_API_URL peut remplacer SAGE_STOCK_API_URL pour ce connecteur.
4. Ouvrir /inventaire en HTTPS, connecté avec un rôle autorisé. La tuile existante se nomme Magasin et contient Vente. Le droit sales.create est ajouté aux rôles par défaut administrateur, gérant et vendeur ; une révocation ultérieure est conservée.

## Vérifications

Les tests serveur couvrent permissions, isolation par vendeur, brouillons, base de consultation, confirmation Sage et erreurs réseau. tests/magasin-sales.browser.mjs vérifie Edge mobile/bureau avec une API locale simulée (PLAYWRIGHT_MODULE pointe vers Playwright si non installé dans node_modules).

Le 23/10/2026, une instance séparée sur 127.0.0.1:15300, configurée uniquement sur HOUSE_TEST avec synchronisation clients désactivée, a créé le devis NMDE000393 (9 900 XPF) et la commande NMBC001067 (9 405 XPF, remise explicite de 5 %). Client de test 1009967, article 120014, quantité 1, dépôt NO. Le rejeu du même UUID renvoie la même commande. Les pièces ont été relues via les Objets Métiers, avec vérification des lignes, du dépôt et de la remise. Les essais ne modifient pas la configuration du service de production. Les tests navigateur utilisent une API simulée.

Les articles à gammes qui exigent une déclinaison ne sont pas encore pris en charge par la saisie de vente : Sage refuse leur création avec un message explicite. Le premier essai sur l’article 000001 a été refusé avant Process(), sans création de pièce.

## Envoi incertain

Un double clic ou une relance utilise le même UUID. Après une coupure, le connecteur renvoie le reçu précédent quand il existe. Si Process() a commencé sans reçu final, il refuse toute nouvelle création pour cet UUID : rechercher la pièce dans Sage avant intervention. Ne pas supprimer le reçu pour forcer une relance.

La tarification client, la numérotation et les taxes proviennent de Sage. Une remise vide conserve les conditions Sage ; une remise explicite les remplace. Le vendeur Sage doit être sélectionné pour chaque document.

Référence du processus natif Sage : https://fr-kb.sage.com/portal/app/portlets/results/viewsolution.jsp?solutionid=211010160108348&view=print
