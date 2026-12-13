---
name: House Insight
description: Outil interne de House Store — pilotage, catalogue et campagnes aux couleurs de la charte House.
colors:
  house-black: "#231F20"
  house-yellow: "#FBBA00"
  paper-white: "#FFFFFF"
  cream-floor: "#F5F1ED"
  cream-shade: "#ECE6E1"
  linen: "#F4F1EC"
  ink-muted: "#5B6670"
  rule-line: "rgba(35,31,32,0.08)"
  status-error: "#C4050F"
  status-warning: "#A6520F"
  status-ok: "#13784B"
  family-red: "#E30613"
  family-turquoise: "#00A8BE"
  family-blue: "#2699D6"
  family-green: "#95C11F"
  family-pink: "#C7017F"
  family-purple: "#6859A3"
typography:
  display:
    fontFamily: "'Roboto Slab', Georgia, serif"
    fontSize: "24px"
    fontWeight: 900
    lineHeight: 1.1
  headline:
    fontFamily: "'Roboto Slab', Georgia, serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.2
  kpi:
    fontFamily: "'Roboto Slab', Georgia, serif"
    fontSize: "34px"
    fontWeight: 900
    lineHeight: 1
    fontFeature: "'tnum'"
  title:
    fontFamily: "Jost, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 700
    lineHeight: 1.3
  body:
    fontFamily: "Jost, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Jost, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "0.08em"
  mono:
    fontFamily: "'DM Mono', ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: "8px"
  md: "12px"
  lg: "20px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  xxl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.house-black}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "#000000"
  button-action:
    backgroundColor: "{colors.house-yellow}"
    textColor: "{colors.house-black}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "36px"
  button-secondary:
    backgroundColor: "{colors.paper-white}"
    textColor: "{colors.house-black}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "36px"
  card:
    backgroundColor: "{colors.paper-white}"
    textColor: "{colors.house-black}"
    rounded: "{rounded.md}"
    padding: "16px"
  shell-header:
    backgroundColor: "{colors.house-black}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.lg}"
    padding: "12px 16px 12px 24px"
  header-chip:
    backgroundColor: "rgba(255,255,255,0.06)"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "36px"
  input-search:
    backgroundColor: "rgba(255,255,255,0.08)"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.pill}"
    height: "40px"
---

# Design System: House Insight

## Overview

**Creative North Star: "La réserve du magasin"**

House Insight ressemble à l'arrière-boutique de House Store un jour où tout est bien rangé. Le sol est crème et chaud. Les surfaces de travail sont blanches, les étiquettes noires, et les chiffres se lisent du premier coup d'œil, comme une étiquette de prix sur un meuble. Le noir House porte la structure (bandeau, titres, boutons principaux). Le jaune House ne sert qu'à ce qui demande d'agir ou à ce qui est sélectionné.

Chaque module a sa couleur de famille, comme chaque rayon a son pictogramme dans le magasin. C'est un repère d'orientation, pas une décoration : la couleur marque l'icône du module et son entrée dans la navigation, jamais le texte courant ni les boutons. Le rouge, l'ambre et le vert ont un autre rôle : ils disent l'état d'un chiffre (rupture, attention, OK), toujours accompagnés d'un mot ou d'un signe.

Ce qu'on rejette :
- le back-office générique bleu ardoise et cyan, qui est l'ancien design-system de type PrestaShop ;
- le marine et l'or ;
- l'indigo de framework ;
- les dégradés décoratifs ;
- les cartes posées dans d'autres cartes ;
- les textes de développeur visibles à l'écran.

**Key Characteristics:**
- Sol crème, surfaces blanches plates, bordures fines (1 px), ombre seulement pour ce qui flotte.
- Noir House pour la structure, jaune House pour l'action et la sélection.
- Une couleur de famille par module, limitée à son icône et à sa navigation.
- Titres et chiffres clés en slab (Roboto Slab), interface en Jost, références en DM Mono.
- Français métier, aucun jargon technique.

## Colors

Une palette de charte : noir et blanc pour la structure, jaune pour l'action, sept couleurs de famille pour s'orienter, trois couleurs d'état pour juger un chiffre.

