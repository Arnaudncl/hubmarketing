param(
  [switch]$Push,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$env:GIT_TERMINAL_PROMPT = "0"
$env:GCM_INTERACTIVE = "Never"

$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

try {
  $null = & git --version
} catch {
  throw "Git n'est pas disponible dans le PATH."
}

try {
  $gitDir = (& git rev-parse --git-dir | Out-String).Trim()
  if (-not $gitDir) {
    throw "Impossible de localiser .git"
  }
} catch {
  throw "Impossible de localiser .git pour le verrou autosave."
}

if (-not [System.IO.Path]::IsPathRooted($gitDir)) {
  $gitDir = Join-Path $projectRoot $gitDir
}

$lockPath = Join-Path $gitDir "git-autosave.lock"
$maxLockAge = [TimeSpan]::FromMinutes(30)
$lockStream = $null
$lockWriter = $null

if (Test-Path -LiteralPath $lockPath) {
  $lockInfo = Get-Item -LiteralPath $lockPath -ErrorAction SilentlyContinue
  if ($lockInfo -and ((Get-Date) - $lockInfo.LastWriteTime) -gt $maxLockAge) {
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
    Write-Host "[GitAutoSave] Verrou obsolete supprime."
  }
}

try {
  $lockStream = [System.IO.File]::Open(
    $lockPath,
    [System.IO.FileMode]::CreateNew,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::None
  )
} catch [System.IO.IOException] {
  Write-Host "[GitAutoSave] Une instance est deja en cours. Annulation."
  exit 0
}

try {
  $lockWriter = New-Object System.IO.StreamWriter($lockStream)
  $lockWriter.WriteLine("PID=$PID")
  $lockWriter.WriteLine("Started=$(Get-Date -Format o)")
  $lockWriter.Flush()
  $lockStream.Flush()

  $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  $branch = (& git branch --show-current | Out-String).Trim()
  if (-not $branch) { $branch = "master" }
  $shouldPush = if ($PSBoundParameters.ContainsKey("Push")) { $Push.IsPresent } else { $true }

  if ($DryRun) {
    Write-Host "[GitAutoSave] DRY RUN sur branche $branch"
    & git status --short
    exit 0
  }

  $status = (& git status --porcelain | Out-String).Trim()
  if (-not $status) {
    Write-Host "[GitAutoSave] Aucun changement detecte."
    exit 0
  }

  & git add -A
  if ($LASTEXITCODE -ne 0) {
    throw "git add a echoue."
  }

  & git diff --cached --quiet
  if ($LASTEXITCODE -eq 0) {
    Write-Host "[GitAutoSave] Aucun changement a commit."
    exit 0
  }

  $commitMsg = "Auto-save $timestamp"
  & git commit -m $commitMsg | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "git commit a echoue."
  }

  Write-Host "[GitAutoSave] Commit cree: $commitMsg"

  if ($shouldPush) {
    $remote = (& git remote | Select-Object -First 1)
    if ($remote) {
      & git -c core.askPass= -c credential.interactive=never push $remote $branch | Out-Null
      if ($LASTEXITCODE -eq 0) {
        Write-Host "[GitAutoSave] Push OK vers $remote/$branch"
      } else {
        Write-Host "[GitAutoSave] Push echoue (commit local conserve)."
      }
    } else {
      Write-Host "[GitAutoSave] Aucun remote configure (commit local uniquement)."
    }
  }
} finally {
  if ($lockWriter) {
    $lockWriter.Dispose()
  }
  if ($lockStream) {
    $lockStream.Dispose()
  }
  Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
}
