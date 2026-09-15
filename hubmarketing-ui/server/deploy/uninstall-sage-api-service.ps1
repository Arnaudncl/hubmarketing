Param(
  [string]$ServiceName = 'HubMarketingSageApi'
)

$ErrorActionPreference = 'Stop'

$current = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($current)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Ce script doit etre execute en mode Administrateur.'
}

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
  Write-Host "Service introuvable: $ServiceName"
  exit 0
}

if ($svc.Status -ne 'Stopped') {
  Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

sc.exe delete $ServiceName | Out-Null
Write-Host "Service supprime: $ServiceName"
