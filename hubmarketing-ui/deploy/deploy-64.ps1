# House Insight - deploiement sur le serveur central (PCARNAUD2 / 192.168.21.90)
#
#   npm run deploy:64              -> genere l'installeur puis le deploie
#   npm run deploy:64 -- -SkipBuild -> deploie l'installeur deja genere (version de package.json)
#   npm run deploy:64 -- -NoProgressPage -> sans ouvrir la page de suivi
#
# Depose l'installeur + deploy-request.json dans \\PCARNAUD2\Server-H01\house-insight\incoming,
# attend que l'agent de la .64 (tache HouseInsightDeployAgent) l'installe, puis verifie que le
# serveur sert bien la nouvelle interface. Les postes l'ont au prochain lancement / Ctrl+R.
#
# Suivi : deploy\progress\index.html (barre de progression, etapes, journal), ouverte au demarrage.
# Le script y reecrit progress.js ; les durees du dernier deploiement reussi (history.json)
# servent d'estimation pour le suivant.

param(
  [switch]$SkipBuild,
  [switch]$NoProgressPage,
  [string]$ShareRoot = '\\PCARNAUD2\Server-H01\house-insight',
  [string]$ServerUrl = 'http://PCARNAUD2:4000',
  [int]$TimeoutMinutes = 10
)

$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
Set-Location $appDir

$version = (Get-Content (Join-Path $appDir 'package.json') -Raw | ConvertFrom-Json).version
$fileName = "House Insight Setup $version.exe"
$installer = Join-Path $appDir "desktop-dist\$fileName"

# ---- Suivi (page deploy\progress\index.html) ----
$progressDir = Join-Path $PSScriptRoot 'progress'
if (-not (Test-Path $progressDir)) { New-Item -ItemType Directory -Path $progressDir -Force | Out-Null }
$progressFile = Join-Path $progressDir 'progress.js'
$historyPath = Join-Path $progressDir 'history.json'
$buildLog = Join-Path $progressDir 'build.log'
Copy-Item (Join-Path $PSScriptRoot 'progress-page.html') (Join-Path $progressDir 'index.html') -Force

# Estimations par defaut (secondes), remplacees par les durees du dernier deploiement reussi.
$estimates = @{ build = 840; web = 20; copy = 30; wait = 45; install = 150; verify = 10 }
$fromHistory = $false
if (Test-Path $historyPath) {
  try {
    (Get-Content $historyPath -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $estimates[$_.Name] = [int]$_.Value }
    $fromHistory = $true
  } catch {}
}
$stepIds = @('build', 'web', 'copy', 'wait', 'install', 'verify')
if ($SkipBuild) { $stepIds = $stepIds | Where-Object { $_ -ne 'build' } }
$progress = [ordered]@{
  version = $version; state = 'running'; startedAt = (Get-Date).ToString('o'); finishedAt = $null
  error = ''; fromHistory = $fromHistory; log = @()
  steps = @($stepIds | ForEach-Object { [ordered]@{ id = $_; status = 'pending'; estimateSec = [int]$estimates[$_]; startedAt = $null; endedAt = $null; message = '' } })
}
$script:currentStep = $null

