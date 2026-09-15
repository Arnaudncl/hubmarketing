@echo off
setlocal
set "ROOT=%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%update-hubmarketing-auto.ps1" -Silent
if errorlevel 1 (
  echo [HubMarketing] Echec mise a jour auto.
  exit /b 1
)

echo [HubMarketing] Mise a jour auto terminee.
endlocal
