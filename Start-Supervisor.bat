@echo off
cd /d E:\HubMarketing\hubmarketing-ui
start "" cmd /c npm run supervisor
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:4010/
exit
