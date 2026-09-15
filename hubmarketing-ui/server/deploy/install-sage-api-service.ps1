Param(
  [string]$ServiceName = 'HubMarketingSageApi',
  [string]$DisplayName = 'HubMarketing Sage API',
  [string]$Description = 'API HubMarketing connectee a Sage SQL Server',
  [string]$NodeCommand = 'node',
  [int]$Port = 4000,
  [string]$CorsOrigin = 'http://127.0.0.1:5174,http://localhost:5174',
  [string]$ExpectedKey = ''
)

$ErrorActionPreference = 'Stop'

function Assert-Admin {
  $current = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($current)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Ce script doit etre execute en mode Administrateur.'
  }
}

function Ensure-Command([string]$cmd) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
    throw "Commande introuvable: $cmd"
  }
}

Assert-Admin
Ensure-Command $NodeCommand
Ensure-Command 'npm'

$deployDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverDir = Split-Path -Parent $deployDir
$logsDir = Join-Path $serverDir 'logs'
$runnerPath = Join-Path $deployDir 'run-api-service.cmd'
$envServicePath = Join-Path $serverDir '.env.service'

Push-Location $serverDir
try {
  Write-Host '[HubMarketing] Installation des dependances API...'
  npm ci --omit=dev
  if ($LASTEXITCODE -ne 0) { throw 'npm ci a echoue.' }

  if (-not (Test-Path '.env') -and (Test-Path '.env.example')) {
    Copy-Item '.env.example' '.env'
    Write-Host '[HubMarketing] .env cree depuis .env.example. Ajuste les valeurs Sage/PrestaShop ensuite.'
  }

  New-Item -ItemType Directory -Force $logsDir | Out-Null

  $runnerContent = @"
@echo off
setlocal
set "APP_DIR=%~dp0.."
cd /d "%APP_DIR%"
if exist ".env.service" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env.service") do (
    if not "%%~A"=="" set "%%~A=%%~B"
  )
)
$NodeCommand index.js 1>>"%APP_DIR%\logs\api.out.log" 2>>"%APP_DIR%\logs\api.err.log"
endlocal
"@
  Set-Content -Path $runnerPath -Value $runnerContent -Encoding ASCII

  $envLines = @(
    'NODE_ENV=production',
    "PORT=$Port",
    "CORS_ORIGIN=$CorsOrigin"
  )
  if ($ExpectedKey) {
    $envLines += "SAGE_CONNECTOR_EXPECTED_KEY=$ExpectedKey"
  }
  Set-Content -Path $envServicePath -Value ($envLines -join "`r`n") -Encoding ASCII

  $existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if ($existing) {
    Write-Host "[HubMarketing] Service existant detecte: $ServiceName (mise a jour)"
    if ($existing.Status -ne 'Stopped') {
      Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 1
    }
    sc.exe delete $ServiceName | Out-Null
    Start-Sleep -Seconds 1
  }

  $binPath = "$env:ComSpec /c `"$runnerPath`""
  New-Service -Name $ServiceName -BinaryPathName $binPath -DisplayName $DisplayName -Description $Description -StartupType Automatic

  sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/5000 | Out-Null
  sc.exe failureflag $ServiceName 1 | Out-Null

  Start-Service -Name $ServiceName

  Write-Host ''
  Write-Host '[HubMarketing] Service installe et demarre.'
  Write-Host "- Nom service: $ServiceName"
  Write-Host "- API health: http://127.0.0.1:$Port/api/health"
  Write-Host "- Logs: $logsDir"
}
finally {
  Pop-Location
}
