Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverDir = Join-Path $projectDir "server"
$rootDir = Split-Path -Parent $projectDir
$uiBuildScript = Join-Path $rootDir "scripts\build-ui-if-needed.ps1"

$script:supervisorProcess = $null

$supervisorUrl = "http://127.0.0.1:4010"
$supervisorStatusUrl = "$supervisorUrl/api/supervisor/status"
$supervisorStartAllUrl = "$supervisorUrl/api/supervisor/start-all"
$supervisorStopAllUrl = "$supervisorUrl/api/supervisor/stop-all"
$apiUrl = "http://127.0.0.1:4000/"
$apiStaticUiUrl = "http://127.0.0.1:4000/app/"
$uiUrl = "http://127.0.0.1:5174"

function Test-HttpUp {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$TimeoutMs = 1200
    )
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec ([Math]::Max(1, [Math]::Ceiling($TimeoutMs / 1000))) -UseBasicParsing
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500)
    } catch {
        return $false
    }
}

function Invoke-SafePost {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$Attempts = 2,
        [int]$DelayMs = 450
    )
    $lastMessage = ""
    for ($i = 0; $i -lt [Math]::Max(1, $Attempts); $i++) {
        try {
            $response = Invoke-WebRequest -Uri $Url -Method Post -TimeoutSec 10 -UseBasicParsing
            $statusCode = [int]$response.StatusCode
            $raw = ""
            try { $raw = [string]$response.Content } catch {}
            $message = "HTTP $statusCode"
            if ($raw) {
                try {
                    $json = $raw | ConvertFrom-Json -ErrorAction Stop
                    if ($null -ne $json -and $json.PSObject.Properties.Name -contains "message") {
                        $message = [string]$json.message
                    }
                } catch {}
            }
            if ($statusCode -ge 200 -and $statusCode -lt 300) {
                return [PSCustomObject]@{
                    Ok = $true
                    StatusCode = $statusCode
                    Message = $message
                }
            }
            $lastMessage = $message
        } catch {
            $lastMessage = $_.Exception.Message
            try {
                if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
                    $lastMessage = [string]$_.ErrorDetails.Message
                }
            } catch {}
        }
        if ($i -lt ($Attempts - 1)) {
            Start-Sleep -Milliseconds ([Math]::Max(150, $DelayMs))
        }
    }
    return [PSCustomObject]@{
        Ok = $false
        StatusCode = 0
        Message = [string]$lastMessage
    }
}

function Wait-HttpUp {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$Attempts = 20,
        [int]$DelayMs = 500
    )
    for ($i = 0; $i -lt [Math]::Max(1, $Attempts); $i++) {
        if (Test-HttpUp -Url $Url -TimeoutMs ([Math]::Max(900, $DelayMs))) {
            return $true
        }
        Start-Sleep -Milliseconds $DelayMs
    }
    return $false
}

