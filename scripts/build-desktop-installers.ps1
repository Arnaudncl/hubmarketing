Param(
  [ValidateSet('win','mac','all')]
  [string]$Target = 'all',
  [string]$UpdateDir = '',
  [ValidateSet('major','minor','patch','none')]
  [string]$VersionBump = 'patch',
  [switch]$SkipPublishUpdates = $false,
  [switch]$SkipStandaloneUpdater = $false,
  [switch]$BuildRemoteUpdater = $false,
  [string]$RemoteManifestUrl = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $repoRoot 'hubmarketing-ui'
$desktopDist = Join-Path $uiDir 'desktop-dist'
$releasesDir = Join-Path $repoRoot 'releases'
$logsDir = ''
$buildLogPath = ''
$manifestScript = Join-Path $PSScriptRoot 'create-update-manifest.ps1'
$buildUpdaterScript = Join-Path $PSScriptRoot 'build-updater-exe.ps1'
$buildUpdaterRemoteScript = Join-Path $PSScriptRoot 'build-updater-remote-exe.ps1'
$uiPackagePath = Join-Path $uiDir 'package.json'
$resolveDefaultUpdateDir = {
  $candidates = @(
    [string]$env:HUBMARKETING_UPDATE_DIR,
    [string]$env:UPDATE_DIR,
    'N:\IT\Updates',
    'I:\AMATSOEKIR\IT\Updates',
    'I:\AMATSOEKIR\IT'
  ) | Where-Object { $_ -and $_.Trim() -ne '' }
  foreach ($cand in $candidates) {
    try {
      $resolved = [System.IO.Path]::GetFullPath($cand)
      if (Test-Path $resolved) { return $resolved }
    } catch {}
  }
  return (Join-Path $repoRoot 'updates')
}
if (-not $UpdateDir -or -not $UpdateDir.Trim()) {
  $UpdateDir = & $resolveDefaultUpdateDir
}

if (!(Test-Path $uiDir)) {
  throw "Dossier introuvable: $uiDir"
}
if (!(Test-Path $releasesDir)) {
  New-Item -ItemType Directory -Force -Path $releasesDir | Out-Null
}
foreach ($cand in @(
  (Join-Path $repoRoot 'logs'),
  (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'HubMarketing\logs'),
  (Join-Path $env:TEMP 'HubMarketing\logs')
)) {
  try {
    if (-not $cand) { continue }
    if (!(Test-Path $cand)) {
      New-Item -ItemType Directory -Force -Path $cand | Out-Null
    }
    $logsDir = $cand
    break
  } catch {}
}
if (-not $logsDir) {
  throw 'Impossible d initialiser un dossier de logs pour le build.'
}
$buildLogPath = Join-Path $logsDir 'build-desktop-installers.log'
Set-Content -Path $buildLogPath -Value ("[{0}] Build start - Target={1}" -f (Get-Date -Format s), $Target) -Encoding UTF8

function Invoke-LoggedExternal {
  Param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][string]$CommandLine,
    [int]$MaxAttempts = 1,
    [int]$TimeoutMinutes = 45
  )
  $attempts = [Math]::Max(1, [int]$MaxAttempts)
  for ($i = 1; $i -le $attempts; $i++) {
    $prefix = "[{0}] {1} (tentative {2}/{3})" -f (Get-Date -Format s), $Label, $i, $attempts
    Write-Host $prefix
    Add-Content -Path $buildLogPath -Value $prefix
    Add-Content -Path $buildLogPath -Value ("[{0}] CMD: {1}" -f (Get-Date -Format s), $CommandLine)
    $tmpOut = Join-Path $logsDir ("build-tmp-out-{0}.log" -f ([Guid]::NewGuid().ToString('N')))
    $tmpErr = Join-Path $logsDir ("build-tmp-err-{0}.log" -f ([Guid]::NewGuid().ToString('N')))
    $exitCode = -1
    try {
      if ($IsWindows -or $env:OS -eq 'Windows_NT') {
        $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/d', '/c', $CommandLine) -NoNewWindow -PassThru -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr
      } else {
        $proc = Start-Process -FilePath 'bash' -ArgumentList @('-lc', $CommandLine) -NoNewWindow -PassThru -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr
      }
      $startedAt = Get-Date
      while (-not $proc.HasExited) {
        Start-Sleep -Seconds 15
        if ($proc.HasExited) { break }
        $elapsedMin = [Math]::Round(((Get-Date) - $startedAt).TotalMinutes, 1)
        $heartbeat = "[{0}] {1} en cours... ({2} min, pid {3})" -f (Get-Date -Format s), $Label, $elapsedMin, $proc.Id
        Write-Host $heartbeat
        Add-Content -Path $buildLogPath -Value $heartbeat
        if ($elapsedMin -ge [double]$TimeoutMinutes) {
          try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch {}
          throw "$Label timeout apres ${TimeoutMinutes} minutes. Voir log: $buildLogPath"
        }
      }
      $proc.WaitForExit()
      $exitCode = [int]$proc.ExitCode
      if (Test-Path $tmpOut) {
        Get-Content -Path $tmpOut | Tee-Object -FilePath $buildLogPath -Append | Out-Host
      }
      if (Test-Path $tmpErr) {
        Get-Content -Path $tmpErr | Tee-Object -FilePath $buildLogPath -Append | Out-Host
      }
    } finally {
      if (Test-Path $tmpOut) { Remove-Item -LiteralPath $tmpOut -Force -ErrorAction SilentlyContinue }
      if (Test-Path $tmpErr) { Remove-Item -LiteralPath $tmpErr -Force -ErrorAction SilentlyContinue }
    }
    if ($exitCode -eq 0) { return }
    $msg = "[{0}] ECHEC {1} code={2}" -f (Get-Date -Format s), $Label, $exitCode
    Add-Content -Path $buildLogPath -Value $msg
    if ($i -lt $attempts) {
      Start-Sleep -Seconds 3
    } else {
      throw "$Label echoue (code $exitCode). Voir log: $buildLogPath"
    }
  }
}

