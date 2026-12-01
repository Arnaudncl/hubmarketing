# House Insight - reinitialisation du mot de passe d'un compte local (a lancer SUR PCARNAUD2).
#
# Usage (PowerShell en administrateur, sur le serveur central) :
#   powershell -ExecutionPolicy Bypass -File reset-password.ps1 -User amat.arnaud
#
# Le nouveau mot de passe est demande en saisie masquee, n'apparait ni a l'ecran ni dans la
# ligne de commande, et est enregistre au meme format que l'application (scrypt$sel$hachage).
# Une copie de access.json est faite avant modification. Effet immediat (fichier relu a chaque connexion).

param(
  [Parameter(Mandatory = $true)][string]$User,
  [string]$AccessFile = 'C:\ProgramData\HouseInsight\offline-cache\campaigns\access.json',
  [string]$AppExe = 'C:\Program Files\House Insight\House Insight.exe'
)

$ErrorActionPreference = 'Stop'
$User = $User.Trim().ToLowerInvariant()

if (-not (Test-Path $AccessFile)) { throw "Fichier introuvable : $AccessFile" }
if (-not (Test-Path $AppExe)) { throw "House Insight introuvable : $AppExe" }

$pw1 = Read-Host "Nouveau mot de passe pour $User (8 caracteres minimum)" -AsSecureString
$pw2 = Read-Host 'Confirmez le mot de passe' -AsSecureString
function ConvertTo-PlainText([Security.SecureString]$s) {
  $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}
$plain = ConvertTo-PlainText $pw1
if ($plain -ne (ConvertTo-PlainText $pw2)) { throw 'Les deux saisies sont differentes. Rien n''a ete modifie.' }
if ($plain.Length -lt 8) { throw 'Mot de passe trop court (8 caracteres minimum). Rien n''a ete modifie.' }

$backup = "$AccessFile.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
Copy-Item $AccessFile $backup
Write-Host "Copie de sauvegarde : $backup"

# Petit script Node execute par le moteur embarque de House Insight (ELECTRON_RUN_AS_NODE).
$js = @'
const fs = require('fs'), crypto = require('crypto');
const file = process.env.HI_ACCESS_FILE, username = process.env.HI_USER;
const password = Buffer.from(process.env.HI_PW_B64, 'base64').toString('utf8');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const user = (data.users || []).find((u) => u.username === username);
if (!user) { console.error('Utilisateur introuvable dans access.json : ' + username); process.exit(2); }
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(password, salt, 64);
user.auth = 'local';
user.passwordHash = `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
data.updatedAt = new Date().toISOString();
data.updatedBy = username + ' (reinitialisation sur le serveur)';
const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
fs.renameSync(tmp, file);
console.log('OK');
'@
$jsFile = Join-Path $env:TEMP "hi-reset-$PID.cjs"
Set-Content -Path $jsFile -Value $js -Encoding ASCII

try {
  $env:ELECTRON_RUN_AS_NODE = '1'
  $env:HI_ACCESS_FILE = $AccessFile
  $env:HI_USER = $User
  $env:HI_PW_B64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($plain))
  # L'executable est une appli fenetree : on attend sa fin et on controle le fichier lui-meme.
  $before = (Get-Content $AccessFile -Raw -Encoding UTF8 | ConvertFrom-Json).users | Where-Object { $_.username -eq $User } | Select-Object -ExpandProperty passwordHash -ErrorAction SilentlyContinue
  $errFile = "$jsFile.err"
  $proc = Start-Process -FilePath $AppExe -ArgumentList "`"$jsFile`"" -Wait -PassThru -NoNewWindow -RedirectStandardError $errFile
  $after = (Get-Content $AccessFile -Raw -Encoding UTF8 | ConvertFrom-Json).users | Where-Object { $_.username -eq $User } | Select-Object -ExpandProperty passwordHash -ErrorAction SilentlyContinue
  if (-not $after -or $after -eq $before) {
    $err = Get-Content $errFile -Raw -ErrorAction SilentlyContinue
    throw "Echec (code $($proc.ExitCode)) : $err Mot de passe inchange, copie : $backup"
  }
  Remove-Item $errFile -Force -ErrorAction SilentlyContinue
  Write-Host "Mot de passe de $User reinitialise." -ForegroundColor Green
  Write-Host 'Si la page affiche encore "Trop d''essais", attendez 5 minutes puis faites UN seul essai.'
} finally {
  Remove-Item Env:HI_PW_B64, Env:HI_USER, Env:HI_ACCESS_FILE, Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  Remove-Item $jsFile -Force -ErrorAction SilentlyContinue
  $plain = $null
}
