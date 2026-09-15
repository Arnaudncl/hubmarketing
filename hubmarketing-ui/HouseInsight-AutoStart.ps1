$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverDir = Join-Path $projectDir "server"
$rootDir = Split-Path -Parent $projectDir
$uiBuildScript = Join-Path $rootDir "scripts\build-ui-if-needed.ps1"
$logPath = Join-Path $projectDir "houseinsight-autostart.log"

$supervisorUrl = "http://127.0.0.1:4010"
$supervisorStatusUrl = "$supervisorUrl/api/supervisor/status"
$supervisorStartAllUrl = "$supervisorUrl/api/supervisor/start-all"
$uiUrl = "http://127.0.0.1:5174"

function Write-Log {
    param([string]$Message)
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "[$stamp] $Message" | Out-File -FilePath $logPath -Append -Encoding utf8
}

function Test-HttpUp {
    param([string]$Url, [int]$TimeoutMs = 1200)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec ([Math]::Max(1, [Math]::Ceiling($TimeoutMs / 1000))) -UseBasicParsing
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500)
    } catch {
        return $false
    }
}

function Invoke-SafePost {
    param([string]$Url, [int]$Attempts = 2, [int]$DelayMs = 450)
    $lastMessage = ""
    for ($i = 0; $i -lt [Math]::Max(1, $Attempts); $i++) {
        try {
            $response = Invoke-WebRequest -Uri $Url -Method Post -TimeoutSec 10 -UseBasicParsing
            $statusCode = [int]$response.StatusCode
            if ($statusCode -ge 200 -and $statusCode -lt 300) {
                return [PSCustomObject]@{ Ok = $true; StatusCode = $statusCode }
            }
            $lastMessage = "HTTP $statusCode"
        } catch {
            $lastMessage = $_.Exception.Message
        }
        if ($i -lt ($Attempts - 1)) { Start-Sleep -Milliseconds ([Math]::Max(150, $DelayMs)) }
    }
    return [PSCustomObject]@{ Ok = $false; Message = $lastMessage }
}

function Wait-HttpUp {
    param([string]$Url, [int]$Attempts = 30, [int]$DelayMs = 500)
    for ($i = 0; $i -lt [Math]::Max(1, $Attempts); $i++) {
        if (Test-HttpUp -Url $Url -TimeoutMs ([Math]::Max(900, $DelayMs))) { return $true }
        Start-Sleep -Milliseconds $DelayMs
    }
    return $false
}

function Start-Supervisor {
    if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) {
        Write-Log "Supervisor deja en ligne."
        return $true
    }
    if (-not (Test-Path (Join-Path $serverDir "supervisor.js"))) {
        Write-Log "ERREUR: supervisor.js introuvable dans $serverDir"
        return $false
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "cmd.exe"
    $psi.Arguments = "/c cd /d `"$serverDir`" && npm run supervisor"
    $psi.UseShellExecute = $true
    $psi.WindowStyle = "Hidden"
    [void][System.Diagnostics.Process]::Start($psi)

    for ($i = 0; $i -lt 30; $i++) {
        if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) {
            Write-Log "Supervisor demarre avec succes."
            return $true
        }
        Start-Sleep -Milliseconds 400
    }
    Write-Log "ERREUR: supervisor n'a pas repondu apres 12s."
    return $false
}

function Ensure-UiBuild {
    if (-not (Test-Path $uiBuildScript)) { return $true }
    try {
        powershell -NoProfile -ExecutionPolicy Bypass -File $uiBuildScript | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch {
        Write-Log "ERREUR build UI: $($_.Exception.Message)"
        return $false
    }
}

Write-Log "=== Demarrage automatique House Insight ==="

if (-not (Ensure-UiBuild)) {
    Write-Log "Build UI KO, poursuite avec le build existant."
}

if (-not (Start-Supervisor)) {
    Write-Log "Echec demarrage supervisor, abandon."
    exit 1
}

$startResult = Invoke-SafePost -Url $supervisorStartAllUrl
if (-not $startResult.Ok) {
    Write-Log "start-all a renvoye une erreur: $($startResult.Message)"
} else {
    Write-Log "start-all OK."
}

$uiUp = Wait-HttpUp -Url $uiUrl -Attempts 30 -DelayMs 500
if ($uiUp) {
    Write-Log "UI disponible sur $uiUrl."
} else {
    Write-Log "ATTENTION: UI toujours indisponible apres 15s d'attente."
}

Write-Log "=== Fin sequence de demarrage ==="
