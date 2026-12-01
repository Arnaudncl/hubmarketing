Param(
  [string]$ManifestUrl = "",
  [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"

if (-not $ManifestUrl) {
  $ManifestUrl = [string]$env:HUBMARKETING_UPDATE_MANIFEST_URL
}
if (-not $ManifestUrl) {
  throw "ManifestUrl obligatoire (parametre -ManifestUrl ou env HUBMARKETING_UPDATE_MANIFEST_URL)."
}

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

$nsisCandidates = @(
  "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-3.0.4.1\Bin\makensis.exe",
  "$env:ProgramFiles\NSIS\makensis.exe",
  "$env:ProgramFiles(x86)\NSIS\makensis.exe"
)
$makensis = $nsisCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $makensis) {
  throw "makensis.exe introuvable. Installe NSIS ou lance un build electron-builder."
}

$work = Join-Path $OutputDir "_updater_remote_build"
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null

$payloadPs1 = Join-Path $work "update-hubmarketing-remote.ps1"
Copy-Item -Force (Join-Path $PSScriptRoot "update-hubmarketing-remote.ps1") $payloadPs1

$outExe = Join-Path $OutputDir "House Insight Auto Updater $version.exe"
$payloadPs1Esc = $payloadPs1 -replace "\\", "\\\\"
$outExeEsc = $outExe -replace "\\", "\\\\"
$manifestEsc = $ManifestUrl -replace "\\", "\\\\"

$nsi = @"
Unicode True
Name "House Insight Auto Updater $version"
OutFile "$outExeEsc"
RequestExecutionLevel admin
ShowInstDetails show

Page instfiles

Section "Update"
  InitPluginsDir
  SetOutPath "`$PLUGINSDIR"
  File /oname=update-hubmarketing-remote.ps1 "$payloadPs1Esc"
  DetailPrint "Verification des mises a jour..."
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "`$PLUGINSDIR\update-hubmarketing-remote.ps1" -ManifestUrl "$manifestEsc" -Silent'
  Pop `$0
  DetailPrint "Code retour: `$0"
SectionEnd
"@

$nsiPath = Join-Path $work "updater-remote.nsi"
Set-Content -Path $nsiPath -Value $nsi -Encoding ASCII

& $makensis /V2 $nsiPath
if ($LASTEXITCODE -ne 0) {
  throw "Echec compilation updater .exe"
}
if (-not (Test-Path $outExe)) {
  throw "Updater .exe non genere"
}

Remove-Item -Recurse -Force $work
Write-Host "[HubMarketing] Updater auto genere: $outExe"
