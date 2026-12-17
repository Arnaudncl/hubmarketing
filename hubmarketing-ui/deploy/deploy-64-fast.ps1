# House Insight - deploiement RAPIDE sur la .64 (PCARNAUD3 / 192.168.21.90), sans installeur
#
#   npm run deploy:64:fast                  -> interface + serveur (seulement s'il a change)
#   npm run deploy:64:fast -- -SkipBuild    -> sans recompiler l'interface (dist/ deja genere)
#   npm run deploy:64:fast -- -NoUi         -> serveur seul
#   npm run deploy:64:fast -- -NoServer     -> interface seule (= deploy:64:ui)
#
# Interface (src/, public/ : appli, portail, campagnes, /sw.js, chat...) : copie de dist/ vers
# <partage>\web, servi tel quel par la .64 (~20 s, sans redemarrage).
# Serveur (server/*.js, server/modules/**/*.js) : envoi des fichiers MODIFIES a l'agent de la .64,
# qui les remplace dans l'installation, redemarre l'API (quelques secondes de coupure) et remet
# les anciens fichiers si elle ne repart pas.
#
# Reste sur "npm run deploy:64" (installeur complet) : nouveau fichier serveur, dependances npm,
# coquille Electron (desktop/), version d'Electron.

param(
  [switch]$SkipBuild,
  [switch]$NoUi,
  [switch]$NoServer,
  [string]$ShareRoot = '\\PCARNAUD3\Server-H01\house-insight',
  [string]$ServerUrl = 'http://PCARNAUD3:4000',
  [string]$InstallShare = '\\PCARNAUD3\C$\Program Files\House Insight\resources\app.asar.unpacked',
  [string]$AgentShare = '\\PCARNAUD3\C$\ProgramData\HouseInsight\deploy-agent',
  [int]$TimeoutMinutes = 4
)

$ErrorActionPreference = 'Stop'
$started = Get-Date
$appDir = Split-Path -Parent $PSScriptRoot
Set-Location $appDir
$version = (Get-Content (Join-Path $appDir 'package.json') -Raw | ConvertFrom-Json).version
$incoming = Join-Path $ShareRoot 'incoming'
$statusPath = Join-Path $ShareRoot 'status.json'
if (-not (Test-Path $ShareRoot)) { throw "Partage $ShareRoot inaccessible." }

# Agent de la .64 tenu a jour (il est relu a chaque lancement de sa tache, chaque minute).
if (Test-Path $AgentShare) {
  Copy-Item (Join-Path $PSScriptRoot 'agent\deploy-agent.ps1') (Join-Path $AgentShare 'deploy-agent.ps1') -Force
}

# ---- Serveur : fichiers modifies (prepares AVANT la compilation, pour echouer tot) ----
$changed = @()
if (-not $NoServer) {
  $serverDir = Join-Path $appDir 'server'
  $code = @(Get-ChildItem -Path (Join-Path $serverDir '*') -File -Include '*.js', '*.mjs', '*.cjs')
  $modules = Join-Path $serverDir 'modules'
  if (Test-Path $modules) { $code += @(Get-ChildItem -Path $modules -Recurse -File -Include '*.js', '*.mjs', '*.cjs') }
  $code = @($code | Where-Object { $_.FullName -notmatch '\\node_modules\\|\\\.offline-cache\\' })
  # Les tests ne servent pas sur le serveur : ni envoyes, ni bloquants.
  $code = @($code | Where-Object { $_.Name -notmatch '\.test\.[mc]?js$' })

  $canCompare = Test-Path (Join-Path $InstallShare 'server\index.js')
  if (-not $canCompare -and (Test-Path $InstallShare)) {
    throw "Le serveur de la .64 n'est pas encore extrait de l'asar : faire une fois npm run deploy:64 (version 1.0.211 ou plus)."
  }
  $newFiles = @()
  foreach ($f in $code) {
    $rel = 'server\' + $f.FullName.Substring($serverDir.Length + 1)
    $sha = (Get-FileHash $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($canCompare) {
      $remote = Join-Path $InstallShare $rel
      if (-not (Test-Path $remote)) { $newFiles += $rel; continue }
      if ((Get-FileHash $remote -Algorithm SHA256).Hash.ToLowerInvariant() -eq $sha) { continue }
    }
    $changed += [pscustomobject]@{ rel = $rel; full = $f.FullName; sha256 = $sha }
  }
  if ($newFiles.Count) {
    throw ("Nouveaux fichiers serveur (absents de l'installation) : " + ($newFiles -join ', ') + ". Utiliser npm run deploy:64 (installeur complet).")
  }
  if ($changed.Count) {
    Write-Host "Serveur : $($changed.Count) fichier(s) modifie(s) : $(($changed | ForEach-Object { $_.rel }) -join ', ')" -ForegroundColor Cyan
  } else {
    Write-Host "Serveur : inchange, pas de redemarrage." -ForegroundColor DarkGray
  }
}

# ---- Interface ----
if (-not $NoUi) {
  if (-not $SkipBuild) {
    Write-Host "Compilation de l'interface $version..." -ForegroundColor Cyan
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "vite build en echec (code $LASTEXITCODE)." }
  }
  & (Join-Path $PSScriptRoot 'sync-web-64.ps1') -ShareRoot $ShareRoot -Version $version
  Write-Host "Interface copiee ($([int]((Get-Date) - $started).TotalSeconds) s)." -ForegroundColor Green
}

