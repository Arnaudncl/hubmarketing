; NSIS installer script for encaissements-email-service
; Assumes build folder layout:
;  build\app\(all service files)
;  build\tools\nssm.exe (optional, recommended)

Name "Encaissements Email Service"
OutFile "encaissements-email-service-installer.exe"
RequestExecutionLevel admin
InstallDir "$PROGRAMFILES\\encaissements-email-service"
ShowInstDetails show
ShowUninstDetails show

Var APPDIR

Section "Install"
  SetOutPath "$INSTDIR"
  ; copy app files
  File /r "app\\*.*"

  ; copy tools if present
  IfFileExists "tools\\nssm.exe" 0 +2
    File "tools\\nssm.exe"

  ; create config from example if not exists
  ${If} ${FileExists} "$INSTDIR\\config.json"
    ; exists
  ${Else}
    ; try to copy example
    IfFileExists "$INSTDIR\\config.example.json" 0 +2
      CopyFiles "$INSTDIR\\config.example.json" "$INSTDIR\\config.json"
  ${EndIf}

  ; register service using NSSM if available, otherwise leave instructions
  IfFileExists "$INSTDIR\\nssm.exe" 0 +6
    ; install service (requires node in PATH)
    ExecWait '"$INSTDIR\\nssm.exe" install encaissements-email-service node "$INSTDIR\\server.js"'
    ExecWait '"$INSTDIR\\nssm.exe" set encaissements-email-service AppDirectory "$INSTDIR"'
    ExecWait '"$INSTDIR\\nssm.exe" set encaissements-email-service Start SERVICE_AUTO_START'
    ExecWait '"$INSTDIR\\nssm.exe" start encaissements-email-service'
  0 +2
    ; no nssm found
    MessageBox MB_ICONEXCLAMATION|MB_OK "NSSM not found in installer. The service was installed but you must register it manually or place nssm.exe in the tools folder before building the installer."

  ; create uninstall shortcut
  CreateShortCut "$SMPROGRAMS\\Encaissements Email Service.lnk" "$INSTDIR\\server.js"
SectionEnd

Section "Uninstall"
  ; stop and remove service if NSSM present
  IfFileExists "$INSTDIR\\nssm.exe" 0 +4
    ExecWait '"$INSTDIR\\nssm.exe" stop encaissements-email-service'
    ExecWait '"$INSTDIR\\nssm.exe" remove encaissements-email-service confirm'

  RMDir /r "$INSTDIR"
  Delete "$SMPROGRAMS\\Encaissements Email Service.lnk"
SectionEnd
