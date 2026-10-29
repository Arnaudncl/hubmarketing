# House Insight - installation de l'agent de deploiement (A LANCER UNE SEULE FOIS sur la .64)
#
# Sur PCARNAUD2 (192.168.21.90), en bureau a distance :
#   clic droit sur ce fichier > "Executer avec PowerShell" (en administrateur), ou :
#   powershell -ExecutionPolicy Bypass -File "<chemin>\install-agent.ps1"
#
# - Retrouve le dossier local du partage "Server-H01".
# - Copie l'agent dans C:\ProgramData\HouseInsight\deploy-agent (modifiable par les admins seulement).
# - Cree la tache planifiee "HouseInsightDeployAgent" (SYSTEM, toutes les minutes).

$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # Relance automatique en administrateur (fenetre de confirmation Windows / UAC).
  Write-Host "Demande des droits administrateur..." -ForegroundColor Yellow
  try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
    ) | Out-Null
  } catch {
    Write-Host "Droits administrateur refuses : $($_.Exception.Message)" -ForegroundColor Red
    Read-Host "Entree pour fermer"
  }
  exit 0
}

$share = Get-SmbShare -Name 'Server-H01' -ErrorAction SilentlyContinue
if (-not $share) { throw "Partage 'Server-H01' introuvable sur cette machine." }
$root = Join-Path $share.Path 'house-insight'
foreach ($d in @($root, (Join-Path $root 'incoming'), (Join-Path $root 'processed'), (Join-Path $root 'logs'))) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

$agentDir = Join-Path $env:ProgramData 'HouseInsight\deploy-agent'
if (-not (Test-Path $agentDir)) { New-Item -ItemType Directory -Path $agentDir -Force | Out-Null }
$source = Join-Path $PSScriptRoot 'deploy-agent.ps1'
if (-not (Test-Path $source)) { throw "deploy-agent.ps1 introuvable a cote de ce script." }
Copy-Item $source (Join-Path $agentDir 'deploy-agent.ps1') -Force

$agentPath = Join-Path $agentDir 'deploy-agent.ps1'
$taskArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$agentPath`" -Root `"$root`""
$action   = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $taskArgs
$trigger  = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -StartWhenAvailable
$runAs    = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'HouseInsightDeployAgent' -Action $action -Trigger $trigger -Settings $settings -Principal $runAs -Force | Out-Null

$status = [ordered]@{ state = 'ready'; version = ''; message = 'Agent installe, en attente de deploiement.'; at = (Get-Date).ToString('o'); host = $env:COMPUTERNAME }
($status | ConvertTo-Json) | Set-Content -Path (Join-Path $root 'status.json') -Encoding UTF8

Write-Host ""
Write-Host "Agent de deploiement installe." -ForegroundColor Green
Write-Host "  Dossier surveille : $root\incoming"
Write-Host "  Agent             : $agentPath"
Write-Host "  Tache planifiee   : HouseInsightDeployAgent (SYSTEM, toutes les minutes)"
Write-Host ""
Read-Host "Entree pour fermer"
