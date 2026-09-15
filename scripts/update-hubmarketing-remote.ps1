Param(
  [string]$ManifestUrl = "",
  [string]$DownloadDir = "",
  [string]$StatusPath = "",
  [switch]$Silent = $true,
  [switch]$Force = $false
)

$ErrorActionPreference = "Stop"

function Test-Admin {
  $current = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($current)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Ensure-Admin {
  if (Test-Admin) { return }
  Write-ProgressState -Status "running" -Percent 4 -Step "waiting-admin" -Message "Attente validation admin (UAC)..."
  $args = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", "`"$PSCommandPath`""
  )
  if ($ManifestUrl) { $args += @("-ManifestUrl", "`"$ManifestUrl`"") }
  if ($DownloadDir) { $args += @("-DownloadDir", "`"$DownloadDir`"") }
  if ($StatusPath) { $args += @("-StatusPath", "`"$StatusPath`"") }
  if ($Silent) { $args += "-Silent" }
  if ($Force) { $args += "-Force" }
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
    if ($statusNorm -eq "starting" -or $statusNorm -eq "running") {
      if ($existing -and $existing.startedAt) { $startedAt = [string]$existing.startedAt }
    }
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

function Parse-Version([string]$v) {
  if (-not $v) { return $null }
  try { return [Version]$v } catch { return $null }
}

function Compare-Version([string]$a, [string]$b) {
  $va = Parse-Version $a
  $vb = Parse-Version $b
  if ($va -and $vb) { return $va.CompareTo($vb) }
  return [string]::Compare($a, $b, $true)
}

function Is-HttpUrl([string]$url) {
  return $url -match '^(https?)://'
}

function Is-FileUrl([string]$url) {
  return $url -match '^file://'
}

function Normalize-FileUrl([string]$url) {
  if (-not (Is-FileUrl $url)) { return $url }
  try {
    $u = [Uri]$url
    return $u.LocalPath
  } catch {
    return $url -replace '^file://', ''
  }
}

function Get-UncRootFromDrive([string]$driveLetter) {
  $drive = [string]$driveLetter
  $drive = $drive.Trim().ToUpper()
  if ($drive -notmatch '^[A-Z]$') { return "" }
  try {
    $output = cmd /c "net use $drive`:" 2>$null
    if (-not $output) { return "" }
    foreach ($line in ($output -split "`r?`n")) {
      $idx = $line.IndexOf("\\")
      if ($idx -ge 0) {
        $candidate = $line.Substring($idx).Trim()
        if ($candidate -like "\\*") { return $candidate }
      }
    }
    return ""
  } catch {
    return ""
  }
}

function Resolve-AdminAccessiblePath([string]$rawPath) {
  $path = [string]$rawPath
  $path = $path.Trim()
  if (-not $path) { return $path }
  if (Test-Path $path) { return $path }

  $m = [regex]::Match($path, '^([A-Za-z]):\\(.*)$')
  if ($m.Success) {
    $drive = [string]$m.Groups[1].Value
    $drive = $drive.ToUpper()
    $tail = [string]$m.Groups[2].Value
    $tail = $tail.TrimStart('\')
    $uncRoot = Get-UncRootFromDrive $drive
    if ($uncRoot) {
      $uncPath = Join-Path $uncRoot $tail
      if (Test-Path $uncPath) {
        Write-Host "[Updater] Conversion lecteur reseau: $path -> $uncPath"
        return $uncPath
      }
      return $uncPath
    }
  }
  return $path
}

function Get-Manifest([string]$url) {
  if (-not $url) { throw "ManifestUrl manquant." }
  Write-Host "[Updater] Chargement manifest: $url"
  if (Is-HttpUrl $url) {
    return Invoke-RestMethod -Uri $url -UseBasicParsing -TimeoutSec 30
  }
  $path = Resolve-AdminAccessiblePath (Normalize-FileUrl $url)
  if (-not (Test-Path $path)) { throw "Manifest introuvable: $path" }
  $raw = Get-Content -Path $path -Raw -Encoding UTF8
  $raw = $raw.Trim()
  $raw = $raw -replace '^\uFEFF', ''
  try {
    return $raw | ConvertFrom-Json
  } catch {
    $m = [regex]::Match($raw, '^\s*\{[\s\S]*?\}\s*')
    if ($m.Success) {
      try {
        return ($m.Value | ConvertFrom-Json)
      } catch {}
    }
    throw "Manifest JSON invalide: $path"
  }
}

function Resolve-SetupUrl([string]$manifestUrl, [string]$setupUrl) {
  if (-not $setupUrl) { return "" }
  if (Is-HttpUrl $setupUrl -or Is-FileUrl $setupUrl) { return $setupUrl }
  if ($setupUrl -match '^[A-Za-z]:\\' -or $setupUrl -match '^\\\\') {
    return Resolve-AdminAccessiblePath $setupUrl
  }
  if (Is-HttpUrl $manifestUrl) {
    $base = $manifestUrl.TrimEnd('/')
    $base = $base.Substring(0, $base.LastIndexOf('/'))
    return "$base/$setupUrl"
  }
  $mPath = Resolve-AdminAccessiblePath (Normalize-FileUrl $manifestUrl)
  $mDir = Split-Path -Parent $mPath
  return Join-Path $mDir $setupUrl
}

function Download-File([string]$url, [string]$outPath) {
  Write-Host "[Updater] Download: $url"
  if (Is-HttpUrl $url) {
    Invoke-WebRequest -Uri $url -OutFile $outPath -UseBasicParsing -TimeoutSec 120
    return
  }
  $src = Resolve-AdminAccessiblePath (Normalize-FileUrl $url)
  if (-not (Test-Path $src)) { throw "Fichier setup introuvable: $src" }
  Copy-Item -Force $src $outPath
}

function Verify-Hash([string]$path, [string]$sha256) {
  if (-not $sha256) { return $true }
  $hash = (Get-FileHash -Path $path -Algorithm SHA256).Hash
  return ($hash.ToLowerInvariant() -eq $sha256.ToLowerInvariant())
}

try {
  Ensure-Admin
  Write-ProgressState -Status "running" -Percent 5 -Step "init" -Message "Preparation de la mise a jour..."

  if (-not $ManifestUrl) { throw "ManifestUrl obligatoire." }
  if (-not $DownloadDir) {
    $DownloadDir = Join-Path $env:TEMP "hubmarketing-updates"
  }
  New-Item -ItemType Directory -Force $DownloadDir | Out-Null

  Write-ProgressState -Status "running" -Percent 12 -Step "manifest" -Message "Chargement du manifest..."
  $manifest = Get-Manifest $ManifestUrl
  $version = [string]$manifest.version
  $setupUrl = [string]$manifest.setup_url
  $sha = [string]$manifest.sha256

  if (-not $version) { throw "Manifest invalide: version manquante." }
  if (-not $setupUrl) { throw "Manifest invalide: setup_url manquant." }

  Write-ProgressState -Status "running" -Percent 22 -Step "check-version" -Message "Verification de la version installee..."
  $entry = Read-UninstallEntry
  $installedVersion = if ($entry -and $entry.DisplayVersion) { [string]$entry.DisplayVersion } else { "" }

  if (-not $Force -and $installedVersion) {
    if (Compare-Version $installedVersion $version -ge 0) {
      Write-Host "[Updater] Version deja a jour ($installedVersion)."
      Write-ProgressState -Status "completed" -Percent 100 -Step "done" -Message "Version deja a jour."
      exit 0
    }
  }

  $resolvedSetupUrl = Resolve-SetupUrl $ManifestUrl $setupUrl
  $fileName = [System.IO.Path]::GetFileName($resolvedSetupUrl)
  if (-not $fileName) { $fileName = "House Insight Setup $version.exe" }
  $setupPath = Join-Path $DownloadDir $fileName

  Write-ProgressState -Status "running" -Percent 40 -Step "download" -Message "Telechargement du setup..."
  Download-File $resolvedSetupUrl $setupPath
  if (-not (Test-Path $setupPath)) { throw "Setup telecharge introuvable: $setupPath" }

  Write-ProgressState -Status "running" -Percent 62 -Step "verify" -Message "Verification du package..."
  if (-not (Verify-Hash $setupPath $sha)) { throw "Hash SHA256 invalide pour $setupPath" }

  $repoRoot = Split-Path -Parent $PSScriptRoot
  $autoScript = Join-Path $repoRoot "scripts\update-hubmarketing-auto.ps1"
  if (-not (Test-Path $autoScript)) {
    throw "Script update-hubmarketing-auto.ps1 introuvable: $autoScript"
  }

  Write-ProgressState -Status "running" -Percent 76 -Step "install" -Message "Installation en cours..."
  Write-Host "[Updater] Lancement installation..."
  $psArgs = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", "`"$autoScript`"",
    "-SetupPath", "`"$setupPath`"",
    "-StatusPath", "`"$StatusPath`""
  )
  if ($Silent) { $psArgs += "-Silent" }
  & powershell @psArgs

  Write-ProgressState -Status "completed" -Percent 100 -Step "done" -Message "Mise a jour terminee."
  Write-Host "[Updater] Termine."
} catch {
  $err = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "$_" }
  Write-ProgressState -Status "failed" -Step "error" -Message "Echec de la mise a jour." -Error $err
  throw
}
