$ErrorActionPreference = "Stop"

$serverDir = "E:\HubMarketing\hubmarketing-ui\server"
$supervisorPort = 4011

if (-not (Test-Path $serverDir)) {
  throw "Dossier serveur introuvable: $serverDir"
}

$isListening = $false
try {
  $null = Get-NetTCPConnection -LocalPort $supervisorPort -State Listen -ErrorAction Stop
  $isListening = $true
} catch {
  $isListening = $false
}

if (-not $isListening) {
  $oldPort = $env:SUPERVISOR_PORT
  $env:SUPERVISOR_PORT = "$supervisorPort"
  Start-Process -WindowStyle Hidden -FilePath "node.exe" -ArgumentList "supervisor.js" -WorkingDirectory $serverDir
  if ($null -ne $oldPort) {
    $env:SUPERVISOR_PORT = $oldPort
  } else {
    Remove-Item Env:SUPERVISOR_PORT -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 2
}

