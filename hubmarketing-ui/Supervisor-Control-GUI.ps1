Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = "SilentlyContinue"
$projectDir = "E:\HubMarketing\hubmarketing-ui"
$serverDir = Join-Path $projectDir "server"
$supervisorPort = 4010
$apiPort = 4000
$uiPort = 5173

$supervisorBase = "http://127.0.0.1:$supervisorPort"
$uiBase = "http://127.0.0.1:$uiPort"
$inventoryUrl = "$uiBase/?standalone=inventory"

function Test-HttpUp {
    param([string]$Url,[int]$TimeoutSec = 2)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec $TimeoutSec -UseBasicParsing
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500)
    } catch {
        return $false
    }
}

function Invoke-JsonGet {
    param([string]$Url, $Fallback = $null)
    try { return Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec 4 } catch { return $Fallback }
}

function Invoke-SafePost {
    param([string]$Url)
    try {
        $result = Invoke-RestMethod -Uri $Url -Method Post -TimeoutSec 10
        $msg = if ($result.message) { [string]$result.message } else { 'Action envoyee.' }
        return @{ ok = $true; message = $msg; data = $result }
    } catch {
        return @{ ok = $false; message = [string]($_.Exception.Message); data = $null }
    }
}

function Wait-Url {
    param([string]$Url,[int]$Attempts = 20,[int]$DelayMs = 400)
    for ($i = 0; $i -lt $Attempts; $i++) {
        if (Test-HttpUp -Url $Url) { return $true }
        Start-Sleep -Milliseconds $DelayMs
    }
    return $false
}

