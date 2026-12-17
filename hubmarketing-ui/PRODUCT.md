# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Navigateur sur PC et téléphone, plus l'application de bureau Electron sur les postes House Store. Mobile web compris (< 768 px).

## Users

- **Arnaud** : administrateur, marketing et développeur interne. Il pilote le catalogue, les campagnes, les réglages et les droits. Surtout sur PC.
- **Les 2 gérants** : ils doivent pouvoir utiliser House Insight seuls, sans connaissance technique. Ils suivent les ventes, le stock, la marge et les campagnes, et décident à partir de ces chiffres.

Pas encore confirmés comme utilisateurs de l'app principale : les vendeurs, les dockers et le comptable. Les pages autonomes (inventaire, encaissement, DOCK) les concernent, mais elles ne définissent pas le public de House Insight.

## Product Purpose

House Insight est l'outil interne de House Store (magasin de meubles et de décoration, Nouvelle-Calédonie). Il rassemble dans un seul écran ce qui est aujourd'hui dispersé entre Sage, PrestaShop et Excel : catalogue, stock, ventes, marge, synchronisation du site, campagnes marketing.

Il a réussi quand :
- **Un seul outil.** Les gérants n'ouvrent plus Sage, PrestaShop ou Excel pour décider.
- **Décider vite.** Ruptures, surstock, rotation et marge se lisent en moins d'une minute le matin.
- **Campagnes de bout en bout.** Planification → table de décision → génération IA → publication → bilan, sans ressaisie.

## Positioning

C'est un outil maison, construit sur les données réelles de House Store : bases Sage (HOUSE, HOUSE_REPORTING) via SageStockApi, et boutique PrestaShop. Ses règles métier sont celles du magasin, sans logiciel générique entre les deux. Par exemple :
- rotation = ventes des 3 derniers mois ÷ stock actuel ;
- stock = somme des 3 dépôts ;
- alerte marge à 30 %.

## Operating Context

- Serveur central PCARNAUD3 (192.168.21.90), API sur :4000, HTTPS sur :4443 (`outils.house-store.com`, certificat de l'autorité locale House Store).
- Connexion par code, mot de passe Windows ou passkey (empreinte).
- Postes en magasin et au bureau, Wi-Fi magasin (VLAN UniFi). Le réseau peut être lent : les chiffres arrivent par étapes.
- La planification marketing vit dans le calendrier Outlook / Microsoft 365.
- Publication vers les réseaux sociaux (Metricool / Postiz), le site PrestaShop et les étiquettes en magasin.

## Capabilities and Constraints

- Modules : Accueil (pilotage), Catalogue, fiches produit, Achats et commandes fournisseurs, Ventes et encaissement du jour, Promotions, Campagnes, Studio visuel, Images (import zip fournisseurs), Étiquettes, Messagerie interne, Profils et droits.
- **Sage est la production.** Toute écriture dans Sage passe par une validation humaine. Les tests se font sur une base de test ou un mock, jamais sur HOUSE.
- **Droits.** Les gérants préparent les campagnes (étapes 1 à 3), mais ne créent pas les promotions dans Sage et PrestaShop. L'admin gère les utilisateurs et les rôles. Les droits sont appliqués côté serveur.
- **IA.** Elle ne fixe jamais un prix : les prix viennent de la table de décision. Les visuels utilisent les vraies photos produit. Chaque sortie de l'IA est validée avant publication.
- **Langue.** Toute l'interface est en français. Pas de jargon de développeur visible.
- **Monnaie.** Francs CFP (F), montants entiers.
- Terminologie : réf. (référence article Sage), réf. fournisseur, dépôt, rupture, rotation, CMUP, TGC, remise, prix TTC, BL, devis, BC, facture, règlement.

## Brand Commitments

- Nom : **House Store**, outil **House Insight**. Logo « House. ». Signature « Bien chez nous, bien chez vous. »
- Charte officielle : blanc, noir `#231F20` et les couleurs de famille de produits (jaune `#FBBA00`, turquoise `#00A8BE`, rouge `#E30613`, bleu `#2699D6`, vert `#95C11F`, magenta `#C7017F`, violet `#6859A3`).
- Polices de la charte : Futura et Lubalin, remplacées à l'écran par Jost et Roboto Slab.
- Ton : direct, clair, compréhensible par un gérant non technique.

## Evidence on Hand

- Données réelles : catalogue (environ 4 200 références), ventes, stock, marges, issues de Sage et HOUSE_REPORTING.
- Pictogrammes de familles de produits : canapé, lampe, rangement, verres, commode, lit, bureau, fauteuil, table.
- Photos produit réelles (import zip fournisseurs).
- Aucun témoignage, chiffre de gain ou benchmark n'existe : n'en inventer aucun.

## Product Principles

1. **Une décision, un écran.** Chaque vue répond à une question de gérant (quoi commander, quoi solder, que vaut ma marge) avant de montrer des détails.
2. **La vérité vient de Sage.** Un chiffre affiché dit d'où il vient et sur quel périmètre (toutes références, ou filtres actifs). Pendant le chargement, on affiche « — », jamais un faux zéro.
3. **L'humain valide.** Rien n'est écrit dans Sage ni publié sans validation explicite.
4. **Pas de jargon.** Libellés métier en français. Les détails techniques restent dans les journaux, pas dans l'interface.

## Accessibility & Inclusion

Viser WCAG 2.2 AA :
- contraste du texte 4,5:1 (3:1 pour les grands textes) ;
- état jamais signalé par la seule couleur ;
- focus clavier visible ;
- cibles d'au moins 24 px, 44 px sur téléphone ;
- `prefers-reduced-motion` respecté.

Aucun besoin particulier connu à ce jour.
