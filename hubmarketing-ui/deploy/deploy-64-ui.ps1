# House Insight - deploiement RAPIDE de l'interface seule sur la .64 (PCARNAUD2 / 192.168.20.64)
#
#   npm run deploy:64:ui              -> vite build puis copie de dist/ vers la .64
#   npm run deploy:64:ui -- -SkipBuild -> copie le dist/ deja genere
#
# Pour les changements de src/ uniquement. Les changements serveur (server/) ou de la coquille
# Electron (desktop/) passent toujours par "npm run deploy:64" (installeur complet).
#
# Le serveur de la .64 sert l'interface depuis <partage>\house-insight\web (WEB_DIST_DIR dans
# C:\ProgramData\HouseInsight\server.env) et relit les fichiers a chaque requete : pas de
# redemarrage, les postes ont la nouvelle version au prochain Ctrl+R.

param(
  [switch]$SkipBuild,
  [string]$ShareRoot = '\\PCARNAUD2\Server-H01\house-insight',
  [string]$ServerUrl = 'http://192.168.20.64:4000'
)

$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
Set-Location $appDir
$version = (Get-Content (Join-Path $appDir 'package.json') -Raw | ConvertFrom-Json).version

if (-not $SkipBuild) {
  Write-Host "Compilation de l'interface $version..." -ForegroundColor Cyan
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "vite build en echec (code $LASTEXITCODE)." }
}

& (Join-Path $PSScriptRoot 'sync-web-64.ps1') -ShareRoot $ShareRoot -Version $version

# Verification : la .64 doit servir le index.html qu'on vient de copier.
$localIndex = [regex]::Match((Get-Content (Join-Path $appDir 'dist\index.html') -Raw), 'assets/index-[^"]+\.js').Value
try {
  $remote = (Invoke-WebRequest -Uri "$ServerUrl/app/" -UseBasicParsing -TimeoutSec 15 -Headers @{ 'User-Agent' = 'Electron/deploy-check' }).Content
} catch { $remote = '' }
if ($localIndex -and $remote -match [regex]::Escape($localIndex)) {
  Write-Host "Interface $version en ligne sur la .64 ($localIndex). Ctrl+R sur les postes." -ForegroundColor Green
} else {
  Write-Warning "Fichiers copies, mais la .64 ne sert pas encore ce index.html. WEB_DIST_DIR est-il configure dans server.env (voir deploy\agent\enable-web-dir.ps1) ?"
  exit 1
}