### Primary
- **Noir House** (#231F20) : bandeau d'en-tête, titres, boutons principaux, élément actif du rail, période sélectionnée.
- **Jaune House** (#FBBA00) : action à faire, focus clavier, icône du module actif sur fond noir, bordure de recherche active. Toujours du texte noir dessus. Jamais de texte jaune sur fond blanc.

### Neutral
- **Blanc papier** (#FFFFFF) : cartes, tableaux, panneaux.
- **Sol crème** (#F5F1ED → #ECE6E1) : fond de l'app sur ordinateur (léger dégradé vertical, le seul autorisé).
- **Lin** (#F4F1EC) : fond d'icône au repos, ligne sélectionnée, survol.
- **Encre atténuée** (#5B6670) : texte secondaire (contraste AA sur blanc et sur crème).
- **Trait** (rgba(35,31,32,0.08)) : bordures de cartes et séparateurs.

### Family colours (une par module)
- **Rouge famille** (#E30613), **Turquoise** (#00A8BE), **Bleu** (#2699D6), **Vert** (#95C11F), **Magenta** (#C7017F), **Violet** (#6859A3), plus le **Jaune House**. L'association module → couleur est définie à un seul endroit, `HOUSE_MODULE_META` dans `src/App.jsx`.

### Status
- **Erreur / rupture** (#C4050F en texte, #E30613 en pastille).
- **Attention** (#A6520F en texte, #F2994A en pastille).
- **OK** (#13784B en texte, #21B573 en pastille).

### Named Rules
**The Ink-On Rule.** Une couleur de la charte utilisée comme texte sur fond clair passe par `inkOn()`, qui en donne une version foncée (le vert #95C11F devient #557010). Sur fond sombre, elle passe par `inkOnDark()`. Une couleur claire brute n'est jamais utilisée pour du texte.

**The One Accent Rule.** Un écran a un seul accent d'action : le jaune House. Le bleu, le cyan et l'indigo ne servent jamais pour un bouton ou une sélection.

**The Wayfinding Rule.** La couleur de famille d'un module apparaît sur son icône (pastille teintée à 8 %, pictogramme foncé via `inkOn()`) et dans sa navigation. Elle n'apparaît jamais sur un bouton, un paragraphe ou un chiffre.

## Typography

**Display Font:** Roboto Slab (repli Georgia), qui remplace Lubalin à l'écran : titres de vue et grands chiffres, avec l'aplomb du logo « House. ».
**Body Font:** Jost (repli system-ui), qui remplace Futura : toute l'interface.
**Label/Mono Font:** DM Mono : références articles, codes et numéros de pièce uniquement.

### Hierarchy
- **Display** (900, 24px, 1.1) : un seul titre de vue par écran (`h1` dans le bandeau noir).
- **Headline** (700, 18px, 1.2) : titres de section (« Pilotage · 30 jours »).
- **KPI** (900, 34px, 1, chiffres tabulaires) : chiffre principal d'une carte.
- **Title** (700, 14px, 1.3) : titre de carte, entrée de navigation.
- **Body** (400, 13px, 1.5) : texte courant et cellules de tableau.
- **Label** (700, 11px, capitales, interlettrage 0.08em) : intitulés de KPI et en-têtes de colonnes. 11px minimum.
- **Mono** (500, 12px) : réf., réf. fournisseur, n° de pièce.

**The Eleven Rule.** Aucun texte utile sous 11px. Le 10px est réservé aux pastilles de compteur.

## Layout

- Grille d'espacement de 4px : 4 / 8 / 12 / 16 / 24 / 32.
- Ordinateur : rail de navigation à gauche (repliable en icônes), bandeau noir sur une ligne (titre, état de l'API, synchronisation, 4 compteurs), puis le contenu.
- Barre du haut noire : 72px sur ordinateur, 52px sur téléphone (`--topbar-h`).
- Téléphone (< 768px) : barre d'onglets en bas, cartes KPI en carrousel horizontal, filtres repliés.
- Densité moyenne : on doit pouvoir lire une carte sans la survoler.

## Elevation & Depth

Plat, avec des niveaux de ton : le sol crème, puis la carte blanche à bordure 1px. Pas d'ombre au repos.

**Shadow Vocabulary**
- **Flottant** (`0 16px 42px rgba(0,0,0,.24)`) : menus déroulants, résultats de recherche, infobulles.
- **Fenêtre** (`0 25px 60px rgba(0,0,0,.35)`) : fenêtres modales.

**The No Nesting Rule.** Une carte ne contient jamais une autre carte. À l'intérieur d'une carte, on sépare avec un trait, un fond lin ou de l'espace.

## Shapes

- Petits contrôles et badges : 8px.
- Cartes, puces de l'en-tête, tuiles d'icône : 12px.
- Bandeau d'en-tête et grands panneaux : 20px.
- Boutons, champs de recherche, filtres de période et compteurs : pilule (999px).
- Bordures : 1px, couleur Trait. La bordure d'une barre latérale n'est jamais utilisée seule comme accent sur une carte arrondie.

## Components

### Buttons
Pilules franches, 36px de haut (40px sur téléphone, 44px visé).
- **Principal :** fond Noir House, texte blanc. Survol : noir pur.
- **Action :** fond Jaune House, texte Noir House. C'est l'unique appel à agir de la vue.
- **Secondaire :** fond blanc, bordure Trait, texte Noir House.
- **Sélection** (période, onglet) : fond Noir House, texte blanc, `aria-pressed`.
- **Focus :** contour jaune House de 2px, décalé de 2px.
- **Désactivé :** opacité 0.5, avec un libellé qui dit pourquoi.

### Cards
Blanches, coins de 12px, bordure Trait, pas d'ombre, 16px de marge intérieure. Les cartes KPI sombres de l'Accueil (fond #111) sont la seule exception de surface sombre, réservée aux chiffres de tête.

### Shell header
Bandeau Noir House aux coins de 20px :
- un titre `h1` en slab 24px ;
- des puces d'état de 36px (« API en ligne », « Synchroniser ») ;
- 4 compteurs, avec une mention de périmètre (« Toutes réf., sans filtre »).

### Navigation rail
Une entrée par module :
- au repos, une tuile d'icône teintée de la couleur du module, avec le pictogramme foncé ;
- l'entrée active est sur fond Noir House, avec l'icône en jaune ;
- chaque entrée a un `aria-label`, et l'infobulle s'affiche au focus après 0,35 s.

### Inputs
- Recherche globale : pilule de 40px, sur le noir de la barre du haut, bordure jaune au focus.
- Champs de formulaire : 36px, coins de 8px, libellé visible obligatoire.

### Status chip
Pastille de 8px, plus le mot (« connecté », « Retard », « Prévu »). L'état n'est jamais porté par la couleur seule.

### Boot screen
Après la connexion : une scène animée en SVG (étagère, carton, fauteuil) sur fond Noir House, une barre de progression et une légende. Une version fixe s'affiche si `prefers-reduced-motion` est actif.

## Do's and Don'ts

### Do:
- **Do** utiliser le Noir House (#231F20) pour la structure et les boutons principaux, et le Jaune House (#FBBA00) avec du texte noir pour l'unique action de la vue.
- **Do** faire passer toute couleur de charte utilisée en texte par `inkOn()` ou `inkOnDark()`.
- **Do** afficher « — » pendant un chargement, jamais 0.
- **Do** indiquer le périmètre d'un chiffre (toutes références, ou filtres actifs).
- **Do** garder un seul `h1` par vue, dans le bandeau.
- **Do** utiliser la couleur de famille d'un module seulement sur son icône et sa navigation.

### Don't:
- **Don't** utiliser l'indigo #4F46E5, le cyan #25B9D7 ou le bleu #1677FF comme accent.
- **Don't** charger Inter, Montserrat ou Open Sans.
- **Don't** écrire de texte utile sous 11px.
- **Don't** poser une carte dans une carte.
- **Don't** mettre de texte jaune ou vert clair sur fond blanc.
- **Don't** laisser à l'écran une phrase destinée au développeur (« inspiré de ta maquette », « Shell House épuré »).
