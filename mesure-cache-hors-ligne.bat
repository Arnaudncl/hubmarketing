@echo off
setlocal
set "ROOT=%~dp0"
echo [HubMarketing] Mesure du poids du cache hors ligne...
echo (le backend doit etre demarre : start-hubmarketing.bat)
echo.
node "%ROOT%scripts\mesure-cache-hors-ligne.mjs" %*
echo.
pause
endlocal
