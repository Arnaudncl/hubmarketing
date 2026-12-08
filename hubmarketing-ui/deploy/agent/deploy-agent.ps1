# House Insight - agent de deploiement (serveur central 192.168.21.90 / PCARNAUD2)
#
# Lance chaque minute par la tache planifiee "HouseInsightDeployAgent" (compte SYSTEM).
# Pendant ~55 s, regarde toutes les 2 s si le poste de developpement a depose une demande dans
# <racine>\incoming (prise en charge en quelques secondes au lieu d'attendre la minute suivante) :
#
#  - deploy-request.json (npm run deploy:64) : installeur complet. Verifie le nom + SHA-256,
#    l'installe en silencieux, controle que l'API repond.
#  - server-request.json (npm run deploy:64:fast) : mise a jour RAPIDE du code serveur. Remplace
#    les fichiers server\*.js de l'installation (extraits de l'asar depuis 1.0.211, voir asarUnpack
#    dans package.json), redemarre l'API, et restaure les anciens fichiers si elle ne repond pas.
#    Un fichier serveur NOUVEAU est refuse (il n'existe pas dans l'asar) : deploiement complet.
#  - le reste du temps : surveille l'API et la relance seule si elle ne repond plus
#    (lignes "SURVEILLANCE:" du journal, derniere relance dans <racine>\watchdog.json).
#
# Resultat dans <racine>\status.json. <racine> = dossier "house-insight" du partage Server-H01.

param(
  [Parameter(Mandatory = $true)][string]$Root,
  [int]$WatchSeconds = 55
)

$ErrorActionPreference = 'Stop'
$incoming    = Join-Path $Root 'incoming'
$processed   = Join-Path $Root 'processed'
$logDir      = Join-Path $Root 'logs'
$statusPath  = Join-Path $Root 'status.json'
$lockPath    = Join-Path $Root 'agent.lock'
$requestPath = Join-Path $incoming 'deploy-request.json'
$serverRequestPath = Join-Path $incoming 'server-request.json'
$appUnpacked = Join-Path $env:ProgramFiles 'House Insight\resources\app.asar.unpacked'
$backendTask = 'HouseInsightBackendTask'

foreach ($d in @($incoming, $processed, $logDir)) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

$logPath = Join-Path $logDir ("deploy-{0}.log" -f (Get-Date -Format 'yyyy-MM'))
function Write-Log([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}
function Write-Status([string]$state, [string]$version, [string]$message) {
  $obj = [ordered]@{
    state   = $state
    version = $version
    message = $message
    at      = (Get-Date).ToString('o')
    host    = $env:COMPUTERNAME
  }
  ($obj | ConvertTo-Json) | Set-Content -Path $statusPath -Encoding UTF8
}

# Requete HTTP directe sans proxy : sous SYSTEM, Invoke-RestMethod peut bloquer
# longuement sur la detection automatique de proxy (WPAD), hors de -TimeoutSec.
function Test-ApiOnline {
  try {
    $req = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:4000/')
    $req.Proxy = $null
    $req.Timeout = 5000
    $req.ReadWriteTimeout = 5000
    $resp = $req.GetResponse()
    try {
      $body = (New-Object System.IO.StreamReader($resp.GetResponseStream())).ReadToEnd()
    } finally { $resp.Close() }
    return ($body -match '"service"\s*:\s*"HubMarketing API"')
  } catch { return $false }
}
function Wait-ApiOnline([int]$minutes) {
  $deadline = (Get-Date).AddMinutes($minutes)
  $attempt = 0
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    $attempt++
    $svc = Get-Service -Name 'HouseInsightBackend' -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Stopped' -and $svc.StartType -ne 'Disabled') { & sc.exe start HouseInsightBackend | Out-Null }
    if (Test-ApiOnline) { return $true }
    if ($attempt % 15 -eq 0) { Write-Log "API pas encore en ligne..." }
  }
  return $false
}

# Arret de l'API seule (processus "House Insight.exe --service-backend" et ses enfants) :
# une fenetre House Insight ouverte en bureau a distance sur la .64 n'est pas touchee.
function Stop-Backend {
  # Erreurs non bloquantes ici : un processus deja termine (arret de la tache) n'est pas une panne.
  $ErrorActionPreference = 'Continue'
  Stop-ScheduledTask -TaskName $backendTask -ErrorAction SilentlyContinue
  $procs = Get-CimInstance Win32_Process -Filter "Name = 'House Insight.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*--service-backend*' }
  foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $deadline -and (Test-ApiOnline)) { Start-Sleep -Milliseconds 500 }
}
function Start-Backend {
  Start-ScheduledTask -TaskName $backendTask
}

