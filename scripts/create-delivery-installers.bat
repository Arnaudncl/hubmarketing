@echo off
setlocal
set "ROOT=%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%create-delivery-installers.ps1" -BuildWindows
if errorlevel 1 (
  echo [HubMarketing] Echec creation pack installateurs.
  exit /b 1
)

echo [HubMarketing] Pack installateurs cree.
endlocal
