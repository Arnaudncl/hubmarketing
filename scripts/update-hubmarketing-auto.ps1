Param(
  [string]$SetupPath = "",
  [string]$StatusPath = "",
  [switch]$Silent = $true
)

$ErrorActionPreference = "Stop"

function Test-Admin {
  $current = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($current)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Ensure-Admin {
  if (Test-Admin) { return }
  Write-ProgressState -Status "running" -Percent 80 -Step "waiting-admin" -Message "Attente validation admin (UAC)..."
  $args = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", "`"$PSCommandPath`""
  )
  if ($SetupPath) { $args += @("-SetupPath", "`"$SetupPath`"") }
  if ($StatusPath) { $args += @("-StatusPath", "`"$StatusPath`"") }
  if ($Silent) { $args += "-Silent" }
  try {
    Start-Process -FilePath "powershell.exe" -Verb RunAs -WindowStyle Normal -ArgumentList ($args -join " ")
  } catch {
    $err = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "$_" }
    Write-ProgressState -Status "failed" -Step "waiting-admin" -Message "Validation admin refusee ou indisponible." -Error $err
    throw
  }
  exit 0
}

function Write-ProgressState(
  [string]$Status = "running",
  [int]$Percent = 0,
  [string]$Step = "",
  [string]$Message = "",
  [string]$Error = ""
) {
  if (-not $StatusPath) { return }
  try {
    $dir = Split-Path -Parent $StatusPath
    if ($dir -and -not (Test-Path $dir)) {
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }
    $nowIso = (Get-Date).ToString("o")
    $statusNorm = [string]$Status
    if ([string]::IsNullOrWhiteSpace($statusNorm)) { $statusNorm = "running" }
    $percentNorm = [Math]::Max(0, [Math]::Min(100, [int]$Percent))
    $existing = $null
    if (Test-Path $StatusPath) {
      try {
        $raw = Get-Content -Path $StatusPath -Raw -Encoding UTF8
        if ($raw) {
          $raw = $raw -replace "^\uFEFF", ""
          $existing = $raw | ConvertFrom-Json
        }
      } catch {}
    }
    $startedAt = if ($existing -and $existing.startedAt) { [string]$existing.startedAt } else { $nowIso }
    $payload = [ordered]@{
      status = $statusNorm
      percent = $percentNorm
      step = [string]$Step
      message = [string]$Message
      error = [string]$Error
      startedAt = $startedAt
      updatedAt = $nowIso
      completedAt = $null
    }
    if ($existing -and $existing.manifestPath) { $payload.manifestPath = [string]$existing.manifestPath }
    if ($existing -and $existing.setupVersion) { $payload.setupVersion = [string]$existing.setupVersion }
    if ($statusNorm -eq "completed" -or $statusNorm -eq "failed") {
      $payload.completedAt = $nowIso
      if ($statusNorm -eq "completed") { $payload.percent = 100 }
    }
    $json = $payload | ConvertTo-Json -Depth 8
    Set-Content -Path $StatusPath -Value $json -Encoding UTF8
  } catch {}
}

function Find-LatestSetup([string]$rootDir) {
  $cand = Get-ChildItem -Path $rootDir -Filter "House Insight Setup*.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  return $cand
}

function Read-UninstallEntry {
  $roots = @(
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
  )
  $allCandidates = foreach ($r in $roots) {
    Get-ItemProperty -Path $r -ErrorAction SilentlyContinue | Where-Object {
      $dn = [string]$_.DisplayName
      $dn -like "House Insight*" -or $dn -like "HubMarketing*"
    }
  }
  $all = @($allCandidates | Where-Object { $_ })
  if (-not $all -or $all.Count -eq 0) { return $null }

  # Exclut les entrées "Updater" pour éviter un faux "déjà à jour"
  # lorsque seul l'outil d'update a une version plus récente.
  $primary = @(
    $all | Where-Object {
      $dn = [string]$_.DisplayName
      $dn -and ($dn -notmatch '(?i)\bupdater\b')
    }
  )
  if ($primary.Count -eq 0) { $primary = $all }

  return $primary | Sort-Object {
    $v = Parse-Version ([string]$_.DisplayVersion)
    if ($v) { $v } else { [Version]'0.0.0.0' }
  } -Descending | Select-Object -First 1
}

function Extract-VersionFromSetup([string]$path) {
  $name = [System.IO.Path]::GetFileNameWithoutExtension($path)
  $m = [regex]::Match($name, "Setup\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?)", [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if ($m.Success) { return $m.Groups[1].Value }
  return ""
}

try {
  Ensure-Admin

  if (-not $SetupPath) {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    if (-not $repoRoot) {
      throw "Impossible de determiner le dossier de recherche du setup."
    }
    $releasesDir = Join-Path -Path $repoRoot -ChildPath "releases"
    $latest = Find-LatestSetup $releasesDir
    if (-not $latest) { throw "Aucun setup House Insight trouve dans $releasesDir" }
    $SetupPath = $latest.FullName
  }

  if (-not (Test-Path $SetupPath)) {
    throw "Setup introuvable: $SetupPath"
  }
  $targetVersion = Extract-VersionFromSetup $SetupPath

  Write-ProgressState -Status "running" -Percent 82 -Step "stop-app" -Message "Fermeture de l'application..."
  Write-Host "[HubMarketing] Fermeture de l'application..."
  taskkill /IM "House Insight.exe" /F | Out-Null
  taskkill /IM "House Insight By AMATECH.exe" /F | Out-Null
  taskkill /IM "HubMarketing PIM.exe" /F | Out-Null
  Start-Sleep -Milliseconds 700

  $entry = Read-UninstallEntry
  if ($entry) {
    $installedVersion = if ($null -ne $entry.DisplayVersion) { [string]$entry.DisplayVersion } else { "" }
    if ($installedVersion) {
      Write-Host "[HubMarketing] Version installee: $installedVersion"
    }
    if ($targetVersion) {
      Write-Host "[HubMarketing] Version cible: $targetVersion"
    }

    $quiet = if ($null -ne $entry.QuietUninstallString) { [string]$entry.QuietUninstallString } else { "" }
    $uninst = if ($null -ne $entry.UninstallString) { [string]$entry.UninstallString } else { "" }
    Write-ProgressState -Status "running" -Percent 88 -Step "uninstall" -Message "Desinstallation de l'ancienne version..."
    Write-Host "[HubMarketing] Desinstallation version existante..."

    if ($quiet) {
      Start-Process -FilePath "cmd.exe" -ArgumentList "/c $quiet" -Wait
    } elseif ($uninst) {
      $cmd = $uninst
      if ($cmd -notmatch "(^| )/S( |$)") { $cmd = "$cmd /S" }
      Start-Process -FilePath "cmd.exe" -ArgumentList "/c $cmd" -Wait
    }
    Start-Sleep -Seconds 1
  } else {
    Write-Host "[HubMarketing] Aucune version installee detectee."
    if ($targetVersion) {
      Write-Host "[HubMarketing] Installation version cible: $targetVersion"
    }
  }

  Write-ProgressState -Status "running" -Percent 94 -Step "install" -Message "Installation de la nouvelle version..."
  Write-Host "[HubMarketing] Installation nouvelle version..."
  $setupArgs = if ($Silent) { "/S" } else { "" }
  # Attendre uniquement le processus du setup : `Start-Process -Wait` attend aussi
  # les processus enfants, dont House Insight relance en fin d'installation, ce
  # qui bloquait l'updater tant que l'application restait ouverte.
  $startParams = @{ FilePath = $SetupPath; PassThru = $true }
  if ($setupArgs) { $startParams.ArgumentList = $setupArgs }
  $setupProc = Start-Process @startParams
  $null = $setupProc.Handle # sans ce handle, ExitCode peut rester vide apres la sortie
  if (-not $setupProc.WaitForExit(15 * 60 * 1000)) {
    throw "Le setup ne s'est pas termine apres 15 minutes."
  }
  if ($setupProc.ExitCode -ne 0) {
    throw "Le setup a retourne le code $($setupProc.ExitCode)."
  }

  Write-ProgressState -Status "completed" -Percent 100 -Step "done" -Message "Mise a jour terminee."
  Write-Host "[HubMarketing] Mise a jour terminee."
} catch {
  $err = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "$_" }
  Write-ProgressState -Status "failed" -Step "error" -Message "Echec de l'installation." -Error $err
  throw
}