function Invoke-InstallerRequest {
  $version = ''
  try {
    $req = Get-Content $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $version = [string]$req.version
    $fileName = [string]$req.file

    # Seul un installeur House Insight peut etre execute (pas de chemin, nom attendu).
    if ($fileName -notmatch '^House Insight Setup [0-9]+\.[0-9]+\.[0-9]+\.exe$') {
      throw "Nom de fichier refuse: '$fileName'"
    }
    $installer = Join-Path $incoming $fileName
    if (-not (Test-Path $installer)) { throw "Installeur introuvable: $fileName" }

    $hash = (Get-FileHash -Path $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne ([string]$req.sha256).ToLowerInvariant()) {
      throw "SHA-256 different de la demande (fichier incomplet ou modifie)."
    }

    Write-Status 'installing' $version "Installation de $fileName en cours..."
    Write-Log "Debut installation $fileName (version $version)"

    $proc = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "Installeur termine avec le code $($proc.ExitCode)" }
    Write-Log "Installeur termine (code 0). Verification du service..."

    # Le service est recree et relance par l'installeur ; on attend que l'API reponde.
    if (-not (Wait-ApiOnline 3)) { throw "Installe, mais l'API ne repond pas apres 3 minutes." }

    Write-Status 'ok' $version "Version $version installee, API en ligne."
    Write-Log "OK version $version"
  } catch {
    $msg = $_.Exception.Message
    Write-Status 'failed' $version $msg
    Write-Log "ECHEC: $msg"
  } finally {
    # Archive la demande et l'installeur traites (garde les 3 derniers installeurs).
    try {
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      if (Test-Path $requestPath) { Move-Item $requestPath (Join-Path $processed "deploy-request-$stamp.json") -Force }
      Get-ChildItem $incoming -Filter 'House Insight Setup *.exe' -ErrorAction SilentlyContinue |
        ForEach-Object { Move-Item $_.FullName (Join-Path $processed $_.Name) -Force }
      Get-ChildItem $processed -Filter 'House Insight Setup *.exe' |
        Sort-Object LastWriteTime -Descending | Select-Object -Skip 3 |
        Remove-Item -Force -ErrorAction SilentlyContinue
    } catch { Write-Log "Archivage: $($_.Exception.Message)" }
  }
}

function Invoke-ServerRequest {
  $version = ''
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backupDir = Join-Path $processed "server-backup-$stamp"
  $packageDir = $null
  $replaced = @()
  try {
    $req = Get-Content $serverRequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $version = [string]$req.version
    $packageName = [string]$req.package
    if ($packageName -notmatch '^server-[0-9A-Za-z.\-]+$') { throw "Dossier refuse: '$packageName'" }
    $packageDir = Join-Path $incoming $packageName
    if (-not (Test-Path $packageDir)) { throw "Dossier $packageName introuvable." }
    if (-not (Test-Path (Join-Path $appUnpacked 'server\index.js'))) {
      throw "Le serveur installe n'est pas extrait de l'asar (version d'avant 1.0.211) : deploiement complet (npm run deploy:64)."
    }

    # Controle de chaque fichier AVANT d'arreter l'API : chemin autorise, contenu intact, deja present.
    $files = @($req.files)
    if ($files.Count -eq 0) { throw "Aucun fichier dans la demande." }
    foreach ($f in $files) {
      $rel = ([string]$f.path) -replace '/', '\'
      if ($rel -notmatch '^server\\([A-Za-z0-9_\-]+\\)*[A-Za-z0-9_.\-]+\.(js|mjs|cjs)$' -or $rel -match '\\node_modules\\|\.\.') {
        throw "Chemin refuse: '$rel'"
      }
      $src = Join-Path $packageDir $rel
      if (-not (Test-Path $src)) { throw "Fichier manquant dans l'envoi: $rel" }
      if ((Get-FileHash $src -Algorithm SHA256).Hash.ToLowerInvariant() -ne ([string]$f.sha256).ToLowerInvariant()) {
        throw "SHA-256 different pour $rel (copie incomplete ?)."
      }
      if (-not (Test-Path (Join-Path $appUnpacked $rel))) {
        throw "Nouveau fichier serveur ($rel) : il faut un deploiement complet (npm run deploy:64)."
      }
    }

    Write-Status 'installing' $version "Mise a jour rapide du serveur ($($files.Count) fichiers)..."
    Write-Log "Debut mise a jour rapide serveur $version ($($files.Count) fichiers)"

    Stop-Backend
    foreach ($f in $files) {
      $rel = ([string]$f.path) -replace '/', '\'
      $dst = Join-Path $appUnpacked $rel
      $bak = Join-Path $backupDir $rel
      New-Item -ItemType Directory -Path (Split-Path $bak) -Force | Out-Null
      Copy-Item $dst $bak -Force
      $replaced += $rel
      Copy-Item (Join-Path $packageDir $rel) $dst -Force
    }
    $info = [ordered]@{ version = $version; at = (Get-Date).ToString('o'); files = $files.Count; from = [string]$req.from }
    ($info | ConvertTo-Json) | Set-Content -Path (Join-Path $Root 'server-patch.json') -Encoding UTF8

    Start-Backend
    if (-not (Wait-ApiOnline 2)) {
      Write-Log "API hors ligne apres la mise a jour : restauration des fichiers precedents."
      Stop-Backend
      foreach ($rel in $replaced) { Copy-Item (Join-Path $backupDir $rel) (Join-Path $appUnpacked $rel) -Force }
      Start-Backend
      $back = Wait-ApiOnline 2
      throw ("L'API ne redemarrait pas avec ce code : anciens fichiers restaures" + $(if ($back) { ', API de nouveau en ligne.' } else { ', mais l''API ne repond toujours pas !' }))
    }

    Write-Status 'ok' $version "Serveur $version en ligne (mise a jour rapide, $($files.Count) fichiers)."
    Write-Log "OK serveur rapide $version"
  } catch {
    $msg = $_.Exception.Message
    # Quelle que soit l'erreur, l'API ne doit pas rester arretee.
    if (-not (Test-ApiOnline)) {
      try { Start-Backend; if (Wait-ApiOnline 2) { $msg += ' (API relancee)' } } catch { $msg += " (relance de l'API impossible : $($_.Exception.Message))" }
    }
    Write-Status 'failed' $version $msg
    Write-Log "ECHEC serveur rapide: $msg"
  } finally {
    try {
      if (Test-Path $serverRequestPath) { Move-Item $serverRequestPath (Join-Path $processed "server-request-$stamp.json") -Force }
      if ($packageDir -and (Test-Path $packageDir)) { Remove-Item $packageDir -Recurse -Force }
      # Garde les 5 dernieres sauvegardes de fichiers serveur.
      Get-ChildItem $processed -Directory -Filter 'server-backup-*' |
        Sort-Object Name -Descending | Select-Object -Skip 5 |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    } catch { Write-Log "Archivage serveur: $($_.Exception.Message)" }
  }
}

