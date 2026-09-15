$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverDir = Join-Path $projectDir "server"
$logPath = Join-Path $projectDir "houseinsight-autostart.log"

$supervisorUrl = "http://127.0.0.1:4010"
$supervisorStatusUrl = "$supervisorUrl/api/supervisor/status"
$supervisorStartAllUrl = "$supervisorUrl/api/supervisor/start-all"
$apiHealthUrl = "http://127.0.0.1:4000/api/system/backend/status"

function Write-Log {
    param([string]$Message)
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "[$stamp] [watchdog] $Message" | Out-File -FilePath $logPath -Append -Encoding utf8
}

function Test-HttpUp {
    param([string]$Url, [int]$TimeoutMs = 1500)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec ([Math]::Max(1, [Math]::Ceiling($TimeoutMs / 1000))) -UseBasicParsing
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500)
    } catch {
        return $false
    }
}

function Wait-HttpStable {
    param(
        [string]$Url,
        [int]$Attempts = 3,
        [int]$TimeoutMs = 1500,
        [int]$DelayMs = 1800
    )
    for ($i = 0; $i -lt [Math]::Max(1, $Attempts); $i++) {
        if (Test-HttpUp -Url $Url -TimeoutMs $TimeoutMs) {
            return $true
        }
        if ($i -lt ($Attempts - 1)) {
            Start-Sleep -Milliseconds ([Math]::Max(250, $DelayMs))
        }
    }
    return $false
}

function Start-Supervisor {
    if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) { return $true }
    if (-not (Test-Path (Join-Path $serverDir "supervisor.js"))) {
        Write-Log "ERREUR: supervisor.js introuvable."
        return $false
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "cmd.exe"
    $psi.Arguments = "/c cd /d `"$serverDir`" && npm run supervisor"
    $psi.UseShellExecute = $true
    $psi.WindowStyle = "Hidden"
    [void][System.Diagnostics.Process]::Start($psi)
    for ($i = 0; $i -lt 30; $i++) {
        if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) { return $true }
        Start-Sleep -Milliseconds 400
    }
    return $false
}

if (Wait-HttpStable -Url $apiHealthUrl -Attempts 3 -TimeoutMs 1500 -DelayMs 1800) {
    exit 0
}

Write-Log "Backend (4000) injoignable, tentative de relance..."

if (-not (Start-Supervisor)) {
    Write-Log "ERREUR: impossible de (re)demarrer le supervisor."
    exit 1
}

try {
    $r = Invoke-WebRequest -Uri $supervisorStartAllUrl -Method Post -TimeoutSec 10 -UseBasicParsing
    Write-Log "start-all appele: HTTP $($r.StatusCode)"
} catch {
    Write-Log "ERREUR start-all: $($_.Exception.Message)"
}

Start-Sleep -Seconds 3
if (Wait-HttpStable -Url $apiHealthUrl -Attempts 5 -TimeoutMs 2000 -DelayMs 2500) {
    Write-Log "Backend de nouveau disponible."
} else {
    Write-Log "ATTENTION: backend toujours indisponible apres tentative de relance."
}