function Save-Progress {
  $json = $progress | ConvertTo-Json -Depth 6 -Compress
  # Lu par la page toutes les 2 s : en cas de lecture pendant l'ecriture, elle reessaie au tour suivant.
  try { [IO.File]::WriteAllText($progressFile, "onProgress($json);", (New-Object Text.UTF8Encoding $false)) } catch {}
}
function Get-Step($id) { $progress.steps | Where-Object { $_.id -eq $id } | Select-Object -First 1 }
function Start-Step($id, $message = '') {
  $s = Get-Step $id
  $s.status = 'running'; $s.startedAt = (Get-Date).ToString('o'); $s.message = $message
  $script:currentStep = $id
  Save-Progress
}
function Complete-Step($id) {
  $s = Get-Step $id
  if ($s.status -eq 'done') { return }
  if (-not $s.startedAt) { $s.startedAt = (Get-Date).ToString('o') }
  $s.status = 'done'; $s.endedAt = (Get-Date).ToString('o')
  Save-Progress
}
function Add-ProgressLog($line) {
  $progress.log = @(@($progress.log) + $line | Select-Object -Last 10)
  Save-Progress
}
function Update-BuildProgress {
  if (-not (Test-Path $buildLog)) { return }
  # Lecture partagee : le journal est ouvert en ecriture par la generation (ReadAllText echouait
  # pendant toute la generation et la page de suivi restait figee).
  try {
    $fs = [IO.File]::Open($buildLog, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try { $text = (New-Object IO.StreamReader($fs)).ReadToEnd() -replace '\x1b\[[0-9;]*m', '' } finally { $fs.Dispose() }
  } catch { return }
  $phase = if ($text -match 'target=nsis') { 'nsis' } elseif ($text -match 'electron-builder|packaging|electron/rebuild|native dependencies') { 'electron' } else { 'vite' }
  (Get-Step 'build').message = $phase
  $progress.log = @($text -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 10)
  Save-Progress
}

Save-Progress
if (-not $NoProgressPage) { Start-Process (Join-Path $progressDir 'index.html') }
Write-Host "Suivi : $(Join-Path $progressDir 'index.html')" -ForegroundColor DarkGray

try {
  if (-not $SkipBuild) {
    Write-Host "Generation de l'installeur $version..." -ForegroundColor Cyan
    Start-Step 'build' 'vite'
    if (Test-Path $buildLog) { Remove-Item $buildLog -Force }
    # Processus a part (et non npm directement) pour suivre son journal pendant la generation.
    $p = Start-Process -FilePath 'cmd.exe' -ArgumentList "/c npm run desktop:pack:win > `"$buildLog`" 2>&1" -WorkingDirectory $appDir -WindowStyle Hidden -PassThru
    $null = $p.Handle # garde le code de sortie disponible apres la fin du processus
    while (-not $p.HasExited) { Start-Sleep -Seconds 2; Update-BuildProgress }
    $p.WaitForExit()
    Update-BuildProgress
    Get-Content $buildLog -Tail 25 | ForEach-Object { Write-Host $_ }
    if ($p.ExitCode -ne 0) { throw "Generation de l'installeur en echec (code $($p.ExitCode))." }
    Complete-Step 'build'
  }
  if (-not (Test-Path $installer)) { throw "Installeur introuvable : $installer" }

  # Le serveur peut servir l'interface depuis <partage>\web (WEB_DIST_DIR, deploiement rapide) :
  # on y copie le dist/ de cette version pour qu'il ne reste pas sur une interface plus ancienne.
  Start-Step 'web'
  Add-ProgressLog "Copie de l'interface vers $ShareRoot\web"
  & (Join-Path $PSScriptRoot 'sync-web-64.ps1') -ShareRoot $ShareRoot -Version $version
  Complete-Step 'web'

  $incoming = Join-Path $ShareRoot 'incoming'
  $statusPath = Join-Path $ShareRoot 'status.json'
  if (-not (Test-Path $incoming)) {
    throw "Dossier $incoming absent : l'agent n'est pas installe sur la .64 (deploy\agent\install-agent.ps1)."
  }
  if (Test-Path (Join-Path $incoming 'deploy-request.json')) {
    throw "Un deploiement est deja en attente dans $incoming."
  }

  Start-Step 'copy'
  # Copie de l'agent sur le partage (pour une reinstallation eventuelle sur la .64).
  $agentShare = Join-Path $ShareRoot 'agent'
  if (-not (Test-Path $agentShare)) { New-Item -ItemType Directory -Path $agentShare -Force | Out-Null }
  Copy-Item (Join-Path $PSScriptRoot 'agent\*.ps1') $agentShare -Force

  $sha = (Get-FileHash $installer -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "Copie de $fileName vers la .64..." -ForegroundColor Cyan
  Add-ProgressLog "Copie de $fileName vers la .64"
  Copy-Item $installer (Join-Path $incoming $fileName) -Force

  # La demande est ecrite APRES l'installeur : l'agent ne la voit qu'une fois la copie terminee.
  $requestedAt = Get-Date
  $request = [ordered]@{ version = $version; file = $fileName; sha256 = $sha; requestedAt = $requestedAt.ToString('o'); from = $env:COMPUTERNAME }
  ($request | ConvertTo-Json) | Set-Content -Path (Join-Path $incoming 'deploy-request.json') -Encoding UTF8
  Complete-Step 'copy'
  Write-Host "Demande deposee. Attente de l'agent (verification chaque minute)..." -ForegroundColor Cyan
  Add-ProgressLog "Demande deposee, attente de l'agent de la .64"
  Start-Step 'wait'

  $deadline = (Get-Date).AddMinutes($TimeoutMinutes)
  $last = ''
  $online = $false
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 10
    Save-Progress
    if (-not (Test-Path $statusPath)) { continue }
    try { $st = Get-Content $statusPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
    if ($st.version -ne $version -or [datetime]$st.at -lt $requestedAt) { continue }
    if ($st.state -ne $last) {
      Write-Host "  .64 : $($st.state) - $($st.message)"
      Add-ProgressLog ".64 : $($st.state) - $($st.message)"
      $last = $st.state
      # Premier etat de l'agent pour cette version : il a pris la demande.
      if ((Get-Step 'wait').status -ne 'done') { Complete-Step 'wait'; Start-Step 'install' }
      (Get-Step 'install').message = [string]$st.message
      Save-Progress
    }
    if ($st.state -eq 'failed') { throw "Deploiement en echec sur la .64 : $($st.message)" }
    if ($st.state -eq 'ok') {
      Complete-Step 'install'
      Start-Step 'verify'
      $localIndex = (Get-ChildItem (Join-Path $appDir 'dist\assets') -Filter 'index-*.js' | Select-Object -First 1).Name
      $html = (Invoke-WebRequest -Uri "$ServerUrl/app/" -UserAgent 'HouseInsight Electron/deploy-check' -UseBasicParsing -TimeoutSec 15).Content
      if (-not ($html -match [regex]::Escape($localIndex))) { throw "Agent OK, mais la .64 ne sert pas l'interface attendue ($localIndex)." }
      Complete-Step 'verify'
      Add-ProgressLog "Version $version en ligne (interface $localIndex)"
      $online = $true
      break
    }
  }
  if (-not $online) {
    throw "Pas de reponse de l'agent apres $TimeoutMinutes min. Verifier la tache HouseInsightDeployAgent sur la .64 ($ShareRoot\logs)."
  }
} catch {
  if ($script:currentStep) {
    $s = Get-Step $script:currentStep
    if ($s.status -ne 'done') { $s.status = 'failed'; $s.message = $_.Exception.Message }
  }
  $progress.state = 'failed'
  $progress.error = $_.Exception.Message
  $progress.finishedAt = (Get-Date).ToString('o')
  Save-Progress
  throw
}

$progress.state = 'ok'
$progress.finishedAt = (Get-Date).ToString('o')
Save-Progress
# Durees reelles de ce deploiement : estimation du prochain.
$durations = [ordered]@{}
foreach ($s in $progress.steps) {
  $durations[$s.id] = [int]([datetime]$s.endedAt - [datetime]$s.startedAt).TotalSeconds
}
if ($SkipBuild) { $durations['build'] = $estimates['build'] }
try { ($durations | ConvertTo-Json) | Set-Content -Path $historyPath -Encoding UTF8 } catch {}

Write-Host ""
Write-Host "Version $version en ligne sur la .64." -ForegroundColor Green
Write-Host "Les postes l'ont au prochain lancement de House Insight (ou Ctrl+R)."
exit 0
