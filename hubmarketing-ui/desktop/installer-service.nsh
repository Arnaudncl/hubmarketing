!macro stopHouseInsightRuntime
  DetailPrint "Arret de House Insight en cours..."
  nsExec::ExecToLog 'cmd /C sc stop "HouseInsightBackend" >NUL 2>&1'
  Sleep 1000
  nsExec::ExecToLog 'cmd /C taskkill /IM "House Insight.exe" /F >NUL 2>&1'
  nsExec::ExecToLog 'cmd /C taskkill /FI "SERVICES eq HouseInsightBackend" /F >NUL 2>&1'
  Sleep 1000
  nsExec::ExecToLog 'cmd /C sc delete "HouseInsightBackend" >NUL 2>&1'
  Sleep 1200
!macroend

!macro customInit
  !insertmacro stopHouseInsightRuntime
!macroend

!macro customInstall
  DetailPrint "Configuration du service Windows House Insight Backend..."
  SetOutPath "$INSTDIR"
  nsExec::ExecToLog 'cmd /C if not exist "%ProgramData%\HouseInsight\offline-cache" mkdir "%ProgramData%\HouseInsight\offline-cache"'
  nsExec::ExecToLog 'cmd /C icacls "%ProgramData%\HouseInsight\offline-cache" /grant *S-1-5-32-545:(OI)(CI)(M) /T /C >NUL'
  !insertmacro stopHouseInsightRuntime
  nsExec::ExecToLog 'cmd /C sc create "HouseInsightBackend" start= auto DisplayName= "House Insight Backend Service" binPath= "\"$INSTDIR\House Insight.exe\" --service-backend --service-cache-dir=\"%ProgramData%\HouseInsight\offline-cache\" --service-port=4000 --service-cors=http://127.0.0.1:5174,http://localhost:5174"'
  nsExec::ExecToLog 'cmd /C sc description "HouseInsightBackend" "Backend HubMarketing (API + scheduler email automatique)."'
  nsExec::ExecToLog 'cmd /C sc failure "HouseInsightBackend" reset= 86400 actions= restart/5000/restart/5000/restart/5000'
  nsExec::ExecToLog 'cmd /C sc failureflag "HouseInsightBackend" 1'
  nsExec::ExecToLog 'cmd /C sc start "HouseInsightBackend"'
!macroend

!macro customUnInstall
  DetailPrint "Suppression du service Windows House Insight Backend..."
  nsExec::ExecToLog 'cmd /C sc stop "HouseInsightBackend" >NUL 2>&1'
  nsExec::ExecToLog 'cmd /C sc delete "HouseInsightBackend" >NUL 2>&1'
!macroend