# ── Surveillance de l'API ───────────────────────────────────────────────────
# Hors deploiement, l'API est testee toutes les 10 s. Sans reponse 3 fois de suite (~30 s),
# l'agent la relance seul (au plus une fois toutes les 5 min) et le note dans le journal.
# Un processus backend lance depuis moins de 3 min est en cours de demarrage (redemarrage de
# Windows, installation) : on ne le tue pas, on attend.
$watchdogPath = Join-Path $Root 'watchdog.json'
$apiFails = 0
$nextApiCheck = Get-Date
function Invoke-ApiWatchdog {
  if (Test-Path $lockPath) { $script:apiFails = 0; return }
  if (Test-ApiOnline) { $script:apiFails = 0; return }
  $script:apiFails++
  if ($script:apiFails -lt 3) { return }
  $script:apiFails = 0
  $last = $null
  try { $last = [datetime]((Get-Content $watchdogPath -Raw | ConvertFrom-Json).lastRestart) } catch { $last = $null }
  if ($last -and ((Get-Date) - $last).TotalMinutes -lt 5) { return }
  $procs = @(Get-CimInstance Win32_Process -Filter "Name = 'House Insight.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*--service-backend*' })
  $young = @($procs | Where-Object { $_.CreationDate -and ((Get-Date) - $_.CreationDate).TotalMinutes -lt 3 })
  if ($young.Count -gt 0) { return }
  ([ordered]@{ lastRestart = (Get-Date).ToString('o') } | ConvertTo-Json) | Set-Content -Path $watchdogPath -Encoding UTF8
  $etat = if ($procs.Count -gt 0) { "processus present mais bloque (PID $($procs.ProcessId -join ', '))" } else { 'aucun processus backend' }
  Write-Log "SURVEILLANCE: API sans reponse depuis ~30 s ($etat), relance automatique."
  try {
    if ($procs.Count -gt 0) { Stop-Backend }
    Start-Backend
    if (Wait-ApiOnline 3) { Write-Log 'SURVEILLANCE: API de nouveau en ligne.' }
    else { Write-Log 'SURVEILLANCE: API toujours hors ligne apres la relance.' }
  } catch { Write-Log "SURVEILLANCE: relance impossible : $($_.Exception.Message)" }
}

# Boucle de surveillance : sortie avant le lancement suivant de la tache (toutes les minutes).
$until = (Get-Date).AddSeconds($WatchSeconds)
do {
  $hasInstaller = Test-Path $requestPath
  $hasServer = Test-Path $serverRequestPath
  if ($hasInstaller -or $hasServer) {
    # Verrou : une seule operation a la fois (verrou perime apres 30 min).
    $locked = $false
    if (Test-Path $lockPath) {
      $age = (Get-Date) - (Get-Item $lockPath).LastWriteTime
      if ($age.TotalMinutes -lt 30) { $locked = $true } else { Remove-Item $lockPath -Force }
    }
    if (-not $locked) {
      Set-Content -Path $lockPath -Value $PID -Encoding ASCII
      try {
        if ($hasInstaller) { Invoke-InstallerRequest } else { Invoke-ServerRequest }
      } finally {
        Remove-Item $lockPath -Force -ErrorAction SilentlyContinue
      }
      continue
    }
  }
  if ((Get-Date) -ge $nextApiCheck) {
    $nextApiCheck = (Get-Date).AddSeconds(10)
    try { Invoke-ApiWatchdog } catch { Write-Log "SURVEILLANCE: $($_.Exception.Message)" }
  }
  Start-Sleep -Seconds 2
} while ((Get-Date) -lt $until)
