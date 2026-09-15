$ErrorActionPreference = "Stop"

$rootPath = Split-Path -Parent $PSScriptRoot
$serverDir = Join-Path $rootPath "hubmarketing-ui\server"
$uiDir = Join-Path $rootPath "hubmarketing-ui"

if (-not (Test-Path $serverDir)) {
  throw "Dossier serveur introuvable: $serverDir"
}
if (-not (Test-Path $uiDir)) {
  throw "Dossier UI introuvable: $uiDir"
}

if (-not $env:UI_MODE) {
  $env:UI_MODE = "preview"
}

Start-Process -WindowStyle Hidden -FilePath "node.exe" -ArgumentList "supervisor.js" -WorkingDirectory $serverDir
