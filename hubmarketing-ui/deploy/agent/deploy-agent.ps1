# House Insight - agent de deploiement (serveur central 192.168.20.64 / PCARNAUD2)
#
# Lance chaque minute par la tache planifiee "HouseInsightDeployAgent" (compte SYSTEM).
# Surveille <racine>\incoming\deploy-request.json depose par le poste de developpement
# (npm run deploy:64), verifie l'installeur (nom + SHA-256), l'installe en silencieux,
# controle que l'API repond, puis ecrit le resultat dans <racine>\status.json.
#
# <racine> = dossier "house-insight" du partage Server-H01 (chemin local, passe en -Root).

param(
  [Parameter(Mandatory = $true)][string]$Root
)

$ErrorActionPreference = 'Stop'
$incoming   = Join-Path $Root 'incoming'
$processed  = Join-Path $Root 'processed'
$logDir     = Join-Path $Root 'logs'
$statusPath = Join-Path $Root 'status.json'
$lockPath   = Join-Path $Root 'agent.lock'
$requestPath = Join-Path $incoming 'deploy-request.json'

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

# Rien a faire : sortie immediate (cas normal, chaque minute).
if (-not (Test-Path $requestPath)) { exit 0 }

# Verrou : une seule installation a la fois (verrou perime apres 30 min).
if (Test-Path $lockPath) {
  $age = (Get-Date) - (Get-Item $lockPath).LastWriteTime
  if ($age.TotalMinutes -lt 30) { exit 0 }
  Remove-Item $lockPath -Force
}
Set-Content -Path $lockPath -Value $PID -Encoding ASCII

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
  $ok = $false
  $deadline = (Get-Date).AddMinutes(3)
  $attempt = 0
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    $attempt++
    $svc = Get-Service -Name 'HouseInsightBackend' -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Stopped') { & sc.exe start HouseInsightBackend | Out-Null }
    if (Test-ApiOnline) { $ok = $true; break }
    if ($attempt % 6 -eq 0) { Write-Log "API pas encore en ligne (service: $($svc.Status))..." }
  }
  if (-not $ok) { throw "Installe, mais l'API ne repond pas apres 3 minutes." }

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
  Remove-Item $lockPath -Force -ErrorAction SilentlyContinue
}
