@echo off
setlocal
set "ROOT=%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%install-sage-api-service.ps1"
if errorlevel 1 (
  echo [HubMarketing] Echec installation service API Sage.
  exit /b 1
)

echo [HubMarketing] Service API Sage installe.