function Ensure-Supervisor {
    if (Test-HttpUp -Url "$supervisorBase/api/supervisor/status") { return $true }
    if (-not (Test-Path (Join-Path $serverDir "supervisor.js"))) { return $false }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'cmd.exe'
    $psi.Arguments = "/c cd /d `"$projectDir`" && npm run supervisor"
    $psi.UseShellExecute = $true
    $psi.WindowStyle = 'Minimized'
    [void][System.Diagnostics.Process]::Start($psi)
    return (Wait-Url -Url "$supervisorBase/api/supervisor/status" -Attempts 25 -DelayMs 500)
}

function Set-StatusText {
    param([string]$Text,[System.Drawing.Color]$Color = [System.Drawing.Color]::FromArgb(170,184,201))
    $script:statusLabel.Text = $Text
    $script:statusLabel.ForeColor = $Color
}

function Get-SupervisorStatus {
    return Invoke-JsonGet -Url "$supervisorBase/api/supervisor/status" -Fallback @{
        ok = $false
        backend = @{ running = $false; pid = $null; apiPort = $apiPort }
        ui = @{ running = $false; pid = $null; uiPort = $uiPort }
    }
}

function Format-ServiceState {
    param($Service,[string]$PortKey)
    $running = [bool]$Service.running
    $port = [string]$Service.$PortKey
    $pid = if ($Service.pid) { [string]$Service.pid } else { '-' }
    $state = if ($running) { 'EN LIGNE' } else { 'ARRETE' }
    return "$state  |  port $port  |  pid $pid"
}

function Refresh-Status {
    $status = Get-SupervisorStatus
    $backend = $status.backend
    $ui = $status.ui

    $script:pathValue.Text = $projectDir
    $script:supervisorValue.Text = if ($status.ok) { "EN LIGNE - $supervisorBase" } else { "ARRETE - $supervisorBase" }
    $script:supervisorValue.ForeColor = if ($status.ok) { [System.Drawing.Color]::FromArgb(110,219,158) } else { [System.Drawing.Color]::FromArgb(244,131,138) }
    $script:apiValue.Text = Format-ServiceState -Service $backend -PortKey 'apiPort'
    $script:apiValue.ForeColor = if ($backend.running) { [System.Drawing.Color]::FromArgb(110,219,158) } else { [System.Drawing.Color]::FromArgb(244,131,138) }
    $script:uiValue.Text = Format-ServiceState -Service $ui -PortKey 'uiPort'
    $script:uiValue.ForeColor = if ($ui.running) { [System.Drawing.Color]::FromArgb(110,219,158) } else { [System.Drawing.Color]::FromArgb(244,131,138) }
}

function Invoke-SupervisorAction {
    param([string]$Action,[string]$PendingLabel = 'Action en cours...')
    Set-StatusText -Text $PendingLabel -Color ([System.Drawing.Color]::FromArgb(255,214,102))
    if (-not (Ensure-Supervisor)) {
        Set-StatusText -Text 'Impossible de lancer le supervisor.' -Color ([System.Drawing.Color]::FromArgb(244,131,138))
        Refresh-Status
        return
    }
    $result = Invoke-SafePost -Url "$supervisorBase/api/supervisor/$Action"
    if ($result.ok) {
        Set-StatusText -Text $result.message -Color ([System.Drawing.Color]::FromArgb(110,219,158))
    } else {
        Set-StatusText -Text $result.message -Color ([System.Drawing.Color]::FromArgb(244,131,138))
    }
    Start-Sleep -Milliseconds 600
    Refresh-Status
}

function New-SectionLabel { param([string]$Text,[int]$X,[int]$Y,[int]$W = 180)
    $label = New-Object System.Windows.Forms.Label
    $label.Text = $Text
    $label.Location = New-Object System.Drawing.Point($X, $Y)
    $label.Size = New-Object System.Drawing.Size($W, 18)
    $label.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
    $label.ForeColor = [System.Drawing.Color]::FromArgb(150,164,183)
    return $label
}

function New-ValueLabel { param([int]$X,[int]$Y,[int]$W = 650)
    $label = New-Object System.Windows.Forms.Label
    $label.Location = New-Object System.Drawing.Point($X, $Y)
    $label.Size = New-Object System.Drawing.Size($W, 24)
    $label.Font = New-Object System.Drawing.Font('Segoe UI', 10)
    $label.ForeColor = [System.Drawing.Color]::FromArgb(220,226,236)
    return $label
}

function New-ActionButton { param([string]$Text,[int]$X,[int]$Y,[int]$W = 120,[int]$H = 38,[string]$Variant = 'dark')
    $button = New-Object System.Windows.Forms.Button
    $button.Text = $Text
    $button.Location = New-Object System.Drawing.Point($X, $Y)
    $button.Size = New-Object System.Drawing.Size($W, $H)
    $button.FlatStyle = 'Flat'
    $button.FlatAppearance.BorderSize = 0
    $button.Cursor = [System.Windows.Forms.Cursors]::Hand
    $button.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
    switch ($Variant) {
        'green' { $button.BackColor = [System.Drawing.Color]::FromArgb(47,158,68); $button.ForeColor = [System.Drawing.Color]::White }
        'red' { $button.BackColor = [System.Drawing.Color]::FromArgb(224,49,49); $button.ForeColor = [System.Drawing.Color]::White }
        'blue' { $button.BackColor = [System.Drawing.Color]::FromArgb(37,99,235); $button.ForeColor = [System.Drawing.Color]::White }
        default { $button.BackColor = [System.Drawing.Color]::FromArgb(44,52,64); $button.ForeColor = [System.Drawing.Color]::White }
    }
    return $button
}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'HubMarketing Supervisor GUI'
$form.Size = New-Object System.Drawing.Size(760, 440)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(15,23,42)
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9)

$title = New-Object System.Windows.Forms.Label
$title.Text = 'HubMarketing Supervisor'
$title.Location = New-Object System.Drawing.Point(22, 20)
$title.Size = New-Object System.Drawing.Size(320, 28)
$title.Font = New-Object System.Drawing.Font('Segoe UI', 16, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::White
$form.Controls.Add($title)

$subtitle = New-Object System.Windows.Forms.Label
$subtitle.Text = 'Pilotage direct du supervisor, de l''API et de l''UI sur E:.'
$subtitle.Location = New-Object System.Drawing.Point(24, 50)
$subtitle.Size = New-Object System.Drawing.Size(520, 20)
$subtitle.ForeColor = [System.Drawing.Color]::FromArgb(148,163,184)
$form.Controls.Add($subtitle)

$form.Controls.Add((New-SectionLabel -Text 'Projet actif' -X 24 -Y 90))
$script:pathValue = New-ValueLabel -X 24 -Y 110 -W 700
$form.Controls.Add($script:pathValue)
$form.Controls.Add((New-SectionLabel -Text 'Supervisor' -X 24 -Y 145))
$script:supervisorValue = New-ValueLabel -X 24 -Y 165 -W 700
$form.Controls.Add($script:supervisorValue)
$form.Controls.Add((New-SectionLabel -Text 'API' -X 24 -Y 200))
$script:apiValue = New-ValueLabel -X 24 -Y 220 -W 700
$form.Controls.Add($script:apiValue)
$form.Controls.Add((New-SectionLabel -Text 'UI' -X 24 -Y 255))
$script:uiValue = New-ValueLabel -X 24 -Y 275 -W 700
$form.Controls.Add($script:uiValue)

$script:statusLabel = New-Object System.Windows.Forms.Label
$script:statusLabel.Location = New-Object System.Drawing.Point(24, 360)
$script:statusLabel.Size = New-Object System.Drawing.Size(700, 22)
$script:statusLabel.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
$script:statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(170,184,201)
$form.Controls.Add($script:statusLabel)

$btnStartApi = New-ActionButton -Text 'Demarrer API' -X 460 -Y 200 -Variant 'green'
$btnStopApi = New-ActionButton -Text 'Arreter API' -X 590 -Y 200 -Variant 'red'
$btnRestartApi = New-ActionButton -Text 'Redemarrer API' -X 460 -Y 242 -W 250 -Variant 'dark'
$btnStartUi = New-ActionButton -Text 'Demarrer UI' -X 460 -Y 255 -Variant 'green'
$btnStopUi = New-ActionButton -Text 'Arreter UI' -X 590 -Y 255 -Variant 'red'
$btnRestartUi = New-ActionButton -Text 'Redemarrer UI' -X 460 -Y 297 -W 250 -Variant 'dark'
$btnStartAll = New-ActionButton -Text 'Tout demarrer' -X 24 -Y 310 -W 140 -Variant 'green'
$btnStopAll = New-ActionButton -Text 'Tout arreter' -X 174 -Y 310 -W 140 -Variant 'red'
$btnRestartAll = New-ActionButton -Text 'Tout redemarrer' -X 324 -Y 310 -W 150 -Variant 'dark'
$btnRefresh = New-ActionButton -Text 'Actualiser' -X 484 -Y 310 -W 110 -Variant 'blue'
$btnOpenSupervisor = New-ActionButton -Text 'Ouvrir Supervisor' -X 604 -Y 90 -W 120 -Variant 'blue'
$btnOpenUi = New-ActionButton -Text 'Ouvrir UI' -X 604 -Y 130 -W 120 -Variant 'blue'
$btnOpenInventory = New-ActionButton -Text 'Ouvrir Inventaire' -X 604 -Y 170 -W 120 -Variant 'blue'

$btnStartApi.Add_Click({ Invoke-SupervisorAction -Action 'start' -PendingLabel 'Demarrage API...' })
$btnStopApi.Add_Click({ Invoke-SupervisorAction -Action 'stop' -PendingLabel 'Arret API...' })
$btnRestartApi.Add_Click({ Invoke-SupervisorAction -Action 'restart' -PendingLabel 'Redemarrage API...' })
$btnStartUi.Add_Click({ Invoke-SupervisorAction -Action 'ui/start' -PendingLabel 'Demarrage UI...' })
$btnStopUi.Add_Click({ Invoke-SupervisorAction -Action 'ui/stop' -PendingLabel 'Arret UI...' })
$btnRestartUi.Add_Click({ Invoke-SupervisorAction -Action 'ui/restart' -PendingLabel 'Redemarrage UI...' })
$btnStartAll.Add_Click({ Invoke-SupervisorAction -Action 'start-all' -PendingLabel 'Demarrage global...' })
$btnStopAll.Add_Click({ Invoke-SupervisorAction -Action 'stop-all' -PendingLabel 'Arret global...' })
$btnRestartAll.Add_Click({ Invoke-SupervisorAction -Action 'restart-all' -PendingLabel 'Redemarrage global...' })
$btnRefresh.Add_Click({ Refresh-Status; Set-StatusText -Text 'Etat actualise.' -Color ([System.Drawing.Color]::FromArgb(170,184,201)) })
$btnOpenSupervisor.Add_Click({ if (Ensure-Supervisor) { Start-Process $supervisorBase; Set-StatusText -Text 'Supervisor ouvert.' -Color ([System.Drawing.Color]::FromArgb(110,219,158)) } else { Set-StatusText -Text 'Supervisor indisponible.' -Color ([System.Drawing.Color]::FromArgb(244,131,138)) }; Refresh-Status })
$btnOpenUi.Add_Click({ Start-Process $uiBase; Set-StatusText -Text 'Ouverture UI demandee.' -Color ([System.Drawing.Color]::FromArgb(170,184,201)) })
$btnOpenInventory.Add_Click({ Start-Process $inventoryUrl; Set-StatusText -Text 'Ouverture inventaire demandee.' -Color ([System.Drawing.Color]::FromArgb(170,184,201)) })

$form.Controls.AddRange(@($btnStartApi,$btnStopApi,$btnRestartApi,$btnStartUi,$btnStopUi,$btnRestartUi,$btnStartAll,$btnStopAll,$btnRestartAll,$btnRefresh,$btnOpenSupervisor,$btnOpenUi,$btnOpenInventory))

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 5000
$timer.Add_Tick({ Refresh-Status })
$timer.Start()

Refresh-Status
Set-StatusText -Text 'Pret.' -Color ([System.Drawing.Color]::FromArgb(170,184,201))
[void]$form.ShowDialog()
