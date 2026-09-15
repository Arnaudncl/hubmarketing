Param(
  [string]$ManifestUrl = "",
  [string]$TaskName = "HouseInsightAutoUpdate",
  [string]$Schedule = "Daily",
  [string]$At = "03:00"
)

$ErrorActionPreference = "Stop"

if (-not $ManifestUrl) {
  $ManifestUrl = [string]$env:HUBMARKETING_UPDATE_MANIFEST_URL
}
if (-not $ManifestUrl) {
  throw "ManifestUrl obligatoire (parametre -ManifestUrl ou env HUBMARKETING_UPDATE_MANIFEST_URL)."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$scriptPath = Join-Path $repoRoot "scripts\update-hubmarketing-remote.ps1"
if (-not (Test-Path $scriptPath)) {
  throw "Script update-hubmarketing-remote.ps1 introuvable: $scriptPath"
}

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -ManifestUrl `"$ManifestUrl`" -Silent"
$trigger = if ($Schedule -ieq "Hourly") {
  New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration ([TimeSpan]::MaxValue)
} else {
  New-ScheduledTaskTrigger -Daily -At $At
}

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -RunLevel Highest -Force | Out-Null
Write-Host "[HubMarketing] Tache planifiee installee: $TaskName ($Schedule)"
