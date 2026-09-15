$ErrorActionPreference = 'Stop'

$rootPath = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $rootPath 'hubmarketing-ui'
$distIndexPath = Join-Path $uiDir 'dist\index.html'
$forceBuild = @('1','true','yes','on') -contains ([string]$env:FORCE_UI_BUILD).Trim().ToLowerInvariant()

if (-not (Test-Path $uiDir)) {
  throw "Dossier UI introuvable: $uiDir"
}

$watchPaths = @(
  (Join-Path $uiDir 'src'),
  (Join-Path $uiDir 'public'),
  (Join-Path $uiDir 'index.html'),
  (Join-Path $uiDir 'vite.config.js'),
  (Join-Path $uiDir 'package.json')
)

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$reason = ''
$shouldBuild = $false

if ($forceBuild) {
  $shouldBuild = $true
  $reason = 'FORCE_UI_BUILD=1'
} elseif (-not (Test-Path $distIndexPath)) {
  $shouldBuild = $true
  $reason = 'dist/index.html manquant'
} else {
  $distStamp = (Get-Item -LiteralPath $distIndexPath).LastWriteTimeUtc
  $latestSourceStamp = [DateTime]::MinValue

  foreach ($path in $watchPaths) {
    if (-not (Test-Path -LiteralPath $path)) { continue }

    $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
    if ($null -eq $item) { continue }

    if ($item.PSIsContainer) {
      $latestInPath = Get-ChildItem -LiteralPath $path -Recurse -File -ErrorAction SilentlyContinue |
        Measure-Object -Property LastWriteTimeUtc -Maximum
      if ($latestInPath.Maximum) {
        $pathStamp = [DateTime]$latestInPath.Maximum
        if ($pathStamp -gt $latestSourceStamp) {
          $latestSourceStamp = $pathStamp
        }
      }
    } elseif ($item.LastWriteTimeUtc -gt $latestSourceStamp) {
      $latestSourceStamp = $item.LastWriteTimeUtc
    }
  }

  if ($latestSourceStamp -gt $distStamp) {
    $shouldBuild = $true
    $reason = 'sources plus recentes que dist'
  }
}

if (-not $shouldBuild) {
  $sw.Stop()
  Write-Host "[HubMarketing] build skipped ($([Math]::Round($sw.Elapsed.TotalSeconds, 1))s)"
  exit 0
}

Write-Host "[HubMarketing] build triggered ($reason)..."
$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if ($null -eq $npmCommand) {
  $npmCommand = Get-Command npm -ErrorAction SilentlyContinue
}
if ($null -eq $npmCommand) {
  Write-Host "[HubMarketing] build failed (npm introuvable dans le PATH)."
  exit 1
}
Write-Host "[HubMarketing] npm utilise: $($npmCommand.Source)"

$buildExitCode = 0
try {
  Push-Location -LiteralPath $uiDir
} catch {
  Write-Host "[HubMarketing] build failed (acces dossier UI refuse: $uiDir)"
  exit 1
}
try {
  try {
    & $npmCommand.Source run build
    $buildExitCode = $LASTEXITCODE
  } catch {
    Write-Host "[HubMarketing] build failed (execution npm impossible)."
    $buildExitCode = 1
  }
} finally {
  Pop-Location
}

if ($buildExitCode -ne 0) {
  Write-Host "[HubMarketing] build failed (exit code $buildExitCode)"
  exit $buildExitCode
}

$sw.Stop()
Write-Host "[HubMarketing] build triggered OK ($([Math]::Round($sw.Elapsed.TotalSeconds, 1))s)"
