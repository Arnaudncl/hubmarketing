# Design system — HubMarketing PIM (Master)

Source de vérité globale. Les pages peuvent surcharger via `design-system/pages/<page>.md`.

## Direction

- **Pattern** : back-office PIM type PrestaShop, modernisé (sidebar sombre + surface claire, densité moyenne).
- **Style** : flat moderne, coins arrondis 8–12px, bordures 1px subtiles, pas d'ombres lourdes ni de dégradés.
- **Référence structurelle** : sidebar sombre groupée (Catalogue / Canaux / Studio), topbar avec breadcrumb + recherche ⌘K + action primaire, contenu en cartes blanches sur fond gris clair.

## Couleurs (tokens sémantiques)

| Token | Valeur | Usage |
|---|---|---|
| `--ds-sidebar-bg` | `#1B2230` | Sidebar (ardoise sombre, remplace le #363A41 PrestaShop) |
| `--ds-sidebar-text` | `#9AA4B5` | Items de nav inactifs |
| `--ds-sidebar-active-bg` | `rgba(37,185,215,0.14)` | Pilule item actif |
| `--ds-sidebar-active-text` | `#5BD0E6` | Texte item actif |
| `--ds-primary` | `#25B9D7` | Action primaire, toggle actif, filtres sélectionnés (déjà `T.bronze` dans App.jsx) |
| `--ds-primary-dark` | `#1E95AC` | Hover du primaire |
| `--ds-on-primary` | `#06343D` | Texte sur fond cyan (contraste AA, pas de blanc) |
| `--ds-bg` | `#F4F6F9` | Fond de page (déjà `T.bg`) |
| `--ds-surface` | `#FFFFFF` | Cartes, tableau |
| `--ds-border` | `rgba(28,41,58,0.10)` | Bordures (déjà `T.border`) |
| `--ds-text` | `#1F2D3D` | Texte principal |
| `--ds-text-muted` | `#64748B` | Texte secondaire |
| `--ds-success` | `#16A34A` / fond `#EAF3DE` | Synchro OK, complétude > 90 % |
| `--ds-warning` | `#B45309` / fond `#FAEEDA` | Stock critique, complétude 60–90 % |
| `--ds-danger` | `#DC2626` / fond `#FCEBEB` | Rupture, complétude < 60 % |

Règle : jamais de hex brut dans les composants — toujours passer par les tokens.

## Typographie

- **Police unique** : Inter (Google Fonts, variable). Fallback `system-ui, -apple-system, sans-serif`.
- **Échelle** : 12 / 13 / 14 (corps tableau) / 16 (corps) / 18 / 22 / 28.
- **Graisses** : 400 corps, 500 labels/nav, 600 titres et chiffres KPI. Pas de 700+.
- **Chiffres** : `font-variant-numeric: tabular-nums` sur toutes les colonnes prix/stock/quantités.

## Espacement et layout

- Grille 4px (4 / 8 / 12 / 16 / 24 / 32).
- Sidebar 232px desktop, repliable en rail d'icônes 64px (tooltips obligatoires en mode rail).
- Hauteur de ligne tableau : 52px (cibles tactiles ≥ 44px).
- Rayons : 8px (inputs, badges), 10px (vignettes), 12px (cartes).

## Composants clés

- **Score de complétude** : anneau SVG 26px + pourcentage. Couleur par seuil (≥90 vert, 60–89 ambre, <60 rouge) + libellé du champ manquant en texte (jamais la couleur seule — règle `color-not-only`).
- **Badges canaux** (Sage / Web) : pilule fond teinté + texte foncé de la même famille, état non publié = gris.
- **Toggle actif/inactif** : 32×18px, cyan quand actif, avec `role="switch"` et `aria-checked`.
- **Filtres** : pilules avec compteur (`Tous · 247`), sélection = fond cyan texte foncé.
- **Recherche globale** : ⌘K / Ctrl+K, palette de commande (produits, réfs, actions).

## Règles UX appliquées (checklist skill ui-ux-pro-max)

- Contraste AA 4,5:1 partout (d'où `#06343D` sur cyan, jamais blanc sur `#25B9D7`).
- Tri de colonnes avec `aria-sort` ; tableau ≥ 50 lignes → virtualisation (react-window).
- Skeletons pendant les syncs Sage/Presta (> 300 ms), jamais d'écran vide.
- États vides avec action ("Aucun produit à enrichir 🎉" → bouton import).
- Validation des formulaires au blur, erreur sous le champ, focus auto sur le premier champ invalide.
- Animations 150–300 ms, `transform/opacity` uniquement, respect de `prefers-reduced-motion`.
- Icônes : un seul set (Tabler ou Lucide, outline, stroke 1.5), jamais d'emoji comme icône ou image produit.
- Actions destructives : confirmation + undo (toast "Annuler") pour les actions en masse.

## Anti-patterns à éviter

- Mélanger les 8 couleurs House en accents d'UI — elles restent réservées au branding marketing ; l'UI n'a qu'un accent (cyan) + sémantiques.
- Texte < 12px, gris sur gris, labels en placeholder uniquement.
- Emojis comme vignettes produit (remplacer par les images PrestaShop).
