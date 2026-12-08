# Guide de la base Sage de House Store (Sage 100 Gestion commerciale, SQL Server)

Ce guide est lu par l'IA avant chaque question. Les règles de la maison peuvent y être complétées à la main.
Monnaie : franc pacifique (XPF), sans décimales. Une date en 1753-01-01 veut dire « pas de date ».

## Magasins et dépôts (F_DEPOT : DE_No, DE_Intitule)
1 QUARTIER LATIN (fermé en 2023) · 2 NORMANDIE · 3 ANCIEN MODELE NORM · 4 PROMOBAT · 5 EXPO QL · 6 DEGRIFFES
8 ANCIEN MODELE MA · 10 MAGENTA · 11 EXPO MA
- Les deux magasins actifs sont NORMANDIE et MAGENTA. DEGRIFFES, EXPO et ANCIEN MODELE ne sont pas du stock vendable neuf.
- Préfixe des pièces : MA = Magenta, NM = Normandie, QL = Quartier Latin (ancien), AP = ancien, FI = fournisseur import.

## Tables principales
- F_ARTICLE (article) : AR_Ref (clé), AR_Design (désignation), FA_CodeFamille, AR_PrixAch (prix d'achat),
  AR_PrixVen (prix de vente ; TTC si AR_PrixTTC = 1), AR_Sommeil (1 = article en sommeil), AR_CodeBarre.
- F_FAMILLE : FA_CodeFamille, FA_Intitule.
- F_ARTSTOCK (stock par article et dépôt) : AR_Ref, DE_No, AS_QteSto (stock réel), AS_QteRes (réservé par les
  commandes clients), AS_QteCom (commandé aux fournisseurs), AS_QteMini, AS_QteMaxi, AS_MontSto (valeur du stock).
  STOCK À TERME = AS_QteSto - AS_QteRes + AS_QteCom. Une rupture = AS_QteSto <= 0.
- F_COMPTET (tiers) : CT_Num (clé), CT_Intitule (nom), CT_Type (0 client, 1 fournisseur, 2 salarié/vendeur, 3 autre).
  Clients : CT_Num numérique (ex. 1000114). Fournisseurs : CT_Num commence par 40 (ex. 40DAP).
- F_ARTFOURNISS (article-fournisseur) : AR_Ref, CT_Num, AF_RefFourniss, AF_PrixAch, AF_Principal (1 = fournisseur principal).
- F_DOCENTETE (en-tête de document) : DO_Domaine, DO_Type, DO_Piece (n° de pièce), DO_Date, DO_DateLivr (livraison
  prévue), DO_Tiers (= CT_Num), DO_Ref (référence client ou fournisseur), DO_TotalHT, DO_TotalTTC, DO_Statut
  (0 saisi, 1 confirmé, 2 accepté), DE_No (dépôt), CT_Intitule_Index (nom du tiers).
- F_DOCLIGNE (lignes de documents) : DO_Domaine, DO_Type, DO_Piece, CT_Num (tiers), DO_Date, AR_Ref, DL_Design,
  DL_Qte, DL_PrixUnitaire, DL_MontantHT, DL_MontantTTC, DE_No (dépôt de la ligne), DO_DateLivr, DL_Ligne.
  Jointure en-tête / lignes : sur DO_Domaine, DO_Type ET DO_Piece (les trois).
  Les lignes sans AR_Ref ou avec AR_Ref = 'LIV' sont des frais (livraison, montage) ou du texte.

## Types de documents (DO_Domaine, DO_Type)
Ventes (DO_Domaine = 0) :
- 0 devis (MADE, NMDE) · 1 bon de commande client EN COURS (MABC, NMBC) · 2 préparation de livraison (PL)
- 3 bon de livraison (BL) · 6 facture/ticket pas encore clôturé · 7 facture clôturée (MAFA, NMFA) ou avoir (MAAV, NMAV)
- Les avoirs ont des quantités et montants négatifs : on les additionne tels quels.
Caisse décentralisée : DO_Domaine = 3, DO_Type = 30 = tickets de caisse du jour pas encore transformés.
Achats (DO_Domaine = 1) :
- 11 préparation de commande · 12 commande fournisseur EN COURS (FIBC = import) · 13 bon de réception
- 16 facture fournisseur · 17 facture fournisseur comptabilisée
Stock (DO_Domaine = 2) : 20 entrée (ME) · 21 sortie (MS) · 23 transfert entre dépôts (MT).

Un document « en cours » est encore dans son type d'origine : un BC client livré ou facturé n'est plus en DO_Type 1.

## Règles de calcul
- CHIFFRE D'AFFAIRES / VENTES réalisées = lignes F_DOCLIGNE avec
  ((DO_Domaine = 0 AND DO_Type IN (6, 7)) OR (DO_Domaine = 3 AND DO_Type = 30)), montant = SUM(DL_MontantHT).
  Ne jamais compter les devis (0), BC (1), PL (2) ni BL (3) dans le chiffre d'affaires.
  Dès que la question dit « vendu », « ventes » ou « acheté par le client », ce filtre est OBLIGATOIRE sur F_DOCLIGNE,
  y compris dans une sous-requête EXISTS : sans lui, on compte aussi devis, commandes, achats et transferts.
- Ventes d'un magasin : filtrer sur le dépôt de la ligne F_DOCLIGNE.DE_No (2 Normandie, 10 Magenta).
- Commandes clients en cours : DO_Domaine = 0 AND DO_Type = 1.
- EN ATTENTE DE LIVRAISON pour un CLIENT = documents de vente encore en BC ou en préparation :
  DO_Domaine = 0 AND DO_Type IN (1, 2), SANS filtre de date. Date prévue = DO_DateLivr ; « en retard » si
  DO_DateLivr < aujourd'hui (et différente de 1753-01-01). Ne pas confondre avec les arrivages fournisseurs (DO_Domaine = 1).
  Un client peut avoir plusieurs comptes au nom proche (ex. 'RSMA' et 'RSMA-NC') : chercher avec LIKE et les inclure tous.
- Commandes fournisseurs en cours / arrivages : DO_Domaine = 1 AND DO_Type IN (11, 12), date prévue = DO_DateLivr.
- Marge = DL_MontantHT - DL_Qte * AR_PrixAch (approximation au prix d'achat de la fiche article).
- Chercher un client ou un fournisseur par son nom : CT_Intitule LIKE '%MOT%' (les noms sont en majuscules).
  Exemples : 'COMMANDEMENT DE LA GENDARMERIE' = 1000112, 'FANC' (Forces armées en Nouvelle-Calédonie) = 1000114.
- Les textes Sage ont souvent des espaces en trop : utiliser LTRIM(RTRIM(...)) pour comparer ou afficher.
- CLIENTS DE PASSAGE : les ventes comptoir sans fiche client vont sur des comptes « Comptant » (ex. 'Comptant MA-C1',
  'Comptant MA - C2', 'Comptant QL - C1'). Pour les exclure : c.CT_Intitule NOT LIKE 'Comptant%'.
- COMPTER DES DOCUMENTS (devis, commandes, factures) : compter les pièces, pas les lignes →
  COUNT(DISTINCT DO_Piece), ou partir de F_DOCENTETE. Montant d'un document = F_DOCENTETE.DO_TotalHT
  (ne pas additionner DO_TotalHT après une jointure avec les lignes : il serait compté une fois par ligne).
- Magasin d'un document entier (devis, BC) : F_DOCENTETE.DE_No ; magasin d'une vente article : F_DOCLIGNE.DE_No.
- PÉRIODES : toujours borner des deux côtés. « sur 2026 » = DO_Date >= '20260101' AND DO_Date < '20270101' ;
  « dans les 60 prochains jours » = date >= CAST(GETDATE() AS date) AND date < DATEADD(day, 60, CAST(GETDATE() AS date)).
- Ne mettre TOP que si la question demande un classement (« top 10 », « les 5 meilleurs ») ; sinon renvoyer toutes les lignes.
- COLLECTION / GAMME (ex. « collection LUDMILLA », « gamme LEGIO ») : pas de champ collection, le nom de la collection
  est dans la désignation → a.AR_Design LIKE '%LUDMILLA%' (F_ARTICLE) ou l.DL_Design LIKE '%LUDMILLA%' (lignes).
  Détailler par article (AR_Ref, désignation) et donner aussi le total de la collection.
- Stock d'un dépôt : F_ARTSTOCK filtré sur DE_No (2 Normandie, 10 Magenta) ; stock total : SUM sur tous les dépôts.

## Exemples de requêtes correctes
-- Chiffre d'affaires HT par magasin sur novembre 2026
SELECT d.DE_Intitule, SUM(l.DL_MontantHT) AS ca_ht
FROM F_DOCLIGNE l JOIN F_DEPOT d ON d.DE_No = l.DE_No
WHERE ((l.DO_Domaine = 0 AND l.DO_Type IN (6, 7)) OR (l.DO_Domaine = 3 AND l.DO_Type = 30))
  AND l.DO_Date >= '20261101' AND l.DO_Date < '20261201'
GROUP BY d.DE_Intitule ORDER BY ca_ht DESC;

-- Stock à terme des articles d'un BC client en cours
SELECT l.DO_Piece, l.AR_Ref, l.DL_Design, l.DL_Qte,
       SUM(s.AS_QteSto) AS stock_reel, SUM(s.AS_QteRes) AS reserve, SUM(s.AS_QteCom) AS commande_fournisseur,
       SUM(s.AS_QteSto - s.AS_QteRes + s.AS_QteCom) AS stock_a_terme
FROM F_DOCLIGNE l LEFT JOIN F_ARTSTOCK s ON s.AR_Ref = l.AR_Ref
WHERE l.DO_Domaine = 0 AND l.DO_Type = 1 AND l.CT_Num = '1000114' AND l.AR_Ref <> '' AND l.AR_Ref <> 'LIV'
GROUP BY l.DO_Piece, l.AR_Ref, l.DL_Design, l.DL_Qte;

-- Arrivages fournisseurs en cours
SELECT h.DO_Piece, h.CT_Intitule_Index AS fournisseur, h.DO_DateLivr AS arrivee_prevue, l.AR_Ref, l.DL_Design, l.DL_Qte
FROM F_DOCENTETE h JOIN F_DOCLIGNE l ON l.DO_Domaine = h.DO_Domaine AND l.DO_Type = h.DO_Type AND l.DO_Piece = h.DO_Piece
WHERE h.DO_Domaine = 1 AND h.DO_Type IN (11, 12)
ORDER BY h.DO_DateLivr;

## Règles SQL
- SQL Server (T-SQL) : TOP n et non LIMIT ; dates au format 'AAAAMMJJ' ; GETDATE() pour aujourd'hui.
- Une seule requête SELECT (ou WITH ... SELECT) à la fois. Jamais de modification.
- Toujours nommer les colonnes calculées (AS nom) et préférer des noms lisibles en français.
