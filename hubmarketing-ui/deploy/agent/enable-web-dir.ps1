# A lancer UNE FOIS sur la .64 (RDP, PowerShell en administrateur) pour activer le deploiement
# rapide de l'interface (npm run deploy:64:ui).
#
# Ajoute WEB_DIST_DIR=<partage Server-H01>\house-insight\web dans C:\ProgramData\HouseInsight\server.env
# puis relance le backend (tache HouseInsightBackendTask). Prerequis : avoir lance au moins une fois
# "npm run deploy:64:ui" depuis le poste de dev, pour que le dossier web contienne index.html
# (sinon le serveur retombe sur l'interface embarquee dans l'installeur).

$ErrorActionPreference = 'Stop'
$share = Get-SmbShare -Name 'Server-H01'
$web = Join-Path $share.Path 'house-insight\web'
if (-not (Test-Path (Join-Path $web 'index.html'))) {
  throw "$web\index.html absent : lancer d'abord 'npm run deploy:64:ui' depuis le poste de dev."
}

$envDir = 'C:\ProgramData\HouseInsight'
$envFile = Join-Path $envDir 'server.env'
if (-not (Test-Path $envDir)) { New-Item -ItemType Directory -Path $envDir -Force | Out-Null }
$lines = @()
if (Test-Path $envFile) { $lines = @(Get-Content $envFile -Encoding UTF8 | Where-Object { $_ -notmatch '^\s*WEB_DIST_DIR\s*=' }) }
$lines += "WEB_DIST_DIR=$web"
Set-Content -Path $envFile -Value $lines -Encoding UTF8
Write-Host "server.env : WEB_DIST_DIR=$web" -ForegroundColor Green

Write-Host 'Redemarrage du backend...' -ForegroundColor Cyan
Stop-ScheduledTask -TaskName 'HouseInsightBackendTask' -ErrorAction SilentlyContinue
Get-Process -Name 'House Insight' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName 'HouseInsightBackendTask'
Write-Host 'Fait. Verifier : http://127.0.0.1:4000/app/ doit afficher House Insight.' -ForegroundColor Green
