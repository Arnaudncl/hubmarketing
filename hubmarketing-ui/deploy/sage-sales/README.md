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

## Facture et règlements de caisse

SalesInvoicesController.cs ajoute POST /api/sage/sales/invoices : une facture et ses règlements, par CreateProcess_Document et CreateProcess_ReglerEcheances. Ce contrôleur n'est pas encore livré ni appelé par la caisse.

- Une carte en plusieurs fois donne un règlement par échéance en mode « CB Différé », journal CBDIFF, comme les ventes déjà présentes dans Sage.
- Modes et journaux par défaut (Magenta) : CB/CAMACB, Espèces/CAMAES, Chèque/CAMACH, Virement/SG, modifiables par Checkout:Modes:<mode>:Reglement et :Journal. La souche vient du dépôt de la première ligne (MGT = 3, NO = 2, modifiable par Checkout:SoucheByDepot:<code>), et un dépôt sans souche déclarée est refusé. Elle doit être posée avant le dépôt. Sage écrit le numéro de la pièce dans le compteur de la souche (F_DOCCURRENTPIECE) : une souche incohérente avec le dépôt décale toute la numérotation suivante. Le journal des virements reste à confirmer.
- Type « BC » : bon de commande avec acompte facultatif et partiel, créé par document.FactoryDocumentAcompte. Sage refuse IPMReglerEcheances sur une commande (« L'échéance doit provenir d'une facture »). Sage crée le règlement, avec RG_TypeReg = 1, le libellé « Acompte <client> <pièce> » et le journal du mode, comme les acomptes existants.
- POST /api/sage/sales/invoices/from-order : solde d'une commande. Passage en « À préparer » (exigé par Sage), facture de destination, transformation à la date de la vente, puis règlement du reste. Montant différent du reste attendu : refus avant transformation, reason « gap ».
- Sage ne refuse pas un stock insuffisant à la transformation : il facture ce qu'il peut et laisse le reste en commande. Le contrôleur compare donc le stock réel avant (reason « stock ») et le total après (revue manuelle, aucun règlement).
- DO_MontantRegle ne compte pas les acomptes, y compris sur les factures existantes : c'est le comportement normal de Sage.
- Les reçus de data/sales-invoice-requests portent l'étape atteinte : à conserver lors des mises à jour.
- Une relance reprend après la dernière étape confirmée. Si le statut est « creating » ou « settling », elle est refusée : vérifier Sage, car un règlement peut déjà être enregistré sans être imputé.

Le 05/11/2026, une instance séparée sur 127.0.0.1:15300, configurée uniquement sur HOUSE_TEST, a créé NMFA001346 (avant le réglage de la souche), MAFA036332, MAFA036333, MAFA036334 et MAFA036335 avec le client 1009967, l'article 120014 et le dépôt MGT, puis relu les pièces en base. La production est restée inchangée.

Le même jour, sur la même instance : MABC011174 avec 3 000 F en espèces et 2 × 1 000 F en CB Différé, transformée par une route de test en NMFA001349 ; les 3 acomptes ont suivi la facture dans F_REGLECH. Commandes sans acompte ou en revue manuelle : MABC011172, MABC011173. Factures : NMFA001347 (souche forcée, avant correction), NMFA001348. MABC011171 et le règlement non imputé RC000206382 (3 000 F) restent d'un premier essai refusé par Sage. Solde : MABC011187 avec 2 000 F d'acompte donne MAFA036338, avec acompte et règlement sur la facture ; également PNF, solde nul, date de la veille, rejeu, montant faux et stock insuffisant.

Compteur de HOUSE_TEST : un essai avec la souche 3 sur le dépôt Normandie (NMFA001347) a pollué le compteur de la souche 3. Les factures NMFA001349 à NMFA001366 en souche 3 en résultent, et NMFA001354 est une facture partielle de l'essai de stock. Le compteur de la souche 3 a été rétabli par MAFA036336. Celui de la souche 2 est resté à NMFA001349, alors que les numéros suivants existent déjà en souche 3 : à corriger avant tout essai en souche 2, non vérifiée avec cette version.

Stock insuffisant : Sage refuse la facture alors que la vente hors ligne est déjà encaissée. Décision du 05/11/2026 : correction manuelle. Le connecteur répond 400 avec reason « stock », sans créer de pièce ; la caisse conserve la vente et la signale, une personne corrige le stock dans Sage puis relance avec le même identifiant.

Limite constatée : les champs ticket, caisse et caissier de Sage Caisse ne sont pas renseignés sur ces règlements : l'effet sur les clôtures de caisse reste à vérifier.

Attention pour un essai : compiler vers le dossier de test recopie appsettings.json du projet, qui vise HOUSE. Exclure appsettings*.json de la copie et vérifier la base avant de démarrer. L'utilisateur saisit le mot de passe Sage de test dans un appsettings.Production.json séparé, et le dossier est supprimé après les essais.

## Envoi incertain

Un double clic ou une relance utilise le même UUID. Après une coupure, le connecteur renvoie le reçu précédent quand il existe. Si Process() a commencé sans reçu final, il refuse toute nouvelle création pour cet UUID : rechercher la pièce dans Sage avant intervention. Ne pas supprimer le reçu pour forcer une relance.

Numérotation des devis et bons de commande : souche du dépôt de la première ligne (même table que la caisse, MGT = 3, NO = 2, Checkout:SoucheByDepot:<code>), Magenta pour un dépôt sans souche. Dans Magasin, le dépôt proposé par défaut est Magenta.

La tarification client, la numérotation et les taxes proviennent de Sage. Une remise vide conserve les conditions Sage ; une remise explicite les remplace. Le vendeur Sage doit être sélectionné pour chaque document.

Référence du processus natif Sage : https://fr-kb.sage.com/portal/app/portlets/results/viewsolution.jsp?solutionid=211010160108348&view=print
