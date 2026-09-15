# Module local: Connecteur Photoshop (Data Driven Graphics)

Ce module ajoute une API locale dédiée à la génération de livrables compatibles Photoshop Variables / Data Sets, sans refonte de l’application existante.

## Emplacement

- Code module: `server/modules/photoshop-connector/`
- Endpoint base: `/api/photoshop-connector`
- Stockage local (presets + runs): `server/.offline-cache/photoshop-connector/`

## Endpoints

1. `GET /api/photoshop-connector/health`
2. `GET /api/photoshop-connector/template-format`
3. `GET /api/photoshop-connector/templates`
4. `GET /api/photoshop-connector/templates/:id`
5. `POST /api/photoshop-connector/templates`
6. `DELETE /api/photoshop-connector/templates/:id`
7. `POST /api/photoshop-connector/generate`

## Sauvegarder un preset template

```json
POST /api/photoshop-connector/templates
{
  "template": {
    "id": "template_promo_catalogue",
    "name": "Template Promo Catalogue",
    "psdTemplatePath": "C:/Templates/Promo/template-catalogue.psd",
    "layers": [
      { "layer": "NOM_PRINCIPAL", "type": "text", "source": "name" },
      { "layer": "IMAGE_PRODUIT", "type": "image", "source": "imageProxyUrl" },
      { "layer": "BADGE_PROMO", "type": "visibility", "source": "hasPromo" }
    ]
  }
}
```

## Générer un export Photoshop

```json
POST /api/photoshop-connector/generate
{
  "templateId": "template_promo_catalogue",
  "products": [
    {
      "id": 101,
      "ref": "CAP-001",
      "name": "Canape Velours Anthracite",
      "category": "Canapes",
      "priceShop": 109000,
      "mention": "Edition limitee",
      "imageProxyUrl": "http://127.0.0.1:4000/api/prestashop/image/101/9812",
      "hasPromo": true
    }
  ],
  "selectedProductIds": [101],
  "runLabel": "promo-mars"
}
```

## Sorties générées

Dans un dossier run unique:

1. `images/` (images normalisées en nommage pour pixel replacement)
2. `photoshop-datasets.csv`
3. `output/` (dossier cible d’exports Photoshop)
4. `run-datasets.jsx` (si `generateJsx=true`)
5. `manifest.json`
6. `errors.log`

## Mapping des champs vers calques

Chaque entrée `layers[]` doit pointer sur un nom de variable Photoshop défini dans le PSD:

- `type: "text"` -> variable texte
- `type: "image"` -> pixel replacement (chemin image injecté dans CSV)
- `type: "visibility"` -> variable de visibilité (`true` / `false` ou valeur custom)

## Intégration dans l’application existante (sans refonte)

1. Réutiliser la sélection produit déjà présente dans l’UI (`products` + `selectedProductIds`).
2. Ajouter un bouton action (ex: “Exporter Photoshop DDG”).
3. Appeler `POST /api/photoshop-connector/generate`.
4. Afficher en retour:
   - `paths.runDir`
   - `paths.csvFilePath`
   - `paths.jsxFilePath`
   - `counts.errors`
5. Proposer un bouton “Ouvrir le dossier run”.

## Notes Photoshop

- Le CSV est généré avec chemins absolus compatibles Windows.
- Le script JSX d’exemple tente `doc.importVariables(csvFile)` si disponible.
- Selon version Photoshop, l’import Variables peut nécessiter une validation manuelle.


## Note sur les exemples

- Les fichiers dans server/modules/photoshop-connector/examples/ sont des exemples statiques.
- Les vrais chemins absolus sont ceux renvoyes par l'API (paths.runDir, paths.csvFilePath, paths.jsxFilePath).
- Exemple CSV avec placeholders: `server/modules/photoshop-connector/examples/datasets.paths-placeholder.example.csv`
