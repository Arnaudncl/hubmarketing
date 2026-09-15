@echo off
setlocal
set "ROOT=%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%build-desktop-installers.ps1" -Target win
if errorlevel 1 (
  echo [HubMarketing] Echec build installateur Windows.
  exit /b 1
)

echo [HubMarketing] Installeur Windows publie dans le dossier updates configure/auto-detecte.
