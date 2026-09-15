# Encaissements Email Service — Windows Installer builder

This folder contains an NSIS script and a PowerShell helper to build a Windows installer (EXE) that deploys `encaissements-email-service` to `C:\Program Files\encaissements-email-service` and optionally registers it as a Windows service using `nssm.exe`.

Prerequisites on the build machine:
- NSIS (makensis) installed and in `PATH` (https://nsis.sourceforge.io)
- PowerShell (Windows)
- Optional: `nssm.exe` placed in `installer\tools\nssm.exe` to allow the installer to auto-register the Windows service.

Build steps:

1. Open PowerShell in `encaissements-email-service\installer`.
2. (Optional) Copy `nssm.exe` into `installer\tools` if you want the installer to register the service automatically.
3. Run:

```powershell
.\build-installer.ps1 -SourceDir .. -OutDir .\dist
```

4. If successful, the generated EXE will be in `installer\dist`.

Notes for the target server (where installer runs):
- The target server must have Node.js installed and available in `PATH` (or you must package a portable `node.exe` into the app directory before building the installer).
- If `nssm.exe` is present in the installer, the installer will try to register the service using NSSM and start it. If NSSM is not present, the installer will copy files and leave instructions.
- You should edit `config.json` after installation (or copy your configured `config.json` into the app folder before building the installer). The example `config.example.json` has `apiKey` set to `replace-me` — change it.

Security recommendations:
- Set a strong `apiKey` in `config.json`.
- Run the service under an account with limited privileges.
- Use a reverse proxy (IIS/NGINX) with TLS if exposing the service externally.
