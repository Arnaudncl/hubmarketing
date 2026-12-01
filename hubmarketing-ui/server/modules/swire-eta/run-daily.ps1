# Lancé par la tâche planifiée « House Insight - ETA Swire ».
# Exécute le contrôle (lecture seule) et garde une trace datée dans exports/swire-eta/run.log.

$ErrorActionPreference = 'Stop'
$outDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\exports\swire-eta'))
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$log = Join-Path $outDir 'run.log'

function Write-Log([string]$message) {
    Add-Content -LiteralPath $log -Encoding UTF8 -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $message"
}

$stdout = [IO.Path]::GetTempFileName()
$stderr = [IO.Path]::GetTempFileName()
$exitCode = 1
try {
    Write-Log 'Debut'
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { $node = 'C:\nvm4w\nodejs\node.exe' }
    $script = Join-Path $PSScriptRoot 'run.js'
    $process = Start-Process -FilePath $node -ArgumentList "`"$script`"" -Wait -PassThru -NoNewWindow `
        -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $exitCode = $process.ExitCode
    foreach ($file in @($stdout, $stderr)) {
        Get-Content -LiteralPath $file -Encoding UTF8 | ForEach-Object { Write-Log $_ }
    }
    Write-Log "Fin, code $exitCode"
} catch {
    Write-Log "Echec du lanceur : $($_.Exception.Message)"
} finally {
    Remove-Item -LiteralPath $stdout, $stderr -Force -ErrorAction SilentlyContinue
}
exit $exitCode
