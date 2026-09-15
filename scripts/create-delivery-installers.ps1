Param(
  [switch]$BuildWindows = $true,
  [switch]$BuildMac = $false,
  [string]$UpdateDir = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $repoRoot 'hubmarketing-ui'
$desktopDist = Join-Path $uiDir 'desktop-dist'
$releasesDir = Join-Path $repoRoot 'releases'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$deliveryDir = Join-Path $releasesDir "installers-$stamp"

New-Item -ItemType Directory -Force $releasesDir | Out-Null
New-Item -ItemType Directory -Force $deliveryDir | Out-Null

if ($BuildWindows) {
  Write-Host '[HubMarketing] Generation installateur Windows...'
  if ($UpdateDir -and $UpdateDir.Trim()) {
    & (Join-Path $PSScriptRoot 'build-desktop-installers.ps1') -Target win -UpdateDir $UpdateDir
    Write-Host '[HubMarketing] Publication updates vers:' $UpdateDir
  } else {
    & (Join-Path $PSScriptRoot 'build-desktop-installers.ps1') -Target win
    Write-Host '[HubMarketing] Publication updates vers le dossier auto-detecte.'
  }
}

if ($BuildMac) {
  Write-Host '[HubMarketing] Generation installateur macOS...'
  & (Join-Path $PSScriptRoot 'build-desktop-installers.ps1') -Target mac
}

Write-Host '[HubMarketing] Generation bundle API Sage...'
& (Join-Path $PSScriptRoot 'create-sage-api-bundle.ps1') -OutputDir $releasesDir
Write-Host '[HubMarketing] Generation installateur API Sage (.exe)...'
& (Join-Path $PSScriptRoot 'build-api-installer-nsis.ps1') -OutputDir $releasesDir

$latestApiZip = Get-ChildItem -Path $releasesDir -Filter 'hubmarketing-sage-api-*.zip' |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if (-not $latestApiZip) {
  throw 'Bundle API introuvable apres generation.'
}
Copy-Item $latestApiZip.FullName (Join-Path $deliveryDir '01-API-SAGE.zip') -Force

$latestApiExe = Get-ChildItem -Path $releasesDir -Filter 'HubMarketing-Sage-API-Setup.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($latestApiExe) {
  Copy-Item $latestApiExe.FullName (Join-Path $deliveryDir '01-API-SAGE-SETUP.exe') -Force
}

$latestWinExe = Get-ChildItem -Path $releasesDir -Filter 'House Insight Setup *.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if (-not $latestWinExe) {
  $latestWinExe = Get-ChildItem -Path $desktopDist -Filter '*Setup*.exe' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
}
if ($latestWinExe) {
  Copy-Item $latestWinExe.FullName (Join-Path $deliveryDir '02-WINDOWS-SETUP.exe') -Force
}

$latestStandaloneUpdater = Get-ChildItem -Path $releasesDir -Filter 'House Insight Updater *.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($latestStandaloneUpdater) {
  Copy-Item $latestStandaloneUpdater.FullName (Join-Path $deliveryDir '04-WINDOWS-UPDATER.exe') -Force
}

$latestRemoteUpdater = Get-ChildItem -Path $releasesDir -Filter 'House Insight Auto Updater *.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($latestRemoteUpdater) {
  Copy-Item $latestRemoteUpdater.FullName (Join-Path $deliveryDir '05-WINDOWS-AUTO-UPDATER.exe') -Force
}

$latestMacDmg = Get-ChildItem -Path $desktopDist -Filter '*.dmg' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($latestMacDmg) {
  Copy-Item $latestMacDmg.FullName (Join-Path $deliveryDir '03-MACOS-SETUP.dmg') -Force
}

$latestMacZip = Get-ChildItem -Path $desktopDist -Filter '*.zip' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($latestMacZip) {
  Copy-Item $latestMacZip.FullName (Join-Path $deliveryDir '03-MACOS-SETUP.zip') -Force
}

$installApiBat = @'
@echo off
setlocal
set "ROOT=%~dp0"
set "API_SETUP=%ROOT%01-API-SAGE-SETUP.exe"
if exist "%API_SETUP%" (
  start "" "%API_SETUP%"
  endlocal
  exit /b 0
)

set "ZIP=%ROOT%01-API-SAGE.zip"
set "DEST=%ROOT%API-SAGE"

if not exist "%ZIP%" (
  echo [HubMarketing] Fichier introuvable: %API_SETUP% et %ZIP%
  exit /b 1
)

if exist "%DEST%" rmdir /s /q "%DEST%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path '%ZIP%' -DestinationPath '%DEST%' -Force"
if errorlevel 1 (
  echo [HubMarketing] Echec extraction API.
  exit /b 1
)

echo [HubMarketing] Lancement installation API Sage (admin requis)...
cd /d "%DEST%"
call "%DEST%\INSTALL-API-SAGE.bat"
endlocal
'@
Set-Content -Path (Join-Path $deliveryDir 'INSTALL-API-SAGE.bat') -Value $installApiBat -Encoding ASCII

$openWinBat = @'
@echo off
setlocal
start "" "%~dp002-WINDOWS-SETUP.exe"
endlocal
'@
Set-Content -Path (Join-Path $deliveryDir 'INSTALL-WINDOWS-APP.bat') -Value $openWinBat -Encoding ASCII

$openMacTxt = @'
Sur macOS:
1) Copier "03-MACOS-SETUP.dmg" sur le Mac.
2) Ouvrir le DMG.
3) Glisser l'app dans Applications.

Si DMG absent, utiliser le ZIP.
'@
Set-Content -Path (Join-Path $deliveryDir 'INSTALL-MACOS-APP.txt') -Value $openMacTxt -Encoding ASCII

$readme = @'
HubMarketing - Pack installateurs

Fichiers:
- INSTALL-API-SAGE.bat        (installe l'API sur serveur Sage)
- INSTALL-WINDOWS-APP.bat     (lance l'installateur Windows)
- INSTALL-MACOS-APP.txt       (instructions macOS)
- 01-API-SAGE-SETUP.exe       (installateur API serveur Sage)
- 01-API-SAGE.zip             (bundle API)
- 02-WINDOWS-SETUP.exe        (installateur Windows)
- 04-WINDOWS-UPDATER.exe      (updater standalone local)
- 05-WINDOWS-AUTO-UPDATER.exe (updater auto via manifest distant, si généré)
- 03-MACOS-SETUP.dmg/.zip     (installateur macOS si disponible)
'@
Set-Content -Path (Join-Path $deliveryDir 'README.txt') -Value $readme -Encoding ASCII

Write-Host ''
Write-Host '[HubMarketing] Pack livrable cree:'
Write-Host $deliveryDir
