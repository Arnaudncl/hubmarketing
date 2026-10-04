# House Insight - lance l'API par une TACHE PLANIFIEE au lieu du service Windows (a lancer sur la .64)
#
# Pourquoi : l'API (House Insight.exe --service-backend) ne signale pas son demarrage au
# gestionnaire de services -> erreur 1053, Windows tue le processus apres 30 s.
# Une tache planifiee n'attend aucun signal : l'API reste en ligne.
#
# Usage (sur la .64, clic droit > Executer avec PowerShell ; droits admin demandes) :
#   - compte systeme (defaut)          : install-backend-task.ps1
#   - compte Windows ayant acces a Sage : install-backend-task.ps1 -UseAccount
#     (le compte et son mot de passe sont demandes dans une fenetre Windows)

param([switch]$UseAccount)

$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "Demande des droits administrateur..." -ForegroundColor Yellow
  $relaunch = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  if ($UseAccount) { $relaunch += '-UseAccount' }
  try { Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $relaunch | Out-Null }
  catch { Write-Host "Droits administrateur refuses : $($_.Exception.Message)" -ForegroundColor Red; Read-Host "Entree pour fermer" }
  exit 0
}

try {
  $exe = Join-Path $env:ProgramFiles 'House Insight\House Insight.exe'
  if (-not (Test-Path $exe)) { throw "House Insight introuvable : $exe" }
  $cacheDir = Join-Path $env:ProgramData 'HouseInsight\offline-cache'
  $exeArgs = "--service-backend --service-cache-dir=`"$cacheDir`" --service-port=4000 --service-cors=http://127.0.0.1:5174,http://localhost:5174"

  Write-Host "Arret et desactivation du service HouseInsightBackend..."
  & sc.exe stop HouseInsightBackend | Out-Null
  & sc.exe config HouseInsightBackend start= disabled | Out-Null
  Get-Process -Name 'House Insight' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  $action   = New-ScheduledTaskAction -Execute $exe -Argument $exeArgs -WorkingDirectory (Split-Path $exe)
  $trigger  = New-ScheduledTaskTrigger -AtStartup
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 `
                -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable `
                -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

  if ($UseAccount) {
    $cred = Get-Credential -Message "Compte Windows ayant acces a Sage (ex. HOUSE\amat.arnaud)"
    if (-not $cred) { throw "Aucun compte saisi." }
    Register-ScheduledTask -TaskName 'HouseInsightBackendTask' -Action $action -Trigger $trigger -Settings $settings `
      -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
    $who = $cred.UserName
  } else {
    $runAs = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    Register-ScheduledTask -TaskName 'HouseInsightBackendTask' -Action $action -Trigger $trigger -Settings $settings `
      -Principal $runAs -Force | Out-Null
    $who = 'SYSTEM'
  }

  Write-Host "Demarrage de l'API ($who)..."
  Start-ScheduledTask -TaskName 'HouseInsightBackendTask'

  $ok = $false
  $deadline = (Get-Date).AddMinutes(3)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    try {
      $req = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:4000/')
      $req.Proxy = $null; $req.Timeout = 4000; $req.ReadWriteTimeout = 4000
      $resp = $req.GetResponse(); $resp.Close(); $ok = $true; break
    } catch { Write-Host "  en attente de l'API..." }
  }
  Write-Host ""
  if ($ok) {
    Write-Host "API en ligne sur le port 4000 (tache HouseInsightBackendTask, compte $who)." -ForegroundColor Green
  } else {
    Write-Host "La tache est creee mais l'API ne repond pas encore apres 3 minutes." -ForegroundColor Red
  }
} catch {
  Write-Host "ERREUR : $($_.Exception.Message)" -ForegroundColor Red
}
Read-Host "Entree pour fermer"
