; Arret du service et des processus House Insight (sans supprimer le service :
; son compte de connexion "Log On" doit survivre aux mises a jour).
!macro stopHouseInsightRuntime
  DetailPrint "Arret de House Insight en cours..."
  nsExec::ExecToLog 'cmd /C schtasks /end /tn "HouseInsightBackendTask" >NUL 2>&1'
  nsExec::ExecToLog 'cmd /C sc stop "HouseInsightBackend" >NUL 2>&1'
  Sleep 1000
  nsExec::ExecToLog 'cmd /C taskkill /IM "House Insight.exe" /F >NUL 2>&1'
  nsExec::ExecToLog 'cmd /C taskkill /FI "SERVICES eq HouseInsightBackend" /F >NUL 2>&1'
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
  ; Serveur central : l API tourne via la tache planifiee "HouseInsightBackendTask"
  ; (pas de service Windows -> pas d erreur 1053). On relance la tache, sans toucher au service.
  nsExec::ExecToStack 'cmd /C schtasks /query /tn "HouseInsightBackendTask" >NUL 2>&1'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 hiServiceSetup
    DetailPrint "Relance de la tache HouseInsightBackendTask..."
    nsExec::ExecToLog 'cmd /C schtasks /run /tn "HouseInsightBackendTask"'
    Goto hiServiceDone
  hiServiceSetup:
  ; Service existant : on met seulement a jour le programme (sc config conserve le compte
  ; de connexion et son mot de passe, ex. un compte Windows ayant acces a Sage).
  ; Sinon : creation (compte LocalSystem par defaut).
  nsExec::ExecToStack 'cmd /C sc query "HouseInsightBackend" >NUL 2>&1'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 +3
    nsExec::ExecToLog 'cmd /C sc config "HouseInsightBackend" start= auto DisplayName= "House Insight Backend Service" binPath= "\"$INSTDIR\House Insight.exe\" --service-backend --service-cache-dir=\"%ProgramData%\HouseInsight\offline-cache\" --service-port=4000 --service-cors=http://127.0.0.1:5174,http://localhost:5174"'
    Goto +2
  nsExec::ExecToLog 'cmd /C sc create "HouseInsightBackend" start= auto DisplayName= "House Insight Backend Service" binPath= "\"$INSTDIR\House Insight.exe\" --service-backend --service-cache-dir=\"%ProgramData%\HouseInsight\offline-cache\" --service-port=4000 --service-cors=http://127.0.0.1:5174,http://localhost:5174"'
  nsExec::ExecToLog 'cmd /C sc description "HouseInsightBackend" "Backend HubMarketing (API + scheduler email automatique)."'
  nsExec::ExecToLog 'cmd /C sc failure "HouseInsightBackend" reset= 86400 actions= restart/5000/restart/5000/restart/5000'
  nsExec::ExecToLog 'cmd /C sc failureflag "HouseInsightBackend" 1'
  nsExec::ExecToLog 'cmd /C sc start "HouseInsightBackend"'
  hiServiceDone:
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'cmd /C sc stop "HouseInsightBackend" >NUL 2>&1'
  ; Mise a jour : l'ancien desinstalleur est lance avant l'installation de la nouvelle
  ; version -> on garde le service (et son compte). Suppression seulement si vraie desinstallation.
  ${ifNot} ${isUpdated}
    DetailPrint "Suppression du service Windows House Insight Backend..."
    nsExec::ExecToLog 'cmd /C sc delete "HouseInsightBackend" >NUL 2>&1'
  ${endIf}
!macroend
