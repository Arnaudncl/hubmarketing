<---
# build-installer.ps1
# Prepares a temporary build folder and invokes NSIS (makensis) to create the installer.
# Requirements on the machine building the installer:
# - NSIS installed (makensis available in PATH)
# - Optional: put nssm.exe into installer\tools\ to allow the installer to register the service automatically
# - Node does NOT need to be present on the build machine; the packaged app will be copied as-is.
<---

param(
  [string]$SourceDir = "..",
  [string]$OutDir = ".\dist",
  [string]$BuildDir = ".\build"
)

Write-Host "Preparing build folder..."
Remove-Item -Recurse -Force $BuildDir -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $BuildDir | Out-Null

$appDest = Join-Path $BuildDir "app"
Write-Host "Copying service files to $appDest"
Copy-Item -Recurse -Force (Join-Path $SourceDir "*") $appDest

Write-Host "Ensure tools folder exists (put nssm.exe in $BuildDir\tools if you want automatic service registration)"
New-Item -ItemType Directory -Path (Join-Path $BuildDir "tools") -ErrorAction SilentlyContinue | Out-Null

if (!(Get-Command makensis -ErrorAction SilentlyContinue)) {
  Write-Error "makensis not found in PATH. Install NSIS (https://nsis.sourceforge.io) and ensure makensis is available."
  exit 1
}

$nsi = Join-Path $PSScriptRoot "encaissements-installer.nsi"
if (!(Test-Path $nsi)) { Write-Error "NSI script not found: $nsi"; exit 1 }

if (!(Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

Push-Location $BuildDir
try {
  Write-Host "Running makensis..."
  & makensis (Join-Path $PSScriptRoot "encaissements-installer.nsi")
  if ($LASTEXITCODE -ne 0) { throw "makensis failed with exit code $LASTEXITCODE" }
  Write-Host "Moving installer to $OutDir"
  $exe = Join-Path $BuildDir "encaissements-email-service-installer.exe"
  if (Test-Path $exe) { Move-Item -Force $exe (Join-Path $OutDir (Split-Path $exe -Leaf)) }
  else { Write-Warning "Installer EXE not found after makensis." }
} finally { Pop-Location }

Write-Host "Build complete. See $OutDir for the installer.";
