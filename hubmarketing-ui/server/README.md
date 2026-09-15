# HubMarketing API (Sage + PrestaShop)

## Installation

```powershell
cd "d:\IT\Ancien PC\App\HubMarketing\hubmarketing-ui\server"
npm install
```

## Configuration

Le fichier `.env` est déjà configuré avec:
- SQL Server: `SRV-SAGE\SAGE` en Windows Auth
- Database: `House`
- PrestaShop: `https://www.house-store.com/api`

## Démarrage

```powershell
npm run dev
```

API: `http://127.0.0.1:4000`

## Mode multi-OS (desktop + connecteur Sage Windows)

Architecture recommandée:
- Desktop (Windows/macOS/Linux): backend local avec PrestaShop + cache offline.
- Connecteur Sage (Windows): backend exposé en HTTP près du SQL Server/Sage.

Variables à définir sur le backend desktop:
- `SAGE_CONNECTOR_URL=http://<ip-connecteur>:4000`
- `SAGE_CONNECTOR_API_KEY=<secret>` (optionnel mais recommandé)

Variables à définir sur le backend Windows connecteur:
- `SAGE_CONNECTOR_EXPECTED_KEY=<secret>` (même valeur)

Quand `SAGE_CONNECTOR_URL` est défini:
- toutes les routes `/api/sage/*` sont proxyfiées vers le connecteur Windows,
- aucun accès SQL local n'est tenté sur macOS/Linux.

## Endpoints Sage

- `GET /api/sage/health`
- `GET /api/sage/products?limit=200`
- `GET /api/sage/stock?limit=500`
- `GET /api/sage/sales?limit=500`

## Endpoints PrestaShop

- `GET /api/prestashop/health`
- `GET /api/prestashop/products?limit=100`
- `GET /api/prestashop/orders?limit=100`
- `POST /api/prestashop/image/:productId` (multipart: `image` or `images`)
- `POST /api/prestashop/sync-product` (création produit)

## Endpoint unifié

- `GET /api/unified/overview?limit=100`

## Mode hors-ligne

Le backend garde désormais une copie locale:
- Base SQLite: `.offline-cache/hubmarketing-offline.sqlite`
- Images produits: `.offline-cache/images`

Endpoints utiles:
- `GET /api/system/offline/status`
- `POST /api/system/offline/warmup?imageLimit=300`
- `POST /api/system/sync/trigger`

Comportement:
- Si Sage/PrestaShop répondent: les données live sont servies et sauvegardées localement.
- Si une source est indisponible: fallback automatique sur la dernière copie locale (si elle existe et n'est pas expirée).

## Assistant IA (Ollama auto + Gemini cloud)

### Tableaux métier dans la conversation

Les demandes contenant « tableau », « liste » ou « export » utilisent désormais
`POST /api/assistant/table`. Les tableaux sont calculés à partir des API Sage,
sans dépendre du modèle Ollama ni de ses limites de contexte.

Exemples :

- `Tableau des ventes du 1 au 15 septembre 2026. Colonnes : référence, désignation, quantité vendue et CA HT. Classe par CA décroissant.`
- `Tableau des ventes ce mois ref 952266`
- `Tableau des produits en rupture`
- `Tableau du catalogue. Colonnes : référence, désignation et prix HT.`

Périmètre : ventes par produit (période requise), stock physique actuel cumulé
tous dépôts et catalogue actuel. Les marges, ventes web et regroupements par
client ne sont pas pris en charge par ce chemin. Les demandes incomplètes
reçoivent une question ; répondre dans la conversation ou écrire « annuler ».
Les dates acceptées sont ISO, JJ/MM/AAAA, dates françaises avec année,
aujourd'hui, hier, cette semaine et ce mois.

Les tableaux proposent tri par colonne, recherche, pagination de 50 lignes,
copie et CSV (toutes les lignes du rapport). La limite est de 200 lignes par
défaut, ajustable avec « top 500 » jusqu'à 1 000. Le stock et le catalogue
signalent les plafonds de source et le cache hors ligne. Une donnée inconnue
reste absente et n'est pas remplacée par zéro. Pour les ventes, mettre à jour
également le connecteur distant s'il est utilisé : il doit exposer `totalCount`
et appliquer `ref`, `sort` et `direction` avant la limite.

Validation : `node --test server/modules/assistant-tables.test.js` depuis
le dossier `hubmarketing-ui`, puis `npm run build`.

### Ollama auto (local puis cloud)

Variables `.env`:
- `OLLAMA_LOCAL_BASE_URL=http://127.0.0.1:11434`
- `OLLAMA_LOCAL_MODEL=gemma4:latest`
- `OLLAMA_CLOUD_API_URL=https://ollama.com/api`
- `OLLAMA_API_KEY=<clé cloud Ollama>` (optionnel, requis pour fallback cloud)
- `OLLAMA_CLOUD_MODEL=gpt-oss:120b-cloud`
- `OLLAMA_TIMEOUT_MS=45000`
- `ASSISTANT_CONTEXT_MAX_CHARS=1200000` (taille max du contexte JSON transmis au modèle)

Endpoints:
- `GET /api/assistant/ollama/status`
- `POST /api/assistant/ollama/chat`

Comportement:
- tente Ollama local en priorité,
- bascule sur Ollama cloud si local indisponible et `OLLAMA_API_KEY` présent.

### Gemini cloud (100%)

Variables `.env`:
- `GEMINI_API_KEY=<votre_cle_api>`
- `GEMINI_MODEL=gemini-2.5-flash` (modifiable)
- `GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta`

Endpoints:
- `GET /api/assistant/gemini/status`
- `POST /api/assistant/gemini/chat`

### Endpoints cloud génériques (compatibilité existante)

- `GET /api/assistant/status`
- `POST /api/assistant/chat`

## Connecteur Photoshop (local)

Module additionnel pour Photoshop Data Driven Graphics (Variables / Data Sets).

Endpoints:
- `GET /api/photoshop-connector/health`
- `GET /api/photoshop-connector/template-format`
- `GET /api/photoshop-connector/templates`
- `POST /api/photoshop-connector/templates`
- `POST /api/photoshop-connector/generate`

Références:
- Module: `server/modules/photoshop-connector/`
- Doc intégration: `docs/photoshop-connector-integration.md`
