Param(
  [string]$OutputDir = "",
  [string]$InstallerName = "HubMarketing-Sage-API-Installer.exe"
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
  throw "Impossible de trouver le bundle API zip."
}

$work = Join-Path $OutputDir "_api_installer_build"
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $work | Out-Null

Copy-Item $apiZip.FullName (Join-Path $work "01-API-SAGE.zip") -Force

$installBat = @"
@echo off
setlocal
set "ROOT=%~dp0"
set "ZIP=%ROOT%01-API-SAGE.zip"
set "DEST=%ProgramData%\HubMarketing\SageApi"

if not exist "%ZIP%" (
  echo [HubMarketing] Fichier introuvable: %ZIP%
  pause
  exit /b 1
)

echo [HubMarketing] Extraction vers %DEST% ...
if exist "%DEST%" rmdir /s /q "%DEST%"
mkdir "%DEST%" >nul 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path '%ZIP%' -DestinationPath '%DEST%' -Force"
if errorlevel 1 (
  echo [HubMarketing] Echec extraction API.
  pause
  exit /b 1
)

cd /d "%DEST%"
echo [HubMarketing] Installation du service API (admin requis)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%DEST%\deploy\install-sage-api-service.ps1"
if errorlevel 1 (
  echo [HubMarketing] Echec installation API Sage.
  pause
  exit /b 1
)

echo.
echo [HubMarketing] API installee.
echo Health: http://127.0.0.1:4000/api/health
pause
endlocal
"@
Set-Content -Path (Join-Path $work "INSTALL-API-SAGE.bat") -Value $installBat -Encoding ASCII

$sedPath = Join-Path $work "api-installer.sed"
$targetExe = Join-Path $OutputDir $InstallerName
$sourceFiles = Join-Path $work "CABSRC"
New-Item -ItemType Directory -Force $sourceFiles | Out-Null
Copy-Item (Join-Path $work "01-API-SAGE.zip") $sourceFiles -Force
Copy-Item (Join-Path $work "INSTALL-API-SAGE.bat") $sourceFiles -Force

$sed = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=0
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=Installation terminee.
TargetName=$targetExe
FriendlyName=HubMarketing Sage API Installer
AppLaunched=cmd /c INSTALL-API-SAGE.bat
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
SourceFiles=SourceFiles
FileKey=SourceFiles
[SourceFiles]
SourceFiles0=$sourceFiles
[SourceFiles0]
%FILE0%=01-API-SAGE.zip
%FILE1%=INSTALL-API-SAGE.bat
[Strings]
FILE0=01-API-SAGE.zip
FILE1=INSTALL-API-SAGE.bat
"@
Set-Content -Path $sedPath -Value $sed -Encoding ASCII

$iexpress = Join-Path $env:SystemRoot "System32\iexpress.exe"
if (-not (Test-Path $iexpress)) {
  throw "iexpress.exe introuvable sur cette machine."
}

& $iexpress /N $sedPath
if ($LASTEXITCODE -ne 0) {
  throw "Echec generation installateur API .exe via IExpress."
}

if (-not (Test-Path $targetExe)) {
  throw "Installateur API .exe non genere."
}

Remove-Item -Recurse -Force $work
Write-Host "[HubMarketing] Installateur API genere: $targetExe"
