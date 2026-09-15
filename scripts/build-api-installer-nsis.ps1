Param(
  [string]$OutputDir = "",
  [string]$InstallerName = "HubMarketing-Sage-API-Setup.exe"
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutputDir) {
  $OutputDir = Join-Path $repoRoot "releases"
}
New-Item -ItemType Directory -Force $OutputDir | Out-Null

$apiZip = Get-ChildItem -Path $OutputDir -Filter "hubmarketing-sage-api-*.zip" -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if (-not $apiZip) {
  & (Join-Path $PSScriptRoot "create-sage-api-bundle.ps1") -OutputDir $OutputDir
  $apiZip = Get-ChildItem -Path $OutputDir -Filter "hubmarketing-sage-api-*.zip" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
}
if (-not $apiZip) {
  throw "Bundle API introuvable."
}

$nsisCandidates = @(
  "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-3.0.4.1\Bin\makensis.exe",
  "$env:ProgramFiles\NSIS\makensis.exe",
  "$env:ProgramFiles(x86)\NSIS\makensis.exe"
)
$makensis = $nsisCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $makensis) {
  throw "makensis.exe introuvable. Installe NSIS ou lance un build electron-builder au moins une fois."
}

$work = Join-Path $OutputDir "_api_nsis_build"
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null
$stage = Join-Path $work "stage"
New-Item -ItemType Directory -Force $stage | Out-Null

Expand-Archive -Path $apiZip.FullName -DestinationPath $stage -Force

$nsiPath = Join-Path $work "hubmarketing-sage-api-installer.nsi"
$outExe = Join-Path $OutputDir $InstallerName
$stageEscaped = $stage -replace "\\", "\\\\"
$outEscaped = $outExe -replace "\\", "\\\\"

$nsi = @"
Unicode True
Name "HubMarketing Sage API"
OutFile "$outEscaped"
InstallDir "$PROGRAMFILES64\HubMarketing\SageApi"
RequestExecutionLevel admin
ShowInstDetails show

Page directory
Page instfiles

Section "Install"
  SetOutPath "$INSTDIR"
  File /r "$stageEscaped\*.*"
  DetailPrint "Installation du service Windows API..."
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\deploy\install-sage-api-service.ps1"'
  Pop `$0
  DetailPrint "Code retour install service: `$0"
SectionEnd
"@
Set-Content -Path $nsiPath -Value $nsi -Encoding ASCII

& $makensis /V2 $nsiPath
if ($LASTEXITCODE -ne 0) {
  throw "Echec compilation NSIS."
}
if (-not (Test-Path $outExe)) {
  throw "Installateur API .exe non genere."
}

Remove-Item -Recurse -Force $work
Write-Host "[HubMarketing] Installateur API genere: $outExe"