function Kill-Port {
    param([Parameter(Mandatory = $true)][int]$Port)
    try {
        $owners = Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($pid in $owners) {
            Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

function Start-Supervisor {
    if ($null -ne $script:supervisorProcess -and -not $script:supervisorProcess.HasExited) {
        return $true
    }
    if (-not (Test-Path (Join-Path $serverDir "supervisor.js"))) {
        return $false
    }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "cmd.exe"
    $psi.Arguments = "/c cd /d `"$serverDir`" && npm run supervisor"
    $psi.UseShellExecute = $true
    $psi.WindowStyle = "Minimized"
    $script:supervisorProcess = [System.Diagnostics.Process]::Start($psi)

    for ($i = 0; $i -lt 30; $i++) {
        if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) {
            return $true
        }
        Start-Sleep -Milliseconds 400
    }
    return $false
}

function Ensure-UiBuild {
    if (-not (Test-Path $uiBuildScript)) {
        return $true
    }
    try {
        powershell -NoProfile -ExecutionPolicy Bypass -File $uiBuildScript | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Stop-All {
    Invoke-SafePost -Url $supervisorStopAllUrl | Out-Null
    if ($null -ne $script:supervisorProcess -and -not $script:supervisorProcess.HasExited) {
        try { $script:supervisorProcess.Kill() } catch {}
        $script:supervisorProcess = $null
    }
    Kill-Port -Port 5174
    Kill-Port -Port 4000
    Kill-Port -Port 4010
}

function Open-BestUi {
    if (Test-HttpUp -Url $uiUrl -TimeoutMs 900) {
        Start-Process $uiUrl
        return
    }
    if (Test-HttpUp -Url $apiUrl -TimeoutMs 900) {
        Start-Process $apiStaticUiUrl
        return
    }
    if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) {
        Start-Process $supervisorUrl
    }
}

function New-Btn {
    param(
        [string]$Text, [int]$X, [int]$Y, [int]$W,
        [int]$R, [int]$G, [int]$B,
        [int]$FR, [int]$FG, [int]$FB
    )
    $btn = New-Object System.Windows.Forms.Button
    $btn.Text = $Text
    $btn.Location = New-Object System.Drawing.Point($X, $Y)
    $btn.Size = New-Object System.Drawing.Size($W, 44)
    $btn.FlatStyle = "Flat"
    $btn.FlatAppearance.BorderSize = 0
    $btn.BackColor = [System.Drawing.Color]::FromArgb($R, $G, $B)
    $btn.ForeColor = [System.Drawing.Color]::FromArgb($FR, $FG, $FB)
    $btn.Font = New-Object System.Drawing.Font("Segoe UI", 10, [System.Drawing.FontStyle]::Bold)
    $btn.Cursor = [System.Windows.Forms.Cursors]::Hand
    return $btn
}

# Window
$form = New-Object System.Windows.Forms.Form
$form.Text = "HOUSE. Insight"
$form.Size = New-Object System.Drawing.Size(360, 240)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedSingle"
$form.MaximizeBox = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(20, 20, 20)
$form.Font = New-Object System.Drawing.Font("Segoe UI", 10)

# Title
$title = New-Object System.Windows.Forms.Label
$title.Text = "HOUSE. Insight"
$title.Font = New-Object System.Drawing.Font("Segoe UI", 15, [System.Drawing.FontStyle]::Bold)
$title.Location = New-Object System.Drawing.Point(20, 20)
$title.Size = New-Object System.Drawing.Size(320, 32)
$title.ForeColor = [System.Drawing.Color]::White
$form.Controls.Add($title)

# Status
$status = New-Object System.Windows.Forms.Label
$status.Text = "Serveur arrete"
$status.Font = New-Object System.Drawing.Font("Segoe UI", 9)
$status.Location = New-Object System.Drawing.Point(22, 58)
$status.Size = New-Object System.Drawing.Size(320, 20)
$status.ForeColor = [System.Drawing.Color]::FromArgb(120, 100, 80)
$form.Controls.Add($status)

# Start
$btnStart = New-Btn "Demarrer" 20 94 150 232 221 208 26 26 26
$btnStart.Add_Click({
    $status.Text = "Verification build UI..."
    $status.ForeColor = [System.Drawing.Color]::FromArgb(190, 170, 120)
    if (-not (Ensure-UiBuild)) {
        $status.Text = "Build UI KO, lancement avec build existant..."
        Start-Sleep -Milliseconds 900
    }
    $status.Text = "Demarrage en cours..."
    $ok = Start-Supervisor
    if (-not $ok) {
        $status.Text = "Echec lancement supervisor"
        $status.ForeColor = [System.Drawing.Color]::FromArgb(200, 90, 90)
        return
    }
    $startResult = Invoke-SafePost -Url $supervisorStartAllUrl
    $startWarning = ""
    if (-not $startResult.Ok) {
        $startWarning = [string]$startResult.Message
        $status.Text = "Supervisor OK, verification services..."
        $status.ForeColor = [System.Drawing.Color]::FromArgb(220, 150, 90)
        Start-Sleep -Milliseconds 700
    }
    $status.Text = "Demarrage UI (port 5174)..."
    $uiUp = Wait-HttpUp -Url $uiUrl -Attempts 25 -DelayMs 500
    if ($uiUp) {
        if ([string]::IsNullOrWhiteSpace($startWarning)) {
            $status.Text = "En cours sur localhost:5174"
            $status.ForeColor = [System.Drawing.Color]::FromArgb(80, 180, 100)
        } else {
            $status.Text = "UI OK, avertissement start-all"
            $status.ForeColor = [System.Drawing.Color]::FromArgb(220, 150, 90)
        }
        $btnStart.Enabled = $false
        $btnStop.Enabled = $true
        $btnOpen.Enabled = $true
        Start-Process $uiUrl
        return
    }

    $apiUp = Test-HttpUp -Url $apiUrl -TimeoutMs 1000
    if ($apiUp) {
        if ([string]::IsNullOrWhiteSpace($startWarning)) {
            $status.Text = "Backend OK, UI 5174 indisponible (fallback /app)"
        } else {
            $status.Text = "Backend OK, start-all a renvoye un avertissement"
        }
        $status.ForeColor = [System.Drawing.Color]::FromArgb(220, 150, 90)
        $btnStart.Enabled = $true
        $btnStop.Enabled = $true
        $btnOpen.Enabled = $true
        Start-Process $apiStaticUiUrl
        return
    }

    if ([string]::IsNullOrWhiteSpace($startWarning)) {
        $status.Text = "Demarrage incomplet (UI+API indisponibles)"
    } else {
        $msg = $startWarning
        if ($msg.Length -gt 60) { $msg = $msg.Substring(0, 60) + "..." }
        $status.Text = "Start-all KO: $msg"
    }
    $status.ForeColor = [System.Drawing.Color]::FromArgb(200, 90, 90)
    $btnStart.Enabled = $true
    $btnStop.Enabled = $true
    $btnOpen.Enabled = $true
    if (Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900) {
        Start-Process $supervisorUrl
    }
})
$form.Controls.Add($btnStart)

# Stop
$btnStop = New-Btn "Arreter" 180 94 140 40 40 40 180 180 180
$btnStop.Enabled = $false
$btnStop.Add_Click({
    Stop-All
    $status.Text = "Serveur arrete"
    $status.ForeColor = [System.Drawing.Color]::FromArgb(120, 100, 80)
    $btnStart.Enabled = $true
    $btnStop.Enabled = $false
    $btnOpen.Enabled = $false
})
$form.Controls.Add($btnStop)

# Open UI
$btnOpen = New-Btn "Ouvrir House Insight" 20 150 300 26 26 26 255 255 255
$btnOpen.Enabled = $false
$btnOpen.Add_Click({
    Open-BestUi
})
$form.Controls.Add($btnOpen)

# On show: detect current status
$form.Add_Shown({
    $supervisorUp = Test-HttpUp -Url $supervisorStatusUrl -TimeoutMs 900
    $uiUp = Test-HttpUp -Url $uiUrl -TimeoutMs 900
    $apiUp = Test-HttpUp -Url $apiUrl -TimeoutMs 900
    if ($uiUp) {
        $status.Text = "En cours sur localhost:5174"
        $status.ForeColor = [System.Drawing.Color]::FromArgb(80, 180, 100)
        $btnStart.Enabled = $false
        $btnStop.Enabled = $true
        $btnOpen.Enabled = $true
        return
    }
    if ($supervisorUp -or $apiUp) {
        $status.Text = "Service partiel (UI 5174 indisponible)"
        $status.ForeColor = [System.Drawing.Color]::FromArgb(220, 150, 90)
        $btnStart.Enabled = $true
        $btnStop.Enabled = $true
        $btnOpen.Enabled = $true
        return
    }
    $status.Text = "Serveur arrete"
    $status.ForeColor = [System.Drawing.Color]::FromArgb(120, 100, 80)
    $btnStart.Enabled = $true
    $btnStop.Enabled = $false
    $btnOpen.Enabled = $false
})

# Cleanup
$form.Add_FormClosing({
    # Ne pas tuer automatiquement House Insight si lancé
})

[void]$form.ShowDialog()
