param(
  [string]$SevenZipExe = 'C:\Program Files\7-Zip\7z.exe',
  [string]$SevenZipSfx = 'C:\Program Files\7-Zip\7z.sfx',
  [string]$SourceDir = '..',
  [string]$OutDir = '.\dist',
  [string]$BuildDir = '.\sfx-build'
)

if (!(Test-Path $SevenZipExe)) { Write-Error "7z.exe not found at $SevenZipExe"; exit 1 }
if (!(Test-Path $SevenZipSfx)) { Write-Error "7z.sfx not found at $SevenZipSfx"; exit 1 }

Write-Host "Preparing SFX build folder..."
Remove-Item -Recurse -Force $BuildDir -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $BuildDir | Out-Null

$appDest = Join-Path $BuildDir "app"
Copy-Item -Recurse -Force (Join-Path $SourceDir "*") $appDest

# Ensure install script exists in package
$installBat = Join-Path $BuildDir "install.bat"
@"
@echo off
SETLOCAL
echo Installing Encaissements Email Service...
set DEST=%ProgramFiles%\encaissements-email-service
if not exist "%DEST%" mkdir "%DEST%"
xcopy "%~dp0app\*" "%DEST%" /E /I /Y >nul
echo Files copied to %DEST%

REM If nssm is included, register service
if exist "%DEST%\\tools\\nssm.exe" (
  echo Registering service with NSSM...
  pushd "%DEST%\\tools"
  "%DEST%\\tools\\nssm.exe" install encaissements-email-service node "%DEST%\\server.js"
  "%DEST%\\tools\\nssm.exe" set encaissements-email-service AppDirectory "%DEST%"
  "%DEST%\\tools\\nssm.exe" set encaissements-email-service Start SERVICE_AUTO_START
  "%DEST%\\tools\\nssm.exe" start encaissements-email-service
  popd
) else (
  echo NSSM not found. To register the service automatically, place nssm.exe into the tools folder before packaging.
)

echo Installation complete.
pause
"@> $installBat

Write-Host "Creating 7z archive..."
if (!(Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

$archive = Join-Path $BuildDir "package.7z"
Start-Process -FilePath $SevenZipExe -ArgumentList "a","-t7z","$archive","$BuildDir\*" -NoNewWindow -Wait | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Error "7z failed"; exit 1 }

# Create SFX config
$sfxConfig = @"
;!@Install@!UTF-8!
Title="Encaissements Email Service Installer"
BeginPrompt="This will install Encaissements Email Service to %ProgramFiles%\\encaissements-email-service"
RunProgram="install.bat"
;!@InstallEnd@!
"@

$sfxCfgPath = Join-Path $BuildDir "sfx-config.txt"
Set-Content -Encoding UTF8 -Path $sfxCfgPath -Value $sfxConfig

# Build final EXE by concatenating 7z.sfx + config + archive
$outExe = Join-Path $OutDir "encaissements-email-service-installer.exe"
Write-Host "Building SFX executable $outExe ..."

[IO.File]::WriteAllBytes($outExe, [IO.File]::ReadAllBytes($SevenZipSfx))

[byte[]]$cfg = [System.Text.Encoding]::UTF8.GetBytes((Get-Content -Raw -Path $sfxCfgPath))
$fs = [IO.File]::Open($outExe, [IO.FileMode]::Append)
$fs.Write($cfg, 0, $cfg.Length)
$fs.Close()

[byte[]]$arch = [IO.File]::ReadAllBytes($archive)
$fs = [IO.File]::Open($outExe, [IO.FileMode]::Append)
$fs.Write($arch, 0, $arch.Length)
$fs.Close()

Write-Host "SFX builder finished. Output: $outExe"
