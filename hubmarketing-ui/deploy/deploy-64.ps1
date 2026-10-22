# House Insight - deploiement sur le serveur central (PCARNAUD2 / 192.168.20.64)
#
#   npm run deploy:64              -> genere l'installeur puis le deploie
#   npm run deploy:64 -- -SkipBuild -> deploie l'installeur deja genere (version de package.json)
#
# Depose l'installeur + deploy-request.json dans \\PCARNAUD2\Server-H01\house-insight\incoming,
# attend que l'agent de la .64 (tache HouseInsightDeployAgent) l'installe, puis verifie que le
# serveur sert bien la nouvelle interface. Les postes l'ont au prochain lancement / Ctrl+R.

param(
  [switch]$SkipBuild,
  [string]$ShareRoot = '\\PCARNAUD2\Server-H01\house-insight',
  [string]$ServerUrl = 'http://192.168.20.64:4000',
  [int]$TimeoutMinutes = 10
)

$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
Set-Location $appDir

$version = (Get-Content (Join-Path $appDir 'package.json') -Raw | ConvertFrom-Json).version
$fileName = "House Insight Setup $version.exe"
$installer = Join-Path $appDir "desktop-dist\$fileName"

if (-not $SkipBuild) {
  Write-Host "Generation de l'installeur $version..." -ForegroundColor Cyan
  npm run desktop:pack:win
  if ($LASTEXITCODE -ne 0) { throw "Generation de l'installeur en echec (code $LASTEXITCODE)." }
}
if (-not (Test-Path $installer)) { throw "Installeur introuvable : $installer" }

# Le serveur peut servir l'interface depuis <partage>\web (WEB_DIST_DIR, deploiement rapide) :
# on y copie le dist/ de cette version pour qu'il ne reste pas sur une interface plus ancienne.
& (Join-Path $PSScriptRoot 'sync-web-64.ps1') -ShareRoot $ShareRoot -Version $version

$incoming = Join-Path $ShareRoot 'incoming'
$statusPath = Join-Path $ShareRoot 'status.json'
if (-not (Test-Path $incoming)) {
  throw "Dossier $incoming absent : l'agent n'est pas installe sur la .64 (deploy\agent\install-agent.ps1)."
}
if (Test-Path (Join-Path $incoming 'deploy-request.json')) {
  throw "Un deploiement est deja en attente dans $incoming."
}

# Copie de l'agent sur le partage (pour une reinstallation eventuelle sur la .64).
$agentShare = Join-Path $ShareRoot 'agent'
if (-not (Test-Path $agentShare)) { New-Item -ItemType Directory -Path $agentShare -Force | Out-Null }
Copy-Item (Join-Path $PSScriptRoot 'agent\*.ps1') $agentShare -Force

$sha = (Get-FileHash $installer -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "Copie de $fileName vers la .64..." -ForegroundColor Cyan
Copy-Item $installer (Join-Path $incoming $fileName) -Force

# La demande est ecrite APRES l'installeur : l'agent ne la voit qu'une fois la copie terminee.
$requestedAt = Get-Date
$request = [ordered]@{ version = $version; file = $fileName; sha256 = $sha; requestedAt = $requestedAt.ToString('o'); from = $env:COMPUTERNAME }
($request | ConvertTo-Json) | Set-Content -Path (Join-Path $incoming 'deploy-request.json') -Encoding UTF8
Write-Host "Demande deposee. Attente de l'agent (verification chaque minute)..." -ForegroundColor Cyan

$deadline = (Get-Date).AddMinutes($TimeoutMinutes)
$last = ''
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 10
  if (-not (Test-Path $statusPath)) { continue }
  try { $st = Get-Content $statusPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
  if ($st.version -ne $version -or [datetime]$st.at -lt $requestedAt) { continue }
  if ($st.state -ne $last) { Write-Host "  .64 : $($st.state) - $($st.message)"; $last = $st.state }
  if ($st.state -eq 'failed') { throw "Deploiement en echec sur la .64 : $($st.message)" }
  if ($st.state -eq 'ok') {
    $localIndex = (Get-ChildItem (Join-Path $appDir 'dist\assets') -Filter 'index-*.js' | Select-Object -First 1).Name
    $html = (Invoke-WebRequest -Uri "$ServerUrl/app/" -UserAgent 'HouseInsight Electron/deploy-check' -UseBasicParsing -TimeoutSec 15).Content
    if ($html -match [regex]::Escape($localIndex)) {
      Write-Host ""
      Write-Host "Version $version en ligne sur la .64 (interface $localIndex)." -ForegroundColor Green
      Write-Host "Les postes l'ont au prochain lancement de House Insight (ou Ctrl+R)."
      exit 0
    }
    throw "Agent OK, mais la .64 ne sert pas l'interface attendue ($localIndex)."
  }
}
throw "Pas de reponse de l'agent apres $TimeoutMinutes min. Verifier la tache HouseInsightDeployAgent sur la .64 ($ShareRoot\logs)."
