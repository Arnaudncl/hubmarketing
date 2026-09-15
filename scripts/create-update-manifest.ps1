Param(
  [string]$SetupPath = "",
  [string]$OutputPath = "",
  [string]$BaseUrl = "",
  [switch]$SkipHash = $false
)

$ErrorActionPreference = "Stop"

if (-not $SetupPath) { throw "SetupPath obligatoire." }
if (-not (Test-Path $SetupPath)) { throw "Setup introuvable: $SetupPath" }

$fileName = [System.IO.Path]::GetFileName($SetupPath)
$version = ""
$m = [regex]::Match($fileName, "Setup\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?)", [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
if ($m.Success) { $version = $m.Groups[1].Value }
if (-not $version) { $version = "1.0.0" }

$sha = ""
if (-not $SkipHash) {
  $sha = (Get-FileHash -Path $SetupPath -Algorithm SHA256).Hash
}
$setupUrl = if ($BaseUrl) {
  $BaseUrl.TrimEnd('/') + "/" + $fileName
} else {
  $fileName
}

$manifest = [ordered]@{
  product = "House Insight"
  version = $version
  setup_url = $setupUrl
  sha256 = $sha
  published_at = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss")
}

$json = $manifest | ConvertTo-Json -Depth 5
if (-not $OutputPath) {
  $OutputPath = Join-Path (Split-Path -Parent $SetupPath) "update-manifest.json"
}
Set-Content -Path $OutputPath -Value $json -Encoding UTF8

Write-Host "[HubMarketing] Manifest genere: $OutputPath"