# ---- Envoi du serveur a l'agent ----
if ($changed.Count) {
  foreach ($p in @('deploy-request.json', 'server-request.json')) {
    if (Test-Path (Join-Path $incoming $p)) { throw "Une demande est deja en attente dans $incoming ($p)." }
  }
  $package = "server-$version-$(Get-Date -Format 'yyyyMMddHHmmss')"
  $pkgDir = Join-Path $incoming $package
  foreach ($c in $changed) {
    $dst = Join-Path $pkgDir $c.rel
    New-Item -ItemType Directory -Path (Split-Path $dst) -Force | Out-Null
    Copy-Item $c.full $dst -Force
  }
  # La demande est ecrite APRES les fichiers : l'agent ne la voit qu'une fois la copie terminee.
  $requestedAt = Get-Date
  $request = [ordered]@{
    version = $version; package = $package; requestedAt = $requestedAt.ToString('o'); from = $env:COMPUTERNAME
    files = @($changed | ForEach-Object { [ordered]@{ path = ($_.rel -replace '\\', '/'); sha256 = $_.sha256 } })
  }
  ($request | ConvertTo-Json -Depth 4) | Set-Content -Path (Join-Path $incoming 'server-request.json') -Encoding UTF8
  Write-Host "Serveur envoye, mise a jour par l'agent de la .64..." -ForegroundColor Cyan

  $deadline = (Get-Date).AddMinutes($TimeoutMinutes)
  $last = ''
  $result = $null
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 1
    try { $st = Get-Content $statusPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
    if ($st.version -ne $version -or [datetime]$st.at -lt $requestedAt) { continue }
    if ($st.state -ne $last) { Write-Host "  .64 : $($st.state) - $($st.message)"; $last = $st.state }
    if ($st.state -in @('ok', 'failed')) { $result = $st; break }
  }
  if (-not $result) {
    throw "Pas de reponse de l'agent de la .64 apres $TimeoutMinutes min (tache HouseInsightDeployAgent active ?)."
  }
  if ($result.state -ne 'ok') { throw "Mise a jour du serveur en echec : $($result.message)" }
}

# ---- Verification ----
try {
  $remote = (Invoke-WebRequest -Uri "$ServerUrl/app/" -UseBasicParsing -TimeoutSec 15 -Headers @{ 'User-Agent' = 'Electron/deploy-check' }).Content
} catch { $remote = '' }
if (-not $remote) { throw "La .64 ne repond pas sur $ServerUrl/app/." }
if (-not $NoUi) {
  $localIndex = [regex]::Match((Get-Content (Join-Path $appDir 'dist\index.html') -Raw), 'assets/index-[^"]+\.js').Value
  if ($localIndex -and $remote -notmatch [regex]::Escape($localIndex)) {
    Write-Warning "La .64 ne sert pas encore ce index.html (WEB_DIST_DIR dans server.env ?)."
    exit 1
  }
}
Write-Host ("Deploiement rapide {0} termine en {1} s. Ctrl+R sur les postes." -f $version, [int]((Get-Date) - $started).TotalSeconds) -ForegroundColor Green
