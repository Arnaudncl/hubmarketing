Param(
  [string]$SetupPath = "",
  [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $repoRoot "hubmarketing-ui"
$pkgPath = Join-Path $uiDir "package.json"
if (-not (Test-Path $pkgPath)) {
  throw "package.json introuvable: $pkgPath"
}

function Get-PackageVersion {
  Param([string]$PackagePath)
  $raw = [System.IO.File]::ReadAllText($PackagePath)
  $clean = $raw.TrimStart([char]0xFEFF)
  $version = ""
  try {
    $pkg = $clean | ConvertFrom-Json
    $version = [string]$pkg.version
  } catch {
    $m = [regex]::Match($clean, '"version"\s*:\s*"(?<v>[0-9]+\.[0-9]+\.[0-9]+)"')
    if ($m.Success) {
      $version = [string]$m.Groups['v'].Value
    } else {
      $legacy = [regex]::Match($clean, '"private"\s*:\s*true\s*,\s*\$(?<v>[0-9]+\.[0-9]+\.[0-9]+)"')
      if ($legacy.Success) {
        $version = [string]$legacy.Groups['v'].Value
      }
    }
  }
  if (-not $version) { $version = "1.0.0" }
  return $version
}

$version = Get-PackageVersion -PackagePath $pkgPath
if (-not $version) { $version = "1.0.0" }

if (-not $OutputDir) {
  $OutputDir = Join-Path $repoRoot "releases"
}
New-Item -ItemType Directory -Force $OutputDir | Out-Null

if (-not $SetupPath) {
  $setupCand = Get-ChildItem -Path $OutputDir -Filter "House Insight Setup $version.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $setupCand) {
    $setupCand = Get-ChildItem -Path (Join-Path $uiDir "desktop-dist") -Filter "House Insight Setup $version.exe" -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
  }
  if (-not $setupCand) {
    throw "Setup v$version introuvable. Génére d'abord: npm run desktop:pack:win"
  }
  $SetupPath = $setupCand.FullName
}

if (-not (Test-Path $SetupPath)) {
  throw "Setup introuvable: $SetupPath"
}

$nsisCandidates = @(
  "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-3.0.4.1\Bin\makensis.exe",
  "$env:ProgramFiles\NSIS\makensis.exe",
  "$env:ProgramFiles(x86)\NSIS\makensis.exe"
)
$makensis = $nsisCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $makensis) {
  throw "makensis.exe introuvable. Installe NSIS ou lance un build electron-builder."
}

$work = Join-Path $OutputDir "_updater_build"
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null

$payloadSetup = Join-Path $work "app-setup.exe"
$payloadPs1 = Join-Path $work "update-hubmarketing-auto.ps1"
Copy-Item -Force $SetupPath $payloadSetup
Copy-Item -Force (Join-Path $PSScriptRoot "update-hubmarketing-auto.ps1") $payloadPs1

$outExe = Join-Path $OutputDir "House Insight Updater $version.exe"
$payloadSetupEsc = $payloadSetup -replace "\\", "\\\\"
$payloadPs1Esc = $payloadPs1 -replace "\\", "\\\\"
$outExeEsc = $outExe -replace "\\", "\\\\"

$nsi = @"
Unicode True
Name "House Insight Updater $version"
OutFile "$outExeEsc"
RequestExecutionLevel admin
ShowInstDetails show

Page instfiles

Section "Update"
  InitPluginsDir
  SetOutPath "`$PLUGINSDIR"
  File /oname=app-setup.exe "$payloadSetupEsc"
  File /oname=update-hubmarketing-auto.ps1 "$payloadPs1Esc"
  DetailPrint "Mise a jour en cours..."
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "`$PLUGINSDIR\update-hubmarketing-auto.ps1" -SetupPath "`$PLUGINSDIR\app-setup.exe" -Silent'
  Pop `$0
  DetailPrint "Code retour: `$0"
SectionEnd
"@

$nsiPath = Join-Path $work "updater.nsi"
Set-Content -Path $nsiPath -Value $nsi -Encoding ASCII

& $makensis /V2 $nsiPath
if ($LASTEXITCODE -ne 0) {
  throw "Echec compilation updater .exe"
}
if (-not (Test-Path $outExe)) {
  throw "Updater .exe non genere"
}

Remove-Item -Recurse -Force $work
Write-Host "[HubMarketing] Updater genere: $outExe"
