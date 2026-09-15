# Pousse le rapport d'encaissement du jour vers la page "Cahier d'encaissement" (Artifact),
# via une invocation Claude Code non-interactive. --permission-mode auto (pas dontAsk, pas
# --dangerously-skip-permissions) : le classifieur de risque de Claude Code laisse passer une
# écriture db étroite et déjà autorisée dans la conversation, sans désactiver les autres
# garde-fous — vérifié le 09/09/2026 (dontAsk bloque write_db même avec --allowedTools ; auto le
# laisse passer). Déclenché par une tâche planifiée Windows tous les jours à 18:30 (aligné sur
# l'heure d'envoi configurée du rapport email).

$ErrorActionPreference = "Continue"
Set-Location "E:\HubMarketing"

$logDir = "E:\HubMarketing\logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir "push-encaissement-report.log"
function Write-Log([string]$msg) {
  $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -Path $logFile -Value "[$timestamp] $msg"
}

# Deux installations de `claude` coexistent sur ce poste : celle sous AppData\Roaming\npm (ancienne,
# shim cassé - $basedir résout vers un claude.exe inexistant) et celle sous C:\nvm4w\nodejs (à jour,
# fonctionnelle - vérifiée le 09/09/2026). Sous Task Scheduler, Get-Command claude peut résoudre la
# mauvaise selon l'ordre du PATH hérité : on force donc explicitement le chemin nvm4w en priorité.
$candidates = @(
  "C:\nvm4w\nodejs\claude.ps1",
  "$env:APPDATA\npm\claude.ps1"
)
$claudeExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $claudeExe) {
  $cmd = Get-Command claude -ErrorAction SilentlyContinue
  if ($cmd) { $claudeExe = $cmd.Source }
}
if (-not $claudeExe) {
  Write-Log "ERREUR: binaire claude introuvable (chemins connus ni PATH)."
  exit 1
}

# La commande curl ci-dessous et le motif --allowedTools plus bas doivent matcher EXACTEMENT
# (préfixe littéral) : c'est un blocage silencieux ici qui a fait échouer le tout premier test
# (le prompt disait `curl -s "..."` avec guillemets, le motif autorisé ne les incluait pas).
$curlCmd = 'curl -s http://127.0.0.1:4000/api/sage/encaissement-report-with-month'

$prompt = @"
Pousse le rapport d'encaissement du jour vers la page "Cahier d'encaissement" (Artifact). Étapes exactes,
sans rien demander ni faire d'autre :
1. Exécute exactement cette commande (sans guillemets autour de l'URL) : $curlCmd
2. Parse le JSON. Prends l'objet "day" tel quel (il contient déjà daySql, dateLabel, totalAmount,
   totalRegs, panierMoyen, modes, settlement).
3. Calcule monthId = les 7 premiers caractères de day.daySql (format YYYY-MM), et monthLabel = le nom du
   mois en français + l'année pour cette date (ex: "septembre 2026").
4. Appelle l'outil Artifact avec action "write_db", url "https://claude.ai/code/artifact/085e60fa-35f9-4393-96ce-ec913a70ea26",
   db_op "batch", writes: [
     { "op": "set", "collection": "reports", "doc_id": day.daySql, "data": day },
     { "op": "set", "collection": "months", "doc_id": monthId, "data": { "monthLabel": monthLabel } }
   ]
5. Termine par une seule ligne indiquant succès ou échec (avec le message d'erreur exact si échec). N'écris rien d'autre.
"@

try {
  # claude.ps1 est un script PowerShell : on l'exécute via `powershell -File` pour que ça marche
  # que $claudeExe pointe vers un .ps1 ou un .cmd, sans dépendre de l'association de fichier.
  if ($claudeExe -like "*.ps1") {
    $result = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $claudeExe -p $prompt `
      --permission-mode auto `
      --allowedTools "Bash($curlCmd*),Artifact" `
      2>&1
  } else {
    $result = & $claudeExe -p $prompt `
      --permission-mode auto `
      --allowedTools "Bash($curlCmd*),Artifact" `
      2>&1
  }
  Write-Log ($result | Out-String).Trim()
} catch {
  Write-Log "ERREUR PowerShell: $($_.Exception.Message)"
}
