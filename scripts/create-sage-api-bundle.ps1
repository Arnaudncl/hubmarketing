Param(
  [string]$OutputDir = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$serverDir = Join-Path $repoRoot 'hubmarketing-ui\server'

if (-not $OutputDir) {
  $OutputDir = Join-Path $repoRoot 'releases'
}

if (!(Test-Path $serverDir)) {
  throw "Dossier serveur introuvable: $serverDir"
}

New-Item -ItemType Directory -Force $OutputDir | Out-Null

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$staging = Join-Path $OutputDir "hubmarketing-sage-api-$stamp"
$zipPath = "$staging.zip"

if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

New-Item -ItemType Directory -Force $staging | Out-Null

$items = @(
  'index.js',
  'supervisor.js',
  'package.json',
  'package-lock.json',
  '.env.example',
  'README.md',
  'deploy'
)

foreach ($item in $items) {
  $src = Join-Path $serverDir $item
  if (Test-Path $src) {
    Copy-Item -Recurse -Force $src (Join-Path $staging $item)
  }
}

$installBat = @'
@echo off
setlocal
set "ROOT=%~dp0"
cd /d "%ROOT%"

echo [HubMarketing] Installation API Sage...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%deploy\install-sage-api-service.ps1"
if errorlevel 1 (
  echo [HubMarketing] Echec installation API Sage.
  exit /b 1
)

echo [HubMarketing] API Sage installee et demarree.
echo Health: http://127.0.0.1:4000/api/health
endlocal
'@
Set-Content -Path (Join-Path $staging 'INSTALL-API-SAGE.bat') -Value $installBat -Encoding ASCII

$readmeInstall = @'
HubMarketing API Sage - installation rapide

1) Copier ce dossier sur le serveur Sage (Windows)
2) Ouvrir CMD ou PowerShell en Administrateur
3) Lancer:
   INSTALL-API-SAGE.bat

Options avancees:
- Script principal:
  deploy\install-sage-api-service.ps1
- Desinstallation:
  deploy\uninstall-sage-api-service.ps1
'@
Set-Content -Path (Join-Path $staging 'README-INSTALL-API-SAGE.txt') -Value $readmeInstall -Encoding ASCII

Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $zipPath -Force
Remove-Item -Recurse -Force $staging

Write-Host "[HubMarketing] Bundle API cree: $zipPath"