function Try-ParseSemver([string]$value) {
  $raw = [string]$value
  $m = [regex]::Match($raw.Trim(), '^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$')
  if (-not $m.Success) { return $null }
  return [pscustomobject]@{
    Major = [int]$m.Groups[1].Value
    Minor = [int]$m.Groups[2].Value
    Patch = [int]$m.Groups[3].Value
    Build = if ($m.Groups[4].Success) { [int]$m.Groups[4].Value } else { 0 }
    Raw = "$([int]$m.Groups[1].Value).$([int]$m.Groups[2].Value).$([int]$m.Groups[3].Value)"
  }
}

function Compare-Semver($a, $b) {
  if (-not $a -and -not $b) { return 0 }
  if (-not $a) { return -1 }
  if (-not $b) { return 1 }
  foreach ($k in @('Major','Minor','Patch','Build')) {
    $av = [int]($a.$k)
    $bv = [int]($b.$k)
    if ($av -gt $bv) { return 1 }
    if ($av -lt $bv) { return -1 }
  }
  return 0
}

function Get-SetupVersionFromName([string]$name) {
  $m = [regex]::Match([string]$name, 'Setup\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?)', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if (-not $m.Success) { return '' }
  return [string]$m.Groups[1].Value
}

function Get-HighestKnownVersion {
  Param(
    [string]$PackagePath,
    [string]$UpdateDirectory,
    [string]$ReleasesDirectory,
    [string]$DesktopDistDirectory
  )
  $best = Try-ParseSemver '1.0.0'

  if (Test-Path $PackagePath) {
    try {
      $pkg = Get-Content -LiteralPath $PackagePath -Raw -Encoding UTF8 | ConvertFrom-Json
      $pv = Try-ParseSemver ([string]$pkg.version)
      if ((Compare-Semver $pv $best) -gt 0) { $best = $pv }
    } catch {}
  }

  $manifestPath = Join-Path $UpdateDirectory 'update-manifest.json'
  if (Test-Path $manifestPath) {
    try {
      $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
      $mv = Try-ParseSemver ([string]$manifest.version)
      if ((Compare-Semver $mv $best) -gt 0) { $best = $mv }
    } catch {}
  }

  foreach ($dir in @($UpdateDirectory, $ReleasesDirectory, $DesktopDistDirectory)) {
    if (-not $dir -or -not (Test-Path $dir)) { continue }
    try {
      $setup = Get-ChildItem -Path $dir -Filter 'House Insight Setup *.exe' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
      if ($setup) {
        $sv = Try-ParseSemver (Get-SetupVersionFromName $setup.Name)
        if ((Compare-Semver $sv $best) -gt 0) { $best = $sv }
      }
    } catch {}
  }

  return $best
}

function Get-BumpedVersionString {
  Param(
    [string]$CurrentVersion,
    [string]$Mode
  )
  $v = Try-ParseSemver $CurrentVersion
  if (-not $v) { $v = Try-ParseSemver '1.0.0' }
  $modeNorm = [string]$Mode
  switch ($modeNorm) {
    'major' {
      return ("{0}.{1}.{2}" -f ($v.Major + 1), 0, 0)
    }
    'minor' {
      return ("{0}.{1}.{2}" -f $v.Major, ($v.Minor + 1), 0)
    }
    'none' {
      return $v.Raw
    }
    default {
      return ("{0}.{1}.{2}" -f $v.Major, $v.Minor, ($v.Patch + 1))
    }
  }
}

function Set-PackageVersion {
  Param(
    [string]$PackagePath,
    [string]$NextVersion
  )
  if (-not (Test-Path $PackagePath)) {
    throw "package.json introuvable: $PackagePath"
  }
  $raw = [System.IO.File]::ReadAllText($PackagePath)
  $raw = $raw.TrimStart([char]0xFEFF)
  $pattern = '("version"\s*:\s*")([^"]+)(")'
  if ($raw -notmatch $pattern) {
    throw "Champ version introuvable dans $PackagePath"
  }
  $replacement = ('${1}' + [string]$NextVersion + '${3}')
  $updated = [regex]::Replace($raw, $pattern, $replacement, 1)
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($PackagePath, $updated, $utf8NoBom)
}

$highestVersion = Get-HighestKnownVersion -PackagePath $uiPackagePath -UpdateDirectory $UpdateDir -ReleasesDirectory $releasesDir -DesktopDistDirectory $desktopDist
$nextVersion = Get-BumpedVersionString -CurrentVersion ([string]$highestVersion.Raw) -Mode $VersionBump
if ($VersionBump -ne 'none') {
  Set-PackageVersion -PackagePath $uiPackagePath -NextVersion $nextVersion
  Write-Host ("[HubMarketing] Version auto-increment: {0} -> {1} (mode {2})" -f $highestVersion.Raw, $nextVersion, $VersionBump)
  Add-Content -Path $buildLogPath -Value ("[{0}] Version auto-increment: {1} -> {2} (mode {3})" -f (Get-Date -Format s), $highestVersion.Raw, $nextVersion, $VersionBump)
} else {
  Write-Host ("[HubMarketing] Version conservee: {0}" -f $highestVersion.Raw)
  Add-Content -Path $buildLogPath -Value ("[{0}] Version conservee: {1}" -f (Get-Date -Format s), $highestVersion.Raw)
}

Push-Location $uiDir
try {
  Invoke-LoggedExternal -Label '[HubMarketing] Build UI' -CommandLine 'npm run build' -MaxAttempts 1

  switch ($Target) {
    'win' {
      Invoke-LoggedExternal -Label '[HubMarketing] Build installateur Windows (NSIS)' -CommandLine 'npm run desktop:pack:win' -MaxAttempts 2
    }
    'mac' {
      Invoke-LoggedExternal -Label '[HubMarketing] Build installateur macOS (DMG + ZIP)' -CommandLine 'npm run desktop:pack:mac' -MaxAttempts 2
    }
    'all' {
      Invoke-LoggedExternal -Label '[HubMarketing] Build installateur Windows (NSIS)' -CommandLine 'npm run desktop:pack:win' -MaxAttempts 2
      Invoke-LoggedExternal -Label '[HubMarketing] Build installateur macOS (DMG + ZIP)' -CommandLine 'npm run desktop:pack:mac' -MaxAttempts 2
    }
  }

  $isWindowsBuild = ($Target -eq 'win' -or $Target -eq 'all')
  $latestWindowsSetup = $null
  $releaseSetupPath = $null
  if ($isWindowsBuild) {
    $latestWindowsSetup = Get-ChildItem -Path $desktopDist -Filter 'House Insight Setup *.exe' -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
    if ($latestWindowsSetup) {
      $releaseSetupPath = Join-Path $releasesDir $latestWindowsSetup.Name
      Copy-Item -LiteralPath $latestWindowsSetup.FullName -Destination $releaseSetupPath -Force

      $blockMapName = "$($latestWindowsSetup.Name).blockmap"
      $blockMapPath = Join-Path $desktopDist $blockMapName
      if (Test-Path $blockMapPath) {
        Copy-Item -LiteralPath $blockMapPath -Destination (Join-Path $releasesDir $blockMapName) -Force
      }

      Write-Host '[HubMarketing] Setup copie dans releases:' $releaseSetupPath
    }
  }
  $resolvedSetupPath = if ($releaseSetupPath) { $releaseSetupPath } else { $latestWindowsSetup?.FullName }
  $shouldPublishUpdates = (-not $SkipPublishUpdates) -and $isWindowsBuild
  if ($shouldPublishUpdates) {
    if (!(Test-Path $UpdateDir)) {
      New-Item -ItemType Directory -Force -Path $UpdateDir | Out-Null
    }

    if (-not $resolvedSetupPath -or -not (Test-Path $resolvedSetupPath)) {
      throw "Setup Windows introuvable dans $desktopDist"
    }

    $resolvedSetup = Get-Item -LiteralPath $resolvedSetupPath
    $targetSetupPath = Join-Path $UpdateDir $resolvedSetup.Name
    if (Test-Path $targetSetupPath) {
      Remove-Item -LiteralPath $targetSetupPath -Force
    }
    Copy-Item -LiteralPath $resolvedSetup.FullName -Destination $targetSetupPath -Force

    $blockMapName = "$($resolvedSetup.Name).blockmap"
    $releaseBlockMapPath = Join-Path $releasesDir $blockMapName
    $desktopBlockMapPath = Join-Path $desktopDist $blockMapName
    $sourceBlockMapPath = if (Test-Path $releaseBlockMapPath) { $releaseBlockMapPath } elseif (Test-Path $desktopBlockMapPath) { $desktopBlockMapPath } else { $null }
    if ($sourceBlockMapPath) {
      $targetBlockMapPath = Join-Path $UpdateDir $blockMapName
      if (Test-Path $targetBlockMapPath) {
        Remove-Item -LiteralPath $targetBlockMapPath -Force
      }
      Copy-Item -LiteralPath $sourceBlockMapPath -Destination $targetBlockMapPath -Force
    }

    if (Test-Path $manifestScript) {
      & $manifestScript -SetupPath $targetSetupPath -OutputPath (Join-Path $UpdateDir 'update-manifest.json')
      if (-not $?) { throw 'Echec generation update-manifest.json.' }
    }

    Write-Host '[HubMarketing] Updates publiees dans:' $UpdateDir
    Write-Host '[HubMarketing] Setup publie:' $targetSetupPath
  }

  if ($isWindowsBuild -and -not $SkipStandaloneUpdater) {
    if (-not $resolvedSetupPath -or -not (Test-Path $resolvedSetupPath)) {
      throw "Setup Windows introuvable pour génération updater standalone."
    }
    if (-not (Test-Path $buildUpdaterScript)) {
      throw "Script updater standalone introuvable: $buildUpdaterScript"
    }
    Write-Host '[HubMarketing] Generation updater standalone (.exe)...'
    & $buildUpdaterScript -SetupPath $resolvedSetupPath -OutputDir $releasesDir
    if (-not $?) { throw 'Echec generation updater standalone.' }
    if ($shouldPublishUpdates) {
      $latestUpdater = Get-ChildItem -Path $releasesDir -Filter 'House Insight Updater *.exe' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
      if ($latestUpdater) {
        $targetUpdaterPath = Join-Path $UpdateDir $latestUpdater.Name
        $copied = $false
        for ($try = 1; $try -le 6; $try++) {
          try {
            Copy-Item -LiteralPath $latestUpdater.FullName -Destination $targetUpdaterPath -Force -ErrorAction Stop
            $copied = $true
            break
          } catch {
            Start-Sleep -Seconds 2
          }
        }
        if ($copied) {
          Write-Host '[HubMarketing] Updater standalone publie:' $targetUpdaterPath
        } else {
          $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
          $altName = '{0}-{1}{2}' -f [System.IO.Path]::GetFileNameWithoutExtension($latestUpdater.Name), $stamp, [System.IO.Path]::GetExtension($latestUpdater.Name)
          $altTargetPath = Join-Path $UpdateDir $altName
          try {
            Copy-Item -LiteralPath $latestUpdater.FullName -Destination $altTargetPath -Force -ErrorAction Stop
            Write-Host '[HubMarketing] Updater verrouille, copie alternative publiee:' $altTargetPath
          } catch {
            $copyErr = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "$_" }
            Write-Warning "[HubMarketing] Copie updater vers updates impossible: $copyErr"
            Write-Host '[HubMarketing] Setup principal deja publie; build poursuivi sans updater standalone.'
          }
        }
      }
      else {
        Write-Host '[HubMarketing] Updater standalone introuvable apres generation.'
      }
    }
  }

  if ($isWindowsBuild -and $BuildRemoteUpdater) {
    if (-not $RemoteManifestUrl) {
      $RemoteManifestUrl = [string]$env:HUBMARKETING_UPDATE_MANIFEST_URL
    }
    if (-not $RemoteManifestUrl) {
      Write-Host '[HubMarketing] URL manifest absente: updater auto/remote ignoré.'
    }
    else {
      if (-not (Test-Path $buildUpdaterRemoteScript)) {
        throw "Script updater remote introuvable: $buildUpdaterRemoteScript"
      }
      Write-Host '[HubMarketing] Generation updater auto/remote (.exe)...'
      & $buildUpdaterRemoteScript -ManifestUrl $RemoteManifestUrl -OutputDir $releasesDir
      if (-not $?) { throw 'Echec generation updater auto/remote.' }
    }
  }

  Write-Host ''
  Write-Host '[HubMarketing] Build local (intermediaire):' $desktopDist
  Write-Host '[HubMarketing] Artifacts centralises:' $releasesDir
  Write-Host '[HubMarketing] Log build:' $buildLogPath
  Add-Content -Path $buildLogPath -Value ("[{0}] Build success" -f (Get-Date -Format s))
}
finally {
  Pop-Location
}
