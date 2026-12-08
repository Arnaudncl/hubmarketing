# Copie dist/ vers <partage>\house-insight\web, dossier servi par la .64 (WEB_DIST_DIR).
# Appele par deploy-64-ui.ps1 (interface seule) et deploy-64.ps1 (installeur complet), pour que
# le dossier web ne serve jamais une interface plus ancienne que celle de l'installeur.
#
# Ordre de copie : fichiers versionnes (assets/*-hash.js) d'abord, index.html en DERNIER,
# pour qu'un poste qui recharge pendant la copie ne tombe jamais sur des fichiers manquants.
# Les anciens assets sont conserves (les postes ouverts sur l'ancienne version les demandent
# encore) et purges au-dela de 14 jours.

param(
  [string]$ShareRoot = '\\PCARNAUD2\Server-H01\house-insight',
  [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$appDir = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $appDir 'dist'
$web = Join-Path $ShareRoot 'web'
if (-not (Test-Path (Join-Path $dist 'index.html'))) { throw "dist\index.html introuvable : lancer npm run build." }
if (-not (Test-Path $ShareRoot)) { throw "Partage $ShareRoot inaccessible." }
if (-not (Test-Path $web)) { New-Item -ItemType Directory -Path $web -Force | Out-Null }

Write-Host "Copie de l'interface vers $web..." -ForegroundColor Cyan
# /E sous-dossiers, /XF index.html (copie a part), /R:2 /W:2 reessais courts, sortie silencieuse.
& robocopy $dist $web /E /XF index.html /R:2 /W:2 /NJH /NJS /NP /NFL /NDL | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy en echec (code $LASTEXITCODE)." }
# /XF exclut tous les index.html : ceux des pages autonomes (campagnes, portail, inventaire...),
# servies depuis ce dossier, sont copies ici ; seul celui de la racine attend la fin.
$distRoot = (Resolve-Path $dist).Path
Get-ChildItem $dist -Recurse -File -Filter 'index.html' |
  Where-Object { $_.DirectoryName -ne $distRoot } |
  ForEach-Object {
    $target = Join-Path $web $_.FullName.Substring($distRoot.Length + 1)
    New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
    Copy-Item $_.FullName $target -Force
  }

# index.html : ecrit a cote puis renomme, pour un remplacement quasi atomique.
$tmp = Join-Path $web 'index.html.tmp'
Copy-Item (Join-Path $dist 'index.html') $tmp -Force
Move-Item $tmp (Join-Path $web 'index.html') -Force

$info = [ordered]@{ version = $Version; at = (Get-Date).ToString('o'); from = $env:COMPUTERNAME }
($info | ConvertTo-Json) | Set-Content -Path (Join-Path $web 'web-version.json') -Encoding UTF8

$limit = (Get-Date).AddDays(-14)
Get-ChildItem (Join-Path $web 'assets') -File -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt $limit } |
  Remove-Item -Force -ErrorAction SilentlyContinue

# robocopy laisse un code 1..7 en cas de succes : on remet 0 pour l'appelant.
$global:LASTEXITCODE = 0
