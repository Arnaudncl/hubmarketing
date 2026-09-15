# Build installateurs + API Sage (Windows/macOS)

## 0) Pack complet (recommande)

Depuis la racine du repo:

```powershell
.\scripts\create-delivery-installers.bat
```

Cela cree un dossier `releases\installers-<timestamp>` avec:
- `INSTALL-API-SAGE.bat` (1 clic API Sage)
- `INSTALL-WINDOWS-APP.bat` (1 clic Windows)
- `INSTALL-MACOS-APP.txt` (instructions macOS)
- `01-API-SAGE.zip`
- `02-WINDOWS-SETUP.exe`
- `03-MACOS-SETUP.dmg/.zip` (si disponible)

## 1) Installateur Windows

Depuis la racine du repo:

```powershell
.\scripts\build-desktop-win.bat
```

Ou:

```powershell
.\scripts\build-desktop-installers.ps1 -Target win
```

Sortie:
- `hubmarketing-ui\desktop-dist\*Setup*.exe`

## 2) Installateur macOS

Sur un Mac (recommande):

```bash
cd <repo>/scripts
bash build-desktop-mac.sh
```

Sortie:
- `hubmarketing-ui/desktop-dist/*.dmg`
- `hubmarketing-ui/desktop-dist/*.zip`

Alternative PowerShell:

```powershell
.\scripts\build-desktop-installers.ps1 -Target mac
```

## 3) Preparer le bundle API pour serveur Sage

Depuis la racine du repo:

```powershell
.\scripts\create-sage-api-bundle.ps1
```

Sortie:
- `releases\hubmarketing-sage-api-<timestamp>.zip`

## 4) Installer l'API sur le serveur Sage (Windows)

1. Copier le contenu de `hubmarketing-ui\server` (ou le ZIP genere) sur le serveur Sage, par ex:
   - `C:\HubMarketing\server`
2. Ouvrir PowerShell **en administrateur**.
3. Se placer dans le dossier deploy:

```powershell
cd C:\HubMarketing\server\deploy
```

4. Installer le service:

```powershell
.\install-sage-api-service.ps1 -Port 4000 -ExpectedKey "<cle-partagee>"
```

Le script:
- installe les dependances (`npm ci --omit=dev`),
- cree `.env` si absent,
- cree `.env.service` (PORT/CORS/cle connecteur),
- installe le service Windows `HubMarketingSageApi`,
- demarre le service.

## 5) Verifications rapides

```powershell
Invoke-RestMethod http://127.0.0.1:4000/api/health
Get-Service HubMarketingSageApi
```

Logs:
- `C:\HubMarketing\server\logs\api.out.log`
- `C:\HubMarketing\server\logs\api.err.log`

## 6) Configuration desktop vers connecteur Sage

Dans l'environnement backend desktop (`hubmarketing-ui/server/.env`):

```env
SAGE_CONNECTOR_URL=http://<ip-serveur-sage>:4000
SAGE_CONNECTOR_API_KEY=<cle-partagee>
```

## 7) Desinstaller le service API

```powershell
cd C:\HubMarketing\server\deploy
.\uninstall-sage-api-service.ps1
```
